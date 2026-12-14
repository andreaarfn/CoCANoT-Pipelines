"""Experimental private diffusion workspace. Only verified, explicitly reviewed images may be exported."""
from __future__ import annotations
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import uuid

import nibabel as nib
import numpy as np

from ImagingPipeline.resource_manager import require_disk, decoded_nifti_bytes
from ImagingPipeline.scripts.dwi_import import inspect_external
from ImagingPipeline.scripts.dwi_correction import companion, geometry, gradients, grid, volume
from ImagingPipeline.scripts.scrub_nifti_header import scrub_nifti_header, verify_nifti
from ImagingPipeline.scripts.deface_nifti_with_pydeface import verified_existing_output


def digest(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for block in iter(lambda: f.read(1024*1024), b""):
            h.update(block)
    return h.hexdigest()


def atomic_json(path, data):
    path = Path(path)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            json.dump(data, f, indent=2, allow_nan=False)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def job_path(root, job_id):
    if not isinstance(job_id, str) or len(job_id)!=32 or any(c not in "0123456789abcdef" for c in job_id):
        raise ValueError("Invalid diffusion job.")
    root = Path(root).resolve()
    path = root / job_id
    if path.resolve()!=path or not path.is_dir():
        raise ValueError("Diffusion job not found.")
    return path


def files_for(job):
    return {"image": job/"defaced"/"dwi_defaced.nii.gz",
            "bval": job/"scrubbed"/"dwi.bval", "bvec": job/"scrubbed"/"dwi.bvec"}


def verify_job(job, *, hashes=True):
    job = Path(job)
    manifest = json.loads((job/"manifest.json").read_text(encoding="utf-8"))
    files = files_for(job)
    if not all(p.is_file() and p.resolve().is_relative_to(job.resolve()) for p in files.values()):
        raise ValueError("Derivative bundle is incomplete.")
    clean = job/"scrubbed"/"dwi.nii.gz"
    if not verified_existing_output(clean, files["image"]):
        raise ValueError("Defacing output could not be verified.")
    image = nib.load(str(files["image"]))
    geometry(image)
    gradients(files["bval"], files["bvec"], image.shape[3])
    if hashes and any(digest(p)!=manifest["hashes"].get(key) for key,p in files.items()):
        raise ValueError("Derivative changed since processing.")
    return manifest, files


def stage(job, source, bval, bvec, details):
    """Create scrubbed/defaced private output; publish manifest last."""
    job = Path(job)
    require_disk(job, 5 * decoded_nifti_bytes(Path(source)))
    inspected = inspect_external(source, bval, bvec)
    clean = job/"scrubbed"/"dwi.nii.gz"
    clean.parent.mkdir()
    checksum = scrub_nifti_header(Path(source), clean)
    verify_nifti(Path(source), clean, checksum)
    # Numeric sidecars only. Arbitrary external JSON and QC reports remain
    # outside the derivative bundle until a dedicated privacy review exists.
    values, vectors = gradients(Path(bval), Path(bvec), inspected["volumes"])
    np.savetxt(companion(clean,".bval"), values[None,:], fmt="%.17g")
    np.savetxt(companion(clean,".bvec"), vectors, fmt="%.17g")
    atomic_json(companion(clean,".json"), {"PHIScrubbed":True,"Defaced":False})
    if sys.platform == "win32":
        raise RuntimeError("Experimental diffusion defacing is not enabled on Windows.")
    subprocess.run([sys.executable,"-m","ImagingPipeline.scripts.deface_nifti_with_pydeface",
                    "--input-dir",str(clean.parent),"--output-dir",str(job/"defaced"),
                    "--log-dir",str(job/"logs")],check=True)
    files = files_for(job)
    if not verified_existing_output(clean, files["image"]):
        raise RuntimeError("Defacing did not produce verified output.")
    result = nib.load(str(files["image"]))
    if result.shape != tuple(inspected["shape"]):
        raise ValueError("Defacing changed diffusion volume count or dimensions.")
    grid(nib.load(str(clean)), result)
    gradients(files["bval"],files["bvec"],result.shape[3])
    for i in range(result.shape[3]):
        if not np.isfinite(volume(result,i)).all():
            raise ValueError("Non-finite diffusion voxels.")
    manifest = {"version":1, "id":job.name, "status":"pending_review",
                "shape":list(result.shape), "hashes":{key:digest(p) for key,p in files.items()},
                **details}
    atomic_json(job/"manifest.json",manifest)
    print("Private derivative prepared. Review required.",flush=True)


def execute(request):
    job = Path(request["job"])
    job.mkdir(parents=True, exist_ok=False)
    try:
        if request["kind"] == "import":
            source = request["source"]
            stage(job,source["image"],source["bval"],source["bvec"],
                  {"method":"external","sources":request["sources"],"source_hashes":request["source_hashes"],
                   "source_ranges":[],"metadata_provided":bool(source.get("metadata"))})
        else:
            args=request["arguments"]
            subprocess.run([sys.executable,"-m","ImagingPipeline.scripts.dwi_correction",*args,
                            "--output",str(job/"correction")],check=True)
            correction=job/"correction"
            manifest=json.loads((correction/"correction_manifest.json").read_text())
            source=correction/"corrected"/"dwi_corrected.nii.gz"
            stage(job,source,companion(source,".bval"),companion(source,".bvec"),
                  {"method":manifest["mode"],"sources":request["sources"],
                   "source_hashes":request["source_hashes"],"source_ranges":manifest["source_ranges"],
                   "shell_range":manifest["shell_range"],"phase_encoding":manifest["phase_encoding"],
                   "threads":manifest["threads"]})
        verify_job(job)
    except BaseException:
        # Preserve private partial work for diagnosis; no manifest means no review/export.
        (job/"manifest.json").unlink(missing_ok=True)
        raise


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--request",type=Path,required=True)
    args=p.parse_args()
    try:
        execute(json.loads(args.request.read_text(encoding="utf-8")))
    except subprocess.CalledProcessError as exc:
        print(f"DWI preprocessing stopped: a processing step failed (exit code {exc.returncode}). Review the preceding log for details.", flush=True)
        raise SystemExit(1)


if __name__=="__main__":
    main()
