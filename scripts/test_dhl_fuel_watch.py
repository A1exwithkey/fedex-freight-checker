import unittest

from dhl_fuel_watch import parse_schedule, sync_schedule


def page(*rows):
    data = "".join(f"<tr><td>{period}</td><td><div>{rate}</div></td></tr>" for period, rate in rows)
    return f"""<div id="fuel_surcharge" role="tabpanel">
      <table><tr><th>生效日期</th><th>附加费</th></tr>{data}</table>
      <table><tr><td>至少</td><td>但低於</td><td>附加费</td></tr></table>
    </div>"""


class DhlFuelTest(unittest.TestCase):
    def test_cross_year_and_next_week(self):
        body = page(("1月 4-10, 2027", "37.75%"), ("12月 28, 2026-1月 3, 2027", "39.25%"))
        self.assertEqual(parse_schedule(body), [
            {"start": "2026-12-28", "end": "2027-01-03", "rate": .3925},
            {"start": "2027-01-04", "end": "2027-01-10", "rate": .3775},
        ])

    def test_rejects_missing_wrong_or_discontinuous_tables(self):
        for body in [
            "<title>404</title>",
            page(("1月 4-9, 2027", "37.75%")),
            page(("1月 4-10, 2027", "NaN")),
            page(("1月 4-10, 2027", "37.75%"), ("1月 18-24, 2027", "39.25%")),
        ]:
            with self.subTest(body=body), self.assertRaises(ValueError):
                parse_schedule(body)

    def test_sync_schedule_merges_idempotently_and_caps_four_weeks(self):
        initial_weeks = [
            {"start": "2026-12-14", "end": "2026-12-20", "rate": 0.41},
            {"start": "2026-12-21", "end": "2026-12-27", "rate": 0.4175},
            {"start": "2026-12-28", "end": "2027-01-03", "rate": 0.3925},
        ]
        payload, changed = sync_schedule(None, initial_weeks)
        self.assertTrue(changed)
        self.assertEqual(payload["fuel_buffer_rate"], 0.03)
        self.assertFalse(sync_schedule(payload, initial_weeks)[1])

        incoming = [
            {"start": "2027-01-04", "end": "2027-01-10", "rate": 0.3775},
            {"start": "2027-01-11", "end": "2027-01-17", "rate": 0.3825},
        ]
        updated, changed2 = sync_schedule(payload, incoming)
        self.assertTrue(changed2)
        self.assertEqual([w["start"] for w in updated["weeks"]], [
            "2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11",
        ])

    def test_sync_schedule_rejects_invalid_incoming(self):
        for bad in (
            [],
            [{"start": "2027-01-05", "end": "2027-01-11", "rate": 0.38}],
            [{"start": "2027-01-04", "end": "2027-01-10", "rate": 0}],
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                sync_schedule(None, bad)
