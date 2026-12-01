"""Exercise the real restoration method without importing the desktop GUI."""
import ast
import unittest
from pathlib import Path
from types import SimpleNamespace


class StageStatusTests(unittest.TestCase):
    def test_failed_or_stopped_stage_is_preserved(self):
        tree = ast.parse((Path(__file__).resolve().parents[2] / "react_dashboard.py").read_text(encoding="utf-8"))
        method = next(n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == "_sync_imaging_stage_state_from_disk")
        method.decorator_list = []
        module = ast.Module(body=[method], type_ignores=[])
        ns = {"Any": object}
        exec(compile(module, "<restore>", "exec"), ns)
        config = SimpleNamespace(imaging=SimpleNamespace(derivatives_dir="derivatives", bids_output_dir="bids"))
        for stage, failure in (("scrub", "failed"), ("scrub", "stopped"), ("deface", "failed"), ("deface", "stopped")):
            with self.subTest(stage=stage, failure=failure):
                saved = {"prepare": "complete", "scrub": "complete" if stage=="deface" else failure, "deface": failure if stage=="deface" else "not_started"}
                fake = SimpleNamespace(imaging_process=None, dicom_input_paths=["dicom"],
                    _process_running=lambda p: False, _imaging_stage_paths=lambda c: {"pipeline_state":"state"},
                    _load_imaging_pipeline_state=lambda p: {"selection_signature":"same","derivatives_dir":"derivatives","final_output_dir":"bids","stages":saved},
                    _imaging_selection_signature=lambda: "same", _verify_prepare_outputs=lambda s: True,
                    _verify_scrub_outputs=lambda s: stage=="deface", _verify_deface_outputs=lambda s: False)
                ns["_sync_imaging_stage_state_from_disk"](fake, config)
                self.assertEqual(fake.imaging_stage_state[stage], failure)
                self.assertEqual(fake.imaging_stage_state["prepare"], "complete")


if __name__ == "__main__":
    unittest.main()
