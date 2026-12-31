import runpy
import unittest
from pathlib import Path

policy = runpy.run_path(str(Path(__file__).resolve().parents[1]/'tools/managed_renewal.py'))
due = policy['managed_renewal_due']


class Renewal(unittest.TestCase):
    def test_all_minute_offsets(self):
        for phase in range(60):
            ticks = range(phase, 1800, 60)
            cutoff = 1800 - 90
            old = next(t for t in ticks if t >= cutoff)
            new = next(t for t in ticks if due(0, 1800, t))
            self.assertGreaterEqual(old, cutoff)
            self.assertLess(new + 30, cutoff)
            self.assertFalse(due(new + 30, 1800, new + 31))

    def test_locked_recheck(self):
        reuse = policy['reuse_after_lock']
        first = dict(saved_at=0)
        rotated = dict(saved_at=1600)
        self.assertTrue(reuse(first, first, lambda s: True, 1589))
        self.assertFalse(reuse(first, first.copy(), lambda s: True, 1590))
        self.assertTrue(reuse(first, rotated, lambda s: True, 1590))
        self.assertFalse(reuse(first, rotated, lambda s: False, 1590))

    def test_boundaries(self):
        self.assertFalse(due(100, 1800, 1689.999))
        self.assertTrue(due(100, 1800, 1690))
        for lifetime in (91, 120, 180, 240, 419, 420, 1800, 3600):
            self.assertFalse(due(100, lifetime, 100))
            self.assertTrue(due(100, lifetime, 100 + lifetime - 90))


if __name__ == '__main__':
    unittest.main()
