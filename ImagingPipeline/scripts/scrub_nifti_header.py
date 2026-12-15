#!/usr/bin/env python3
"""Scrub NIfTI headers and retain approved source metadata."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import tempfile
import json
import math
import re
import sys
from pathlib import Path
from typing import Any, Dict, Optional

try:
    import nibabel as nib
    import numpy as np
except ImportError as exc:
    raise SystemExit(
        "nibabel and numpy are required. Install them with:\n\n"
        "    python -m pip install nibabel numpy\n"
    ) from exc


PROJECT_DIR = Path(__file__).resolve().parents[1]
if str(PROJECT_DIR.parent) not in sys.path:
    sys.path.insert(0, str(PROJECT_DIR.parent))
from ImagingPipeline.resource_manager import check_nifti_job

DEFAULT_INPUT_DIR = PROJECT_DIR / "derivatives" / "converted_nifti"
DEFAULT_OUTPUT_DIR = PROJECT_DIR / "derivatives" / "scrubbed_header"


SOURCE_KEYS_TO_KEEP = {
    "Manufacturer",
    "ManufacturersModelName",
    "MagneticFieldStrength",
    "RepetitionTime",
    "EchoTime",
    "FlipAngle",
    "SliceThickness",
    "SpacingBetweenSlices",
    "PhaseEncodingDirection",
    "EffectiveEchoSpacing",
    "TotalReadoutTime",
    "ImageType",
    "SeriesNumber",
    "AcquisitionNumber",
    "InstanceNumber",
    "ScanningSequence",
    "SequenceVariant",
    "ScanOptions",
    "MRAcquisitionType",
    "PulseSequenceName",
    "PulseSequenceDetails",
    "EchoTrainLength",
    "PercentSampling",
    "PercentPhaseFieldOfView",
    "AcquisitionMatrixPE",
    "ReconMatrixPE",
    "PixelBandwidth",
    "InPlanePhaseEncodingDirectionDICOM",
    "ImageOrientationPatientDICOM",
    "DwellTime",
    "PartialFourier",
    "ParallelReductionFactorInPlane",
    "SAR",
    "TxRefAmp",
    "ShimSetting",
    "ConversionSoftware",
    "ConversionSoftwareVersion",
}


SOURCE_FREE_TEXT_KEYS = {
    "ProtocolName",
    "SeriesDescription",
}


def is_nifti(path: Path) -> bool:
    return path.is_file() and path.name.endswith(
        (".nii", ".nii.gz")
    )


def strip_nifti_suffix(path: Path) -> str:
    name = path.name

    if name.endswith(".nii.gz"):
        return name[:-7]

    if name.endswith(".nii"):
        return name[:-4]

    return path.stem


def scrubbed_nifti_name(path: Path) -> str:
    base = strip_nifti_suffix(path)
    suffix = ".nii.gz" if path.name.endswith(".nii.gz") else ".nii"
    return f"{base}_scrubbed{suffix}"


def matching_json_path(
    nifti_path: Path,
) -> Optional[Path]:
    base = strip_nifti_suffix(nifti_path)
    candidate = nifti_path.with_name(
        f"{base}.json"
    )
    return candidate if candidate.exists() else None


def output_json_path(
    output_nifti: Path,
) -> Path:
    base = strip_nifti_suffix(output_nifti)
    return output_nifti.with_name(
        f"{base}.json"
    )


def looks_phi_like(value: Any) -> bool:
    text = str(value or "")

    patterns = (
        r"\b\d{8}\b",
        r"\b\d{4}[-/]\d{2}[-/]\d{2}\b",
        r"\b\d{2}[-/]\d{2}[-/]\d{4}\b",
        r"\bMRN\b",
        r"\bDOB\b",
        r"\bPATIENT\b",
    )

    return any(
        re.search(
            pattern,
            text,
            flags=re.IGNORECASE,
        )
        for pattern in patterns
    )


def clean_json_value(value: Any) -> Any:
    if type(value) is float and not math.isfinite(value):
        return None

    return value


def extract_imaging_file_metadata(
    nifti_path: Path,
) -> Dict[str, Any]:
    img = nib.load(str(nifti_path))
    header = img.header

    shape = [
        int(value)
        for value in img.shape
    ]
    zooms = header.get_zooms()
    spatial_dimension_count = min(
        3,
        len(shape),
        len(zooms),
    )

    metadata: Dict[str, Any] = {
        "dimensions": shape,
        "number_of_dimensions": len(shape),
        "number_of_volumes": (
            int(shape[3])
            if len(shape) >= 4
            else 1
        ),
        "voxel_size": [
            float(zooms[index])
            for index in range(
                spatial_dimension_count
            )
        ],
        "data_type": str(
            img.get_data_dtype()
        ),
    }

    spatial_unit, time_unit = (
        header.get_xyzt_units()
    )

    if (
        spatial_unit
        and spatial_unit != "unknown"
    ):
        metadata[
            "spatial_units"
        ] = spatial_unit

    if len(shape) >= 4 and len(zooms) >= 4:
        time_step = float(zooms[3])

        if (
            math.isfinite(time_step)
            and time_step > 0
        ):
            metadata[
                "time_step"
            ] = time_step

    if (
        len(shape) >= 4
        and time_unit
        and time_unit != "unknown"
    ):
        metadata[
            "time_units"
        ] = time_unit

    return metadata


def approved_source_metadata(
    metadata: Dict[str, Any],
) -> Dict[str, Any]:
    cleaned: Dict[str, Any] = {}

    for key in sorted(SOURCE_KEYS_TO_KEEP):
        if key not in metadata:
            continue

        value = clean_json_value(
            metadata[key]
        )

        if value is None:
            continue

        cleaned[key] = value

    for key in sorted(SOURCE_FREE_TEXT_KEYS):
        if key not in metadata:
            continue

        value = metadata[key]

        if looks_phi_like(value):
            continue

        value = clean_json_value(value)

        if value is None:
            continue

        cleaned[key] = value

    return cleaned


def scrub_json_metadata(
    metadata: Dict[str, Any],
    nifti_path: Path,
) -> Dict[str, Any]:
    cleaned = approved_source_metadata(
        metadata
    )

    cleaned[
        "imaging_file"
    ] = extract_imaging_file_metadata(
        nifti_path
    )
    cleaned["Defaced"] = False
    cleaned["PHIScrubbed"] = True
    cleaned[
        "PHIScrubbedBy"
    ] = "scrub_nifti_header.py"

    return cleaned


STREAM_CHUNK_BYTES = 8 * 1024 * 1024
TEXT_HEADER_FIELDS = ("descrip", "aux_file", "intent_name", "data_type", "db_name", "unused_str")


def _single_file_image(path):
    img = nib.load(str(path))
    if not isinstance(img, (nib.Nifti1Image, nib.Nifti2Image)):
        raise ValueError("Header scrubbing supports single-file NIfTI-1 and NIfTI-2 only.")
    if bytes(img.header["magic"]).rstrip(b"\0") not in (b"n+1", b"n+2"):
        raise ValueError("Not a single-file NIfTI image.")
    if not hasattr(img.dataobj, "offset"):
        raise ValueError("Cannot locate the original NIfTI voxel payload.")
    return img


def _payload_size(img):
    size = math.prod(int(n) for n in img.shape) * img.get_data_dtype().itemsize
    if size <= 0 or int(img.dataobj.offset) < len(img.header.binaryblock) + 4:
        raise ValueError("Invalid NIfTI payload dimensions or offset.")
    return size


def _stream_payload(path, img, destination=None):
    """Read the original stored voxel bytes exactly once, in bounded chunks."""
    opener = gzip.open if path.name.endswith(".nii.gz") else open
    digest = hashlib.sha256()
    remaining = _payload_size(img)
    with opener(path, "rb") as source:
        source.seek(int(img.dataobj.offset))
        while remaining:
            block = source.read(min(remaining, STREAM_CHUNK_BYTES))
            if not block:
                raise ValueError("Truncated NIfTI voxel payload.")
            remaining -= len(block)
            digest.update(block)
            if destination is not None:
                destination.write(block)
        # Finish the gzip member to catch a damaged CRC/trailer. Do not copy
        # arbitrary data after the voxel payload into the scrubbed image.
        while source.read(STREAM_CHUNK_BYTES):
            pass
    return digest.hexdigest()


def scrub_nifti_header(input_path: Path, output_path: Path) -> str:
    """Rewrite only the header; retain the exact stored voxels and scaling.

    Nibabel moves scl_slope/inter into the ArrayProxy when loading. Restore
    those values explicitly, without materializing or rescaling voxels.
    All extensions are discarded because they can contain identifying data.
    """
    img = _single_file_image(input_path)
    header = img.header.copy()
    for field in TEXT_HEADER_FIELDS:
        if field in header:
            header[field] = b""
    header.extensions.clear()
    header.set_slope_inter(img.dataobj.slope, img.dataobj.inter)
    header.set_data_offset(len(header.binaryblock) + 4)
    _payload_size(img)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("wb") as raw:
        if output_path.name.endswith(".nii.gz"):
            # Do not embed the original file name in the gzip container.
            with gzip.GzipFile(filename="", mode="wb", fileobj=raw, compresslevel=1, mtime=0) as out:
                out.write(header.binaryblock)
                out.write(b"\0" * 4)
                return _stream_payload(input_path, img, out)
        raw.write(header.binaryblock)
        raw.write(b"\0" * 4)
        return _stream_payload(input_path, img, raw)



def copy_and_scrub_json(
    input_json: Path,
    input_nifti: Path,
    output_json: Path,
) -> None:
    with input_json.open(
        "r",
        encoding="utf-8",
    ) as file:
        metadata = json.load(file)

    if type(metadata) is not dict:
        raise ValueError(
            f"JSON sidecar must contain a JSON object: {input_json}"
        )

    cleaned = scrub_json_metadata(
        metadata=metadata,
        nifti_path=input_nifti,
    )

    output_json.parent.mkdir(
        parents=True,
        exist_ok=True,
    )

    with output_json.open(
        "w",
        encoding="utf-8",
    ) as file:
        json.dump(
            cleaned,
            file,
            indent=2,
            allow_nan=False,
        )
        file.write("\n")


def create_json_without_input_sidecar(
    input_nifti: Path,
    output_json: Path,
) -> None:
    cleaned: Dict[str, Any] = {
        "imaging_file": (
            extract_imaging_file_metadata(
                input_nifti
            )
        ),
        "Defaced": False,
        "PHIScrubbed": True,
        "PHIScrubbedBy": (
            "scrub_nifti_header.py"
        ),
    }

    output_json.parent.mkdir(
        parents=True,
        exist_ok=True,
    )

    with output_json.open(
        "w",
        encoding="utf-8",
    ) as file:
        json.dump(
            cleaned,
            file,
            indent=2,
            allow_nan=False,
        )
        file.write("\n")


def verify_nifti(input_path: Path, output_path: Path, expected_digest=None) -> None:
    """Check geometry, scaling, header sanitization and exact voxel contents."""
    try:
        original = _single_file_image(input_path)
        output = _single_file_image(output_path)
        if original.shape != output.shape or original.get_data_dtype() != output.get_data_dtype():
            raise RuntimeError("Image dimensions or stored data type changed.")
        if not np.allclose(original.affine, output.affine, rtol=1e-5, atol=1e-6):
            raise RuntimeError("Image affine changed during scrubbing.")
        for name in ("qform", "sform"):
            left, lc = getattr(original, "get_" + name)(coded=True)
            right, rc = getattr(output, "get_" + name)(coded=True)
            if lc != rc or (lc and not np.allclose(left, right, rtol=1e-5, atol=1e-6)):
                raise RuntimeError(f"Image {name} changed during scrubbing.")
        if (original.dataobj.slope, original.dataobj.inter) != (output.dataobj.slope, output.dataobj.inter):
            raise RuntimeError("Voxel intensity scaling changed during scrubbing.")
        if original.header.get_zooms() != output.header.get_zooms() or original.header.get_xyzt_units() != output.header.get_xyzt_units():
            raise RuntimeError("Image spacing or units changed during scrubbing.")
        if output.header.extensions or any(bytes(output.header[field]).strip(b"\0 ") for field in TEXT_HEADER_FIELDS if field in output.header):
            raise RuntimeError("Scrubbed header retains text or extensions.")
        expected = expected_digest if expected_digest is not None else _stream_payload(input_path, original)
        if _stream_payload(output_path, output) != expected:
            raise RuntimeError("Voxel data changed during header scrubbing.")
    except Exception as exc:
        raise RuntimeError(f"Scrubbed NIfTI failed validation: {output_path.name}: {exc}") from exc



def process_one_file(
    input_path: Path,
    input_dir: Path,
    output_dir: Path,
    overwrite: bool,
) -> str:
    relative_path = input_path.relative_to(
        input_dir
    )

    output_nifti = (
        output_dir
        / relative_path.parent
        / scrubbed_nifti_name(
            input_path
        )
    )
    output_json = output_json_path(
        output_nifti
    )

    if output_nifti.exists() and not overwrite:
        # A NIfTI file alone is not enough: a failed prior run can leave
        # a truncated image or an absent/incomplete metadata sidecar.
        # Only skip when the existing pair passes validation.
        valid_existing = False
        try:
            if output_nifti.stat().st_size > 0 and output_json.is_file():
                verify_nifti(input_path, output_nifti)
                with output_json.open("r", encoding="utf-8") as handle:
                    sidecar = json.load(handle)
                valid_existing = (
                    isinstance(sidecar, dict)
                    and sidecar.get("PHIScrubbed") is True
                )
        except (OSError, ValueError, RuntimeError, json.JSONDecodeError):
            valid_existing = False

        if valid_existing:
            print(
                "Skipping verified existing scrubbed output: "
                f"{output_nifti.relative_to(output_dir)}"
            )
            return "skipped"

        print(
            "Repairing incomplete scrubbed output: "
            f"{output_nifti.relative_to(output_dir)}"
        )

    # Do not unlink existing files before a successful replacement;
    # a failed retry must not destroy an earlier usable result.

    check_nifti_job(input_path, output_dir, "scrub")
    output_nifti.parent.mkdir(parents=True, exist_ok=True)
    # Temporary data lives outside the active scrubbed tree, so cancellation
    # or an abrupt termination cannot expose a partially written NIfTI.
    work_root = output_dir.parent / ".scrub_work"
    work_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="scrub-", dir=work_root) as temp:
        staged_nifti = Path(temp) / output_nifti.name
        staged_json = Path(temp) / output_json.name
        expected = scrub_nifti_header(input_path, staged_nifti)
        verify_nifti(input_path, staged_nifti, expected)
        input_json = matching_json_path(input_path)
        if input_json is not None:
            copy_and_scrub_json(input_json, input_path, staged_json)
        else:
            print(f"WARNING: No JSON sidecar found for {relative_path}. Creating one from NIfTI metadata only.")
            create_json_without_input_sidecar(input_path, staged_json)
        # Prepare the complete pair before replacing existing files.
        staged_json.replace(output_json)
        staged_nifti.replace(output_nifti)

    print(
        f"Scrubbed: {relative_path}"
    )
    return "processed"


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Scrub NIfTI headers and retain approved source metadata."
        )
    )

    parser.add_argument(
        "--input-dir",
        type=Path,
        default=DEFAULT_INPUT_DIR,
        help="Folder containing NIfTI files.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=DEFAULT_OUTPUT_DIR,
        help="Folder for scrubbed NIfTI files.",
    )
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="Overwrite existing scrubbed files.",
    )

    args = parser.parse_args()

    input_dir = (
        args.input_dir
        .expanduser()
        .resolve()
    )
    output_dir = (
        args.output_dir
        .expanduser()
        .resolve()
    )

    print(
        "Input NIfTI folder:",
        input_dir,
    )
    print(
        "Output scrubbed NIfTI folder:",
        output_dir,
    )

    if not input_dir.exists():
        raise SystemExit(
            f"Input directory does not exist: {input_dir}"
        )

    nifti_files = sorted(
        path
        for path in input_dir.rglob("*")
        if is_nifti(path)
    )

    print(
        f"Found {len(nifti_files)} NIfTI file(s)."
    )

    if not nifti_files:
        raise SystemExit(
            "No .nii or .nii.gz files found."
        )

    processed_count = 0
    skipped_count = 0
    failed_count = 0

    for index, path in enumerate(nifti_files):
        print(f"COCANOT_PROGRESS {index} {len(nifti_files)} images", flush=True)
        try:
            status = process_one_file(
                input_path=path,
                input_dir=input_dir,
                output_dir=output_dir,
                overwrite=args.overwrite,
            )

            if status == "processed":
                processed_count += 1
            else:
                skipped_count += 1

        except Exception as exc:
            failed_count += 1
            print(
                f"ERROR: Could not scrub {path}"
            )
            print(exc)

    print(
        "\nNIfTI header scrubbing complete."
    )
    print(
        f"Processed: {processed_count}"
    )
    print(
        f"Skipped:   {skipped_count}"
    )
    print(
        f"Failed:    {failed_count}"
    )
    print(
        "Output folder:",
        output_dir,
    )

    if failed_count:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
