import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from ImagingPipeline import resource_manager as resources


class ImagingResourceTests(unittest.TestCase):
    def test_combined_cap_and_overlap(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dicom = root / "dicom"
            dicom.mkdir()
            a = dicom / "one.ima"
            a.write_bytes(b"a" * 6)
            nii = root / "scan.nii.gz"
            nii.write_bytes(b"b" * 3)
            nii.with_name("scan.json").write_bytes(b"c")
            with patch.object(resources, "SESSION_LIMIT_BYTES", 10):
                usage = resources.validate_selection([dicom, a], [nii, nii])
                self.assertEqual(usage["total_bytes"], 10)
                self.assertEqual(usage["dicom_bytes"], 6)
                self.assertEqual(usage["nifti_bytes"], 4)
                a.write_bytes(b"a" * 7)
                with self.assertRaisesRegex(ValueError, "session limit exceeded"):
                    resources.validate_selection([dicom], [nii])

    def test_missing_source_is_not_ignored(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(FileNotFoundError):
                resources.selection_usage([Path(tmp) / "missing"], [])

    def test_thread_budget(self):
        for cores, expected in [(1, 1), (2, 1), (4, 2), (8, 4), (64, 4)]:
            self.assertEqual(resources.thread_budget(cores), expected)

    def test_environment_does_not_mutate_parent(self):
        import os
        with patch.dict(os.environ, {"OMP_NUM_THREADS": "99"}):
            env = resources.processing_environment()
            self.assertEqual(os.environ["OMP_NUM_THREADS"], "99")
            self.assertEqual(env["OMP_NUM_THREADS"], str(resources.thread_budget()))
            self.assertEqual(env["OPENBLAS_NUM_THREADS"], env["OMP_NUM_THREADS"])


if __name__ == "__main__":
    unittest.main()
