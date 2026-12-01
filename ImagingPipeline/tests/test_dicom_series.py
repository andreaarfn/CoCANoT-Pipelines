import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, MRImageStorage, generate_uid

from ImagingPipeline.scripts import dicom_series as series


class SeriesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.study, self.series = generate_uid(), generate_uid()

    def make(self, folder, name, series_uid=None, sop=None):
        path = self.root / folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        meta = FileMetaDataset()
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        meta.MediaStorageSOPClassUID = MRImageStorage
        meta.MediaStorageSOPInstanceUID = sop or generate_uid()
        ds = FileDataset(str(path), {}, file_meta=meta, preamble=b"\0"*128)
        ds.StudyInstanceUID = self.study
        ds.SeriesInstanceUID = series_uid or self.series
        ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
        ds.SOPClassUID = MRImageStorage
        ds.Rows, ds.Columns, ds.BitsAllocated = 8, 8, 16
        ds.save_as(str(path), enforce_file_format=True)
        return path

    def test_split_and_overlapping_selection(self):
        a = self.make("OBJ_0001", "1.dcm")
        b = self.make("OBJ_0002", "2.dcm")
        self.make("OBJ_0002", "3.dcm", generate_uid())
        groups, _ = series.collect_series([self.root, a, b.parent])
        self.assertEqual(sorted(len(g) for g in groups), [1,2])
        group = next(g for g in groups if len(g)==2)
        self.assertEqual({i.path for i in group}, {a.resolve(),b.resolve()})
        self.assertEqual(sum(i.decoded for i in group), 256)

    def test_different_studies_not_combined(self):
        self.make("a", "1.dcm")
        self.study = generate_uid()
        self.make("b", "2.dcm")
        self.assertEqual(len(series.collect_series([self.root])[0]), 2)

    def test_conflicting_duplicate_rejected(self):
        uid = generate_uid()
        self.make("a", "1.dcm", sop=uid)
        self.make("b", "2.dcm", generate_uid(), sop=uid)
        with self.assertRaisesRegex(ValueError, "Conflicting"):
            series.collect_series([self.root])

    def test_failed_converter_leaves_no_active_images(self):
        from types import SimpleNamespace
        self.make("a", "1.dcm")
        self.make("b", "2.dcm")
        out = self.root / "converted"
        out.mkdir()
        groups, _ = series.collect_series([self.root / "a", self.root / "b"])
        def fake(command, **kwargs):
            target = Path(command[command.index("-o")+1])
            (target / "partial.nii.gz").write_bytes(b"bad")
            self.assertEqual(len(list(Path(command[-1]).iterdir())), 2)
            return SimpleNamespace(returncode=0, stdout="Warning: Missing images? incomplete")
        with patch.object(series, "require_memory"), patch.object(series, "require_disk"), patch.object(series.subprocess, "run", side_effect=fake):
            with self.assertRaisesRegex(RuntimeError, "No output"):
                series.convert_series(groups[0], out, "dcm2niix", "%p_%s")
        self.assertEqual(list(out.rglob("*.nii.gz")), [])

    def test_verified_retry_and_gradient_pair(self):
        import json
        import nibabel as nib
        import numpy as np
        from types import SimpleNamespace
        self.make("a", "1.dcm")
        self.make("b", "2.dcm")
        out = self.root / "converted"
        def fake(command, **kwargs):
            target = Path(command[command.index("-o")+1])
            nib.save(nib.Nifti1Image(np.zeros((4,4,4,2),dtype=np.int16),np.eye(4)),str(target/"dwi.nii.gz"))
            (target/"dwi.json").write_text(json.dumps({"PhaseEncodingDirection":"j"}))
            (target/"dwi.bval").write_text("0 1000\n")
            (target/"dwi.bvec").write_text("0 1\n0 0\n0 0\n")
            return SimpleNamespace(returncode=0,stdout="Done")
        sources=[self.root/"a",self.root/"b"]
        with patch.object(series, "require_memory"), patch.object(series, "require_disk"), patch.object(series.subprocess,"run",side_effect=fake) as run:
            self.assertEqual(series.convert_selection(sources,out,"dcm2niix","%p_%s"),0)
            self.assertEqual(series.convert_selection(sources,out,"dcm2niix","%p_%s"),0)
            other = self.root / "other" / "converted"
            self.assertEqual(series.convert_selection(sources, other, "dcm2niix", "%p_%s", reuse_roots=[out]), 0)
            run.assert_called_once()
            self.assertEqual(len(series.verified_selection(other)), 1)
            self.assertNotEqual(series.verified_selection(other)[0], series.verified_selection(out)[0])
        self.assertEqual(len(series.verified_selection(out)),1)
        series.verified_selection(out)[0].with_name("dwi.bvec").unlink()
        self.assertEqual(series.verified_selection(out),[])

if __name__=="__main__":
    unittest.main()
