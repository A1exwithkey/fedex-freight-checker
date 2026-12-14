import json
import runpy
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import Mock, patch


watchdog = runpy.run_path(str(Path(__file__).with_name("09_sync_fuel_config_from_worker.py")))
sync_config = watchdog["sync_config"]
stage_next_week = watchdog["stage_next_week"]
main = watchdog["main"]
source = runpy.run_path(str(Path(__file__).with_name("06_check_fedex_fuel_official_sources.py")))


class FuelWatchdogTest(unittest.TestCase):
    def setUp(self):
        self.config = {"fuel_effective_label": "2026-11-23 至 2026-11-29", "default_fuel_rate": 0.515,
                       "fedex_fuel_rate": 0.485, "fuel_buffer_rate": 0.03,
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

    def test_staging_uses_correct_eia_week_without_activating_it(self):
        html = ("<tr><td class='B6'>&nbsp;&nbsp;2026-Nov</td>"
                "<td class='B5'>11/20&nbsp;</td><td class='B3'>4.028&nbsp;</td>"
                "<td class='B5'>11/27&nbsp;</td><td class='B3'>3.406&nbsp;</td></tr>")
        sunday = date(2026, 12, 6)
        monday = date(2026, 12, 7)
        config, _ = sync_config(self.config, self.current, sunday)
        next_payload = source["build_payload"](0.03, as_of=monday, html=html)
        staged, status = stage_next_week(config, next_payload, monday)

        self.assertEqual(status, "STAGED")
        self.assertEqual(next_payload["latest_eia_price"]["week_end_date"], "2026-11-27")
        self.assertEqual({k: v for k, v in staged.items() if k != "fuel_schedule"},
                         {k: v for k, v in config.items() if k != "fuel_schedule"})
        self.assertEqual(staged["fuel_schedule"][-1]["start_date"], "2026-12-07")
        self.assertAlmostEqual(staged["fuel_schedule"][-1]["default_fuel_rate"], 0.4625)
        self.assertEqual(stage_next_week(staged, next_payload, monday)[1], "UNCHANGED")
        self.assertFalse(sync_config(staged, self.current, sunday)[1])
        self.assertEqual(sync_config(staged, next_payload, monday), (staged, False))
        self.assertEqual(watchdog["published_week"](staged, monday)["default_fuel_rate"], 0.4625)
        clock = Mock(wraps=datetime)
        clock.now.return_value = datetime(2026, 12, 7, 0, 1)
        fetch = Mock()
        with patch.dict(main.__globals__, {"datetime": clock, "load_json": Mock(return_value=staged), "fetch_text": fetch}):
            self.assertEqual(main(skip_if_current=True), 0)
        fetch.assert_not_called()

    def test_staging_missing_week_or_invalid_rates_does_not_overwrite(self):
        monday = date(2026, 12, 7)
        self.assertEqual(stage_next_week(self.config, self.current, monday), (self.config, "NEXT_WEEK_PENDING"))
        invalid = {**self.current, "tool_fuel_rate_percent": 0}
        with self.assertRaisesRegex(ValueError, "invalid or inconsistent"):
            stage_next_week(self.config, invalid, date(2026, 11, 30))

    def test_worker_outage_uses_current_eia_only(self):
        clock = Mock(wraps=datetime)
        clock.now.return_value = datetime(2026, 12, 1)
        html = ("<tr><td class='B6'>&nbsp;&nbsp;2026-Nov</td>"
                "<td class='B5'>11/20&nbsp;</td><td class='B3'>4.028&nbsp;</td></tr>")
        save = Mock()
        with patch.dict(main.__globals__, {"datetime": clock, "load_json": Mock(return_value=self.config),
                        "fetch_text": Mock(side_effect=[RuntimeError(), html]), "save_json": save}):
            main(skip_if_current=True)
        self.assertEqual(save.call_args.args[1]["fuel_effective_label"], self.current["fedex_apply_week"]["label"])

    def test_deployed_schedule_not_stale_rendered_text(self):
        health = runpy.run_path(str(Path(__file__).with_name("08_health_check.py")))
        current, _ = sync_config(self.config, self.current, self.today)
        current["fuel_effective_label"] = self.config["fuel_effective_label"]
        version = {"start": "2026-11-30", "end": None, "sha256": "example"}
        html = ('data-fuel-versions="2026-11-30:2026-12-06:48.50%:51.50%" '
                'data-demand-versions="2026-11-30::example"')
        verify = health["verify_schedules"]
        self.assertTrue(all(r.ok for r in verify(current, [version], html, self.today)))
        future = {**version, "start": "2026-12-07"}
        self.assertFalse(all(r.ok for r in verify(current, [version, future], html, self.today)))
        self.assertFalse(all(r.ok for r in verify(current, [version], html, date(2026, 12, 6))))


if __name__ == "__main__":
    unittest.main()
