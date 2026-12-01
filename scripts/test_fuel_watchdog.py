import runpy
import unittest
from datetime import date
from pathlib import Path


sync_config = runpy.run_path(str(Path(__file__).with_name("09_sync_fuel_config_from_worker.py")))["sync_config"]


class FuelWatchdogTest(unittest.TestCase):
    def setUp(self):
        self.config = {"fuel_effective_label": "2026-11-23 至 2026-11-29", "default_fuel_rate": 0.52,
                       "default_exchange_rate": 6.5}
        self.current = {
            "status": "OK",
            "fedex_apply_week": {"start_date": "2026-11-30", "end_date": "2026-12-06",
                                 "label": "2026-11-30 至 2026-12-06"},
            "fedex_fuel_rate_percent": 48.5,
            "fuel_buffer_percent": 3,
            "tool_fuel_rate_percent": 51.5,
        }
        self.today = date(2026, 12, 1)

    def test_updates_current_week_idempotently(self):
        updated, changed = sync_config(self.config, self.current, self.today)
        self.assertTrue(changed)
        self.assertEqual(updated["default_exchange_rate"], 6.5)
        self.assertEqual(updated["default_fuel_rate"], 0.515)
        self.assertFalse(sync_config(updated, self.current, self.today)[1])

    def test_rejects_stale_future_invalid_and_rollback(self):
        for day in (date(2026, 11, 29), date(2026, 12, 7)):
            with self.assertRaisesRegex(ValueError, "current Beijing week"):
                sync_config(self.config, self.current, day)
        with self.assertRaisesRegex(ValueError, "inconsistent"):
            sync_config(self.config, {**self.current, "tool_fuel_rate_percent": 30}, self.today)
        with self.assertRaisesRegex(ValueError, "newer fuel week"):
            sync_config({**self.config, "fuel_effective_label": "2026-12-07 至 2026-12-13"},
                        self.current, self.today)


if __name__ == "__main__":
    unittest.main()
