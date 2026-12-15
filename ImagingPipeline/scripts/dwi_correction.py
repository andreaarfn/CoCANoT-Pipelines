#!/usr/bin/env python3
"""Experimental optional CPU FSL correction; all results are private pending review."""
from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import nibabel as nib
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from ImagingPipeline.resource_manager import MIB, decoded_nifti_bytes, processing_environment, require_disk, require_memory, thread_budget

from ImagingPipeline.scripts.dwi_shells import describe_shells, resolve_shell_range

B0_MAX = 50.0
PE = {"i": (1, 0, 0), "i-": (-1, 0, 0), "j": (0, 1, 0), "j-": (0, -1, 0), "k": (0, 0, 1), "k-": (0, 0, -1)}


def stem(path):
    return path.name[:-7] if path.name.endswith(".nii.gz") else path.name[:-4]


def companion(path, extension):
    return path.with_name(stem(path) + extension)


def contained(root, relative):
    root = Path(root).resolve()
    p = (root / relative).resolve()
    if not p.is_relative_to(root) or not p.is_file() or not p.name.endswith((".nii", ".nii.gz")):
        raise ValueError("Select a NIfTI inside the prepared/scrubbed directory.")
    return p


def grid(a, b):
    if a.shape[:3] != b.shape[:3] or not np.allclose(a.affine, b.affine, rtol=1e-5, atol=1e-4):
        raise ValueError("Image grids or affines do not match.")


def geometry(image):
    if len(image.shape) not in (3, 4) or any(n <= 0 for n in image.shape):
        raise ValueError("Expected a non-empty 3D/4D NIfTI.")
    if not np.isfinite(image.affine).all() or abs(np.linalg.det(image.affine[:3, :3])) < 1e-9:
        raise ValueError("Invalid spatial affine.")
    q, qc = image.get_qform(coded=True)
    s, sc = image.get_sform(coded=True)
    if not qc and not sc:
        raise ValueError("No coded spatial transform.")
    if qc and sc and not np.allclose(q, s, rtol=1e-4, atol=1e-2):
        raise ValueError("Conflicting qform and sform; verify geometry first.")


def scrubbed_image(prepared_root, scrubbed_root, relative):
    source = contained(prepared_root, relative)
    rel = source.relative_to(Path(prepared_root).resolve())
    suffix = ".nii.gz" if source.name.endswith(".nii.gz") else ".nii"
    cleaned = contained(scrubbed_root, rel.parent / (stem(source) + "_scrubbed" + suffix))
    original, image = nib.load(str(source)), nib.load(str(cleaned))
    geometry(image)
    if original.shape != image.shape:
        raise ValueError("Prepared and scrubbed dimensions differ.")
    grid(original, image)
    return source, cleaned, image


def bvalues(path, count):
    values = np.array([float(v) for v in path.read_text(encoding="utf-8").split()])
    if values.shape != (count,) or not np.isfinite(values).all() or np.any(values < 0):
        raise ValueError("Require one finite non-negative b-value per volume.")
    return values


def gradients(bval, bvec, count):
    values = bvalues(bval, count)
    rows = [line.split() for line in bvec.read_text(encoding="utf-8").splitlines() if line.strip()]
    if len(rows) != 3 or any(len(row) != count for row in rows):
        raise ValueError("Require three b-vector rows and one column per volume.")
    vectors = np.array([[float(v) for v in row] for row in rows])
    if not np.isfinite(vectors).all():
        raise ValueError("Non-finite b-vectors.")
    if np.any(np.abs(np.linalg.norm(vectors[:, values > B0_MAX], axis=0) - 1) > 0.1):
        raise ValueError("Weighted b-vectors must be approximately unit length.")
    return values, vectors


def acquisition_row(metadata):
    direction, value = metadata.get("PhaseEncodingDirection"), metadata.get("TotalReadoutTime")
    if not isinstance(direction, str) or direction not in PE:
        raise ValueError("Missing/invalid PhaseEncodingDirection (i/j/k or negative).")
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
        raise ValueError("TotalReadoutTime must be a known positive number in seconds; do not guess.")
    return (*PE[direction], float(value))


def metadata_for(path):
    data = json.loads(companion(path, ".json").read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("Acquisition JSON must be an object.")
    return data


def acquisition_metadata(path, override=None):
    """Use explicit corrections without modifying the source sidecar."""
    override = override or {}
    try:
        data = metadata_for(path)
    except (OSError, ValueError):
        if not (override.get("phase_encoding") and override.get("readout_time") is not None):
            raise
        data = {}
    if override.get("phase_encoding"):
        data["PhaseEncodingDirection"] = override["phase_encoding"]
    if override.get("readout_time") is not None:
        data["TotalReadoutTime"] = override["readout_time"]
    return data


def gradient_path(source, extension, override=None):
    value = (override or {}).get(extension[1:])
    path = Path(value).expanduser().resolve(strict=True) if value else companion(source, extension)
    if path.is_file() and path.stat().st_size > 4 * 1024 * 1024:
        raise ValueError("Gradient sidecar exceeds size limit.")
    return path


def baseline_index(indices, selected=None):
    if selected is None:
        if len(indices) == 0:
            raise ValueError("No validated baseline volume.")
        return int(indices[0])
    if isinstance(selected, bool) or not isinstance(selected, int) or selected not in indices:
        raise ValueError("Selected baseline index is not a validated b0 volume.")
    return selected


def manual_settings(options, shape, mode):
    options = options or {}
    config = options.get("topup_config")
    if config not in (None, "", "b02b0_1.cnf", "b02b0_2.cnf", "b02b0_4.cnf"):
        raise ValueError("Select a supported FSL TOPUP configuration.")
    if config and mode != "eddy_only":
        factor = int(config.split("_")[1][0])
        if any(n % factor for n in shape):
            raise ValueError("Image dimensions are incompatible with selected TOPUP subsampling.")
    threshold = options.get("bet_threshold")
    if threshold is not None and (isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not 0 < threshold < 1):
        raise ValueError("BET fractional intensity threshold must be between 0 and 1.")
    threads = options.get("threads")
    if threads is not None and (isinstance(threads, bool) or not isinstance(threads, int) or not 1 <= threads <= thread_budget()):
        raise ValueError("Requested threads exceed the current processing budget.")
    return config, threshold, threads


def tools_for(mode):
    if sys.platform == "win32":
        raise RuntimeError("Optional DWI correction is not enabled on Windows yet. Skip to defacing.")
    result = {}
    for name in ["bet", "eddy_cpu"] + (["topup"] if mode in {"topup_eddy", "topup_eddy_joint"} else []):
        found = None
        for candidate in ([name, "eddy_openmp"] if name == "eddy_cpu" else [name]):
            found = shutil.which(candidate)
            if not found and os.environ.get("FSLDIR"):
                path = Path(os.environ["FSLDIR"]) / "bin" / candidate
                if path.is_file() and os.access(path, os.X_OK):
                    found = str(path)
            if found:
                break
        if not found:
            raise RuntimeError(f"Optional FSL tool {name} unavailable. Install TOPUP, CPU EDDY and BET in an active FSL environment or skip correction.")
        result[name] = found
    return result


def run(tool, args, cwd, env):
    print(f"Running {Path(tool).name} (CPU only)...", flush=True)
    if "eddy" not in Path(tool).name.lower():
        subprocess.run([tool, *args], cwd=cwd, env=env, check=True)
        return
    shell_failure = False
    with subprocess.Popen([tool, *args], cwd=cwd, env=env, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True, errors="replace") as process:
        for line in process.stdout:
            print(line, end="", flush=True)
            shell_failure |= "data not shelled" in line.lower()
        code = process.wait()
    if code and shell_failure:
        raise RuntimeError("EDDY rejected the shell structure. Review effective b-values, gradient files and acquisition protocol before retrying. No automatic shell-check bypass was applied.")
    if code:
        raise subprocess.CalledProcessError(code, [tool, *args])


def volume(image, index):
    return np.asarray(image.dataobj[..., index] if len(image.shape) == 4 else image.dataobj, dtype=np.float32)


def write_image(data, reference, path):
    header = reference.header.copy()
    header.set_data_shape(data.shape)
    header.set_data_dtype(np.float32)
    header.set_slope_inter(None, None)
    out = nib.Nifti1Image(np.asarray(data, dtype=np.float32), reference.affine, header)
    q, qc = reference.get_qform(coded=True)
    s, sc = reference.get_sform(coded=True)
    out.set_qform(q, int(qc))
    out.set_sform(s, int(sc))
    nib.save(out, str(path))


def correct(a):
    source, cleaned, image = scrubbed_image(a.prepared_root, a.scrubbed_root, a.primary)
    if len(image.shape) != 4 or image.shape[3] < 2:
        raise ValueError("Primary DWI must be a multi-volume 4D image.")
    options = getattr(a, "manual_options", None) or {}
    overrides = options.get("acquisitions", {})
    primary_override = overrides.get(a.primary, {})
    reverse_override = overrides.get(a.reverse, {})
    config_override, bet_threshold, threads_override = manual_settings(options, image.shape[:3], a.mode)
    count = image.shape[3]
    bvals, bvecs = gradients(gradient_path(source, ".bval", primary_override), gradient_path(source, ".bvec", primary_override), count)
    b0 = np.flatnonzero(bvals <= B0_MAX)
    if not b0.size or not np.any(bvals > B0_MAX):
        raise ValueError("DWI requires baseline and weighted volumes.")
    primary_count = count
    joint = a.mode == "topup_eddy_joint"
    if joint and not getattr(a, "confirm_joint", False):
        raise ValueError("Joint acquisition confirmation is required.")
    primary_index = baseline_index(b0, options.get("primary_b0"))
    metadata = acquisition_metadata(cleaned, primary_override)
    rows = [acquisition_row(metadata)]
    reverse, reverse_index, reverse_bytes = None, None, 0
    if a.mode in {"topup_eddy", "topup_eddy_joint"}:
        if not a.reverse:
            raise ValueError("Select the matching reverse phase-encoded reference.")
        other, other_clean, reverse = scrubbed_image(a.prepared_root, a.scrubbed_root, a.reverse)
        if source == other:
            raise ValueError("Primary and reverse must differ.")
        grid(image, reverse)
        second = acquisition_row(acquisition_metadata(other_clean, reverse_override))
        if tuple(-x for x in rows[0][:3]) != second[:3]:
            raise ValueError("Reference must have opposite phase encoding.")
        rows.append(second)
        n = reverse.shape[3] if len(reverse.shape) == 4 else 1
        reverse_bval = gradient_path(other, ".bval", reverse_override)
        if reverse_bval.is_file():
            indices = np.flatnonzero(bvalues(reverse_bval, n) <= B0_MAX)
            if not indices.size:
                raise ValueError("Reverse acquisition has no b=0 volume.")
            reverse_index = baseline_index(indices, options.get("reverse_b0"))
        elif n == 1 and a.confirm_reverse_b0:
            reverse_index = baseline_index([0], options.get("reverse_b0"))
        else:
            raise ValueError("Reference without b-values must be a confirmed single b=0 volume.")
        reverse_bytes = decoded_nifti_bytes(other_clean)
        if joint:
            if len(reverse.shape) != 4 or n < 2:
                raise ValueError("Joint correction requires full reverse DWI.")
            reverse_values, reverse_vectors = gradients(reverse_bval, gradient_path(other, ".bvec", reverse_override), n)
            if not np.any(reverse_values > B0_MAX) or not np.any(reverse_values <= B0_MAX):
                raise ValueError("Reverse DWI requires baseline and weighted volumes.")
            bvals = np.concatenate((bvals, reverse_values))
            bvecs = np.concatenate((bvecs, reverse_vectors), axis=1)
            count += n
    shell_summary = describe_shells(bvals)
    shell_mode = getattr(a, "shell_mode", "auto")
    shell_range = resolve_shell_range(shell_summary, shell_mode, getattr(a, "shell_range", None), getattr(a, "confirm_shells", False))
    print(f"EDDY shell tolerance: {shell_range if shell_range is not None else 'FSL default'}; {count} volumes.", flush=True)
    print("Estimated b-value groups: " + json.dumps(shell_summary["shells"]), flush=True)
    tools = tools_for(a.mode)
    decoded = decoded_nifti_bytes(cleaned)
    require_memory(8 * (decoded + reverse_bytes) + 512 * MIB)
    require_disk(a.output.parent, 8 * (decoded + reverse_bytes))
    a.output.mkdir(parents=True, exist_ok=False)
    env = processing_environment(max_threads=threads_override)
    env["FSLOUTPUTTYPE"] = "NIFTI_GZ"
    threads = int(env["COCANOT_THREAD_BUDGET"])
    try:
        with tempfile.TemporaryDirectory(prefix="fsl-", dir=a.output) as temporary:
            work = Path(temporary)
            input_name = "dwi.nii.gz" if cleaned.name.endswith(".nii.gz") else "dwi.nii"
            if joint:
                input_name = "dwi.nii.gz"
                combined = np.memmap(work / "combined.dat", mode="w+", dtype=np.float32, shape=(*image.shape[:3], count))
                for offset, img in ((0, image), (primary_count, reverse)):
                    for i in range(img.shape[3]):
                        combined[..., offset+i] = volume(img, i)
                combined.flush()
                write_image(combined, image, work / input_name)
                del combined
                (work / "combined.dat").unlink()
            else:
                shutil.copy2(cleaned, work / input_name)
            np.savetxt(work / "bvals", bvals[None, :], fmt="%.17g")
            np.savetxt(work / "bvecs", bvecs, fmt="%.17g")
            np.savetxt(work / "acqparams.txt", rows, fmt=["%d", "%d", "%d", "%.17g"])
            np.savetxt(work / "index.txt", np.array([[1]*primary_count + [2]*(count-primary_count)], dtype=int), fmt="%d")
            first = volume(image, primary_index)
            topup_option = []
            if reverse is not None:
                write_image(np.stack((first, volume(reverse, reverse_index)), axis=3), image, work / "pair.nii.gz")
                config = config_override or ("b02b0.cnf" if all(n % 2 == 0 for n in image.shape[:3]) else "b02b0_1.cnf")
                run(tools["topup"], ["--imain=pair.nii.gz", "--datain=acqparams.txt", f"--config={config}", "--out=topup", "--iout=topup_b0", f"--nthr={threads}"], work, env)
                unwarped = nib.load(str(work / "topup_b0.nii.gz"))
                write_image(np.mean(np.asarray(unwarped.dataobj), axis=3, dtype=np.float32), unwarped, work / "reference.nii.gz")
                topup_option = ["--topup=topup"]
            else:
                write_image(first, image, work / "reference.nii.gz")
            mask_override = options.get("mask")
            if mask_override:
                custom = nib.load(str(Path(mask_override).expanduser().resolve(strict=True)))
                geometry(custom)
                grid(image, custom)
                if len(custom.shape) != 3:
                    raise ValueError("Custom mask must be a 3D image.")
                data = np.asarray(custom.dataobj)
                if not np.isin(data, [0, 1]).all():
                    raise ValueError("Custom mask must be binary.")
                write_image(data, image, work / "brain_mask.nii.gz")
            else:
                bet_args = ["reference.nii.gz", "brain", "-m"]
                if bet_threshold is not None:
                    bet_args += ["-f", str(bet_threshold)]
                run(tools["bet"], bet_args, work, env)
            mask_image = nib.load(str(work / "brain_mask.nii.gz"))
            grid(image, mask_image)
            mask = np.asarray(mask_image.dataobj)
            if not np.isfinite(mask).all() or not np.any(mask > 0) or np.all(mask > 0):
                raise ValueError("Invalid BET brain mask.")
            run(tools["eddy_cpu"], [f"--imain={input_name}", "--mask=brain_mask.nii.gz", "--acqp=acqparams.txt",
                "--index=index.txt", "--bvals=bvals", "--bvecs=bvecs", *topup_option, "--out=eddy_corrected", "--verbose",
                *([f"--b_range={shell_range}"] if shell_range is not None else []), f"--nthr={threads}"], work, env)
            result = nib.load(str(work / "eddy_corrected.nii.gz"))
            if result.shape != (*image.shape[:3], count):
                raise ValueError("EDDY changed image dimensions/volume count.")
            grid(image, result)
            rotated = work / "eddy_corrected.eddy_rotated_bvecs"
            gradients(work / "bvals", rotated, count)
            if not all(np.isfinite(volume(result, i)).all() for i in range(count)):
                raise ValueError("Non-finite corrected voxels.")
            corrected = a.output / "corrected"
            corrected.mkdir()
            out = corrected / "dwi_corrected.nii.gz"
            shutil.copy2(work / "eddy_corrected.nii.gz", out)
            shutil.copy2(work / "bvals", companion(out, ".bval"))
            shutil.copy2(rotated, companion(out, ".bvec"))
            metadata = {"CoCANoTDiffusionCorrection": a.mode, "Defaced": False,
                             "ReviewStatus": "Pending", "GradientDirections": "EDDY rotated b-vectors",
                             "CoCANoTEDDYShellRange": shell_range}
            companion(out, ".json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
            qc = a.output / "qc"
            qc.mkdir()
            for suffix in (".eddy_parameters", ".eddy_movement_rms", ".eddy_restricted_movement_rms", ".eddy_outlier_report"):
                report = work / ("eddy_corrected" + suffix)
                if report.is_file():
                    shutil.copy2(report, qc / report.name)
            for name in ("acqparams.txt", "index.txt", "brain_mask.nii.gz"):
                shutil.copy2(work / name, qc / name)
            manifest = {"version": 1, "mode": a.mode, "primary": a.primary, "reverse": a.reverse or None,
                        "volume_count": count, "source_ranges": [{"source": a.primary, "start": 0, "stop": primary_count}] + ([{"source": a.reverse, "start": primary_count, "stop": count}] if joint else []), "primary_b0_index": primary_index, "reverse_b0_index": reverse_index,
                        "topup_config": config if reverse is not None else None,
                        "bet_threshold": bet_threshold, "custom_mask": bool(options.get("mask")),
                        "manual_acquisition_fields": {key: sorted(value) for key, value in overrides.items()},
                        "phase_encoding": rows, "threads": threads,
                        "shell_range": shell_range, "shell_mode": shell_mode,
                        "shell_protocol_confirmed": getattr(a, "confirm_shells", False),
                        "shell_summary": shell_summary, "status": "corrected_pending_defacing_and_review",
                        "output": "corrected/dwi_corrected.nii.gz"}
            (a.output / "correction_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    except BaseException:
        shutil.rmtree(a.output, ignore_errors=True)
        raise
    print("DWI correction finished. Private output pending defacing and review.", flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--prepared-root", type=Path, required=True)
    p.add_argument("--scrubbed-root", type=Path, required=True)
    p.add_argument("--primary", required=True)
    p.add_argument("--reverse", default="")
    p.add_argument("--mode", choices=["topup_eddy", "topup_eddy_joint", "eddy_only"], required=True)
    p.add_argument("--confirm-reverse-b0", action="store_true")
    p.add_argument("--confirm-joint", action="store_true")
    p.add_argument("--shell-mode", choices=["auto", "manual", "default"], default="auto")
    p.add_argument("--shell-range", type=int)
    p.add_argument("--confirm-shells", action="store_true")
    p.add_argument("--manual-options", type=json.loads, default={})
    p.add_argument("--output", type=Path, required=True)
    try:
        correct(p.parse_args())
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
        print(f"DWI correction failed: {exc}", file=sys.stderr, flush=True)
        raise SystemExit(1) from exc


if __name__ == "__main__":
    main()
