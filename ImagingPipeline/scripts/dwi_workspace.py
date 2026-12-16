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


def configuration_fingerprint(kind, source_hashes, identity):
    payload = {"schema":1,"kind":kind,"sources":source_hashes,"settings":identity}
    return hashlib.sha256(json.dumps(payload,sort_keys=True,separators=(",",":"),allow_nan=False).encode("utf-8")).hexdigest()


def find_duplicate(root, fingerprint, log=lambda message: None, *, legacy_fingerprint=None, primary_b0=None):
    for path in sorted(Path(root).glob("*/manifest.json")):
        try:
            manifest = json.loads(path.read_text(encoding="utf-8"))
            recorded = manifest.get("configuration_fingerprint")
            if not recorded:
                log("DWI duplicate check: older result has no configuration fingerprint; cannot establish exact equivalence.")
                continue
            if recorded != fingerprint:
                if recorded != legacy_fingerprint or primary_b0 is None:
                    continue
                receipt = json.loads((path.parent/"correction"/"correction_manifest.json").read_text(encoding="utf-8"))
                if receipt.get("primary_b0_index") != primary_b0:
                    continue
            job = job_path(root,manifest["id"])
            if job != path.parent.resolve():
                continue
            if manifest.get("status") == "pending_defacing":
                verify_prepared(job)
            else:
                verify_job(job)
            return job.name
        except (OSError,ValueError,KeyError,TypeError,RuntimeError) as exc:
            log(f"DWI duplicate candidate could not be verified ({type(exc).__name__}); not reused.")
            continue
    return None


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
    if manifest.get("status") not in {"pending_review", "accepted", "exported"}:
        raise ValueError("Complete Step 3D defacing before derivative review or export.")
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
    """Prepare a private scrubbed derivative without defacing (Step 3C)."""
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
    files = prepared_files(job)
    result = nib.load(str(clean))
    geometry(result)
    gradients(files["bval"], files["bvec"], result.shape[3])
    for i in range(result.shape[3]):
        if not np.isfinite(volume(result,i)).all():
            raise ValueError("Non-finite diffusion voxels.")
    manifest = {"version":2, "id":job.name, "status":"pending_defacing",
                "shape":list(result.shape), "prepared_hashes":{key:digest(p) for key,p in files.items()},
                **details}
    atomic_json(job/"manifest.json",manifest)
    print("Private derivative prepared. Defacing will run in Step 3D.",flush=True)


def prepared_files(job):
    clean = Path(job)/"scrubbed"/"dwi.nii.gz"
    return {"image":clean,"bval":companion(clean,".bval"),"bvec":companion(clean,".bvec"),
            "metadata":companion(clean,".json")}


def verify_prepared(job):
    job = Path(job)
    manifest = json.loads((job/"manifest.json").read_text(encoding="utf-8"))
    if manifest.get("status") != "pending_defacing" or manifest.get("id") != job.name:
        raise ValueError("Not a prepared derivative.")
    files = prepared_files(job)
    for key,path in files.items():
        if not path.is_file() or not path.resolve().is_relative_to(job.resolve()) or digest(path)!=manifest["prepared_hashes"].get(key):
            raise ValueError("Prepared derivative changed or is incomplete.")
    image = nib.load(str(files["image"]))
    geometry(image)
    if list(image.shape)!=manifest["shape"]:
        raise ValueError("Prepared derivative dimensions changed.")
    gradients(files["bval"],files["bvec"],image.shape[3])
    return manifest, files


def deface_prepared(job):
    """Step 3D only. Publish reviewable status after verification."""
    job = Path(job)
    manifest, prepared = verify_prepared(job)
    clean = prepared["image"]
    if sys.platform == "win32":
        raise RuntimeError("Diffusion derivative defacing is not enabled on Windows.")
    require_disk(job, 5 * decoded_nifti_bytes(clean))
    subprocess.run([sys.executable,"-m","ImagingPipeline.scripts.deface_nifti_with_pydeface",
                    "--input-dir",str(clean.parent),"--output-dir",str(job/"defaced"),
                    "--log-dir",str(job/"logs")],check=True)
    files = files_for(job)
    if not verified_existing_output(clean, files["image"]):
        raise RuntimeError("Defacing did not produce verified output.")
    result = nib.load(str(files["image"]))
    if list(result.shape) != manifest["shape"]:
        raise ValueError("Defacing changed diffusion volume count or dimensions.")
    grid(nib.load(str(clean)), result)
    gradients(files["bval"],files["bvec"],result.shape[3])
    for i in range(result.shape[3]):
        if not np.isfinite(volume(result,i)).all():
            raise ValueError("Non-finite diffusion voxels.")
    verify_prepared(job)
    manifest.update(status="pending_review", hashes={key:digest(path) for key,path in files.items()})
    atomic_json(job/"manifest.json",manifest)
    try:
        verify_job(job)
    except BaseException:
        manifest.pop("hashes",None)
        manifest["status"]="pending_defacing"
        atomic_json(job/"manifest.json",manifest)
        raise
    print("Private derivative defaced. Review required.",flush=True)


def deface_selection(root, original_args):
    """Run original defacing followed by pending derivatives in one monitored worker."""
    root = Path(root)
    pending = []
    for path in sorted(root.glob("*/manifest.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        if data.get("status") == "pending_defacing":
            job = job_path(root,data["id"])
            if job != path.parent.resolve():
                raise ValueError("Derivative manifest identity mismatch.")
            verify_prepared(job)
            pending.append(job)
    subprocess.run([sys.executable,"-u","-m","ImagingPipeline.scripts.deface_nifti_with_pydeface",*original_args],check=True)
    for index,job in enumerate(pending):
        print(f"Defacing DWI derivative {index+1} of {len(pending)}.",flush=True)
        deface_prepared(job)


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
        manifest, _ = verify_prepared(job)
        if request.get("configuration_fingerprint"):
            manifest["configuration_fingerprint"] = request["configuration_fingerprint"]
            atomic_json(job/"manifest.json",manifest)
    except BaseException:
        # Preserve private partial work for diagnosis; no manifest means no review/export.
        (job/"manifest.json").unlink(missing_ok=True)
        raise


def main():
    p=argparse.ArgumentParser()
    modes=p.add_mutually_exclusive_group(required=True)
    modes.add_argument("--request",type=Path)
    modes.add_argument("--deface-root",type=Path)
    p.add_argument("original_args",nargs=argparse.REMAINDER)
    args=p.parse_args()
    try:
        if args.deface_root is not None:
            original_args=args.original_args
            deface_selection(args.deface_root,original_args[1:] if original_args[:1]==["--"] else original_args)
        else:
            execute(json.loads(args.request.read_text(encoding="utf-8")))
    except subprocess.CalledProcessError as exc:
        print(f"DWI preprocessing stopped: a processing step failed (exit code {exc.returncode}). Review the preceding log for details.", flush=True)
        raise SystemExit(1)


if __name__=="__main__":
    main()
