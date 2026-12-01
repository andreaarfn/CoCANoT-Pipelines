#!/usr/bin/env python3
"""Deface ordinary and corrected images separately; corrected output remains private."""
import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

import nibabel as nib
from dwi_correction import companion, gradients, grid


def main():
    p = argparse.ArgumentParser()
    for name in ("input-dir", "output-dir", "log-dir", "dwi-run"):
        p.add_argument("--" + name, type=Path, required=True)
    p.add_argument("--overwrite", action="store_true")
    a = p.parse_args()
    script = [sys.executable, "-u", str(Path(__file__).with_name("deface_nifti_with_pydeface.py"))]
    root = a.dwi_run
    manifest_path = root / "correction_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("status") not in ("corrected_pending_defacing_and_review", "defaced_pending_review"):
        raise ValueError("Correction is not eligible for defacing.")
    corrected = root / "corrected" / "dwi_corrected.nii.gz"
    image = nib.load(str(corrected))
    if len(image.shape) != 4 or image.shape[3] != manifest["volume_count"]:
        raise ValueError("Corrected image does not match manifest.")
    gradients(companion(corrected, ".bval"), companion(corrected, ".bvec"), image.shape[3])
    original = script + ["--input-dir", str(a.input_dir), "--output-dir", str(a.output_dir), "--log-dir", str(a.log_dir)]
    if a.overwrite:
        original.append("--overwrite")
    subprocess.run(original, check=True)
    subprocess.run(script + ["--input-dir", str(root / "corrected"), "--output-dir", str(root / "defaced"), "--log-dir", str(root / "logs")], check=True)
    result_path = root / "defaced" / "dwi_corrected_defaced.nii.gz"
    result = nib.load(str(result_path))
    if result.shape != image.shape:
        raise ValueError("Corrected defaced dimensions differ.")
    grid(image, result)
    for ext in (".bval", ".bvec"):
        shutil.copy2(companion(corrected, ext), companion(result_path, ext))
    gradients(companion(result_path, ".bval"), companion(result_path, ".bvec"), result.shape[3])
    meta_path = companion(result_path, ".json")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    meta["ReviewStatus"] = "Pending"
    meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    manifest["status"] = "defaced_pending_review"
    manifest["defaced_output"] = "defaced/dwi_corrected_defaced.nii.gz"
    temp = manifest_path.with_suffix(".tmp")
    temp.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    temp.replace(manifest_path)
    print("Corrected DWI defaced; still pending review, not approved for export.", flush=True)


if __name__ == "__main__":
    main()
