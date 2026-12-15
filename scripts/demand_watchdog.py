"""Import verified FedEx mainland export PDFs. No Excel or contract data writes."""

import argparse
import hashlib
import json
import re
import subprocess
from datetime import date, datetime, timedelta
from html.parser import HTMLParser
from io import BytesIO
from pathlib import Path
from urllib.parse import urljoin
from zoneinfo import ZoneInfo

from pypdf import PdfReader


INDEX = "https://www.fedex.com/en-cn/shipping/surcharges/demand-surcharge.html"
CN_INDEX = "https://www.fedex.com/zh-cn/shipping/surcharges/demand-surcharge.html"
PDF = re.compile(r"https://www\.fedex\.com/content/dam/fedex/international/rates/fedex-ds-[a-z0-9-]+-638-en-cn\.pdf")
CN_PDF = re.compile(r"https://www\.fedex\.com/content/dam/fedex/international/rates/fedex-ds-[a-z0-9-]+-638-zh-cn\.pdf")
OUTPUT = Path(__file__).resolve().parents[1] / "vercel_app/data/demand_schedule.json"
# Normalized IP/IE definitions and region membership, identical across seven audited editions.
RULES_SHA = "240ca9dfdb6d6e1eef0fa3422ffd839dc8ec7ea459cd00925bf8b5020de28789"
REGIONS = {
    "Australia, Fiji, New Zealand": "AUNZ", "Guam, Japan": "GUAM_JAPAN",
    "Malaysia": "MALAYSIA", "Vietnam": "VIETNAM", "Asia1": "ASIA",
    "United States (U.S.) and Puerto Rico": "US_PR", "Canada": "CANADA",
    "Mexico": "MEXICO", "Latin America and Caribbean 4 (LAC)": "LAC",
    "Israel": "ISRAEL", "Europe2": "EUROPE", "India": "INDIA",
    "Middle East/Indian Subcontinent/ Africa 3 (MEISA) Group 1": "MEISA_1",
    "Middle East/Indian Subcontinent/ Africa 3 (MEISA) Group 2": "MEISA_2",
}
SPLIT = {"US_PR", "CANADA", "MEXICO", "LAC"}
NUMBER = r"\d{1,2}(?:\.\d{1,2})?"


class Announcements(HTMLParser):
    def __init__(self, index=INDEX):
        super().__init__()
        self.index = index
        self.links = []

    def handle_starttag(self, tag, attrs):
        if tag != "a":
            return
        url = urljoin(self.index, dict(attrs).get("href") or "")
        if self.index == CN_INDEX and url.endswith("-638-zh-cn.pdf"):
            # Locate the equivalent English publication; verify its contents independently.
            url = url.removesuffix("-zh-cn.pdf") + "-en-cn.pdf"
        if PDF.fullmatch(url) and url not in self.links:
            self.links.append(url)


def download(url):
    if url not in (INDEX, CN_INDEX) and not (PDF.fullmatch(url) or CN_PDF.fullmatch(url)):
        raise ValueError("Unrecognized FedEx link")
    # No redirects, no user-provided hosts and no secrets sent to FedEx.
    result = subprocess.check_output([
        "curl", "-fsS", "--max-filesize", "5000000", "--max-time", "40",
        "--retry", "2", "--retry-max-time", "75", "-w", r"\n%{http_code}", url,
    ])
    body, status = result.rsplit(b"\n", 1)
    if status != b"200":
        raise ValueError(f"Unexpected HTTP {status.decode()} from FedEx")
    if b"permission to view" in body[:8192].lower() or b"access denied" in body[:8192].lower():
        raise ValueError("FedEx returned an access denial page (HTTP 200)")
    return body


def parse_table(first_page, notes):
    lines = [" ".join(s.split()) for s in first_page.splitlines() if s.strip()]
    if len(lines) != 6 + len(REGIONS) or lines[0] != "Demand Surcharge (Chinese Mainland)" or lines[2:6] != [
        "Export/ImportOne#", "Surcharge per kg* (in RMB)", "Export shipments from ImportOne# shipments to",
        "Chinese Mainland to Chinese Mainland from",
    ]:
        raise ValueError("Unexpected FedEx export header, currency or row count")
    if not lines[1].startswith("Effective from "):
        raise ValueError("Missing effective date")
    dates = [datetime.strptime(value, "%B %d, %Y").date()
             for value in lines[1].removeprefix("Effective from ").split(" to ")]
    if len(dates) > 2 or dates[-1] < dates[0]:
        raise ValueError("Invalid period")
    minima = re.findall(r"\* Minimum of RMB (" + NUMBER + r") per shipment applies", notes)
    if len(minima) != 1 or float(minima[0]) <= 0:
        raise ValueError("Missing or ambiguous minimum")
    rules = notes[notes.index("^ Priority"):notes.index("5. Asia")]
    if hashlib.sha256(re.sub("[^a-z0-9]", "", rules.lower()).encode()).hexdigest() != RULES_SHA:
        raise ValueError("Service definitions or regional coverage changed; manual review required")
    rates = {}
    for line in lines[6:]:
        line = re.sub(r"^(Region / |Country )", "", line)
        name = next((key for key in REGIONS if line.startswith(key + " ")), None)
        if not name or REGIONS[name] in rates:
            raise ValueError("Unknown or duplicate export region")
        code = REGIONS[name]
        # Consume the import column but never capture it as an export rate.
        pattern = rf"Priority\^ ({NUMBER}) Economy\^\^ ({NUMBER})" if code in SPLIT else rf"({NUMBER})"
        match = re.fullmatch(pattern + " " + NUMBER, line[len(name) + 1:])
        if not match:
            raise ValueError(f"Ambiguous export/import columns: {code}")
        rates[code] = {"ip": float(match[1]), "ie": float(match.groups()[-1])}
    return {"start": dates[0].isoformat(), "end": dates[1].isoformat() if len(dates) == 2 else None,
            "minimum": float(minima[0]), "rates": rates}


def extract(url, body):
    if not PDF.fullmatch(url) or not body.startswith(b"%PDF-"):
        raise ValueError("Expected a FedEx mainland PDF")
    pdf = PdfReader(BytesIO(body))
    if len(pdf.pages) != 4:
        raise ValueError("Unrecognized PDF layout")
    first = pdf.pages[0].extract_text(extraction_mode="layout")
    notes = " ".join(" ".join(p.extract_text() for p in pdf.pages[2:]).split())
    return {**parse_table(first, notes), "url": url, "sha256": hashlib.sha256(body).hexdigest()}


def merge(existing, incoming, today):
    by_date = {row["start"]: row for row in existing}
    seen = set()
    for row in incoming:
        start = row["start"]
        if start in seen or date.fromisoformat(start) > today + timedelta(days=90):
            raise ValueError("Duplicate or implausible start date")
        seen.add(start)
        old = by_date.get(start)
        if old:
            if any(old[k] != row[k] for k in ("minimum", "rates")) or (old["end"] and old["end"] != row["end"]):
                raise ValueError(f"Conflicting revision of {start}; manual review required")
            if old["end"] == row["end"]:
                continue
        by_date[start] = row
    rows = sorted(by_date.values(), key=lambda r: r["start"])
    for prev, row in zip(rows, rows[1:]):
        if prev["end"] and date.fromisoformat(prev["end"]) + timedelta(days=1) != date.fromisoformat(row["start"]):
            raise ValueError("Gap or overlap in demand schedule")
        if row["start"] in seen and (row["minimum"] > 2 * prev["minimum"] or any(
            abs(price - prev["rates"][code][service]) > 10
            for code, rates in row["rates"].items() for service, price in rates.items()
        )):
            raise ValueError("Unusually large change in export charges; manual review required")
    active = next((row for row in reversed(rows) if row["start"] <= str(today)), None)
    if not active or (active["end"] and active["end"] < str(today)):
        raise ValueError("No current demand coverage")
    return rows


def discover_links():
    for index in (INDEX, CN_INDEX):
        page = Announcements(index)
        try:
            body = download(index)
        except (subprocess.CalledProcessError, ValueError) as exc:
            print(f"{index}: {exc}", flush=True)
            continue
        page.feed(body.decode("utf-8"))
        print(f"{index}: HTTP 200, {len(body)} bytes, {len(page.links)} announcements", flush=True)
        if page.links:
            return page.links
    raise ValueError("No FedEx mainland announcement found in either official index")


def discover(existing, today):
    links = discover_links()
    known = {row["url"]: row for row in existing}
    incoming = []
    for url in links:
        # Current/future links precede the dated archive on the official page.
        if url in known and (known[url]["end"] or "9999") < str(today):
            break
        if len(incoming) >= 5:
            raise ValueError("Unexpected number of new PDFs")
        row = extract(url, download(url))
        incoming.append(row)
    if not any(not row["end"] or row["end"] >= str(today) for row in incoming):
        raise ValueError("Official index returned only historical rates")
    if max(row["start"] for row in incoming) < existing[-1]["start"]:
        raise ValueError("Official index is behind the cached version")
    return merge(existing, incoming, today)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf-url", action="append", help="Explicit official PDF for backfill")
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    existing = json.loads(OUTPUT.read_text()) if OUTPUT.exists() else []
    if args.pdf_url:
        rows = merge(existing, [extract(url, download(url)) for url in args.pdf_url], today)
    else:
        rows = discover(existing, today)
    if existing != rows and args.write:
        OUTPUT.write_text(json.dumps(rows, indent=2) + "\n")
    print("CHANGED" if existing != rows else "UNCHANGED", "latest:", rows[-1]["start"])
