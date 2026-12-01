#!/usr/bin/env python3
"""
Convert configured DICOM inputs to NIfTI using dcm2niix.

Paths come from the shared parent-level pipeline_settings.json through
pipeline_config.py. There are no machine-specific fallback directories.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Iterable

SCRIPT_DIR = Path(__file__).resolve().parent
IMAGING_PIPELINE_DIR = SCRIPT_DIR.parent
PROJECT_ROOT = IMAGING_PIPELINE_DIR.parent

if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

try:
    from pipeline_config import (
        PipelineConfigError,
        load_imaging_config,
        validate_imaging_config,
    )
except ImportError as exc:
    raise SystemExit(
        "Could not import the shared pipeline_config.py.\n\n"
        f"Expected it here:\n{PROJECT_ROOT / 'pipeline_config.py'}"
    ) from exc

from ImagingPipeline.resource_manager import check_dicom_group

DICOM_EXTENSIONS = {".dcm", ".ima", ""}


def resolve_dcm2niix() -> str:
    """Locate dcm2niix in PATH or the bundled Windows Conda runtime."""
    found = shutil.which("dcm2niix")
    if found:
        return found

    executable = "dcm2niix.exe" if os.name == "nt" else "dcm2niix"
    # For packaged CoCANoT, sys.executable points to <runtime>/python.exe.
    runtime = Path(sys.executable).resolve().parent
    candidates = [
        runtime / "Library" / "bin" / executable,
        runtime / "Scripts" / executable,
        runtime / executable,
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    raise SystemExit(
        "dcm2niix was not found in the CoCANoT runtime or on PATH. "
        "The Windows installer should bundle dcm2niix; verify the installed "
        "runtime contains Library\\\\bin\\\\dcm2niix.exe."
    )


def is_possible_dicom_file(path: Path) -> bool:
    if not path.is_file() or path.name.startswith("."):
        return False
    return path.suffix.lower() in DICOM_EXTENSIONS


def directory_contains_dicom_files(directory: Path) -> bool:
    try:
        return any(is_possible_dicom_file(child) for child in directory.iterdir())
    except (OSError, PermissionError):
        return False


def find_dirs_with_dicom_files(input_dir: Path) -> list[Path]:
    discovered: list[Path] = []

    if directory_contains_dicom_files(input_dir):
        discovered.append(input_dir.resolve())

    try:
        descendants = sorted(path for path in input_dir.rglob("*") if path.is_dir())
    except (OSError, PermissionError) as exc:
        raise RuntimeError(
            f"Could not scan DICOM input directory:\n{input_dir}\n\n{exc}"
        ) from exc

    for directory in descendants:
        if directory_contains_dicom_files(directory):
            discovered.append(directory.resolve())

    unique: list[Path] = []
    seen: set[Path] = set()
    for directory in discovered:
        if directory not in seen:
            seen.add(directory)
            unique.append(directory)
    return unique


def normalize_input_dirs(values: Iterable[Path]) -> list[Path]:
    normalized: list[Path] = []
    seen: set[Path] = set()
    for value in values:
        resolved = value.expanduser().resolve()
        if resolved not in seen:
            seen.add(resolved)
            normalized.append(resolved)
    return normalized


def load_configured_paths(
    input_overrides: list[Path] | None,
    output_override: Path | None,
) -> tuple[list[Path], Path]:
    try:
        config = load_imaging_config()
        validate_imaging_config(config, create_outputs=True)
    except PipelineConfigError as exc:
        raise SystemExit(
            "Imaging configuration is missing or invalid.\n\n"
            f"{exc}\n\n"
            "Open the imaging dashboard and save the imaging folder settings "
            "before running this script."
        ) from exc

    imaging = config.imaging
    input_dirs = normalize_input_dirs(
        input_overrides if input_overrides else list(imaging.input_dirs)
    )
    output_dir = (
        output_override.expanduser().resolve()
        if output_override is not None
        else imaging.converted_nifti_dir
    )
    return input_dirs, output_dir


def build_output_subdir(
    output_dir: Path,
    input_root: Path,
    dicom_dir: Path,
    source_index: int,
    multiple_sources: bool,
) -> Path:
    relative = dicom_dir.relative_to(input_root)
    source_root = (
        output_dir / f"source-{source_index:03d}"
        if multiple_sources
        else output_dir
    )
    return source_root if relative == Path(".") else source_root / relative


def _valid_existing_nifti_pair(output_dir: Path, reported_stem: str) -> bool:
    """Validate an existing NIfTI and JSON pair before treating a no-overwrite retry as skipped."""
    import json
    import nibabel as nib

    for suffix in (".nii.gz", ".nii"):
        image_path = output_dir / (reported_stem + suffix)
        json_path = output_dir / (reported_stem + ".json")
        if not (image_path.is_file() and json_path.is_file()):
            continue
        if not image_path.stat().st_size or not json_path.stat().st_size:
            continue
        try:
            with json_path.open("r", encoding="utf-8") as handle:
                sidecar = json.load(handle)
            if not isinstance(sidecar, dict):
                continue
            image = nib.load(str(image_path))
            if not image.shape or any(int(size) <= 0 for size in image.shape):
                continue
            return True
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            continue
    return False


def run_dcm2niix(
    dicom_dir: Path,
    output_dir: Path,
    filename_pattern: str,
    overwrite: bool,
    converter: str,
) -> str:
    output_dir.mkdir(parents=True, exist_ok=True)
    command = [
        converter,
        "-z", "i",  # Built-in compression avoids unrestricted pigz threads.
        "-b", "y",
        "-ba", "y",
        "-w", "1" if overwrite else "0",
        "-f", filename_pattern,
        "-o", str(output_dir),
        str(dicom_dir),
    ]

    print("\n--------------------")
    print("Converting:", dicom_dir)
    print("Saving to:", output_dir)
    print("Command:", " ".join(command))

    result = subprocess.run(
        command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, errors="replace",
    )
    log = result.stdout or ""
    if log:
        print(log, end="" if log.endswith("\n") else "\n")
    if result.returncode == 0:
        print("Done.")
        return "processed"

    # dcm2niix exits non-zero for '-w 0' when a valid conversion is already
    # present. Only accept a clean, all-skipped result: never hide unrelated
    # conversion errors or partially completed multi-series input folders.
    import re
    skipped_names = re.findall(r"^Warning: Skipping existing file named (.+)$", log, re.MULTILINE)
    found = re.search(r"^Found (\d+) DICOM file\(s\)", log, re.MULTILINE)
    if not overwrite and found and int(found.group(1)) == 1 and len(skipped_names) == 1:
        reported = Path(skipped_names[0].strip().strip('"'))
        try:
            same_folder = reported.parent.resolve() == output_dir.resolve()
        except OSError:
            same_folder = False
        if same_folder and _valid_existing_nifti_pair(output_dir, reported.name):
            print("Skipping verified existing DICOM conversion:", reported.name)
            return "skipped"

    print(f"ERROR: dcm2niix failed for:\n{dicom_dir}\nExit code: {result.returncode}")
    return "failed"



def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Convert configured DICOM, .IMA, and extensionless DICOM folders "
            "to NIfTI using dcm2niix."
        )
    )
    parser.add_argument(
        "--input-dir",
        type=Path,
        action="append",
        dest="input_dirs",
        help=(
            "Override a configured imaging input directory. Repeat this option "
            "to process multiple input directories."
        ),
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        help=(
            "Override the configured converted NIfTI output directory. "
            "Default: <imaging.derivatives_dir>/converted_nifti"
        ),
    )
    parser.add_argument(
        "--skip-dicom-dir", action="append", type=Path, default=[],
        help="Previously prepared DICOM leaf directory to skip (repeatable).",
    )
    parser.add_argument("--reuse-root", action="append", type=Path, default=[],
                        help="Previous series-aware converted workspace; exact receipts required.")
    parser.add_argument("--nifti-counts", nargs=3, type=int, default=[0, 0, 0],
                        metavar=("PROCESSED", "SKIPPED", "FAILED"))
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="Allow dcm2niix to overwrite existing converted files.",
    )
    parser.add_argument(
        "--filename-pattern",
        default="%p_%s",
        help="dcm2niix filename pattern. Default: '%%p_%%s'.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    converter = resolve_dcm2niix()

    input_dirs, output_dir = load_configured_paths(
        input_overrides=args.input_dirs,
        output_override=args.output_dir,
    )

    print("Configured DICOM input folders:")
    for path in input_dirs:
        print(" -", path)
    print("Converted NIfTI output folder:", output_dir)
    print("Filename pattern:", args.filename_pattern)

    from ImagingPipeline.scripts.dicom_series import convert_selection
    # Never use leaf-directory skip heuristics for UID-grouped acquisitions.
    if args.skip_dicom_dir:
        print("Ignoring legacy folder skip hints; verified series receipts determine resume.")
    try:
        status = convert_selection(input_dirs, output_dir, converter, args.filename_pattern, args.overwrite,
                                   args.reuse_root, args.nifti_counts)
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"ERROR: {exc}", flush=True)
        status = 1
    print("DICOM to NIfTI conversion complete. Output folder:", output_dir)
    if status:
        raise SystemExit(status)


if __name__ == "__main__":
    main()
