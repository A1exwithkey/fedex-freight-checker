import json
import unittest
from datetime import date
from unittest.mock import patch

import demand_watchdog as demand


SCHEDULE = json.loads(demand.OUTPUT.read_text())
CURRENT = next(row for row in SCHEDULE if row["start"] == "2026-12-14")
TODAY = date(2026, 12, 14)


class DemandTest(unittest.TestCase):
    def setUp(self):
        self.table = "\n".join([
            "Demand Surcharge (Chinese Mainland)", "Effective from December 14, 2026",
            "Export/ImportOne#", "Surcharge per kg* (in RMB)",
            "Export shipments from ImportOne# shipments to", "Chinese Mainland to Chinese Mainland from",
            *[name + (" Priority^ 3.2 Economy^^ 2.1" if code in demand.SPLIT else " 0") + " 9.9"
              for name, code in demand.REGIONS.items()],
        ])
        self.notes = "* Minimum of RMB 1.8 per shipment applies ^ Priority test 5. Asia"

    def test_export_only(self):
        with patch.object(demand, "RULES_SHA", demand.hashlib.sha256(b"prioritytest").hexdigest()):
            row = demand.parse_table(self.table, self.notes)
            self.assertEqual(row["rates"]["LAC"], {"ip": 3.2, "ie": 2.1})
            self.assertEqual(row["rates"]["INDIA"], {"ip": 0, "ie": 0})
            for invalid in ["RMB", "Economy^^", "Mexico", "Vietnam", "ImportOne# shipments to"]:
                with self.assertRaises(ValueError):
                    demand.parse_table(self.table.replace(invalid, ""), self.notes)
            with self.assertRaises(ValueError):
                demand.parse_table(self.table, self.notes.replace("Minimum", "Missing"))
        with self.assertRaisesRegex(ValueError, "regional coverage"):
            demand.parse_table(self.table, self.notes)

    def test_no_rollback_or_conflict(self):
        self.assertEqual(demand.merge(SCHEDULE, [CURRENT], TODAY), SCHEDULE)
        with self.assertRaises(ValueError):
            demand.merge(SCHEDULE, [{**CURRENT, "minimum": 0}], TODAY)
        with self.assertRaises(ValueError):
            demand.merge([], [{**CURRENT, "end": "2026-12-20"},
                              {**CURRENT, "start": "2026-12-22"}], TODAY)
        with self.assertRaises(ValueError):
            demand.merge([CURRENT], [{**CURRENT, "start": "2026-12-21", "end": "2026-12-25"}],
                         date(2026, 12, 26))

    def test_discovery(self):
        index = f'<a href="{CURRENT["url"]}">new</a><a href="{CURRENT["url"]}">same</a>'
        index += '<a href="https://example.org/other.pdf">not official</a>'
        with patch.object(demand, "download", side_effect=[index.encode(), b"sample"]) as fetch, \
                patch.object(demand, "extract", return_value=CURRENT):
            self.assertEqual(demand.discover([CURRENT], TODAY), [CURRENT])
            self.assertEqual(fetch.call_count, 2)
        with patch.object(demand, "download", return_value=b"permission denied"):
            with self.assertRaises(ValueError):
                demand.discover([CURRENT], TODAY)
        chinese = index.replace("-en-cn.pdf", "-zh-cn.pdf").encode()
        with patch.object(demand, "download", side_effect=[ValueError("unavailable"), chinese]):
            self.assertEqual(demand.discover_links(), [CURRENT["url"]])
        with self.assertRaises(ValueError):
            demand.extract(CURRENT["url"], b"permission denied")
