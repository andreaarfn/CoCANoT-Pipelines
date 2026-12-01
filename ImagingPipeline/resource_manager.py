"""Shared imaging session and per-job resource safeguards."""
from __future__ import annotations

import math
import os
import shutil
import stat
import time
from pathlib import Path

SESSION_LIMIT_BYTES = 20_000_000_000
SESSION_WARNING_BYTES = 10_000_000_000
MIB = 1024 ** 2
GIB = 1024 ** 3
THREAD_VARIABLES = (
    "OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS",
    "BLIS_NUM_THREADS", "NUMEXPR_NUM_THREADS", "ITK_GLOBAL_DEFAULT_NUMBER_OF_THREADS",
    "VECLIB_MAXIMUM_THREADS",
)


def format_gb(size):
    return f"{size / 1_000_000_000:.2f} GB"


def _walk_error(error):
    raise error


def _files(source):
    """Enumerate regular files without descending directory symlinks."""
    source = Path(source).expanduser().resolve(strict=True)
    if source.is_file():
        yield source
    elif source.is_dir():
        for root, dirs, names in os.walk(source, followlinks=False, onerror=_walk_error):
            dirs[:] = sorted(d for d in dirs if not Path(root, d).is_symlink())
            for name in sorted(names):
                candidate = Path(root, name)
                if stat.S_ISREG(candidate.stat().st_mode):
                    yield candidate
    else:
        raise ValueError(f"Not a regular file or directory: {source}")


def selection_usage(dicom_sources, nifti_sources):
    """Count unique resolved files; include associated NIfTI sidecars.
    
    Count all regular files in DICOM folders conservatively: converters can
    inspect arbitrary extensions. Unreadable sources must not count as zero.
    """
    seen = set()
    usage = dict(dicom_bytes=0, nifti_bytes=0, dicom_count=0, nifti_count=0,
                 limit_bytes=SESSION_LIMIT_BYTES, warning_bytes=SESSION_WARNING_BYTES)
    for kind, sources in (("dicom", dicom_sources), ("nifti", nifti_sources)):
        images = set()
        for source in sources:
            for path in _files(source):
                if kind == "nifti" and not path.name.lower().endswith((".nii", ".nii.gz")):
                    continue
                images.add(path.resolve(strict=True))
                associated = [path]
                if kind == "nifti":
                    base = path.name[:-7] if path.name.endswith(".nii.gz") else (
                        path.name[:-4] if path.name.endswith(".nii") else path.stem)
                    associated.extend(path.with_name(base + ext) for ext in
                                      (".json", ".bval", ".bvec"))
                for item in associated:
                    try:
                        resolved = item.resolve(strict=True)
                    except FileNotFoundError:
                        if item == path:
                            raise
                        continue
                    if resolved not in seen:
                        info = resolved.stat()
                        if not stat.S_ISREG(info.st_mode):
                            raise ValueError(f"Not a regular imaging file: {resolved}")
                        seen.add(resolved)
                        usage[kind + "_bytes"] += info.st_size
        usage[kind + "_count"] = len(images)
    usage["total_bytes"] = usage["dicom_bytes"] + usage["nifti_bytes"]
    usage["over_limit"] = usage["total_bytes"] > SESSION_LIMIT_BYTES
    return usage


def validate_selection(dicom_sources, nifti_sources):
    usage = selection_usage(dicom_sources, nifti_sources)
    if usage["over_limit"]:
        raise ValueError(
            f"Imaging session limit exceeded: {format_gb(usage['total_bytes'])} selected; "
            f"maximum {format_gb(SESSION_LIMIT_BYTES)} combined DICOM and NIfTI. "
            "Select fewer complete studies. Previous selection was not changed.")
    return usage


def thread_budget(cpu_count=None):
    if cpu_count is None:
        try:
            cpu_count = len(os.sched_getaffinity(0))
        except (AttributeError, OSError):
            cpu_count = os.cpu_count() or 1
    return min(4, max(1, int(cpu_count) // 2))


def processing_environment():
    env = os.environ.copy()
    for variable in THREAD_VARIABLES:
        env[variable] = str(thread_budget())
    env["OMP_DYNAMIC"] = "FALSE"
    env["MKL_DYNAMIC"] = "FALSE"
    return env


def require_disk(path, estimated_bytes):
    location = Path(path).expanduser()
    while not location.exists() and location != location.parent:
        location = location.parent
    free = shutil.disk_usage(location).free
    required = int(estimated_bytes) + GIB
    if free < required:
        raise RuntimeError(
            f"Insufficient free disk space: {format_gb(free)} available, "
            f"approximately {format_gb(required)} needed including reserve. "
            "Free disk space or choose another derivatives folder.")


def memory_reserve(total):
    """Leave bounded OS headroom without withholding a quarter of all RAM.

    Host memory admission uses psutil's available-memory estimate, which
    includes reclaimable memory where supported. Keep a 512 MiB floor
    and a 1 GiB ceiling, with a 10% reserve between those bounds.
    """
    return max(512 * MIB, min(GIB, int(total) // 10))


def require_memory(estimated_bytes):
    try:
        import psutil
    except ImportError as exc:
        raise RuntimeError("Imaging resource checks require psutil in the CoCANoT runtime.") from exc
    # A short bounded retry handles transient resource pressure between serial
    # jobs. Never admit a job solely because the retry budget expired.
    for attempt in range(3):
        memory = psutil.virtual_memory()
        reserve = memory_reserve(memory.total)
        usable = max(0, memory.available - reserve)
        if estimated_bytes <= usable:
            return
        if estimated_bytes > memory.total - reserve or attempt == 2:
            break
        time.sleep(1)
    raise RuntimeError(
        f"Insufficient available RAM for this imaging job: estimated "
        f"{format_gb(estimated_bytes)} required, {format_gb(usable)} usable "
        f"after system reserve ({format_gb(memory.available)} available, "
        f"{format_gb(reserve)} reserved, {format_gb(memory.total)} total). "
        "Close other applications or use a computer with more memory; "
        "retry without overwriting verified outputs.")



def decoded_nifti_bytes(path):
    import nibabel as nib
    image = nib.load(str(path))
    return math.prod(int(n) for n in image.shape) * max(8, image.get_data_dtype().itemsize)


def estimated_nifti_memory(path, stage):
    if stage == "scrub":
        # Header-only rewrite streams stored bytes in 8 MiB chunks; allow
        # headroom for Python, headers, gzip and verification buffers.
        return 320 * MIB
    return (4 if stage == "deface" else 3) * decoded_nifti_bytes(path) + 256 * MIB


def check_nifti_job(path, output_dir, stage):
    """Estimate from decoded dimensions. These are not hard memory limits."""
    decoded = decoded_nifti_bytes(path)
    require_memory(320 * MIB if stage == "scrub" else (4 if stage == "deface" else 3) * decoded + 256 * MIB)
    require_disk(output_dir, 2 * decoded)
    if stage == "deface":
        import tempfile
        require_disk(tempfile.gettempdir(), decoded)


def check_dicom_group(path, output_dir):
    # Compressed DICOM can expand substantially; this estimate is provisional.
    size = sum(p.stat().st_size for p in Path(path).iterdir() if p.is_file())
    require_memory(4 * size + 256 * MIB)
    require_disk(output_dir, 4 * size)
