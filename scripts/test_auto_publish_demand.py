"""Offline tests for the scheduled publication entry point."""

import base64
import hashlib
import json
import unittest
from datetime import date, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import auto_publish_demand as job


START = date(2026, 12, 14)
NOW = datetime(2026, 12, 15, 17, tzinfo=job.archive.BEIJING)
SOURCE = "https://www.fedex.com/content/dam/fedex/international/rates/fedex-ds-2026-dec14-638-zh-cn.pdf"
ROW = {"start": str(START), "end": None, "sha256": "a" * 64}
OLD = [{"start": "2026-11-23", "end": "2026-12-13", "sha256": "b" * 64}]


class PublicationTest(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)
        (self.directory / f"FedEx-Demand-CN-{START}.pdf").write_bytes(b"mock PDF")
        (self.directory / ".last-check.json").write_text(json.dumps({
            "slot": str(job.archive.due_slot(NOW)), "file": f"FedEx-Demand-CN-{START}.pdf", "source": SOURCE
        }))
        self.mocks = []
        for obj, name, value in [
            (job.archive, "archive_latest", "ALREADY_CHECKED"),
            (job.archive, "effective_date", START),
            (job.demand, "download", b"English PDF"),
            (job.demand, "extract", ROW),
            (job.demand, "discover_links", []),
            (job, "remote_schedule", (OLD, "remote-sha")),
            (job.demand, "merge", OLD + [ROW]),
            (job, "validate_candidate", None),
            (job, "publish_schedule", None),
            (job, "verify_production", None),
        ]:
            mock = patch.object(obj, name, return_value=value)
            self.mocks.append(mock.start())
            self.addCleanup(mock.stop)
        (self.download, self.effective, self.fetch, self.extract, self.discover, self.remote, self.merge,
         self.validate, self.publish, self.verify) = self.mocks

    def test_previously_downloaded_but_not_published(self):
        self.assertEqual(job.run(self.directory, NOW), "PUBLISHED_AND_VERIFIED")
        self.validate.assert_called_once_with(OLD + [ROW])
        self.publish.assert_called_once_with(OLD + [ROW], "remote-sha")
        self.verify.assert_called_once_with(OLD + [ROW])
        self.assertTrue((self.directory / job.CHECKPOINT).exists())
        self.assertEqual(job.run(self.directory, NOW), "ALREADY_PUBLISHED_CHECKED")
        self.assertEqual(self.download.call_count, 1)

    def test_failed_verification_retries_without_second_write(self):
        self.verify.side_effect = RuntimeError("deployment pending")
        with self.assertRaises(RuntimeError):
            job.run(self.directory, NOW)
        self.assertFalse((self.directory / job.CHECKPOINT).exists())
        self.remote.return_value = (OLD + [ROW], "new-sha")
        self.verify.side_effect = None
        self.assertEqual(job.run(self.directory, NOW), "UNCHANGED_AND_VERIFIED")
        self.assertEqual(self.publish.call_count, 1)

    def test_validation_or_conflict_never_marks_complete(self):
        self.validate.side_effect = RuntimeError("test failed")
        with self.assertRaises(RuntimeError):
            job.run(self.directory, NOW)
        self.publish.assert_not_called()
        self.validate.side_effect = None
        self.publish.side_effect = RuntimeError("SHA conflict")
        with self.assertRaises(RuntimeError):
            job.run(self.directory, NOW)
        self.assertFalse((self.directory / job.CHECKPOINT).exists())
        self.verify.assert_not_called()

    def test_english_url_falls_back_to_official_index(self):
        alt_url = "https://www.fedex.com/content/dam/fedex/international/rates/fedex-ds-2026-dec14-dec27-638-en-cn.pdf"
        self.discover.return_value = [alt_url]
        self.fetch.side_effect = [ValueError("HTTP 404"), b"English PDF"]
        self.assertEqual(job.run(self.directory, NOW), "PUBLISHED_AND_VERIFIED")
        self.discover.assert_called_once()

    def test_date_mismatch_blocks_remote_write(self):
        self.extract.return_value = {**ROW, "start": "2026-12-15"}
        with self.assertRaisesRegex(ValueError, "dates differ"):
            job.run(self.directory, NOW)
        self.remote.assert_not_called()
        self.publish.assert_not_called()

    def test_expired_and_invalid_source_block_write(self):
        self.extract.return_value = {**ROW, "end": "2026-12-14"}
        with self.assertRaisesRegex(ValueError, "expired"):
            job.run(self.directory, NOW)
        self.publish.assert_not_called()
        state = job.read_json(self.directory / ".last-check.json")
        state["source"] = "https://example.org/file.pdf"
        (self.directory / ".last-check.json").write_text(json.dumps(state))
        with self.assertRaisesRegex(ValueError, "Invalid archived source"):
            job.run(self.directory, NOW)

    def test_changed_hash_for_existing_period_requires_review(self):
        self.remote.return_value = ([{**ROW, "sha256": "c" * 64}], "sha")
        with self.assertRaisesRegex(ValueError, "hash changed"):
            job.run(self.directory, NOW)
        self.publish.assert_not_called()

    def test_remote_ahead_is_never_rolled_back(self):
        self.remote.return_value = ([{"start": "2026-12-28"}], "sha")
        with self.assertRaisesRegex(ValueError, "older"):
            job.run(self.directory, NOW)
        self.publish.assert_not_called()


class ApiTest(unittest.TestCase):
    def test_remote_blob_sha_and_put_scope(self):
        raw = b'[{"start":"2026-12-14"}]\n'
        sha = hashlib.sha1(f"blob {len(raw)}\0".encode() + raw).hexdigest()
        response = {"path": job.FILE, "encoding": "base64", "sha": sha,
                    "content": base64.b64encode(raw).decode()}
        with patch.object(job, "gh_api", return_value=response) as api:
            rows, found = job.remote_schedule()
            self.assertEqual(found, sha)
            job.publish_schedule(rows, sha)
            endpoint = api.call_args.args[0]
            payload = api.call_args.kwargs["payload"]
            self.assertEqual(endpoint, f"repos/{job.REPO}/contents/{job.FILE}")
            self.assertEqual(payload["branch"], "main")
            self.assertEqual(payload["sha"], sha)
            self.assertEqual(json.loads(base64.b64decode(payload["content"])), rows)
        with patch.object(job, "gh_api", return_value={**response, "sha": "bad"}):
            with self.assertRaisesRegex(ValueError, "SHA"):
                job.remote_schedule()

    def test_production_checks_all_dates_and_hashes(self):
        parser = job.DemandVersions()
        parser.feed(f'<main data-demand-versions="{job.version_string([ROW])}"></main>')
        self.assertEqual(parser.values, [f"2026-12-14::{ROW['sha256']}"])
        self.assertNotEqual(parser.values[0], job.version_string([{**ROW, "sha256": "c" * 64}]))

    def test_launchd_path_contains_homebrew(self):
        self.assertIn("/opt/homebrew/bin", job.child_environment()["PATH"].split(job.os.pathsep))


if __name__ == "__main__":
    unittest.main()
