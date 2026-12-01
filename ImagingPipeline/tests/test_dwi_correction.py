import tempfile
import unittest
from pathlib import Path

import nibabel as nib
import numpy as np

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

    def test_containment(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "prepared"
            root.mkdir()
            (root.parent / "outside.nii").touch()
            with self.assertRaises(ValueError):
                contained(root, "../outside.nii")


if __name__ == "__main__":
    unittest.main()
