"""Scheduled FedEx demand archive and publication. Network access requires --publish."""

import argparse
import base64
import fcntl
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime
from html.parser import HTMLParser
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen

import demand_watchdog as demand
import download_demand_pdf as archive


ROOT = Path(__file__).resolve().parents[1]
REPO = "A1exwithkey/fedex-freight-checker"
FILE = "vercel_app/data/demand_schedule.json"
SITE = "https://microsensor-fedex.vercel.app/"
CHECKPOINT = ".demand-publish-check.json"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def child_environment():
    env = os.environ.copy()
    # launchd does not normally inherit the interactive shell's Homebrew PATH.
    paths = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
    paths.extend(env.get("PATH", "").split(os.pathsep))
    env["PATH"] = os.pathsep.join(dict.fromkeys(path for path in paths if path))
    return env


def gh_api(endpoint, *, payload=None):
    env = child_environment()
    executable = shutil.which("gh", path=env["PATH"])
    if not executable:
        raise RuntimeError("gh executable not found in launchd search paths")
    command = [executable, "api", endpoint]
    if payload is not None:
        command += ["--method", "PUT", "--input", "-"]
    result = subprocess.run(command, input=json.dumps(payload) if payload is not None else None,
                            text=True, capture_output=True, timeout=90, env=env)
    if result.returncode:
        # Do not print CLI diagnostics, which may contain authentication details.
        raise RuntimeError("GitHub API request failed; retry after checking access or concurrent updates")
    return json.loads(result.stdout)


def remote_schedule():
    data = gh_api(f"repos/{REPO}/contents/{FILE}?ref=main")
    if data.get("path") != FILE or data.get("encoding") != "base64":
        raise ValueError("Unexpected GitHub file response")
    raw = base64.b64decode(data["content"])
    sha = data["sha"]
    # GitHub's contents SHA is the Git blob SHA, not the PDF SHA256.
    blob_sha = hashlib.sha1(f"blob {len(raw)}\0".encode() + raw).hexdigest()
    if sha != blob_sha:
        raise ValueError("GitHub file SHA does not match its contents")
    rows = json.loads(raw)
    if not isinstance(rows, list) or not rows:
        raise ValueError("Invalid remote schedule")
    return rows, sha


def publish_schedule(rows, sha):
    raw = (json.dumps(rows, indent=2) + "\n").encode()
    gh_api(f"repos/{REPO}/contents/{FILE}", payload={
        "branch": "main", "sha": sha, "message": "Update FedEx mainland export demand schedule",
        "content": base64.b64encode(raw).decode(),
    })


def validate_candidate(rows):
    # Copy only application sources, excluding secrets, caches and installed packages.
    with TemporaryDirectory(prefix="fedex-demand-check-") as tmp:
        app = Path(tmp) / "app"
        shutil.copytree(ROOT / "vercel_app", app, ignore=shutil.ignore_patterns(
            "node_modules", ".next", ".git", ".vercel", ".env*", "*.tsbuildinfo", ".turbo"))
        (app / "data/demand_schedule.json").write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")
        (app / "node_modules").symlink_to(ROOT / "vercel_app/node_modules", target_is_directory=True)
        commands = [
            ([sys.executable, "-B", "-m", "unittest", "discover", "-s", "scripts",
              "-p", pattern], ROOT)
            for pattern in ("test_demand_watchdog.py", "test_download_demand_pdf.py")
        ]
        commands += [
            ([str(app / "node_modules/.bin/tsc"), "--noEmit", "--incremental", "false"], app),
            ([str(app / "node_modules/.bin/tsx"), "scripts/smoke.ts"], app),
        ]
        for command, cwd in commands:
            result = subprocess.run(command, cwd=cwd, stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, timeout=180, env=child_environment())
            if result.returncode:
                raise RuntimeError(f"Candidate validation failed: {Path(command[0]).name} {command[1]}")


def version_string(rows):
    return "|".join(f"{row['start']}:{row['end'] or ''}:{row['sha256']}" for row in rows)


class DemandVersions(HTMLParser):
    def __init__(self):
        super().__init__()
        self.values = []

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "main" and "data-demand-versions" in values:
            self.values.append(values["data-demand-versions"])


def verify_production(rows):
    expected = version_string(rows)
    for attempt in range(6):
        try:
            req = Request(SITE, headers={"Cache-Control": "no-cache", "User-Agent": "FedEx-demand-check/1.0"})
            with urlopen(req, timeout=20) as response:
                html = response.read(5_000_001)
            if len(html) > 5_000_000:
                raise ValueError("Production response too large")
            parser = DemandVersions()
            parser.feed(html.decode("utf-8"))
            if parser.values == [expected]:
                return
        except (OSError, ValueError):
            pass
        if attempt < 5:
            time.sleep(20)
    raise RuntimeError("Production version or PDF hashes not yet confirmed; retry later")


def fetch_english_row(source_zh, start_date):
    english_url = source_zh.removesuffix("-zh-cn.pdf") + "-en-cn.pdf"
    try:
        row = demand.extract(english_url, demand.download(english_url))
        if row["start"] == str(start_date):
            return row
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    for url in demand.discover_links()[:5]:
        if url == english_url:
            continue
        try:
            row = demand.extract(url, demand.download(url))
            if row["start"] == str(start_date):
                return row
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
    raise ValueError("Chinese and English PDF effective dates differ")


def run(directory, now):
    slot = archive.due_slot(now)
    checkpoint = directory / CHECKPOINT
    if checkpoint.exists() and read_json(checkpoint)["slot"] >= str(slot):
        return "ALREADY_PUBLISHED_CHECKED"

    # The downloader may already have completed this slot before this entry was enabled.
    archive.archive_latest(directory, slot)
    state = read_json(directory / ".last-check.json")
    if state["slot"] < str(slot):
        raise ValueError("Archive slot is behind the due slot")
    source = state["source"]
    if not demand.CN_PDF.fullmatch(source):
        raise ValueError("Invalid archived source")
    start = state["file"].removeprefix("FedEx-Demand-CN-").removesuffix(".pdf")
    from datetime import date
    start_date = date.fromisoformat(start)
    if state["file"] != f"FedEx-Demand-CN-{start_date}.pdf":
        raise ValueError("Invalid archive filename")
    if archive.effective_date((directory / state["file"]).read_bytes()) != start_date:
        raise ValueError("Archived Chinese PDF date mismatch")

    row = fetch_english_row(source, start_date)
    today = now.astimezone(archive.BEIJING).date()
    if row["end"] and row["end"] < str(today):
        raise ValueError("Official PDF is already expired")
    existing, sha = remote_schedule()
    if row["start"] < existing[-1]["start"]:
        raise ValueError("Official PDF is older than the remote schedule")
    previous = next((item for item in existing if item["start"] == row["start"]), None)
    if previous and previous["end"] == row["end"] and previous["sha256"] != row["sha256"]:
        raise ValueError("Official PDF hash changed for an existing period; manual review required")
    candidate = demand.merge(existing, [row], today)
    if candidate != existing:
        validate_candidate(candidate)
        publish_schedule(candidate, sha)
    # A successful PUT alone is insufficient. Also retry verification after a prior PUT.
    verify_production(candidate)
    archive.write_atomic(checkpoint, (json.dumps({"slot": str(slot), "start": row["start"],
                                                "sha256": row["sha256"]}) + "\n").encode())
    return "PUBLISHED_AND_VERIFIED" if candidate != existing else "UNCHANGED_AND_VERIFIED"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, default=archive.ARCHIVE)
    parser.add_argument("--publish", action="store_true", help="Enable downloads and GitHub main updates")
    args = parser.parse_args()
    now = datetime.now(archive.BEIJING)
    if not args.publish:
        print(f"DRY_RUN due slot {archive.due_slot(now)}; no network or file changes")
        return 0
    try:
        args.archive.mkdir(parents=True, exist_ok=True)
        with (args.archive / ".demand-publish.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print("Another demand publication check is running")
                return 0
            print(f"{now.isoformat()} {run(args.archive, now)}")
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
        # PDF parser errors can contain document content, so log only the exception class.
        print(f"{now.isoformat()} ERROR {type(error).__name__}: {error}", file=sys.stderr)
        return 1
    except Exception as error:
        print(f"{now.isoformat()} ERROR {type(error).__name__}; publication not confirmed", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
