import gzip
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import nibabel as nib
import numpy as np
from nibabel.arrayproxy import ArrayProxy
from ImagingPipeline.scripts import scrub_nifti_header as scrub


class StreamingScrubTests(unittest.TestCase):
    def test_preserves_raw_voxels_scaling_and_geometry(self):
        for cls in (nib.Nifti1Image, nib.Nifti2Image):
            for extension in (".nii", ".nii.gz"):
                for endian in ("<", ">"):
                    with self.subTest(cls=cls.__name__, extension=extension, endian=endian), tempfile.TemporaryDirectory() as tmp:
                        source = Path(tmp) / ("input" + extension)
                        output = Path(tmp) / ("output" + extension)
                        data = np.arange(5*6*7*4, dtype=np.int16).reshape(5,6,7,4)
                        affine = np.diag([2., 3., 4., 1.])
                        header = cls.header_class(endianness=endian)
                        header.set_data_dtype(np.int16)
                        img = cls(data, affine, header=header)
                        img.set_qform(affine, code=1)
                        img.set_sform(affine, code=2)
                        img.header.set_zooms((2.,3.,4.,1.5))
                        img.header.set_xyzt_units("mm", "sec")
                        img.header.set_slope_inter(2.5, -8)
                        img.header["descrip"] = b"synthetic identifying text"
                        img.header.extensions.append(nib.nifti1.Nifti1Extension(6, b"synthetic identifying extension"))
                        nib.save(img, str(source))
                        with patch.object(ArrayProxy, "__array__", side_effect=AssertionError("Full array read forbidden")), patch.object(scrub, "STREAM_CHUNK_BYTES", 31):
                            digest = scrub.scrub_nifti_header(source, output)
                            scrub.verify_nifti(source, output, digest)
                        original, result = nib.load(str(source)), nib.load(str(output))
                        np.testing.assert_array_equal(original.dataobj.get_unscaled(), result.dataobj.get_unscaled())
                        np.testing.assert_array_equal(original.get_fdata(), result.get_fdata())
                        self.assertEqual(result.header.get_zooms(), original.header.get_zooms())
                        self.assertFalse(result.header.extensions)
                        self.assertEqual(bytes(result.header["descrip"]).strip(b"\0"), b"")

    def test_truncated_input_does_not_publish(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source_dir = root / "input"
            source_dir.mkdir()
            source = source_dir / "image.nii"
            out = root / "scrubbed"
            nib.save(nib.Nifti1Image(np.ones((5,6,7,4), dtype=np.int16), np.eye(4)), str(source))
            with source.open("r+b") as handle:
                handle.truncate(source.stat().st_size - 20)
            with patch.object(scrub, "check_nifti_job"):
                with self.assertRaisesRegex(ValueError, "Truncated"):
                    scrub.process_one_file(source, source_dir, out, False)
            self.assertEqual(list(out.rglob("*.nii")), [])
            self.assertEqual(list(out.rglob("*.json")), [])

    def test_valid_existing_pair_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "source.nii.gz"
            out = root / "scrubbed"
            nib.save(nib.Nifti1Image(np.zeros((4,5,6), dtype=np.int16), np.eye(4)), str(source))
            with patch.object(scrub, "check_nifti_job"):
                self.assertEqual(scrub.process_one_file(source, root, out, False), "processed")
                self.assertEqual(scrub.process_one_file(source, root, out, False), "skipped")


if __name__ == "__main__":
    unittest.main()
