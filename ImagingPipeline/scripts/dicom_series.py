"""Series-aware, transactional DICOM conversion helpers.

Read only headers when grouping. A storage directory is not an acquisition.
UIDs identify series but cannot establish that every original slice was exported.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import tempfile
import uuid
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

from ImagingPipeline.resource_manager import MIB, require_disk, require_memory

RECEIPT = "series_conversion.json"
GROUP_RECEIPT = ".conversion_complete.json"
EXTENSIONS = {".dcm", ".ima", ""}
CRITICAL_LOG = re.compile(
    r"(^\s*error:|missing images\?|slice positions repeated, but|"
    r"interslice distance varies|unable to equalize slice distances|"
    r"slice order not consistently ascending|check sorted order)",
    re.IGNORECASE | re.MULTILINE,
)


@dataclass(frozen=True)
class Instance:
    path: Path
    study: str
    series: str
    sop: str
    size: int
    mtime: int
    decoded: int


def file_digest(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def collect_series(sources):
    """Return complete selected UID groups; refuse conflicting duplicate SOPs."""
    try:
        import pydicom
        from pydicom.uid import UID
    except ImportError as exc:
        raise RuntimeError("Step 3A needs pydicom. Install it in the CoCANoT Python environment.") from exc
    tags = ["StudyInstanceUID", "SeriesInstanceUID", "SOPInstanceUID", "SOPClassUID",
            "Rows", "Columns", "SamplesPerPixel", "BitsAllocated", "NumberOfFrames"]
    groups = defaultdict(list)
    seen_paths = set()
    seen_sop = {}
    ignored = 0

    def walk_error(error):
        raise error

    def candidates(source):
        if source.is_file():
            yield source
            return
        if not source.is_dir():
            raise ValueError("A selected DICOM source no longer exists.")
        for root, dirs, names in os.walk(source, followlinks=False, onerror=walk_error):
            dirs[:] = sorted(d for d in dirs if not Path(root, d).is_symlink())
            for name in sorted(names):
                path = Path(root, name)
                if not name.startswith(".") and path.suffix.lower() in EXTENSIONS:
                    yield path

    for source in sources:
        for candidate in candidates(Path(source).expanduser().resolve()):
            path = candidate.resolve(strict=True)
            if path in seen_paths or not path.is_file():
                continue
            seen_paths.add(path)
            try:
                ds = pydicom.dcmread(str(path), stop_before_pixels=True, specific_tags=tags, force=True)
                ids = [str(ds.get(key, "")) for key in tags[:4]]
                if not all(ids) or not all(UID(value).is_valid for value in ids):
                    raise ValueError("Missing or invalid DICOM identifiers")
                if "Rows" not in ds and "Columns" not in ds:
                    ignored += 1
                    continue
                rows, cols = int(ds.Rows), int(ds.Columns)
                frames = int(ds.get("NumberOfFrames", 1))
                samples = int(ds.get("SamplesPerPixel", 1))
                bits = int(ds.BitsAllocated)
                if min(rows, cols, frames, samples, bits) <= 0:
                    raise ValueError("Invalid DICOM pixel dimensions")
                decoded = rows * cols * frames * samples * max(1, math.ceil(bits / 8))
            except Exception as exc:
                # Do not silently drop ambiguous image files, even extensionless
                # instances. DICOMDIR/non-image objects with valid UIDs are ignored.
                if path.name.upper() == "DICOMDIR":
                    ignored += 1
                    continue
                raise ValueError(f"Cannot read required image header: {path.name}: {exc}") from exc
            info = path.stat()
            instance = Instance(path, *ids[:3], info.st_size, info.st_mtime_ns, decoded)
            previous = seen_sop.get(instance.sop)
            if previous is not None:
                if ((previous.study, previous.series, previous.size) !=
                    (instance.study, instance.series, instance.size) or
                    file_digest(previous.path) != file_digest(instance.path)):
                    raise ValueError("Conflicting files share a SOP Instance UID; resolve duplicate instances before conversion.")
                ignored += 1
                continue
            seen_sop[instance.sop] = instance
            groups[(instance.study, instance.series)].append(instance)
    if not groups:
        raise ValueError("No DICOM image series with valid Study/Series/SOP UIDs were found.")
    return [sorted(group, key=lambda item: item.sop) for _, group in sorted(groups.items())], ignored


def group_key(group):
    # Include membership and source stat identity: an incomplete earlier
    # selection must not be reused for an expanded series.
    identity = [(i.study, i.series, i.sop, str(i.path), i.size, i.mtime) for i in group]
    return hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()


def write_json(path, value):
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
    temp.replace(path)


def output_inventory(directory):
    """Validate NIfTI headers, JSON objects and any gradient pairs."""
    import nibabel as nib
    from ImagingPipeline.scripts.dwi_correction import companion, gradients
    images = sorted(p for p in directory.iterdir() if p.is_file() and p.name.endswith((".nii", ".nii.gz")))
    if not images:
        raise ValueError("Converter produced no NIfTI files.")
    inventory = {}
    for path in images:
        img = nib.load(str(path))
        if len(img.shape) not in (3, 4) or any(int(n) <= 0 for n in img.shape):
            raise ValueError("Invalid NIfTI output dimensions.")
        import numpy as np
        if not np.isfinite(img.affine).all() or abs(np.linalg.det(img.affine[:3, :3])) < 1e-9:
            raise ValueError("Invalid converted spatial affine.")
        sidecar = companion(path, ".json")
        if not isinstance(json.loads(sidecar.read_text(encoding="utf-8")), dict):
            raise ValueError("Converted JSON sidecar is not an object.")
        files = [path, sidecar]
        bval, bvec = companion(path, ".bval"), companion(path, ".bvec")
        if bval.exists() or bvec.exists():
            gradients(bval, bvec, img.shape[3] if len(img.shape) == 4 else 1)
            files += [bval, bvec]
        for item in files:
            info = item.stat()
            if not info.st_size:
                raise ValueError("Empty converted output.")
            inventory[item.name] = [info.st_size, info.st_mtime_ns]
    return inventory


def verified_group(directory, key):
    try:
        record = json.loads((directory / GROUP_RECEIPT).read_text(encoding="utf-8"))
        return record.get("key") == key and record.get("files") == output_inventory(directory)
    except Exception:
        return False


def verified_selection(output_dir):
    """Return only images from a successfully completed conversion receipt."""
    try:
        record = json.loads((output_dir / RECEIPT).read_text(encoding="utf-8"))
        keys = record["groups"]
        if record.get("version") != 1 or record.get("complete") is not True or not keys:
            return []
        result = []
        for key in keys:
            if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9]{64}", key):
                return []
            directory = output_dir / ("series-" + key)
            if not verified_group(directory, key):
                return []
            result.extend(p for p in sorted(directory.iterdir()) if p.name.endswith((".nii", ".nii.gz")))
        return result
    except (OSError, ValueError, TypeError, KeyError):
        return []


def convert_series(group, output_dir, converter, pattern, overwrite=False, reuse_roots=()):
    key = group_key(group)
    destination = output_dir / ("series-" + key)
    if not overwrite and verified_group(destination, key):
        print(f"Skipped verified series ({len(group)} DICOM instances).", flush=True)
        return key, "skipped"
    if not overwrite and not destination.exists():
        for root in reuse_roots:
            prior = Path(root) / ("series-" + key)
            if prior.resolve() == destination.resolve() or not verified_group(prior, key):
                continue
            # Reuse only an exact UID/membership/source-fingerprint match
            # with a valid series receipt; never legacy leaf conversions.
            work_root = output_dir.parent / ".dicom_series_work"
            work_root.mkdir(parents=True, exist_ok=True)
            inventory = output_inventory(prior)
            require_disk(output_dir, sum(info[0] for info in inventory.values()))
            with tempfile.TemporaryDirectory(prefix="reuse-", dir=work_root) as temp:
                staged = Path(temp) / "verified"
                staged.mkdir()
                for name in inventory:
                    shutil.copy2(prior / name, staged / name)
                write_json(staged / GROUP_RECEIPT, {"key": key, "files": output_inventory(staged)})
                if not verified_group(staged, key) or not verified_group(prior, key):
                    raise RuntimeError("Previously prepared series changed during reuse.")
                staged.rename(destination)
            print(f"Skipped — reused verified DICOM series ({len(group)} instances).", flush=True)
            return key, "skipped"
    # Keep the complete series intact. Estimate decoded pixel memory plus
    # converter overhead; compressed input sizes alone cannot bound RAM.
    encoded = sum(i.size for i in group)
    decoded = sum(i.decoded for i in group)
    require_memory(max(4 * decoded, 2 * encoded) + 512 * MIB)
    require_disk(output_dir, encoded + 4 * max(encoded, decoded))
    work_root = output_dir.parent / ".dicom_series_work"
    work_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="series-", dir=work_root) as work:
        work = Path(work)
        inputs, outputs = work / "input", work / "output"
        inputs.mkdir()
        outputs.mkdir()
        for index, item in enumerate(group):
            info = item.path.stat()
            if (info.st_size, info.st_mtime_ns) != (item.size, item.mtime):
                raise ValueError("DICOM input changed during preparation. Run Step 3A again.")
            target = inputs / f"{index:08d}.dcm"
            # Link when possible, copy otherwise; never modify original files.
            try:
                os.link(item.path, target)
            except OSError:
                shutil.copy2(item.path, target)
        print(f"Converting complete selected series: {len(group)} instances from {len({i.path.parent for i in group})} folder(s).", flush=True)
        result = subprocess.run([converter, "-z", "i", "-b", "y", "-ba", "y", "-w", "0",
                                 "-f", pattern, "-o", str(outputs), str(inputs)],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
        log = result.stdout or ""
        for line in log.splitlines():
            print(line if len(line) <= 900 else line[:900] + " … [truncated]", flush=True)
        if result.returncode or CRITICAL_LOG.search(log):
            raise RuntimeError("dcm2niix reported conversion or slice-order/completeness errors. No output from this attempt was published.")
        inventory = output_inventory(outputs)
        write_json(outputs / GROUP_RECEIPT, {"key": key, "files": inventory})
        # Publish only after validation. Keep older results outside the active
        # converted tree rather than overwrite or delete user derivatives.
        if destination.exists():
            backup = work_root / ("previous-" + key + "-" + uuid.uuid4().hex)
            destination.rename(backup)
            try:
                outputs.rename(destination)
            except OSError:
                backup.rename(destination)
                raise
        else:
            outputs.rename(destination)
    return key, "processed"


def convert_selection(sources, output_dir, converter, pattern, overwrite=False, reuse_roots=(), nifti_counts=(0, 0, 0)):
    output_dir.mkdir(parents=True, exist_ok=True)
    receipt = output_dir / RECEIPT
    # A prior success must not be restored while a new attempt is incomplete.
    write_json(receipt, {"version": 1, "complete": False, "groups": []})
    groups, ignored = collect_series(sources)
    print(f"Found {len(groups)} DICOM series; {sum(len(g) for g in groups)} unique image instances. Ignored {ignored} non-image/duplicate instances.", flush=True)
    keys, processed, skipped, failed = [], 0, 0, 0
    for index, group in enumerate(groups):
        print(f"COCANOT_PROGRESS {index} {len(groups)} series", flush=True)
        try:
            key, status = convert_series(group, output_dir, converter, pattern, overwrite, reuse_roots)
            keys.append(key)
            processed += status == "processed"
            skipped += status == "skipped"
        except Exception as exc:
            print(f"ERROR: Series with {len(group)} instances: {exc}", flush=True)
            failed += 1
    print(f"Converted series: {processed}\nSkipped verified series: {skipped}\nFailed series: {failed}", flush=True)
    n_processed, n_skipped, n_failed = nifti_counts
    print(f"Step 3A summary: {processed + n_processed} processed, {skipped + n_skipped} skipped, {failed + n_failed} failed "
          f"({processed + skipped + failed} DICOM series; {sum(nifti_counts)} uploaded NIfTI images).", flush=True)
    if failed or n_failed:
        return 1
    # No older unreceipted series may remain in the active workspace.
    for directory in output_dir.glob("series-*"):
        if directory.is_dir() and directory.name.removeprefix("series-") not in keys:
            raise RuntimeError("Unexpected old series in this workspace. Use a fresh derivatives selection.")
    write_json(receipt, {"version": 1, "complete": True, "groups": keys})
    return 0
