"""Private DWI intake checks. No import is approved for export by this module."""
from pathlib import Path
import json
import numpy as np
import nibabel as nib
from ImagingPipeline.scripts.dwi_correction import geometry, gradients, companion, B0_MAX, acquisition_row, baseline_index, manual_settings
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
                    shell_mode="auto", shell_range=None, confirm_shells=False,
                    confirm_joint=False, manual_options=None):
    """Build a configuration preview without copying or modifying image data."""
    by_key = {row["value"]: row for row in rows}
    row = by_key.get(primary)
    if not row or not row.get("primary_ready"):
        raise ValueError("Select a DWI with validated gradients, baseline and acquisition parameters.")
    if method not in {"topup_eddy", "topup_eddy_joint", "eddy_only"}:
        raise ValueError("Select a supported correction method.")
    options = manual_options or {}
    manual_settings(options, row.get("shape", []), method)
    baseline_index(row.get("b0_indices", []), options.get("primary_b0"))
    joint = method == "topup_eddy_joint"
    refs = {r["value"]: r for r in row.get("references", [])}
    if method != "eddy_only":
        if reverse not in refs or reverse == primary:
            raise ValueError("Select a compatible opposite-encoding reference.")
        if refs[reverse].get("requires_b0_confirmation") and confirm_reverse is not True:
            raise ValueError("Confirm the single-volume reference is a b0.")
    else:
        reverse = None
    if joint:
        allowed = {r["value"] for r in row.get("joint_candidates", [])}
        if reverse not in allowed or not by_key[reverse].get("primary_ready"):
            raise ValueError("Joint correction requires two compatible full DWI acquisitions with validated gradients and b0 volumes.")
        if confirm_joint is not True:
            raise ValueError("Confirm both acquisitions belong to the same imaging session and are appropriate for joint correction.")
    sources = [row] + ([by_key[reverse]] if joint else [])
    acq_rows = [row] + ([by_key[reverse]] if reverse else [])
    acq = [list(acquisition_row({"PhaseEncodingDirection": item["phase_encoding"],
                                 "TotalReadoutTime": item["readout_time"]}))
           for item in acq_rows]
    combined_values = []
    combined_vectors = [[], [], []]
    index = []
    volume_map = []
    source_ranges = []
    for number, item in enumerate(sources, 1):
        n = item["volumes"]
        values = np.asarray(item.get("b_values"), dtype=float)
        vectors = np.asarray(item.get("b_vectors"), dtype=float)
        if (values.shape != (n,) or vectors.shape != (3, n)
                or not np.isfinite(values).all() or not np.isfinite(vectors).all()
                or np.any(values < 0) or not np.any(values <= B0_MAX)
                or not np.any(values > B0_MAX)
                or np.any(np.abs(np.linalg.norm(vectors[:, values > B0_MAX], axis=0)-1) > 0.1)):
            raise ValueError("Invalid source gradients; rescan the acquisition.")
        offset = len(index)
        source_ranges.append({"source": item["value"], "start": offset, "stop": offset+n,
                              "acquisition_row": number, "volumes": n})
        index.extend([number]*n)
        combined_values.extend(values.tolist())
        for axis in range(3):
            combined_vectors[axis].extend(vectors[axis].tolist())
        volume_map.extend({"output_index": offset+i, "source": item["value"],
                           "source_index": i, "acquisition_row": number} for i in range(n))
    shell_summary = describe_shells(combined_values)
    tolerance = resolve_shell_range(shell_summary, shell_mode, shell_range, confirm_shells)
    # Plan one representative b0 per direction, matching the existing experimental
    # worker. Further b0 selection and TOPUP strategy require scientific review.
    topup_inputs = []
    if reverse:
        for number, item in enumerate(acq_rows, 1):
            indices = item.get("b0_indices", [])
            if not indices and number == 2 and confirm_reverse is True:
                indices = [0]
            first = baseline_index(indices, options.get("primary_b0" if number == 1 else "reverse_b0"))
            topup_inputs.append({"source": item["value"], "source_index": first,
                                 "acquisition_row": number})
    warning = ("Joint configuration preview only. Volume order is preserved; no averaging is planned."
               if joint else
               "Single-acquisition configuration preview. Reverse DWI contributes only a b0 reference."
               if reverse else
               "EDDY only: susceptibility-induced distortion correction is not planned.")
    return {"primary": primary, "method": method, "reverse": reverse, "acqparams": acq,
            "index": index, "bvals": combined_values, "bvecs": combined_vectors,
            "source_ranges": source_ranges, "volume_map": volume_map,
            "topup_inputs": topup_inputs, "shell_summary": shell_summary,
            "shell_range": tolerance, "volume_count": len(index),
            "status": "configuration_only", "joint_correction": joint,
            "warning": warning}
