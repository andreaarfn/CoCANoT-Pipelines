"""Regression tests for normal imaging bridge contention."""
import ast
import inspect
import threading
import unittest
from functools import wraps
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load_decorator():
    path = ROOT / "react_dashboard.py"
    module = ast.parse(path.read_text(encoding="utf-8"))
    node = next(n for n in module.body if isinstance(n, ast.FunctionDef) and n.name == "_imaging_serialized")
    namespace = {"wraps": wraps, "inspect": inspect}
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(path), "exec"), namespace)
    return namespace["_imaging_serialized"]


serialized = load_decorator()


class Bridge:
    def __init__(self):
        self._imaging_command_lock = threading.RLock()
        self._imaging_starting = False
        self.imaging_process = None
        self.calls = []

    def imaging_get_status(self):
        return {"process_running": self._imaging_starting or self.imaging_process is not None,
                "process_stages": {"prepare": "complete"}}

    @serialized(refresh=True)
    def refresh(self):
        self.calls.append("refresh")
        return {"raw_nifti_files": ["test.nii.gz"]}

    @serialized(idle=True, starting=True)
    def start(self):
        self.calls.append("start")
        self.imaging_process = object()
        return {"ok": True}

    @serialized(idle=True)
    def change_sources(self):
        return self.refresh()

    @serialized(starting=True)
    def nested_start(self):
        self.inner()
        return self._imaging_starting

    @serialized(starting=True)
    def inner(self):
        assert self._imaging_starting


class ImagingRequestLockTests(unittest.TestCase):
    def test_refresh_during_lock_returns_lightweight_state(self):
        bridge = Bridge()
        with bridge._imaging_command_lock:
            result = []
            t = threading.Thread(target=lambda: result.append(bridge.refresh()))
            t.start()
            t.join(timeout=2)
            self.assertFalse(t.is_alive())
            self.assertEqual(len(result), 1)
            self.assertTrue(result[0]["refresh_deferred"])
            self.assertEqual(bridge.calls, [])
        self.assertEqual(bridge.refresh()["raw_nifti_files"], ["test.nii.gz"])

    def test_command_conflict_is_not_exception_or_success(self):
        bridge = Bridge()
        with bridge._imaging_command_lock:
            result = []
            t = threading.Thread(target=lambda: result.append(bridge.start()))
            t.start()
            t.join(timeout=2)
            self.assertFalse(t.is_alive())
            self.assertEqual(len(result), 1)
            self.assertFalse(result[0]["ok"])
            self.assertTrue(result[0]["request_conflict"])
            self.assertEqual(bridge.calls, [])
        self.assertTrue(bridge.start()["ok"])

    def test_active_process_blocks_duplicate_start_and_full_refresh(self):
        bridge = Bridge()
        self.assertTrue(bridge.start()["ok"])
        self.assertTrue(bridge.start()["request_conflict"])
        self.assertTrue(bridge.refresh()["refresh_deferred"])
        self.assertEqual(bridge.calls, ["start"])

    def test_reentrant_source_mutation_can_return_full_state(self):
        bridge = Bridge()
        self.assertEqual(bridge.change_sources()["raw_nifti_files"], ["test.nii.gz"])

    def test_nested_start_restores_outer_starting_state(self):
        bridge = Bridge()
        self.assertTrue(bridge.nested_start())
        self.assertFalse(bridge._imaging_starting)


if __name__ == "__main__":
    unittest.main()
