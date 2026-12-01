"""Regression tests for shared patient summary loading, without launching the UI."""
import ast
import json
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

ROOT = Path(__file__).resolve().parents[2]


def bridge_methods():
    tree = ast.parse((ROOT / "react_dashboard.py").read_text(encoding="utf-8"))
    names = {"metadata_get_patient", "video_get_patient_exports"}
    methods = [node for node in ast.walk(tree) if isinstance(node, ast.FunctionDef) and node.name in names]
    assert len(methods) == 2
    namespace = {"Any": Any, "Path": Path, "json": json, "normalize_patient_id": str}
    exec(compile(ast.Module(body=methods, type_ignores=[]), str(ROOT / "react_dashboard.py"), "exec"), namespace)
    return namespace


class PatientSummaryLoadingTests(unittest.TestCase):
    def setUp(self):
        self.methods = bridge_methods()
        self.bridge = MagicMock()
        self.bridge.get_site_id.return_value = "TEST"
        self.bridge._resolve_existing_patient_id.side_effect = str
        self.bridge.repository.patient_summary.return_value = {
            "Clinical": [{"record_id": "test-clinical", "dictionary_version": "1.0",
                          "metadata": {"Test": "saved"}}],
            "Surgical": [], "Imaging": [], "Electrophysiology": [],
        }
        self.bridge._dictionary_context.return_value = ({}, [], MagicMock())
        self.bridge._normalize_metadata_values.side_effect = lambda values, rules: values
        self.bridge.video_get_patient_exports.return_value = []

    def summary(self):
        return self.methods["metadata_get_patient"](self.bridge, "TEST", "001")

    def test_no_video_rows_does_not_require_video_dictionary(self):
        conn = self.bridge._video_records_connection.return_value.__enter__.return_value
        conn.execute.return_value.fetchall.return_value = []
        self.bridge._dictionary_context.side_effect = KeyError("Video")
        self.assertEqual(self.methods["video_get_patient_exports"](self.bridge, "001"), [])
        self.bridge._dictionary_context.assert_not_called()

    def test_video_failure_does_not_hide_other_records(self):
        self.bridge.video_get_patient_exports.side_effect = RuntimeError("test")
        result = self.summary()
        self.assertEqual(len(result["clinical"]), 1)
        self.assertIn("Video", result["unavailable_sections"])
        self.assertTrue(result["load_warnings"])

    def test_missing_historical_dictionary_preserves_stored_values(self):
        self.bridge._dictionary_context.side_effect = FileNotFoundError("test")
        result = self.summary()
        self.assertEqual(result["clinical"][0]["metadata"], {"Test": "saved"})
        self.assertTrue(result["load_warnings"])

    def test_rules_loaded_once_per_dictionary_and_table(self):
        self.bridge.repository.patient_summary.return_value["Clinical"] *= 3
        self.assertEqual(len(self.summary()["clinical"]), 3)
        self.bridge._dictionary_context.assert_called_once_with("Clinical", "1.0")

    def test_existing_video_visible_without_dictionary(self):
        with tempfile.TemporaryDirectory() as tmp:
            conn = self.bridge._video_records_connection.return_value.__enter__.return_value
            conn.execute.return_value.fetchall.return_value = [{
                "record_id": "test-video", "file_path": str(Path(tmp) / "video.mp4"),
                "created_at": "", "linked_table": "", "linked_record_id": "",
                "metadata_json": '{"Video ID": "VID-001"}',
            }]
            self.bridge._dictionary_context.side_effect = KeyError("Video")
            rows = self.methods["video_get_patient_exports"](self.bridge, "001")
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["metadata"]["Video ID"], "VID-001")
            self.assertEqual(rows[0]["review_status"], "Needs Review")


if __name__ == "__main__":
    unittest.main()
