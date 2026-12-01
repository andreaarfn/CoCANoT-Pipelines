"""Reuse only matching uploaded NIfTI bundles in selection-isolated workspaces."""
from pathlib import Path
import hashlib
import shutil
import tempfile

from ImagingPipeline.resource_manager import require_disk
from ImagingPipeline.scripts.dwi_correction import companion

SIDECARS = (".json", ".bval", ".bvec")


def is_nifti(path):
    return path.is_file() and path.name.endswith((".nii", ".nii.gz"))


def selected_pairs(sources, converted):
    """Same destination layout as the existing uploader; deduplicate exact paths."""
    seen = set()
    for index, value in enumerate(sources, 1):
        root = Path(value).expanduser().resolve()
        if root.is_file() and is_nifti(root):
            candidates = [(root, converted / f"nifti-file-{index:03d}" / root.name)]
        elif root.is_dir():
            candidates = [(p, converted / f"nifti-source-{index:03d}" / p.relative_to(root))
                          for p in sorted(root.rglob("*")) if is_nifti(p)]
        else:
            raise ValueError("Selected NIfTI source is missing or invalid.")
        if not candidates:
            raise ValueError("Selected NIfTI source contains no NIfTI images.")
        for source, destination in candidates:
            if source.resolve() not in seen:
                seen.add(source.resolve())
                yield source, destination


def bundle(path):
    return {ext: companion(path, ext) for ext in SIDECARS if companion(path, ext).is_file()} | {"image": path}


def digest(path, cache):
    info = path.stat()
    key = (path.resolve(), info.st_size, info.st_mtime_ns)
    if key not in cache:
        with path.open("rb") as handle:
            cache[key] = hashlib.file_digest(handle, "sha256").digest()
    return cache[key]


def matching_bundle(source, candidate, cache=None, *, exact=True):
    cache = {} if cache is None else cache
    if not is_nifti(source) or not is_nifti(candidate):
        return False
    a, b = bundle(source), bundle(candidate)
    if a.keys() != b.keys():
        return False
    try:
        return all(a[k].stat().st_size == b[k].stat().st_size and
                   (not exact or digest(a[k], cache) == digest(b[k], cache)) for k in a)
    except OSError:
        return False


def all_staged_candidates(roots):
    # Only previously staged *uploaded NIfTI* directories, never DICOM
    # conversion artifacts or failed converter staging directories.
    for root in roots:
        if not root.is_dir():
            continue
        for folder in sorted(root.iterdir()):
            if folder.is_dir() and not folder.is_symlink() and folder.name.startswith(("nifti-file-", "nifti-source-")):
                yield from (path for path in sorted(folder.rglob("*")) if is_nifti(path))


def selection_matches(sources, converted, *, exact=False):
    cache = {}
    try:
        return all(matching_bundle(source, dest, cache, exact=exact)
                   for source, dest in selected_pairs(sources, converted))
    except (OSError, ValueError):
        return False


def prepare_uploaded(sources, converted, reuse_roots, overwrite, log):
    """Stage into this selection, reusing only byte-identical complete bundles.

    Reuse means an independent copy of a verified previous prepared bundle,
    not linking writable derivatives or importing prior acceptance decisions.
    """
    cache, by_size = {}, {}
    if not overwrite:
        for candidate in all_staged_candidates(reuse_roots):
            try:
                by_size.setdefault(candidate.stat().st_size, []).append(candidate)
            except OSError:
                continue
    counts = {"processed": 0, "skipped": 0, "failed": 0}
    for source, dest in selected_pairs(sources, converted):
        try:
            if not overwrite and matching_bundle(source, dest, cache):
                counts["skipped"] += 1
                log(f"Skipped — already prepared NIfTI: {source.name}")
                continue
            if dest.exists() and not overwrite:
                raise ValueError("Existing prepared bundle differs. Enable overwrite or use a fresh workspace.")
            old = None
            if not overwrite:
                old = next((candidate for candidate in by_size.get(source.stat().st_size, [])
                            if candidate.resolve() != dest.resolve() and matching_bundle(source, candidate, cache)), None)
            items = bundle(old or source)
            dest.parent.mkdir(parents=True, exist_ok=True)
            require_disk(dest.parent, sum(path.stat().st_size for path in items.values()))
            # Stage all files before replacing the destination; publish image
            # last. Do not retain stale gradients from an earlier upload.
            with tempfile.TemporaryDirectory(prefix=".nifti-stage-", dir=dest.parent) as temp:
                tmp = Path(temp)
                for ext, path in items.items():
                    target = dest if ext == "image" else companion(dest, ext)
                    shutil.copy2(path, tmp / target.name)
                staged = tmp / dest.name
                if not matching_bundle(source, staged):
                    raise ValueError("NIfTI or sidecars changed during staging.")
                for ext in SIDECARS:
                    target = companion(dest, ext)
                    if ext in items:
                        (tmp / target.name).replace(target)
                    elif target.exists():
                        target.unlink()
                staged.replace(dest)
            if old is not None:
                counts["skipped"] += 1
                log(f"Skipped — reused verified prepared NIfTI: {source.name}")
            else:
                counts["processed"] += 1
                log(f"Prepared NIfTI: {source.name}")
        except (OSError, ValueError, RuntimeError) as exc:
            counts["failed"] += 1
            log(f"Failed NIfTI: {source.name} — {exc}")
    return counts
