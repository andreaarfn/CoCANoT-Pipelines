"""Shared imaging session and per-job resource safeguards."""
from __future__ import annotations

import math
import json
import tempfile
import threading
from functools import lru_cache
import os
import shutil
import stat
import time
from pathlib import Path

SESSION_LIMIT_BYTES = 20_000_000_000
SESSION_WARNING_BYTES = 20_000_000_000
MIB = 1024 ** 2
GIB = 1024 ** 3
MONITORED_MEMORY_ENV = "COCANOT_MONITORED_MEMORY"
MEMORY_TARGET_PERCENT = 10
MEMORY_CRITICAL_PERCENT = 5
MEMORY_SAMPLE_SECONDS = 1
MEMORY_LOW_SAMPLES = 3
MEMORY_START_HEADROOM = 256 * MIB


def available_memory():
    """OS estimate of available physical memory, not unused pages or swap."""
    import psutil
    memory = psutil.virtual_memory()
    if memory.total <= 0 or not 0 <= memory.available <= memory.total:
        raise RuntimeError("Invalid system memory reading.")
    return memory


def target_memory(total):
    return max(512 * MIB, math.ceil(total * MEMORY_TARGET_PERCENT / 100))


def critical_memory(total):
    return max(256 * MIB, math.ceil(total * MEMORY_CRITICAL_PERCENT / 100))


def memory_description(memory):
    return f"{100 * memory.available / memory.total:.1f}% available ({format_gb(memory.available)} of {format_gb(memory.total)} total)"


def require_startup_memory():
    """Admit monitored jobs based on live headroom, not total job estimates."""
    for attempt in range(3):
        memory = available_memory()
        if memory.available >= target_memory(memory.total) + MEMORY_START_HEADROOM:
            return memory
        if attempt < 2:
            time.sleep(1)
    raise RuntimeError(
        f"Low available RAM: {memory_description(memory)}. "
        "Starting a monitored imaging job requires the 10% reserve "
        "(at least 512 MiB) plus 256 MiB startup headroom. "
        "Close other applications and retry without overwrite.")


class MemoryWatch:
    """Deterministic threshold/hysteresis state for the desktop supervisor."""
    def __init__(self):
        self.low_samples = 0
        self.minimum_fraction = 1.0

    def observe(self, memory):
        fraction = memory.available / memory.total
        self.minimum_fraction = min(self.minimum_fraction, fraction)
        if memory.available < critical_memory(memory.total):
            return "critical"
        if memory.available < target_memory(memory.total):
            self.low_samples += 1
            if self.low_samples >= MEMORY_LOW_SAMPLES:
                return "sustained_low"
            return "warning" if self.low_samples == 1 else "low"
        if self.low_samples:
            self.low_samples = 0
            return "recovered"
        return "ok"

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
        source_sizes = []
        for source in sources:
            local_seen = set()
            local_bytes = 0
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
                    if resolved not in local_seen:
                        info = resolved.stat()
                        if not stat.S_ISREG(info.st_mode):
                            raise ValueError(f"Not a regular imaging file: {resolved}")
                        local_seen.add(resolved)
                        local_bytes += info.st_size
                        if resolved not in seen:
                            seen.add(resolved)
                            usage[kind + "_bytes"] += info.st_size
            source_sizes.append(local_bytes)
        usage[kind + "_source_bytes"] = source_sizes
        usage[kind + "_count"] = len(images)
    usage["total_bytes"] = usage["dicom_bytes"] + usage["nifti_bytes"]
    usage["over_limit"] = False
    return usage


def validate_selection(dicom_sources, nifti_sources):
    """Validate readable inputs without an arbitrary aggregate size cap."""
    return selection_usage(dicom_sources, nifti_sources)


def estimate_selection_storage(dicom_sources, nifti_sources):
    """Uncompressed-equivalent planning budget, not a compression prediction.

    Use the converter's series inventory for DICOM and lazy NIfTI headers.
    Assume all selected acquisitions are exported and no existing output is
    reusable. Temporary allowance is based on the largest acquisition.
    """
    import nibabel as nib
    from ImagingPipeline.scripts.dicom_series import collect_series

    sizes = []
    if dicom_sources:
        groups, _ = collect_series(dicom_sources)
        for group in groups:
            # Allow widening from stored pixel values during conversion.
            sizes.append(sum(max(i.decoded * 4, i.size) for i in group))
    seen = set()
    for source in nifti_sources:
        for path in _files(source):
            if not path.name.lower().endswith((".nii", ".nii.gz")):
                continue
            path = path.resolve(strict=True)
            if path in seen:
                continue
            seen.add(path)
            image = nib.load(str(path))
            if len(image.shape) not in (3, 4) or any(int(n) <= 0 for n in image.shape):
                raise ValueError("Unsupported NIfTI dimensions.")
            # Include possible wider datatype and an allowance for headers.
            sizes.append(max(path.stat().st_size,
                             math.prod(int(n) for n in image.shape)
                             * max(8, image.get_data_dtype().itemsize)))
    if not sizes:
        return None
    # Per-acquisition allowance for NIfTI headers, JSON and gradients.
    total = sum(sizes) + len(sizes) * MIB
    derivatives = 3 * total
    final = total
    working = 2 * max(sizes) + MIB
    reserve = max(GIB, math.ceil((derivatives + final + working) * 0.10))
    return {"final_bytes": final, "derivatives_bytes": derivatives,
            "working_bytes": working, "reserve_bytes": reserve,
            "total_bytes": derivatives + final + working + reserve,
            "acquisition_groups": len(sizes)}


def system_resources(derivatives_dir="", bids_output_dir=""):
    """Lightweight host snapshot; no selected-file enumeration."""
    import psutil
    memory = available_memory()
    cpu_times = psutil.cpu_times()
    mode = processing_mode()
    cores, logical = cpu_capacity()
    result = {
        "ram_available": memory.available, "ram_total": memory.total,
        "ram_startup_required": target_memory(memory.total) + MEMORY_START_HEADROOM,
        "cpu_times": {name: float(value) for name, value in cpu_times._asdict().items()
                      if name not in {"guest", "guest_nice"}},
        "cpu_cores": logical, "physical_cores": cores,
        "processing_mode": mode, "threads": thread_budget(cores, mode),
        "mode_budgets": {name: thread_budget(cores, name) for name in PROCESSING_MODES},
    }
    for key, value in (("system_disk", str(Path.home())), ("derivatives_disk", derivatives_dir), ("bids_disk", bids_output_dir)):
        if not value:
            continue
        try:
            location = Path(value).expanduser()
            while not location.exists() and location != location.parent:
                location = location.parent
            disk = shutil.disk_usage(location)
            result[key] = {"free": disk.free, "total": disk.total}
        except (OSError, ValueError):
            result[key] = None
    return result


PROCESSING_MODES = {"eco": 25, "balanced": 50, "performance": 80}
MODE_ENV = "COCANOT_PROCESSING_MODE"
BUDGET_ENV = "COCANOT_THREAD_BUDGET"


_mode_lock = threading.RLock()
_cached_mode = None


def _mode_path():
    from pipeline_config import get_settings_path
    return get_settings_path().with_name("processing_mode.json")


def processing_mode():
    global _cached_mode
    with _mode_lock:
        if _cached_mode is not None:
            return _cached_mode
        inherited = os.environ.get(MODE_ENV)
        if inherited in PROCESSING_MODES:
            return inherited
        if _cached_mode is None:
            try:
                path = _mode_path()
                if path.exists():
                    mode = json.loads(path.read_text(encoding="utf-8")).get("mode")
                else:
                    from pipeline_config import load_settings_dict
                    mode = load_settings_dict().get("processing", {}).get("mode", "balanced")
                _cached_mode = mode if isinstance(mode, str) and mode in PROCESSING_MODES else "balanced"
            except (OSError, ValueError, TypeError, AttributeError, RuntimeError):
                _cached_mode = "balanced"
        return _cached_mode


def save_processing_mode(mode):
    """Persist only this preference, independently of large pipeline sessions."""
    if mode not in PROCESSING_MODES:
        raise ValueError("Unknown processing mode.")
    global _cached_mode
    with _mode_lock:
        path = _mode_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as handle:
                temporary = Path(handle.name)
                json.dump({"mode": mode}, handle)
            os.replace(temporary, path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
        _cached_mode = mode
    cores, logical = cpu_capacity()
    return {"mode": mode, "threads": thread_budget(cores, mode),
            "physical_cores": cores, "cpu_cores": logical,
            "mode_budgets": {name: thread_budget(cores, name) for name in PROCESSING_MODES}}


@lru_cache(maxsize=1)
def cpu_capacity():
    import psutil
    logical = psutil.cpu_count() or os.cpu_count() or 1
    physical = psutil.cpu_count(logical=False)
    try:
        eligible = len(psutil.Process().cpu_affinity())
    except (AttributeError, OSError, NotImplementedError, psutil.Error):
        eligible = logical
    # Restricted affinity does not reveal physical topology. Scale the
    # physical estimate conservatively rather than counting SMT twice.
    estimated = physical or max(1, logical // 2)
    return max(1, min(eligible, estimated * eligible // logical)), logical


def thread_budget(cpu_count=None, mode=None):
    if cpu_count is None and mode is None:
        inherited = os.environ.get(BUDGET_ENV)
        if inherited and inherited.isdigit() and int(inherited) > 0:
            return int(inherited)
    cores = max(1, int(cpu_count)) if cpu_count is not None else cpu_capacity()[0]
    mode = mode or processing_mode()
    if mode not in PROCESSING_MODES:
        raise ValueError("Unknown processing mode.")
    return max(1, min(max(1, cores - 1), cores * PROCESSING_MODES[mode] // 100))


def processing_environment(max_threads=None):
    env = os.environ.copy()
    mode = processing_mode()
    budget = thread_budget(mode=mode)
    if max_threads is not None:
        budget = min(budget, max(1, int(max_threads)))
    env[MODE_ENV] = mode
    env[BUDGET_ENV] = str(budget)
    for variable in THREAD_VARIABLES:
        env[variable] = str(budget)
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
    if os.environ.get(MONITORED_MEMORY_ENV) == "1":
        memory = require_startup_memory()
        print(f"RAM preflight: {memory_description(memory)}; estimated workload "
              f"{format_gb(estimated_bytes)} (advisory; live monitoring active).", flush=True)
        return
    # Standalone scripts and unmonitored WSL jobs retain conservative admission.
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
