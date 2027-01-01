"""Archive the current Chinese mainland export demand PDF, without publishing rates."""

import argparse
import json
import re
import subprocess
import sys
from datetime import date, datetime, time, timedelta
from html.parser import HTMLParser
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urljoin
from zoneinfo import ZoneInfo

from pypdf import PdfReader
from pypdf.errors import PdfReadError

from demand_watchdog import CN_INDEX, CN_PDF, download


ARCHIVE = Path.home() / "FedEx-Demand-PDFs"
BEIJING = ZoneInfo("Asia/Shanghai")


def due_slot(now: datetime) -> date:
    day = now.astimezone(BEIJING)
    candidate = day.date() if day.time() >= time(16, 37) else day.date() - timedelta(days=1)
    while candidate.weekday() not in (0, 3):  # Monday (0) and Thursday (3)
        candidate -= timedelta(days=1)
    return candidate


class LatestLink(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = set()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "a" and attrs.get("data-analytics") == "link|this document":
            url = urljoin(CN_INDEX, attrs.get("href") or "")
            if CN_PDF.fullmatch(url):
                self.urls.add(url)


def latest_pdf(html: str) -> str:
    latest = LatestLink()
    latest.feed(html)
    if len(latest.urls) != 1:
        raise ValueError("Expected one current mainland PDF on the Chinese announcement page")
    return latest.urls.pop()


def effective_date(body: bytes) -> date:
    if not body.startswith(b"%PDF-"):
        raise ValueError("FedEx did not return a PDF")
    text = re.sub(r"\s+", "", PdfReader(BytesIO(body)).pages[0].extract_text())
    if "需求附加费（中国大陆）" not in text or "从中国大陆出口的国际货件" not in text or "人民币" not in text:
        raise ValueError("Not the Chinese mainland export demand table")
    match = re.search(r"(\d{4})年(\d{1,2})月(\d{1,2})日(?:起生效|至)", text[:200])
    if not match:
        raise ValueError("Missing effective date on PDF first page")
    return date(*map(int, match.groups()))


def write_atomic(path, body):
    with NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        pending = Path(handle.name)
        try:
            handle.write(body)
            handle.close()
            pending.replace(path)
        finally:
            pending.unlink(missing_ok=True)


def archive_latest(directory: Path, slot: date, *, force: bool = False) -> str:
    marker = directory / ".last-check.json"
    if not force and marker.exists():
        state = json.loads(marker.read_text(encoding="utf-8"))
        if state["slot"] >= str(slot) and (directory / state["file"]).is_file():
            return "ALREADY_CHECKED"
    url = latest_pdf(download(CN_INDEX).decode("utf-8"))
    body = download(url)
    start = effective_date(body)
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"FedEx-Demand-CN-{start}.pdf"
    if target.exists():
        if target.read_bytes() != body:
            raise ValueError(f"PDF revised for {start}; existing copy preserved")
        status = "UNCHANGED"
    else:
        write_atomic(target, body)
        status = "DOWNLOADED"
    write_atomic(marker, (json.dumps({"slot": str(slot), "file": target.name, "source": url}) + "\n").encode())
    return f"{status} {target}"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, default=ARCHIVE)
    parser.add_argument("--now", action="store_true", help="Check now even if the current slot is complete")
    args = parser.parse_args()
    now = datetime.now(BEIJING)
    try:
        result = archive_latest(args.archive, due_slot(now), force=args.now)
        if result != "ALREADY_CHECKED":
            print(f"{now.isoformat()} {result}")
    except (OSError, ValueError, PdfReadError, subprocess.CalledProcessError) as error:
        print(f"{now.isoformat()} ERROR {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
