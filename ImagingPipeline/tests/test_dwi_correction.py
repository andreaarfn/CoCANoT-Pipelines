import argparse
import json
import shutil
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

import nibabel as nib
import numpy as np

from ImagingPipeline.scripts import dwi_correction as dwi
from ImagingPipeline.scripts.dwi_correction import acquisition_row, gradients, grid, contained


class DwiTests(unittest.TestCase):
    def test_acquisition(self):
        self.assertEqual(acquisition_row({"PhaseEncodingDirection": "j-", "TotalReadoutTime": 0.05}), (0, -1, 0, 0.05))
        for invalid in ({}, {"PhaseEncodingDirection": "AP", "TotalReadoutTime": 0.05}, {"PhaseEncodingDirection": "j", "TotalReadoutTime": float("nan")}):
            with self.assertRaises(ValueError):
                acquisition_row(invalid)

    def test_gradients(self):
        with tempfile.TemporaryDirectory() as tmp:
            bval, bvec = Path(tmp) / "a.bval", Path(tmp) / "a.bvec"
            bval.write_text("0 1000 1000\n")
            bvec.write_text("0 1 0\n0 0 1\n0 0 0\n")
            values, vectors = gradients(bval, bvec, 3)
            self.assertEqual(values.shape, (3,))
            self.assertEqual(vectors.shape, (3, 3))
            with self.assertRaises(ValueError):
                gradients(bval, bvec, 4)
            bvec.write_text("0 0 0\n0 0 1\n0 0 0\n")
            with self.assertRaises(ValueError):
                gradients(bval, bvec, 3)

    def test_grid(self):
        a = nib.Nifti1Image(np.zeros((3, 4, 5, 2), dtype=np.float32), np.eye(4))
        b = nib.Nifti1Image(np.zeros((3, 4, 5), dtype=np.float32), np.eye(4))
        grid(a, b)
        affine = np.eye(4)
        affine[0, 3] = 5
        with self.assertRaises(ValueError):
            grid(a, nib.Nifti1Image(np.zeros((3, 4, 5), dtype=np.float32), affine))

    def test_mocked_topup_eddy_workflow(self):
        # Synthetic inputs and fake tool outputs test command construction,
        # sidecar association and preservation, NOT numerical FSL accuracy.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            prepared, scrubbed = root / "prepared", root / "scrubbed"
            prepared.mkdir()
            scrubbed.mkdir()
            affine = np.eye(4)
            primary = np.ones((4, 4, 4, 3), dtype=np.float32)
            reverse = np.ones((4, 4, 4), dtype=np.float32)
            for name, data, pe in (("dwi", primary, "j"), ("reverse", reverse, "j-")):
                nib.save(nib.Nifti1Image(data, affine), str(prepared / (name + ".nii.gz")))
                nib.save(nib.Nifti1Image(data, affine), str(scrubbed / (name + "_scrubbed.nii.gz")))
                (scrubbed / (name + "_scrubbed.json")).write_text(json.dumps(
                    {"PhaseEncodingDirection": pe, "TotalReadoutTime": 0.05}))
            bval = prepared / "dwi.bval"
            bvec = prepared / "dwi.bvec"
            bval.write_text("0 1000 1000\n")
            bvec.write_text("0 1 0\n0 0 1\n0 0 0\n")
            original = bvec.read_bytes()
            calls = []

            def fake_run(tool, args, cwd, env):
                calls.append((tool, args))
                if tool == "topup":
                    shutil.copy2(cwd / "pair.nii.gz", cwd / "topup_b0.nii.gz")
                elif tool == "bet":
                    mask = np.zeros((4, 4, 4), dtype=np.float32)
                    mask[1:3, 1:3, 1:3] = 1
                    nib.save(nib.Nifti1Image(mask, affine), str(cwd / "brain_mask.nii.gz"))
                elif tool == "eddy_cpu":
                    shutil.copy2(cwd / "dwi.nii.gz", cwd / "eddy_corrected.nii.gz")
                    (cwd / "eddy_corrected.eddy_rotated_bvecs").write_text("0 0 1\n0 1 0\n0 0 0\n")

            output = root / "private-run"
            args = argparse.Namespace(prepared_root=prepared, scrubbed_root=scrubbed,
                                      primary="dwi.nii.gz", reverse="reverse.nii.gz",
                                      mode="topup_eddy", confirm_reverse_b0=True, output=output)
            with patch.object(dwi, "tools_for", return_value={name: name for name in ("topup", "bet", "eddy_cpu")}), \
                 patch.object(dwi, "require_memory"), patch.object(dwi, "require_disk"), \
                 patch.object(dwi, "run", side_effect=fake_run):
                dwi.correct(args)
            self.assertEqual([name for name, _ in calls], ["topup", "bet", "eddy_cpu"])
            self.assertIn("--topup=topup", calls[2][1])
            self.assertIn("--b_range=50", calls[2][1])
            self.assertNotIn("--data_is_shelled", calls[2][1])
            self.assertEqual(bvec.read_bytes(), original)
            self.assertNotEqual((output / "corrected/dwi_corrected.bvec").read_bytes(), original)
            self.assertEqual((output / "corrected/dwi_corrected.bval").read_bytes(), bval.read_bytes())
            manifest = json.loads((output / "correction_manifest.json").read_text())
            self.assertEqual(manifest["status"], "corrected_pending_defacing_and_review")
            self.assertEqual(manifest["volume_count"], 3)
            self.assertEqual(manifest["shell_range"], 50)

    def test_containment(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "prepared"
            root.mkdir()
            (root.parent / "outside.nii").touch()
            with self.assertRaises(ValueError):
                contained(root, "../outside.nii")


if __name__ == "__main__":
    unittest.main()
