"""Synthetic header/sidecar tests; no FSL binaries or clinical data needed."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import nibabel as nib
import numpy as np

from ImagingPipeline.scripts.dwi_detection import scan_acquisitions


class DetectionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.prepared, self.scrubbed = self.root / "p", self.root / "s"
        self.prepared.mkdir()
        self.scrubbed.mkdir()
        self.paths = []

    def add(self, name, shape=(4,4,4,3), pe="j", vals=None, vecs=None, hint=None, affine=None):
        affine = np.eye(4) if affine is None else affine
        img = nib.Nifti1Image(np.zeros(shape, dtype=np.float32), affine)
        nib.save(img, str(self.prepared / (name+".nii.gz")))
        nib.save(img, str(self.scrubbed / (name+"_scrubbed.nii.gz")))
        meta = {"PhaseEncodingDirection": pe, "TotalReadoutTime": 0.05} if pe else {}
        if hint:
            meta["SeriesDescription"] = hint
        (self.scrubbed / (name+"_scrubbed.json")).write_text(json.dumps(meta))
        if vals is not None:
            (self.prepared / (name+".bval")).write_text(vals)
        if vecs is not None:
            (self.prepared / (name+".bvec")).write_text(vecs)
        self.paths.append(name+".nii.gz")

    def primary(self, name="dwi", pe="j"):
        self.add(name, pe=pe, vals="0 1000 1000", vecs="0 1 0\n0 0 1\n0 0 0")

    def scan(self):
        # Accessing voxel arrays during screening is forbidden.
        with patch.object(nib.arrayproxy.ArrayProxy, "__array__", side_effect=AssertionError("Voxel data loaded")):
            return {r["value"].split(".")[0]:r for r in scan_acquisitions(self.prepared,self.scrubbed,self.paths)}

    def test_dwi_with_verified_reverse(self):
        self.primary()
        self.add("reference", shape=(4,4,4), pe="j-", vals="0")
        result=self.scan()
        self.assertEqual(result["dwi"]["classification"],"diffusion")
        self.assertEqual(result["dwi"]["shell_summary"]["recommended_range"],50)
        self.assertEqual(result["dwi"]["shell_summary"]["kind"],"single_shell")
        self.assertEqual(result["dwi"]["recommendation"],"topup_eddy")
        self.assertEqual(result["dwi"]["references"],[{"value":"reference.nii.gz","requires_b0_confirmation":False}])
        self.assertEqual(result["reference"]["classification"],"baseline")

    def test_no_reverse_and_generic_4d(self):
        self.primary()
        self.add("functional")
        result=self.scan()
        self.assertEqual(result["dwi"]["recommendation"],"eddy_only")
        self.assertEqual(result["functional"]["classification"],"no_evidence")

    def test_missing_gradient_and_acquisition_metadata(self):
        self.add("incomplete", hint="Diffusion DWI", vals="0 1000 1000")
        self.primary("missing_pe", pe=None)
        result=self.scan()
        self.assertEqual(result["incomplete"]["classification"],"possible_diffusion")
        self.assertFalse(result["incomplete"]["primary_ready"])
        self.assertEqual(result["missing_pe"]["classification"],"diffusion")
        self.assertFalse(result["missing_pe"]["primary_ready"])

    def test_no_b0_and_invalid_gradients(self):
        self.add("no_baseline",vals="1000 1000 1000",vecs="1 0 0\n0 1 0\n0 0 1")
        self.add("bad",vals="0 1000",vecs="0 1 0\n0 0 1\n0 0 0")
        result=self.scan()
        self.assertFalse(result["no_baseline"]["primary_ready"])
        self.assertEqual(result["bad"]["classification"],"possible_diffusion")

    def test_manual_b0_and_incompatible_reference(self):
        self.primary()
        self.add("manual",shape=(4,4,4),pe="j-")
        self.add("same_pe",shape=(4,4,4),pe="j",vals="0")
        affine=np.eye(4);affine[0,3]=5
        self.add("bad_grid",shape=(4,4,4),pe="j-",vals="0",affine=affine)
        result=self.scan()
        self.assertEqual(result["dwi"]["recommendation"],"eddy_only")
        self.assertEqual(result["dwi"]["references"],[{"value":"manual.nii.gz","requires_b0_confirmation":True}])
        self.assertEqual(result["manual"]["classification"],"no_evidence")

    def test_two_valid_partners_are_not_collapsed(self):
        self.primary()
        self.add("r1",shape=(4,4,4),pe="j-",vals="0")
        self.add("r2",shape=(4,4,4),pe="j-",vals="0")
        self.assertEqual(len(self.scan()["dwi"]["references"]),2)

if __name__ == "__main__":
    unittest.main()
