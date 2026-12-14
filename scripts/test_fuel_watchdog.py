import json
import runpy
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import Mock, patch


watchdog = runpy.run_path(str(Path(__file__).with_name("09_sync_fuel_config_from_worker.py")))
sync_config = watchdog["sync_config"]
main = watchdog["main"]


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

    def test_scheduled_run_skips_fetch_for_published_beijing_week(self):
        clock = Mock(wraps=datetime)
        clock.now.return_value = datetime(2026, 11, 30, 0, 5)
        current = {**self.config, "fuel_effective_label": self.current["fedex_apply_week"]["label"]}
        fetch = Mock()
        with patch.dict(main.__globals__, {"datetime": clock, "load_json": Mock(return_value=current), "fetch_text": fetch}):
            self.assertEqual(main(skip_if_current=True), 0)
        fetch.assert_not_called()
        clock.now.assert_called_once_with(watchdog["BEIJING"])

    def test_missing_week_retries_and_manual_checks_current_week(self):
        clock = Mock(wraps=datetime)
        clock.now.return_value = datetime(2026, 12, 1, 8, 23)
        current, _ = sync_config(self.config, self.current, self.today)
        for config, scheduled, writes in [(self.config, True, 1), (current, False, 0)]:
            with self.subTest(scheduled=scheduled):
                fetch = Mock(return_value=json.dumps(self.current))
                save = Mock()
                with patch.dict(main.__globals__, {"datetime": clock, "load_json": Mock(return_value=config),
                                                   "fetch_text": fetch, "save_json": save}):
                    self.assertEqual(main(skip_if_current=scheduled), 0)
                self.assertEqual(fetch.call_count, 1)
                self.assertEqual(save.call_count, writes)


if __name__ == "__main__":
    unittest.main()
