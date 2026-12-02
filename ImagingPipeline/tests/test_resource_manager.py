import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from ImagingPipeline import resource_manager as resources


class ImagingResourceTests(unittest.TestCase):
    def test_combined_size_and_overlap_without_cap(self):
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
                usage = resources.validate_selection([dicom], [nii])
                self.assertEqual(usage["total_bytes"], 11)
                self.assertFalse(usage["over_limit"])

    def test_missing_source_is_not_ignored(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(FileNotFoundError):
                resources.selection_usage([Path(tmp) / "missing"], [])

    def test_thread_budget(self):
        for cores, expected in [(1, 1), (2, 1), (4, 2), (8, 4), (64, 4)]:
            self.assertEqual(resources.thread_budget(cores), expected)

    def test_disk_reserve(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(resources.shutil, "disk_usage", return_value=type("Disk", (), {"free": resources.GIB})()):
                with self.assertRaisesRegex(RuntimeError, "Insufficient free disk"):
                    resources.require_disk(tmp, 1)

    def test_memory_reserve(self):
        import psutil
        total = 8 * resources.GIB
        available = 3 * resources.GIB
        memory = type("Memory", (), {"total": total, "available": available})()
        usable = available - resources.memory_reserve(total)
        with patch.object(psutil, "virtual_memory", return_value=memory), patch.object(resources.time, "sleep"):
            resources.require_memory(usable)
            with self.assertRaisesRegex(RuntimeError, "Insufficient available RAM.*reserved.*total"):
                resources.require_memory(usable + 1)

    def test_adaptive_reserve_bounds(self):
        self.assertEqual(resources.memory_reserve(4 * resources.GIB), 512 * resources.MIB)
        self.assertEqual(resources.memory_reserve(8 * resources.GIB), (8 * resources.GIB) // 10)
        self.assertEqual(resources.memory_reserve(16 * resources.GIB), resources.GIB)
        self.assertEqual(resources.memory_reserve(64 * resources.GIB), resources.GIB)

    def test_memory_recheck_allows_recovered_resources(self):
        import psutil
        from types import SimpleNamespace
        total = 16 * resources.GIB
        snapshots = [SimpleNamespace(total=total, available=2 * resources.GIB),
                     SimpleNamespace(total=total, available=4 * resources.GIB)]
        with patch.object(psutil, "virtual_memory", side_effect=snapshots) as probe, patch.object(resources.time, "sleep") as wait:
            resources.require_memory(2 * resources.GIB)
            self.assertEqual(probe.call_count, 2)
            wait.assert_called_once_with(1)

    def test_memory_recheck_is_bounded_and_blocks_impossible_jobs(self):
        import psutil
        from types import SimpleNamespace
        total = 8 * resources.GIB
        memory = SimpleNamespace(total=total, available=resources.GIB)
        with patch.object(psutil, "virtual_memory", return_value=memory) as probe, patch.object(resources.time, "sleep") as wait:
            with self.assertRaises(RuntimeError):
                resources.require_memory(2 * resources.GIB)
            self.assertEqual(probe.call_count, 3)
            self.assertEqual(wait.call_count, 2)
            probe.reset_mock()
            wait.reset_mock()
            with self.assertRaises(RuntimeError):
                resources.require_memory(total)
            probe.assert_called_once()
            wait.assert_not_called()

    def test_nifti_estimate_uses_decoded_dimensions(self):
        import nibabel as nib
        import numpy as np
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "synthetic.nii.gz"
            nib.save(nib.Nifti1Image(np.zeros((5, 6, 7, 8), dtype=np.int16), np.eye(4)), str(path))
            self.assertEqual(resources.decoded_nifti_bytes(path), 5 * 6 * 7 * 8 * 8)
            with patch.object(resources, "require_memory") as memory, patch.object(resources, "require_disk"):
                resources.check_nifti_job(path, tmp, "deface")
                memory.assert_called_once_with(4 * 5 * 6 * 7 * 8 * 8 + 256 * resources.MIB)
            with patch.object(resources, "require_memory") as memory, patch.object(resources, "require_disk"):
                resources.check_nifti_job(path, tmp, "scrub")
                memory.assert_called_once_with(320 * resources.MIB)

    def test_monitored_memory_admission_uses_live_headroom_not_estimate(self):
        import os
        from types import SimpleNamespace
        with patch.dict(os.environ, {resources.MONITORED_MEMORY_ENV: "1"}), patch.object(
            resources, "available_memory", return_value=SimpleNamespace(total=16*resources.GIB, available=4*resources.GIB)):
            resources.require_memory(12*resources.GIB)

    def test_startup_threshold_and_retry(self):
        from types import SimpleNamespace
        total = 16*resources.GIB
        low = SimpleNamespace(total=total, available=resources.GIB)
        high = SimpleNamespace(total=total, available=3*resources.GIB)
        with patch.object(resources, "available_memory", side_effect=[low, high]), patch.object(resources.time, "sleep") as wait:
            self.assertIs(resources.require_startup_memory(), high)
            wait.assert_called_once_with(1)
        with patch.object(resources, "available_memory", return_value=low), patch.object(resources.time, "sleep"):
            with self.assertRaisesRegex(RuntimeError, "Low available RAM"):
                resources.require_startup_memory()

    def test_monitor_sustained_low_recovery_and_critical(self):
        from types import SimpleNamespace
        total = 16*resources.GIB
        def sample(percent):
            return SimpleNamespace(total=total, available=int(total*percent/100))
        watch = resources.MemoryWatch()
        self.assertEqual(watch.observe(sample(25)), "ok")
        self.assertEqual(watch.observe(sample(9)), "warning")
        self.assertEqual(watch.observe(sample(8)), "low")
        self.assertEqual(watch.observe(sample(12)), "recovered")
        self.assertEqual(watch.observe(sample(9)), "warning")
        self.assertEqual(watch.observe(sample(8)), "low")
        self.assertEqual(watch.observe(sample(7)), "sustained_low")
        self.assertEqual(watch.observe(sample(4)), "critical")
        self.assertAlmostEqual(watch.minimum_fraction, .04, places=7)

    def test_environment_does_not_mutate_parent(self):
        import os
        with patch.dict(os.environ, {"OMP_NUM_THREADS": "99"}):
            env = resources.processing_environment()
            self.assertEqual(os.environ["OMP_NUM_THREADS"], "99")
            self.assertEqual(env["OMP_NUM_THREADS"], str(resources.thread_budget()))
            self.assertEqual(env["OPENBLAS_NUM_THREADS"], env["OMP_NUM_THREADS"])


if __name__ == "__main__":
    unittest.main()
