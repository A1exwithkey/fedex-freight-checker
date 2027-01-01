"""Calculate FedEx China fuel surcharge from official source components.

Inputs:
- EIA weekly U.S. Gulf Coast kerosene-type jet fuel spot price.
- FedEx APAC fuel surcharge table effective May 18, 2026.

The FedEx China page itself renders the current row with JavaScript, and FedEx
often blocks server-side browser rendering. This script avoids that page row:
it reads the EIA price and applies the FedEx published trigger table.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable


EIA_URL = "https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?f=W&n=PET&s=EER_EPJK_PF4_RGC_DPG"
EIA_XLS_URL = "https://www.eia.gov/dnav/pet/hist_xls/EER_EPJK_PF4_RGC_DPGw.xls"
EIA_SOURCE_KEY = "EER_EPJK_PF4_RGC_DPG"
EIA_XLS_TITLE = "Weekly U.S. Gulf Coast Kerosene-Type Jet Fuel Spot Price FOB (Dollars per Gallon)"
DEFAULT_TABLE_PATH = Path(__file__).resolve().parents[1] / "vercel_app/data/fedex_fuel_table.json"
FEDEX_TABLE_URL = "https://www.fedex.com/content/dam/fedex/international/rates/fedex-fuel-table-may-2026-apac.pdf"
FEDEX_TABLE_EFFECTIVE = "Effective May 18, 2026"
DEFAULT_BUFFER_RATE = 0.03

MONTHS = {
    "Jan": 1,
    "Feb": 2,
    "Mar": 3,
    "Apr": 4,
    "May": 5,
    "Jun": 6,
    "Jul": 7,
    "Aug": 8,
    "Sep": 9,
    "Oct": 10,
    "Nov": 11,
    "Dec": 12,
}


@dataclass(frozen=True)
class FuelTableRow:
    min_usd: float
    max_usd: float
    surcharge_percent: float


def fedex_fuel_table(path: Path = DEFAULT_TABLE_PATH) -> list[FuelTableRow]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    raw_rows = payload.get("rows")
    if not isinstance(raw_rows, list) or not raw_rows:
        raise ValueError("FedEx fuel table JSON is empty or missing rows")
    rows: list[FuelTableRow] = []
    for item in raw_rows:
        lo = float(item["min_usd"])
        hi = float(item["max_usd"])
        pct = float(item["surcharge_percent"])
        if not (math.isfinite(lo) and math.isfinite(hi) and math.isfinite(pct) and lo < hi and pct > 0):
            raise ValueError(f"Invalid FedEx fuel table row: {item!r}")
        if rows:
            prev = rows[-1]
            if not math.isclose(prev.max_usd, lo, abs_tol=1e-6) or pct <= prev.surcharge_percent:
                raise ValueError(f"Discontinuous or non-increasing FedEx fuel table row: {item!r}")
        rows.append(FuelTableRow(lo, hi, pct))
    return rows


def fetch_text(url: str, timeout: int = 30) -> str:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "fedex-fuel-sync/1.0",
        },
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read().decode("utf-8", errors="replace")


def parse_eia_weekly_prices(html: str) -> list[dict[str, Any]]:
    prices: list[dict[str, Any]] = []
    row_pattern = re.compile(
        r"<td class='B6'>&nbsp;&nbsp;(\d{4})-([A-Za-z]{3})</td>(.*?)</tr>",
        re.S,
    )
    pair_pattern = re.compile(
        r"<td class='B5'>(\d{2})/(\d{2})&nbsp;</td>\s*<td class='B3'>(\d+(?:\.\d+)?)&nbsp;",
        re.S,
    )
    for year_text, month_text, row_html in row_pattern.findall(html):
        year = int(year_text)
        month = MONTHS.get(month_text)
        if not month:
            continue
        for mm_text, dd_text, value_text in pair_pattern.findall(row_html):
            mm = int(mm_text)
            dd = int(dd_text)
            if mm != month:
                continue
            prices.append(
                {
                    "week_end_date": date(year, mm, dd).isoformat(),
                    "usgc_price_usd_per_gallon": float(value_text),
                }
            )
    prices.sort(key=lambda item: item["week_end_date"])
    return prices


def parse_eia_workbook(body: bytes) -> list[dict[str, Any]]:
    import xlrd

    try:
        book = xlrd.open_workbook(file_contents=body)
        sheet = book.sheet_by_name("Data 1")
    except xlrd.XLRDError as error:
        raise ValueError("Invalid EIA XLS workbook") from error
    if (sheet.ncols != 2 or sheet.nrows < 4
            or sheet.row_values(1) != ["Sourcekey", EIA_SOURCE_KEY]
            or sheet.cell_value(2, 0) != "Date"
            or " ".join(str(sheet.cell_value(2, 1)).split()) != EIA_XLS_TITLE):
        raise ValueError("Unexpected EIA XLS series, frequency or units")
    prices = []
    for i in range(3, sheet.nrows):
        if list(sheet.row_types(i)) != [xlrd.XL_CELL_DATE, xlrd.XL_CELL_NUMBER]:
            raise ValueError("Unexpected EIA XLS row format")
        week = xlrd.xldate_as_datetime(sheet.cell_value(i, 0), book.datemode).date()
        price = sheet.cell_value(i, 1)
        iso_week = week.isoformat()
        if week.weekday() != 4 or not math.isfinite(price) or price <= 0 or (
            prices and iso_week <= prices[-1]["week_end_date"]
        ):
            raise ValueError("Invalid EIA XLS observation date, order or price")
        prices.append({"week_end_date": iso_week, "usgc_price_usd_per_gallon": price})
    return prices


def fetch_eia_workbook() -> bytes:
    limit = 1024 * 1024
    try:
        result = subprocess.check_output([
            "curl", "-fsS", "--max-time", "20", "--max-filesize", str(limit),
            "-w", r"\n%{http_code}", EIA_XLS_URL,
        ])
    except subprocess.CalledProcessError as error:
        raise RuntimeError(f"Official EIA workbook download failed (curl {error.returncode})") from error
    body, status = result.rsplit(b"\n", 1)
    if status != b"200":
        raise ValueError(f"Unexpected EIA workbook HTTP status: {status!r}")
    if len(body) > limit:
        raise ValueError("EIA workbook exceeds download limit")
    return body


def load_eia_prices(fetch_html: Callable[[str], str]) -> tuple[list[dict[str, Any]], str]:
    try:
        return parse_eia_workbook(fetch_eia_workbook()), EIA_XLS_URL
    except (ImportError, ValueError, OSError, RuntimeError) as workbook_error:
        try:
            prices = parse_eia_weekly_prices(fetch_html(EIA_URL))
            if not prices:
                raise ValueError("No EIA weekly observations in HTML")
            return prices, EIA_URL
        except (ValueError, OSError, RuntimeError) as html_error:
            raise RuntimeError(
                f"Official weekly XLS failed: {workbook_error}; EIA HTML failed: {html_error}"
            ) from html_error


def lookup_surcharge(price: float, table: list[FuelTableRow]) -> dict[str, Any] | None:
    for row in table:
        if row.min_usd <= price < row.max_usd:
            return {
                "min_usd": row.min_usd,
                "max_usd": row.max_usd,
                "surcharge_percent": row.surcharge_percent,
            }
    return None


def next_monday_after(day: date) -> date:
    days_until_monday = (7 - day.weekday()) % 7
    if days_until_monday == 0:
        days_until_monday = 7
    return day + timedelta(days=days_until_monday)


def fedex_apply_week(eia_week_end: str) -> dict[str, str]:
    end_date = date.fromisoformat(eia_week_end)
    start = next_monday_after(end_date) + timedelta(days=7)
    end = start + timedelta(days=6)
    return {
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
        "label": f"{start.isoformat()} 至 {end.isoformat()}",
    }


def build_payload(
    buffer_rate: float, *, as_of: date | None = None, html: str | None = None,
    fetch_html: Callable[[str], str] = fetch_text,
) -> dict[str, Any]:
    if html is None:
        prices, source_url = load_eia_prices(fetch_html)
    else:
        prices, source_url = parse_eia_weekly_prices(html), EIA_URL
    today = as_of or datetime.now(timezone(timedelta(hours=8))).date()
    eligible_prices = [
        price
        for price in prices
        if date.fromisoformat(fedex_apply_week(price["week_end_date"])["start_date"]) <= today
    ]
    latest = eligible_prices[-1] if eligible_prices else None
    newest = prices[-1] if prices else None
    apply_week = fedex_apply_week(latest["week_end_date"]) if latest else None
    covers_week = bool(apply_week and apply_week["start_date"] <= today.isoformat() <= apply_week["end_date"])
    table = fedex_fuel_table()
    selected_row = lookup_surcharge(latest["usgc_price_usd_per_gallon"], table) if latest and covers_week else None
    status = "OK" if selected_row else "NEXT_WEEK_PENDING" if apply_week and not covers_week else "NEED_REVIEW"
    payload: dict[str, Any] = {
        "checked_at_utc": datetime.now(timezone.utc).isoformat(),
        "method": "eia-weekly-usgc-plus-fedex-fuel-table",
        "status": status,
        "sources": {
            "eia_weekly_usgc_jet_fuel": source_url,
            "fedex_fuel_table": FEDEX_TABLE_URL,
            "fedex_fuel_table_effective": FEDEX_TABLE_EFFECTIVE,
        },
        "latest_eia_price": latest,
        "newest_eia_price": newest,
        "fedex_apply_week": apply_week,
        "matched_fedex_table_row": selected_row,
        "fedex_fuel_rate_percent": selected_row["surcharge_percent"] if selected_row else None,
        "fuel_buffer_percent": buffer_rate * 100,
        "tool_fuel_rate_percent": selected_row["surcharge_percent"] + buffer_rate * 100 if selected_row else None,
        "recent_eia_prices": prices[-6:],
        "note": (
            "FedEx applies a two-week lag. The current effective EIA week price is matched to the FedEx trigger table."
            if status == "OK"
            else "The latest eligible EIA observation does not cover the requested Beijing week."
            if status == "NEXT_WEEK_PENDING"
            else "Could not match latest EIA price to the FedEx fuel table."
        ),
    }
    return payload


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--buffer-rate", type=float, default=DEFAULT_BUFFER_RATE)
    args = parser.parse_args()

    payload = build_payload(args.buffer_rate)
    print(json.dumps(payload, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
