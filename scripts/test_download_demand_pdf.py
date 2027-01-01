import unittest
from datetime import date, datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import download_demand_pdf as job


PDF_URL = "https://www.fedex.com/content/dam/fedex/international/rates/fedex-ds-2026-dec14-638-zh-cn.pdf"
INDEX = f'<a href="{PDF_URL}" data-analytics="link|this document">current</a>'
DAY = date(2026, 12, 15)


class LocalDemandDownloadTest(unittest.TestCase):
    def test_beijing_time_and_missed_starts(self):
        cases = [
            # 2026-12-14 is Monday; 16:36 BJT (08:36 UTC) falls back to previous Thursday 2026-12-10
            (datetime(2026, 12, 14, 8, 36, tzinfo=timezone.utc), date(2026, 12, 10)),
            (datetime(2026, 12, 14, 8, 37, tzinfo=timezone.utc), date(2026, 12, 14)),
            # 2026-12-17 is Thursday
            (datetime(2026, 12, 17, 8, 36, tzinfo=timezone.utc), date(2026, 12, 14)),
            (datetime(2026, 12, 17, 8, 37, tzinfo=timezone.utc), date(2026, 12, 17)),
            (datetime(2026, 12, 20, 0, 0, tzinfo=timezone.utc), date(2026, 12, 17)),
        ]
        for now, expected in cases:
            self.assertEqual(job.due_slot(now), expected)

    def test_selects_the_official_current_link_only(self):
        self.assertEqual(job.latest_pdf(f'<a href="{PDF_URL}">archive</a>' + INDEX), PDF_URL)
        for invalid in [INDEX.replace("www.fedex.com", "example.org"),
                        INDEX.replace("link|this document", "other"), "access denied"]:
            with self.assertRaises(ValueError):
                job.latest_pdf(invalid)
        with self.assertRaisesRegex(ValueError, "did not return a PDF"):
            job.effective_date(b"<html>permission denied</html>")

    def test_cache_deduplicates_and_never_overwrites(self):
        with TemporaryDirectory() as tmp, patch.object(job, "effective_date", return_value=DAY):
            directory = Path(tmp)
            with patch.object(job, "download", side_effect=[INDEX.encode(), b"original"]) as fetch:
                self.assertTrue(job.archive_latest(directory, DAY).startswith("DOWNLOADED "))
                self.assertEqual(job.archive_latest(directory, DAY), "ALREADY_CHECKED")
                self.assertEqual(fetch.call_count, 2)
            target = directory / f"FedEx-Demand-CN-{DAY}.pdf"
            with patch.object(job, "download", side_effect=[INDEX.encode(), b"revision"]):
                with self.assertRaisesRegex(ValueError, "existing copy preserved"):
                    job.archive_latest(directory, DAY, force=True)
            self.assertEqual(target.read_bytes(), b"original")
            self.assertEqual(job.archive_latest(directory, DAY), "ALREADY_CHECKED")
