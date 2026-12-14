"""Synthetic gradient-only tests; no patient data or FSL execution."""
import unittest
from ImagingPipeline.scripts.dwi_import import plan_correction


def acquisition(key, direction, count):
    return {"value": key, "classification": "diffusion", "primary_ready": True,
            "phase_encoding": direction, "readout_time": 0.06, "volumes": count,
            "b_values": [0]+[1000]*(count-1),
            "b_vectors": [[0]+[1]*(count-1), [0]*count, [0]*count],
            "b0_indices": [0], "references": [], "joint_candidates": []}


class JointPlanTests(unittest.TestCase):
    def setUp(self):
        self.ap = acquisition("ap", "j-", 3)
        self.pa = acquisition("pa", "j", 4)
        ref = {"value": "pa", "classification": "diffusion",
               "requires_b0_confirmation": False}
        self.ap["references"] = [ref]
        self.ap["joint_candidates"] = [ref]
        self.rows = [self.ap, self.pa]

    def test_joint_order(self):
        result = plan_correction(self.rows, "ap", "topup_eddy_joint", "pa",
                                 confirm_joint=True)
        self.assertEqual(result["index"], [1,1,1,2,2,2,2])
        self.assertEqual(result["bvals"], [0,1000,1000,0,1000,1000,1000])
        self.assertEqual(result["bvecs"][0], [0,1,1,0,1,1,1])
        self.assertEqual(result["acqparams"], [[0,-1,0,0.06],[0,1,0,0.06]])
        self.assertEqual(result["volume_map"][3]["source"], "pa")
        self.assertEqual(result["volume_map"][3]["source_index"], 0)
        self.assertEqual(result["volume_count"], 7)
        self.assertEqual(result["status"], "configuration_only")

    def test_joint_requires_confirmation(self):
        with self.assertRaises(ValueError):
            plan_correction(self.rows, "ap", "topup_eddy_joint", "pa")

    def test_reject_noneligible_joint(self):
        self.ap["joint_candidates"] = []
        with self.assertRaises(ValueError):
            plan_correction(self.rows, "ap", "topup_eddy_joint", "pa",
                            confirm_joint=True)

    def test_single_keeps_primary_only(self):
        result = plan_correction(self.rows, "ap", "topup_eddy", "pa")
        self.assertEqual(result["index"], [1,1,1])
        self.assertEqual(len(result["topup_inputs"]), 2)
        self.assertFalse(result["joint_correction"])

    def test_eddy_only(self):
        result = plan_correction(self.rows, "ap", "eddy_only")
        self.assertEqual(result["index"], [1,1,1])
        self.assertEqual(result["topup_inputs"], [])

    def test_reject_bad_gradients(self):
        self.pa["b_vectors"][0] = [0, 0, 0, 0]
        with self.assertRaises(ValueError):
            plan_correction(self.rows, "ap", "topup_eddy_joint", "pa",
                            confirm_joint=True)


if __name__ == "__main__":
    unittest.main()
