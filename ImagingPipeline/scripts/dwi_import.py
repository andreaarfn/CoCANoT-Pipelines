"""Private DWI intake checks. No import is approved for export by this module."""
from pathlib import Path
import json
import numpy as np
import nibabel as nib
from ImagingPipeline.scripts.dwi_correction import geometry, gradients, companion, B0_MAX, acquisition_row
from ImagingPipeline.scripts.dwi_detection import check_sidecar_size
from ImagingPipeline.scripts.dwi_shells import describe_shells, resolve_shell_range


def inspect_external(image_path, bval_path=None, bvec_path=None, json_path=None):
    path = Path(image_path).expanduser().resolve(strict=True)
    if not path.is_file() or not path.name.endswith((".nii", ".nii.gz")):
        raise ValueError("Select a NIfTI image.")
    image = nib.load(str(path))
    geometry(image)
    if len(image.shape) != 4 or image.shape[3] < 2:
        raise ValueError("Preprocessed DWI must be a multi-volume 4D NIfTI.")
    bval = Path(bval_path) if bval_path else companion(path, ".bval")
    bvec = Path(bvec_path) if bvec_path else companion(path, ".bvec")
    for sidecar in (bval, bvec):
        check_sidecar_size(sidecar)
    values, vectors = gradients(bval, bvec, image.shape[3])
    if not np.any(values > B0_MAX):
        raise ValueError("No diffusion-weighted volumes found.")
    metadata = Path(json_path) if json_path else companion(path, ".json")
    if json_path or metadata.is_file():
        check_sidecar_size(metadata)
        parsed = json.loads(metadata.read_text(encoding="utf-8"))
        if not isinstance(parsed, dict):
            raise ValueError("Processing metadata must be a JSON object.")
    else:
        metadata = None
    # Do not expose free-text metadata, copy files or claim de-identification.
    return {"image": str(path), "bval": str(bval.resolve()), "bvec": str(bvec.resolve()),
            "metadata": str(metadata.resolve()) if metadata else None,
            "shape": list(image.shape), "voxel_sizes": list(map(float, image.header.get_zooms()[:3])),
            "volumes": int(image.shape[3]), "b0_count": int(np.count_nonzero(values <= B0_MAX)),
            "shell_summary": describe_shells(values), "status": "header_and_gradients_validated",
            "limitations": ["Voxel payload, gradient orientation, preprocessing provenance and de-identification require review."]}


def plan_correction(rows, primary, method, reverse=None, confirm_reverse=False,
                    shell_mode="auto", shell_range=None, confirm_shells=False):
    by_key = {row["value"]: row for row in rows}
    row = by_key.get(primary)
    if not row or not row.get("primary_ready"):
        raise ValueError("Select a DWI with validated gradients, baseline and acquisition parameters.")
    if method not in {"topup_eddy", "eddy_only"}:
        raise ValueError("Select a supported correction method.")
    refs = {r["value"]: r for r in row.get("references", [])}
    if method == "topup_eddy":
        if reverse not in refs:
            raise ValueError("Select a compatible opposite-encoding reference.")
        if refs[reverse].get("requires_b0_confirmation") and confirm_reverse is not True:
            raise ValueError("Confirm the single-volume reference is a b0.")
    else:
        reverse = None
    tolerance = resolve_shell_range(row["shell_summary"], shell_mode, shell_range, confirm_shells)
    acq = [list(acquisition_row({"PhaseEncodingDirection": row["phase_encoding"],
                                "TotalReadoutTime": row["readout_time"]}))]
    if reverse:
        ref = by_key[reverse]
        acq.append(list(acquisition_row({"PhaseEncodingDirection": ref["phase_encoding"],
                                        "TotalReadoutTime": ref["readout_time"]})))
    return {"primary": primary, "method": method, "reverse": reverse, "acqparams": acq,
            "index": [1] * row["volumes"], "shell_range": tolerance,
            "status": "configuration_only", "joint_correction": False,
            "warning": "Single-primary plan only; correction execution is not enabled. A complete reverse DWI is used only as a b0 reference."}
