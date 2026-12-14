"""Regression tests for the desktop DWI picker without opening a GUI."""
import ast
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


def picker():
    # Extract the bridge method so the test does not initialize the dashboard.
    source = Path(__file__).resolve().parents[2] / "react_dashboard.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    method = next(n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef)
                  and n.name == "imaging_dwi_pick_file")
    namespace = {"webview": SimpleNamespace(FileDialog=SimpleNamespace(OPEN=1))}
    exec(compile(ast.Module(body=[method], type_ignores=[]), str(source), "exec"), namespace)
    return namespace["imaging_dwi_pick_file"]


class DwiPickerTests(unittest.TestCase):
    def test_all_filters_parse(self):
        from webview.util import parse_file_type
        for kind in ("image", "bval", "bvec", "metadata", "mask"):
            with self.subTest(kind=kind):
                window = Mock()
                window.create_file_dialog.return_value = ["/tmp/test"]
                result = picker()(SimpleNamespace(_window=window), kind)
                self.assertEqual(result, {"ok": True, "path": "/tmp/test"})
                filters = window.create_file_dialog.call_args.kwargs["file_types"]
                self.assertTrue(filters, "Unexpected fallback: invalid filter")
                for value in filters:
                    parse_file_type(value)

    def test_invalid_filter_falls_back(self):
        window = Mock()
        window.create_file_dialog.return_value = ["/tmp/test.bval"]
        with patch("webview.util.parse_file_type", side_effect=ValueError("invalid")):
            result = picker()(SimpleNamespace(_window=window), "bval")
        self.assertEqual(result["path"], "/tmp/test.bval")
        self.assertEqual(window.create_file_dialog.call_args.kwargs["file_types"], ())

    def test_dialog_rejection_retries_without_filters(self):
        window = Mock()
        window.create_file_dialog.side_effect = [ValueError("invalid"), ["/tmp/test.bvec"]]
        result = picker()(SimpleNamespace(_window=window), "bvec")
        self.assertEqual(result["path"], "/tmp/test.bvec")
        self.assertNotIn("file_types", window.create_file_dialog.call_args.kwargs)

    def test_cancel_and_error(self):
        window = Mock()
        window.create_file_dialog.return_value = None
        self.assertEqual(picker()(SimpleNamespace(_window=window), "bval"),
                         {"ok": True, "path": None})
        window.create_file_dialog.side_effect = RuntimeError("dialog unavailable")
        self.assertFalse(picker()(SimpleNamespace(_window=window), "bvec")["ok"])


if __name__ == "__main__":
    unittest.main()
