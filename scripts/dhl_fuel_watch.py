"""Read and sync the published DHL Mainland China time-definite fuel schedule."""
from __future__ import annotations

import argparse
import json
import math
import re
from datetime import date
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.request import Request, urlopen

URL = "https://mydhlplus.dhl.com/cn/zh/ship/surcharges.html"
SCOPE = "CN domestic and international time-definite"
DEFAULT_BUFFER_RATE = 0.03
DEFAULT_CONFIG = Path(__file__).resolve().parents[1] / "vercel_app/data/dhl_fuel_schedule.json"
PERIOD = re.compile(r"(\d{1,2})月\s*(\d{1,2})(?:\s*,\s*(\d{4}))?\s*[-–]\s*(?:(\d{1,2})月\s*)?(\d{1,2})\s*,\s*(\d{4})")


class FuelTable(HTMLParser):
    def __init__(self):
        super().__init__()
        self.section = False
        self.tables: list[list[list[str]]] = []
        self.table: list[list[str]] | None = None
        self.row: list[str] | None = None
        self.cell: list[str] | None = None

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if attributes.get("id") == "fuel_surcharge":
            self.section = True
        elif tag == "div" and attributes.get("role") == "tabpanel":
            self.section = False
        if self.section and tag == "table":
            self.table = []
        if self.table is not None and tag == "tr":
            self.row = []
        if self.row is not None and tag in ("th", "td"):
            self.cell = []

    def handle_data(self, share):
        if self.cell is not None:
            self.cell.append(share)

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.cell is not None:
            self.row.append(" ".join("".join(self.cell).split()))
            self.cell = None
        elif tag == "tr" and self.row is not None:
            self.table.append(self.row)
            self.row = None
        elif tag == "table" and self.table is not None:
            self.tables.append(self.table)
            self.table = None


def parse_schedule(body: str) -> list[dict[str, Any]]:
    page = FuelTable()
    page.feed(body)
    primary = [rows for rows in page.tables if rows and rows[0] == ["生效日期", "附加费"]]
    if len(primary) != 1:
        raise ValueError("DHL China fuel schedule table missing or ambiguous")
    output: list[dict[str, Any]] = []
    for row in primary[0][1:]:
        if len(row) != 2 or not (match := PERIOD.fullmatch(row[0])):
            raise ValueError("DHL changed its weekly period format")
        begin_month, begin_day, begin_year, end_month, end_day, end_year = match.groups()
        end = date(int(end_year), int(end_month or begin_month), int(end_day))
        start = date(int(begin_year or end_year), int(begin_month), int(begin_day))
        if not re.fullmatch(r"[0-9]{1,2}\.\d{2}%", row[1]):
            raise ValueError("DHL changed its rate format")
        rate = int(row[1][:-1].replace(".", "")) / 10_000
        if start.weekday() != 0 or (end - start).days != 6:
            raise ValueError("Expected a Monday to Sunday DHL period")
        output.append({"start": start.isoformat(), "end": end.isoformat(), "rate": rate})
    output.sort(key=lambda row: row["start"])
    dates = [date.fromisoformat(row["start"]) for row in output]
    if not dates or any((b - a).days != 7 for a, b in zip(dates, dates[1:])):
        raise ValueError("DHL weeks overlap or are discontinuous")
    return output


def validate_weeks(weeks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not isinstance(weeks, list) or not weeks:
        raise ValueError("DHL fuel weeks must be a non-empty list")
    cleaned: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in weeks:
        if not isinstance(row, dict):
            raise ValueError("Invalid DHL fuel week entry")
        start_str = row.get("start")
        end_str = row.get("end")
        rate = row.get("rate")
        if not isinstance(start_str, str) or not isinstance(end_str, str):
            raise ValueError("DHL fuel week start/end must be ISO strings")
        start = date.fromisoformat(start_str)
        end = date.fromisoformat(end_str)
        if start.weekday() != 0 or (end - start).days != 6:
            raise ValueError(f"Expected Monday to Sunday DHL period: {start_str}..{end_str}")
        if start_str in seen:
            raise ValueError(f"Duplicate DHL fuel week start: {start_str}")
        seen.add(start_str)
        if isinstance(rate, bool) or not isinstance(rate, (int, float)) or not math.isfinite(rate) or not (0 < float(rate) < 1.5):
            raise ValueError(f"Invalid DHL fuel rate: {rate!r}")
        cleaned.append({"start": start_str, "end": end_str, "rate": round(float(rate), 6)})
    cleaned.sort(key=lambda item: item["start"])
    return cleaned


def sync_schedule(
    existing: dict[str, Any] | None,
    incoming: list[dict[str, Any]],
    *,
    max_weeks: int = 4,
) -> tuple[dict[str, Any], bool]:
    validated_incoming = validate_weeks(incoming)
    prior_weeks: list[dict[str, Any]] = []
    if existing and existing.get("weeks"):
        prior_weeks = validate_weeks(existing["weeks"])
    merged: dict[str, dict[str, Any]] = {row["start"]: row for row in prior_weeks}
    for row in validated_incoming:
        merged[row["start"]] = row
    ordered = sorted(merged.values(), key=lambda row: row["start"])[-max_weeks:]
    buffer_rate = float(existing.get("fuel_buffer_rate", DEFAULT_BUFFER_RATE)) if existing else DEFAULT_BUFFER_RATE
    payload = {
        "source": (existing or {}).get("source", URL),
        "scope": (existing or {}).get("scope", SCOPE),
        "fuel_buffer_rate": round(buffer_rate, 6),
        "weeks": ordered,
    }
    changed = payload != existing
    return payload, changed


def fetch_html() -> str:
    with urlopen(Request(URL, headers={"User-Agent": "Freight-Rate-Check/1.0"}), timeout=15) as response:
        raw = response.read(2_000_001)
    if len(raw) > 2_000_000:
        raise ValueError("Unexpected DHL response size")
    return raw.decode("utf8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--html", help="Read a saved public fixture instead of fetching the official page")
    parser.add_argument("--sync", action="store_true", help="Merge latest weeks into the runtime DHL fuel JSON")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="Target DHL fuel schedule JSON path")
    args = parser.parse_args()
    body = Path(args.html).read_text(encoding="utf8") if args.html else fetch_html()
    incoming = parse_schedule(body)
    if not args.sync:
        print(json.dumps({"source": URL, "scope": SCOPE, "weeks": incoming}, indent=2))
        return 0
    existing = json.loads(args.config.read_text(encoding="utf8")) if args.config.exists() else None
    updated, changed = sync_schedule(existing, incoming)
    if changed:
        args.config.parent.mkdir(parents=True, exist_ok=True)
        args.config.write_text(json.dumps(updated, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    print(json.dumps({
        "status": "UPDATED" if changed else "ALREADY_CURRENT",
        "config_path": str(args.config),
        "weeks": updated["weeks"],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
