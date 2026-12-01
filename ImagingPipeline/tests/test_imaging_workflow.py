"""Regression checks for the three-stage desktop imaging workflow."""
import ast
import unittest
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
SOURCE = (ROOT / "react_dashboard.py").read_text(encoding="utf-8")
MODULE = ast.parse(SOURCE)


class ImagingWorkflowTests(unittest.TestCase):
    def test_stale_correction_request_is_rejected_before_touching_sources(self):
        method = next(n for n in ast.walk(MODULE) if isinstance(n, ast.FunctionDef)
                      and n.name == "imaging_run_operation")
        method.decorator_list = []
        namespace = {"Any": Any}
        exec(compile(ast.Module(body=[method], type_ignores=[]), "<bridge>", "exec"), namespace)
        with self.assertRaisesRegex(ValueError, "Diffusion correction is currently disabled"):
            namespace["imaging_run_operation"](object(), {"operation": "dwi"})

    def test_frontend_has_three_processing_actions(self):
        frontend = (ROOT / "react_frontend/src/ImagingDashboard.jsx").read_text(encoding="utf-8")
        self.assertIn('step="3C"\n            title="Deface"', frontend)
        self.assertNotIn('step="3D"', frontend)
        self.assertNotIn('imaging_dwi_candidates', frontend)
        self.assertNotIn('runOperation("dwi")', frontend)

    def test_deface_uses_normal_worker(self):
        self.assertNotIn("IMAGING_DWI_DEFACER", SOURCE)
        self.assertNotIn("IMAGING_DWI_CORRECTOR", SOURCE)
        self.assertIn('str(IMAGING_DEFACER)', SOURCE)


if __name__ == "__main__":
    unittest.main()
