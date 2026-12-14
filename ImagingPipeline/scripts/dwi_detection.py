"""Header/sidecar-only DWI screening. Recommendations are eligibility, not diagnosis.

Never read voxel arrays or infer acquisition parameters from filenames.
The correction worker independently revalidates selected inputs at execution.
"""
from collections import defaultdict
import re
from pathlib import Path

import nibabel as nib
import numpy as np

from ImagingPipeline.scripts.dwi_correction import (
    B0_MAX, acquisition_row, bvalues, companion, geometry, gradients, grid,
    metadata_for, scrubbed_image, contained, acquisition_metadata, gradient_path,
)

DIFFUSION_HINT = re.compile(r"(?:^|[^a-z0-9])(?:dwi|dti|diffusion|diff|dwmri|diffusionweighted|dwm|dki|b0|bzero)(?:[^a-z0-9]|$)", re.I)
DERIVED_HINT = re.compile(r"(?:^|[^a-z0-9])(?:adc|tracew|trace|fa|fractional.anisotropy|tensor)(?:[^a-z0-9]|$)", re.I)
from ImagingPipeline.scripts.dwi_shells import describe_shells

MAX_SIDECAR_BYTES = 4 * 1024 * 1024


def check_sidecar_size(path):
    if path.stat().st_size > MAX_SIDECAR_BYTES:
        raise ValueError("Sidecar exceeds the screening size limit.")


def inspect_acquisition(prepared_root, scrubbed_root, relative, *, prepared_only=False, override=None):
    """Return public-to-local-UI details and a lazy image for spatial pairing."""
    source = Path(prepared_root) / relative
    bval, bvec = gradient_path(source, ".bval", override), gradient_path(source, ".bvec", override)
    has_bval, has_bvec = bval.is_file(), bvec.is_file()
    row = {"value": str(relative), "classification": "unknown", "role": "review",
           "has_gradients": has_bval and has_bvec, "volumes": None, "shape": [],
           "b0_count": None, "weighted_count": None, "shell_summary": None, "phase_encoding": None,
           "readout_time": None, "primary_ready": False, "reference_ready": False,
           "manual_reference_possible": False, "recommendation": "review",
           "issues": [], "evidence": [], "references": [], "joint_candidates": [], "b_values": [], "b_vectors": [], "b0_indices": []}
    image = None
    acq = None
    try:
        if prepared_only:
            source = contained(prepared_root, relative)
            clean = source
            image = nib.load(str(source))
            geometry(image)
        else:
            source, clean, image = scrubbed_image(prepared_root, scrubbed_root, relative)
    except (OSError, ValueError, RuntimeError, nib.filebasedimages.ImageFileError) as exc:
        row["issues"].append("Image/header validation failed: " + str(exc))
        return row, None, None
    count = int(image.shape[3]) if len(image.shape) == 4 else 1
    row["volumes"], row["shape"] = count, list(image.shape[:3])
    row["voxel_sizes"] = [float(v) for v in image.header.get_zooms()[:3]]
    metadata = {}
    try:
        if companion(clean, ".json").is_file():
            check_sidecar_size(companion(clean, ".json"))
        metadata = acquisition_metadata(clean, override)
    except (OSError, ValueError, RuntimeError):
        pass
    # Metadata is examined locally; do not return free text or PHI.
    descriptions = " ".join(str(metadata.get(k, "")) for k in
                            ("ImageType", "SeriesDescription", "ProtocolName", "PulseSequenceName",
                             "PulseSequenceDetails", "ScanningSequence", "ScanOptions"))
    hint = bool(DIFFUSION_HINT.search(descriptions))
    derived = bool(DERIVED_HINT.search(descriptions))
    if hint:
        row["evidence"].append("Diffusion-related acquisition metadata")
    if derived:
        row["evidence"].append("Possible derived diffusion map")
    if has_bval or has_bvec:
        row["evidence"].append("Gradient sidecar present")
    try:
        acq = acquisition_row(metadata)
        row["phase_encoding"] = metadata["PhaseEncodingDirection"]
        row["readout_time"] = acq[3]
    except (ValueError, TypeError, OverflowError):
        acq = None

    values = None
    gradient_ok = False
    if has_bval:
        try:
            check_sidecar_size(bval)
            values = bvalues(bval, count)
            row["b_values"] = values.tolist()
            row["b0_indices"] = np.flatnonzero(values <= B0_MAX).tolist()
            row["b0_count"] = len(row["b0_indices"])
            row["weighted_count"] = count - row["b0_count"]
            row["shell_summary"] = describe_shells(values)
        except (OSError, ValueError, RuntimeError, OverflowError) as exc:
            row["issues"].append("Invalid b-values: " + str(exc))
    if has_bvec and not has_bval:
        row["issues"].append("Matching b-values are missing.")
    if has_bval and has_bvec and values is not None:
        try:
            check_sidecar_size(bvec)
            _, vectors = gradients(bval, bvec, count)
            row["b_vectors"] = vectors.tolist()
            gradient_ok = True
            row["evidence"].append("Gradient counts and vectors validated")
        except (OSError, ValueError, RuntimeError, OverflowError) as exc:
            row["issues"].append("Invalid gradient pair: " + str(exc))

    if values is not None and row["b0_count"] == count:
        row["classification"] = "baseline"
        row["role"] = "reference"
        row["recommendation"] = "reference"
        row["reference_ready"] = acq is not None and not derived
        if acq is None:
            row["issues"].append("Reference lacks valid phase encoding or total readout time.")
    elif gradient_ok and row["weighted_count"] and len(image.shape) == 4 and count > 1:
        row["classification"] = "diffusion"
        row["role"] = "primary"
        if not row["b0_count"]:
            row["issues"].append("No baseline volume (b <= 50 s/mm²).")
        if acq is None:
            row["issues"].append("Missing or invalid phase encoding / total readout time.")
        row["primary_ready"] = bool(row["b0_count"] and acq is not None and not derived)
        row["reference_ready"] = bool(row["b0_count"] and acq is not None and not derived)
        row["recommendation"] = "eddy_only" if row["primary_ready"] else "review"
    elif derived or hint or has_bval or has_bvec:
        row["classification"] = "possible_diffusion"
        row["role"] = "review"
        if not gradient_ok:
            row["issues"].append("No validated complete gradient pair for primary DWI.")
        if len(image.shape) != 4 or count < 2:
            row["issues"].append("Not a supported multi-volume primary DWI.")
        if derived:
            row["issues"].append("Derived maps should not be treated as raw DWI without verification.")
        if acq is None:
            row["issues"].append("Missing or invalid phase encoding / total readout time.")
    else:
        row["classification"] = "no_evidence"
        row["role"] = "other"
        row["recommendation"] = "skip"
        row["evidence"].append("No diffusion-specific evidence in available sidecars")
    # A single-volume image without b-values is never auto-confirmed as b0.
    # It may be manually nominated as a reference if its geometry and PE fit.
    row["manual_reference_possible"] = bool(count == 1 and not has_bval and not has_bvec and acq is not None and not derived)
    if values is not None and row["b0_count"] and acq is not None and not derived:
        row["reference_ready"] = True
    return row, image, acq


def scan_acquisitions(prepared_root, scrubbed_root, relative_paths, *, prepared_only=False, overrides=None):
    """Screen verified paths once. Pair by shape and opposite PE, then affine."""
    overrides = overrides or {}
    items = [inspect_acquisition(prepared_root, scrubbed_root, rel, prepared_only=prepared_only, override=overrides.get(str(rel))) for rel in relative_paths]
    refs = defaultdict(list)
    for row, image, acq in items:
        if image is not None and acq is not None and (row["reference_ready"] or row["manual_reference_possible"]):
            refs[(tuple(row["shape"]), acq[:3])].append((row, image))
    for row, image, acq in items:
        if not row["primary_ready"]:
            continue
        key = (tuple(row["shape"]), tuple(-x for x in acq[:3]))
        for ref, ref_image in refs.get(key, []):
            if ref["value"] == row["value"]:
                continue
            try:
                grid(image, ref_image)
            except ValueError:
                continue
            row["references"].append({"value": ref["value"],
                                      "classification": ref["classification"],
                                      "requires_b0_confirmation": not ref["reference_ready"]})
        row["references"].sort(key=lambda r: (r["requires_b0_confirmation"], r["value"]))
        verified = [r for r in row["references"] if not r["requires_b0_confirmation"]]
        by_key = {candidate["value"]: candidate for candidate, _, _ in items}
        row["joint_candidates"] = [r for r in verified if r["classification"] == "diffusion"
                                   and by_key[r["value"]]["primary_ready"]]
        if row["joint_candidates"]:
            row["recommendation"] = "topup_eddy_joint"
        elif verified:
            row["recommendation"] = "topup_eddy"
        else:
            row["issues"].append("No validated opposite-encoding b0 partner. EDDY only is an option; susceptibility distortion remains uncorrected.")
    return [row for row, _, _ in items]
