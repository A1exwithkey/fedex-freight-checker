import json
import runpy
import sys
import unittest
from datetime import date, datetime
from pathlib import Path
from urllib.error import HTTPError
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
        pending = {**self.current, "status": "NEXT_WEEK_PENDING"}
        self.assertEqual(stage_next_week(self.config, pending, monday), (self.config, "NEXT_WEEK_PENDING"))
        for bad in ({"status": "NEED_REVIEW"}, {"status": "NEXT_WEEK_PENDING"}, self.current):
            with self.assertRaises(ValueError):
                stage_next_week(self.config, bad, monday)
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

    def test_eia_403_uses_official_workbook_but_does_not_stage_stale_week(self):
        build = source["build_payload"]
        fetch = Mock(side_effect=HTTPError(source["EIA_URL"], 403, "Forbidden", None, None))
        prices = [{"week_end_date": "2026-11-20", "usgc_price_usd_per_gallon": 4.028}]
        workbook = Mock(return_value=b"workbook")
        parse = Mock(return_value=prices)
        with patch.dict(source["load_eia_prices"].__globals__,
                        {"fetch_eia_workbook": workbook, "parse_eia_workbook": parse}):
            payload = build(0.03, as_of=date(2026, 12, 7), fetch_html=fetch)
        self.assertEqual(payload["sources"]["eia_weekly_usgc_jet_fuel"], source["EIA_XLS_URL"])
        self.assertEqual(payload["status"], "NEXT_WEEK_PENDING")
        self.assertIsNone(payload["fedex_fuel_rate_percent"])
        self.assertIsNone(payload["tool_fuel_rate_percent"])
        self.assertEqual(stage_next_week(self.config, payload, date(2026, 12, 7)),
                         (self.config, "NEXT_WEEK_PENDING"))
        workbook.assert_called_once_with()
        parse.assert_called_once_with(b"workbook")

    def test_http_403_does_not_retry_same_url_with_curl(self):
        fetch = watchdog["fetch_text"]
        urlopen = Mock(side_effect=HTTPError(source["EIA_URL"], 403, "Forbidden", None, None))
        curl = Mock()
        with patch.dict(fetch.__globals__, {"urlopen": urlopen, "fetch_text_with_curl": curl}):
            with self.assertRaises(HTTPError):
                fetch(source["EIA_URL"])
        curl.assert_not_called()

    def test_workbook_must_match_weekly_gulf_coast_series_units_and_dates(self):
        rows = [["Back to Contents", "Data 1"], ["Sourcekey", source["EIA_SOURCE_KEY"]],
                ["Date", source["EIA_XLS_TITLE"]], [46346.0, 4.028]]
        sheet = Mock(ncols=2, nrows=4)
        sheet.row_values.side_effect = lambda row: rows[row]
        sheet.row_types.return_value = [3, 2]
        sheet.cell_value.side_effect = lambda row, col: rows[row][col]
        book = Mock(datemode=0)
        book.sheet_by_name.return_value = sheet
        xlrd = Mock(XL_CELL_DATE=3, XL_CELL_NUMBER=2, XLRDError=ValueError)
        xlrd.open_workbook.return_value = book
        xlrd.xldate_as_datetime.return_value = datetime(2026, 11, 20)
        parse = source["parse_eia_workbook"]
        with patch.dict(sys.modules, {"xlrd": xlrd}):
            self.assertEqual(parse(b"fixture"), [{"week_end_date": "2026-11-20", "usgc_price_usd_per_gallon": 4.028}])
            rows[1][1] = "OTHER_SERIES"
            with self.assertRaisesRegex(ValueError, "series, frequency or units"):
                parse(b"fixture")
            rows[1][1] = source["EIA_SOURCE_KEY"]
            rows[2][1] = source["EIA_XLS_TITLE"].replace("Weekly", "Monthly")
            with self.assertRaisesRegex(ValueError, "series, frequency or units"):
                parse(b"fixture")
            rows[2][1] = source["EIA_XLS_TITLE"]
            rows[3][1] = float("nan")
            with self.assertRaisesRegex(ValueError, "date, order or price"):
                parse(b"fixture")

    def test_failed_eia_sources_surface_error(self):
        with patch.dict(source["load_eia_prices"].__globals__,
                        {"fetch_eia_workbook": Mock(side_effect=OSError("XLS unavailable"))}):
            with self.assertRaisesRegex(RuntimeError, "EIA HTML failed:.*official weekly XLS failed"):
                source["build_payload"](0.03, fetch_html=Mock(return_value="<html>Access denied</html>"))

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
        self.assertEqual(health["schedule_health"](verify(current, [version], html, self.today)), ("OK", "PENDING"))
        self.assertEqual(health["schedule_health"](verify(current, [version, future], html, self.today)),
                         ("OK", "NEED_REVIEW"))

    def test_schedule_contract_rejects_corrupt_rows_before_save(self):
        validate = watchdog["validate_fuel_schedule"]
        repo = Path(__file__).resolve().parents[1]
        config = watchdog["load_json"](repo / "vercel_app/data/rate_config.json")
        validate(config)
        current = watchdog["build_fuel_item"](self.current)
        for rows in (
            [current, current],
            [{**current, "end_date": "2026-12-07"}],
            [{**current, "default_fuel_rate": float("nan")}],
            [{**current, "default_fuel_rate": "0.515"}],
        ):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                validate({"fuel_schedule": rows})

    def test_health_check_falls_back_to_direct_eia_when_worker_blocked(self):
        health = runpy.run_path(str(Path(__file__).with_name("08_health_check.py")))
        load_ref = health["load_official_fuel_reference"]
        fake_direct = {"status": "OK", "fedex_apply_week": self.current["fedex_apply_week"]}
        with patch.dict(load_ref.__globals__, {
            "fetch_json": Mock(return_value={"status": "NEED_REVIEW", "note": "EIA 403"}),
            "runpy": Mock(run_path=Mock(return_value={"build_payload": Mock(return_value=fake_direct)})),
        }):
            ref, src, worker = load_ref(self.config, self.today)
        self.assertEqual(src, "direct_eia_fallback")
        self.assertEqual(ref["status"], "OK")
        self.assertEqual(worker["status"], "NEED_REVIEW")

        with patch.dict(load_ref.__globals__, {
            "fetch_json": Mock(return_value={"status": "NEED_REVIEW"}),
            "runpy": Mock(run_path=Mock(return_value={"build_payload": Mock(side_effect=RuntimeError("both blocked"))})),
        }):
            ref, src, _ = load_ref(self.config, self.today)
        self.assertEqual(src, "unavailable")
        self.assertEqual(ref["status"], "UNAVAILABLE")


if __name__ == "__main__":
    unittest.main()
