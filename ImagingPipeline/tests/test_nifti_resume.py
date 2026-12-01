import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ImagingPipeline.scripts import nifti_resume as resume


class ResumeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.source = self.root / "raw" / "a.nii"
        self.source.parent.mkdir()
        self.source.write_bytes(b"synthetic-image")
        self.prior = self.root / "old" / "nifti-file-001" / "a.nii"
        self.prior.parent.mkdir(parents=True)
        self.prior.write_bytes(self.source.read_bytes())
        self.converted = self.root / "current" / "converted_nifti"
        self.logs = []

    def test_reuse_legacy_upload_and_retry(self):
        with patch.object(resume, "require_disk"):
            counts = resume.prepare_uploaded([self.source], self.converted, [self.root/"old"], False, self.logs.append)
            self.assertEqual(counts, {"processed":0,"skipped":1,"failed":0})
            self.assertTrue(resume.selection_matches([self.source], self.converted, exact=True))
            counts = resume.prepare_uploaded([self.source], self.converted, [], False, self.logs.append)
            self.assertEqual(counts["skipped"],1)
        self.assertIn("reused verified", self.logs[0])

    def test_different_gradients_not_reused(self):
        self.source.with_suffix(".bval").write_text("0 1000")
        self.prior.with_suffix(".bval").write_text("0 2000")
        with patch.object(resume, "require_disk"):
            counts = resume.prepare_uploaded([self.source], self.converted, [self.root/"old"], False, self.logs.append)
        self.assertEqual(counts["processed"], 1)
        self.assertEqual((self.converted/"nifti-file-001"/"a.bval").read_text(), "0 1000")

    def test_missing_or_extra_sidecar_does_not_match(self):
        self.prior.with_suffix(".bvec").write_text("0 1")
        self.assertFalse(resume.matching_bundle(self.source, self.prior))

    def test_modified_current_bundle_not_silently_skipped(self):
        with patch.object(resume, "require_disk"):
            resume.prepare_uploaded([self.source], self.converted, [], False, self.logs.append)
            self.source.write_bytes(b"changed-image")
            counts = resume.prepare_uploaded([self.source], self.converted, [], False, self.logs.append)
            self.assertEqual(counts["failed"], 1)
            self.assertEqual(counts["skipped"], 0)

    def test_overlapping_selection_counts_once(self):
        with patch.object(resume, "require_disk"):
            counts = resume.prepare_uploaded([self.source, self.source.parent], self.converted, [], False, self.logs.append)
        self.assertEqual(counts["processed"], 1)

if __name__ == "__main__":
    unittest.main()
