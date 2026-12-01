import unittest
from ImagingPipeline.scripts.dwi_shells import describe_shells, resolve_shell_range


class ShellTests(unittest.TestCase):
    def test_compact_varied_single_shell(self):
        values = [0]*5 + [1450]*10 + [1500]*35 + [1550]*5
        result = describe_shells(values)
        self.assertEqual(result["kind"], "single_shell")
        self.assertEqual(result["recommended_range"], 110)
        self.assertEqual(result["weighted_count"], 50)
        self.assertEqual(result["shells"][0]["center"], 1500)
        with self.assertRaisesRegex(ValueError, "Confirm"):
            resolve_shell_range(result)
        self.assertEqual(resolve_shell_range(result, confirmed=True), 110)
        self.assertEqual(resolve_shell_range(result, "manual", 100, True), 100)

    def test_separated_shells_default(self):
        result = describe_shells([0,0,1000,1010,2000,2000])
        self.assertEqual(result["kind"], "multi_shell")
        self.assertEqual(resolve_shell_range(result), 50)

    def test_broad_chained_distribution_not_automatically_merged(self):
        result = describe_shells([0]+list(range(500,2001,25)))
        self.assertEqual(result["kind"], "uncertain")
        self.assertIsNone(result["recommended_range"])
        with self.assertRaises(ValueError):
            resolve_shell_range(result)

    def test_gap_conflict_and_low_shell(self):
        # A near-baseline group conflicts only when its gap is <= the tolerance.
        for values in ([0,1000,1050,1100,1180,1200], [0,50,60,70]):
            result = describe_shells(values)
            self.assertEqual(result["kind"], "uncertain")
        separated = describe_shells([0,60,70])
        self.assertEqual(separated["recommended_range"], 50)
        with self.assertRaisesRegex(ValueError, "baseline"):
            resolve_shell_range(separated, "manual", 60, True)
        result = describe_shells([0,100,100,1500])
        with self.assertRaisesRegex(ValueError, "baseline"):
            resolve_shell_range(result,"manual",150,True)
        self.assertEqual(resolve_shell_range(result,"manual",50,True),50)

    def test_manual_validation(self):
        result = describe_shells([0,1500,1500])
        for value in (True, 0, 251, 50.5, "100", None):
            with self.assertRaises(ValueError):
                resolve_shell_range(result, "manual", value, True)
        with self.assertRaises(ValueError):
            resolve_shell_range(result,"manual",100,False)

if __name__ == "__main__":
    unittest.main()
