#!/usr/bin/env python3
"""Check production health for the FedEx freight checker.

This script uses only public endpoints. It does not read secrets.
"""

from __future__ import annotations

import json
import re
import runpy
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo


WORKER_URL = "https://fedex-fuel-surcharge-checker.a1exwithkey.workers.dev/fuel-current"
GITHUB_CONFIG_URL = (
    "https://raw.githubusercontent.com/A1exwithkey/"
    "fedex-freight-checker/main/vercel_app/data/rate_config.json"
)
SITE_URL = "https://microsensor-fedex.vercel.app/"
EXCHANGE_URL = "https://microsensor-fedex.vercel.app/api/exchange-rate"
CALENDAR = runpy.run_path(str(Path(__file__).with_name("09_sync_fuel_config_from_worker.py")))


@dataclass
class CheckResult:
    name: str
    ok: bool
    detail: str


def fetch_text(url: str, timeout: int = 20) -> str:
    request = Request(url, headers={"user-agent": "fedex-health-check/1.0"})
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.read().decode("utf-8")
    except (HTTPError, URLError, OSError) as error:
        return fetch_text_with_curl(url, timeout, error)


def fetch_text_with_curl(url: str, timeout: int, original_error: BaseException) -> str:
    try:
        result = subprocess.run(
            [
                "curl",
                "-fsSL",
                "--max-time",
                str(timeout),
                "-A",
                "fedex-health-check/1.0",
                url,
            ],
            check=True,
            capture_output=True,
            text=True,
        )
        return result.stdout
    except (FileNotFoundError, subprocess.CalledProcessError) as curl_error:
        raise RuntimeError(f"{url} fetch failed: {original_error}; curl fallback failed: {curl_error}") from curl_error


def fetch_json(url: str) -> dict[str, Any]:
    return json.loads(fetch_text(url))


def percent(value: float | int | None) -> str:
    if value is None:
        return "null"
    return f"{float(value):.2f}%"


def config_percent(value: float | int | None) -> str:
    if value is None:
        return "null"
    return f"{float(value) * 100:.2f}%"


def deployed_versions(html: str, name: str) -> set[str]:
    match = re.search(rf'data-{name}-versions="([^"]*)"', html)
    return set(match[1].split("|")) if match else set()


def fuel_table_notice(config):
    try:
        html = fetch_text("https://www.fedex.com/en-cn/shipping/surcharges.html")
    except (OSError, RuntimeError):
        return "UNAVAILABLE"
    links = set(re.findall(r'/content/dam/fedex/international/rates/fedex-fuel-table-[\w-]+-apac\.pdf', html))
    if links - {config["fuel_table_url"].removeprefix("https://www.fedex.com")}:
        return "REVIEW_NEW_TABLE"
    if links:
        return "KNOWN_LINK"
    return "NO_TABLE_LINK" if "js-fuelsurcharge-config" in html else "UNAVAILABLE"


def verify_schedules(config, demand, site_html, day):
    fuel_versions = deployed_versions(site_html, "fuel")
    checks = []
    for offset in (0, 7):
        row = CALENDAR["published_week"](config, day + timedelta(days=offset))
        if not row:
            if offset == 0 or day.weekday() == 6:
                checks.append(CheckResult(f"fuel_day_plus_{offset}", False, "Missing Beijing week"))
            continue
        stamp = ":".join([row["start_date"], row["end_date"], config_percent(row["fedex_fuel_rate"]),
                          config_percent(row["default_fuel_rate"])])
        checks.append(CheckResult(f"fuel_day_plus_{offset}", stamp in fuel_versions, stamp))
    versions = deployed_versions(site_html, "demand")
    active = next((row for row in reversed(demand) if row["start"] <= str(day)), None)
    checks.append(CheckResult("current_demand", bool(active and (not active["end"] or active["end"] >= str(day))),
                              active["start"] if active else "missing"))
    for row in demand:
        if row == active or row["start"] > str(day):
            stamp = ":".join([row["start"], row["end"] or "", row["sha256"]])
            checks.append(CheckResult("deployed_demand", stamp in versions, row["start"]))
    return checks


def main() -> int:
    results: list[CheckResult] = []

    try:
        worker = fetch_json(WORKER_URL)
    except (ValueError, OSError, RuntimeError):
        worker = {"status": "UNAVAILABLE"}
    config = fetch_json(GITHUB_CONFIG_URL)
    demand = json.loads(fetch_text(GITHUB_CONFIG_URL.replace("rate_config", "demand_schedule")))
    site_html = fetch_text(SITE_URL)
    try:
        exchange = fetch_json(EXCHANGE_URL)
        reference_status = exchange.get("status")
    except (ValueError, OSError, RuntimeError):
        exchange = {}
        reference_status = "UNAVAILABLE"

    worker_period = worker.get("fedex_apply_week") or {}
    worker_week = worker_period.get("label")
    worker_fedex = worker.get("fedex_fuel_rate_percent")
    worker_tool = worker.get("tool_fuel_rate_percent")

    day = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    today = day.isoformat()
    results.extend(verify_schedules(config, demand, site_html, day))
    current = CALENDAR["published_week"](config, day) or {}
    config_week = current.get("label")
    config_fedex = current.get("fedex_fuel_rate")
    config_tool = current.get("default_fuel_rate")

    results.append(
        CheckResult(
            "worker_status",
            worker.get("status") == "OK",
            f"status={worker.get('status')}, cache={worker.get('cache_status')}",
        )
    )
    results.append(CheckResult(
        "fuel_week_current",
        str(worker_period.get("start_date") or "") <= today <= str(worker_period.get("end_date") or ""),
        f"beijing_date={today}, worker_week={worker_week}",
    ))
    results.append(
        CheckResult(
            "worker_vs_github_config",
            worker_week == config_week
            and percent(worker_fedex) == config_percent(config_fedex)
            and percent(worker_tool) == config_percent(config_tool),
            (
                f"worker={worker_week}, {percent(worker_fedex)} + buffer => {percent(worker_tool)}; "
                f"github={config_week}, {config_percent(config_fedex)} => {config_percent(config_tool)}"
            ),
        )
    )

    results.append(CheckResult("worker_table_version",
                               worker.get("sources", {}).get("fedex_fuel_table") == config["fuel_table_url"],
                               "Worker and configured APAC table URL must agree"))
    notice = fuel_table_notice(config)
    if notice == "REVIEW_NEW_TABLE":
        results.append(CheckResult("official_table_notice", False, notice))

    results.append(
        CheckResult(
            "calculator_exchange_default",
            bool(re.search(r'<input\b(?=[^>]*aria-label="汇率 USD/CNY")(?=[^>]*\bvalue="6\.5")[^>]*>', site_html)),
            "expected initial exchange rate: 1 USD = 6.5 CNY",
        )
    )

    # Basic sanity check that the app shell is the expected product.
    title_matches = re.findall(r"FedEx 运费核价助手", site_html)
    results.append(
        CheckResult(
            "site_identity",
            bool(title_matches),
            f"title_matches={len(title_matches)}",
        )
    )

    output = {
        "status": "OK" if all(item.ok for item in results) else "NEED_REVIEW",
        "official_table_notice": notice,
        "worker_checked_at_utc": worker.get("checked_at_utc"),
        "fuel_week": config_week,
        "fedex_fuel_rate": config_percent(config_fedex),
        "tool_fuel_rate": config_percent(config_tool),
        "ecb_reference_status": reference_status,
        "ecb_reference_date": exchange.get("source_date"),
        "checks": [item.__dict__ for item in results],
    }
    print(json.dumps(output, ensure_ascii=False, indent=2))
    return 0 if output["status"] == "OK" else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(
            json.dumps(
                {"status": "ERROR", "error": str(error)},
                ensure_ascii=False,
                indent=2,
            ),
            file=sys.stderr,
        )
        raise SystemExit(1)
