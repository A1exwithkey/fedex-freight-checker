#!/usr/bin/env python3
"""Check production health for the FedEx & DHL freight checker.

This script uses only public endpoints. It does not read secrets.
"""

from __future__ import annotations

import json
import re
import runpy
import subprocess
import sys
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo


GITHUB_DATA_BASE = (
    "https://raw.githubusercontent.com/A1exwithkey/"
    "fedex-freight-checker/main/vercel_app/data"
)
GITHUB_CONFIG_URL = f"{GITHUB_DATA_BASE}/rate_config.json"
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


def fuel_table_notice(config: dict[str, Any]) -> str:
    try:
        html = fetch_text("https://www.fedex.com/en-cn/shipping/surcharges.html")
    except (OSError, RuntimeError):
        return "UNAVAILABLE"
    links = set(re.findall(r'/content/dam/fedex/international/rates/fedex-fuel-table-[\w-]+-apac\.pdf', html))
    if links - {config["fuel_table_url"].removeprefix("https://www.fedex.com")}:
        return "REVIEW_NEW_TABLE"
    if links:
        return "KNOWN_LINK"
    return "LINK_UNVERIFIED"


def verify_schedules(config: dict[str, Any], demand: list[dict[str, Any]], site_html: str, day: date) -> list[CheckResult]:
    CALENDAR["validate_fuel_schedule"](config)
    fuel_versions = deployed_versions(site_html, "fuel")
    checks: list[CheckResult] = []
    for offset in (0, 7):
        row = CALENDAR["published_week"](config, day + timedelta(days=offset))
        if not row:
            if offset == 0 or day.weekday() == 6:
                checks.append(CheckResult(f"fuel_day_plus_{offset}", False, "Missing Beijing week"))
            continue
        stamp = ":".join([
            row["start_date"],
            row["end_date"],
            config_percent(row["fedex_fuel_rate"]),
            config_percent(row["default_fuel_rate"]),
        ])
        checks.append(CheckResult(f"fuel_day_plus_{offset}", stamp in fuel_versions, stamp))
    versions = deployed_versions(site_html, "demand")
    active = next((row for row in reversed(demand) if row["start"] <= str(day)), None)
    checks.append(CheckResult(
        "current_demand",
        bool(active and (not active["end"] or active["end"] >= str(day))),
        active["start"] if active else "missing",
    ))
    for row in demand:
        if row == active or row["start"] > str(day):
            stamp = ":".join([row["start"], row["end"] or "", row["sha256"]])
            name = "deployed_demand" if row == active else "deployed_demand_next"
            checks.append(CheckResult(name, stamp in versions, row["start"]))
    return checks


def verify_dhl_fuel(dhl_fuel: dict[str, Any], site_html: str, day: date) -> list[CheckResult]:
    weeks = dhl_fuel.get("weeks") or []
    buffer_rate = float(dhl_fuel.get("fuel_buffer_rate", 0.03))
    deployed = deployed_versions(site_html, "dhl-fuel")
    checks: list[CheckResult] = []
    for offset in (0, 7):
        target = (day + timedelta(days=offset)).isoformat()
        row = next((w for w in weeks if w["start"] <= target <= w["end"]), None)
        if not row:
            if offset == 0 or day.weekday() == 6:
                checks.append(CheckResult(f"dhl_fuel_day_plus_{offset}", False, "Missing Beijing week"))
            continue
        stamp = ":".join([
            row["start"],
            row["end"],
            config_percent(row["rate"]),
            config_percent(float(row["rate"]) + buffer_rate),
        ])
        checks.append(CheckResult(f"dhl_fuel_day_plus_{offset}", stamp in deployed, stamp))
    return checks


def verify_dhl_demand_free(dhl_rates: dict[str, Any], day: date) -> tuple[str, CheckResult]:
    until_str = dhl_rates.get("demandFreeUntil")
    if not isinstance(until_str, str):
        return "UNKNOWN", CheckResult("dhl_demand_free_window", False, "Missing demandFreeUntil")
    until = date.fromisoformat(until_str)
    days_left = (until - day).days
    if days_left > 7:
        return "OK", CheckResult("dhl_demand_free_window", True, f"free_until={until_str}, days_left={days_left}")
    if days_left >= 0:
        return (
            "EXPIRING_SOON",
            CheckResult("dhl_demand_free_upcoming", False, f"free_until={until_str}, days_left={days_left}"),
        )
    return "EXPIRED", CheckResult("dhl_demand_free_window", False, f"expired_since={until_str}")


def schedule_health(checks: list[CheckResult]) -> tuple[str, str]:
    upcoming_names = {"fuel_day_plus_7", "deployed_demand_next", "dhl_fuel_day_plus_7", "dhl_demand_free_upcoming"}
    current_checks = [item for item in checks if item.name not in upcoming_names]
    upcoming_checks = [item for item in checks if item.name in upcoming_names]
    return (
        "OK" if all(item.ok for item in current_checks) else "NEED_REVIEW",
        "NEED_REVIEW" if any(not item.ok for item in upcoming_checks)
        else "OK" if any(item.name == "fuel_day_plus_7" for item in upcoming_checks)
        else "PENDING",
    )


def load_official_fuel_reference(config: dict[str, Any], day: date) -> tuple[dict[str, Any], str]:
    try:
        source = runpy.run_path(str(Path(__file__).with_name("06_check_fedex_fuel_official_sources.py")))
        direct = source["build_payload"](
            float(config["fuel_buffer_rate"]),
            as_of=day,
            fetch_html=CALENDAR["fetch_text"],
        )
        return direct, "direct_eia"
    except (ValueError, OSError, RuntimeError, ImportError) as error:
        return {"status": "UNAVAILABLE", "note": str(error)}, "unavailable"


def load_official_dhl_fuel() -> tuple[list[dict[str, Any]] | None, str]:
    try:
        dhl_mod = runpy.run_path(str(Path(__file__).with_name("dhl_fuel_watch.py")))
        weeks = dhl_mod["parse_schedule"](dhl_mod["fetch_html"]())
        return weeks, "OK"
    except (ValueError, OSError, RuntimeError) as error:
        return None, str(error)


def main() -> int:
    results: list[CheckResult] = []

    config = fetch_json(GITHUB_CONFIG_URL)
    demand = json.loads(fetch_text(f"{GITHUB_DATA_BASE}/demand_schedule.json"))
    dhl_fuel = fetch_json(f"{GITHUB_DATA_BASE}/dhl_fuel_schedule.json")
    dhl_rates = fetch_json(f"{GITHUB_DATA_BASE}/dhl_rates.json")
    site_html = fetch_text(SITE_URL)
    try:
        exchange = fetch_json(EXCHANGE_URL)
        reference_status = exchange.get("status")
    except (ValueError, OSError, RuntimeError):
        exchange = {}
        reference_status = "UNAVAILABLE"

    day = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    today = day.isoformat()
    fuel_ref, fuel_ref_source = load_official_fuel_reference(config, day)
    deployed_checks = verify_schedules(config, demand, site_html, day)
    deployed_checks.extend(verify_dhl_fuel(dhl_fuel, site_html, day))
    dhl_demand_free_status, dhl_free_check = verify_dhl_demand_free(dhl_rates, day)
    deployed_checks.append(dhl_free_check)
    results.extend(deployed_checks)
    deployed_status, upcoming_status = schedule_health(deployed_checks)

    current = CALENDAR["published_week"](config, day) or {}
    config_week = current.get("label")
    config_fedex = current.get("fedex_fuel_rate")
    config_tool = current.get("default_fuel_rate")

    ref_ok = fuel_ref.get("status") == "OK"
    results.append(
        CheckResult(
            "official_fuel_source",
            ref_ok,
            f"source={fuel_ref_source}, status={fuel_ref.get('status')}",
        )
    )
    if ref_ok:
        ref_period = fuel_ref.get("fedex_apply_week") or {}
        ref_week = ref_period.get("label")
        ref_fedex = fuel_ref.get("fedex_fuel_rate_percent")
        ref_tool = fuel_ref.get("tool_fuel_rate_percent")
        results.append(CheckResult(
            "fuel_week_current",
            str(ref_period.get("start_date") or "") <= today <= str(ref_period.get("end_date") or ""),
            f"beijing_date={today}, ref_week={ref_week}",
        ))
        results.append(CheckResult(
            "official_vs_github_fedex_fuel",
            ref_week == config_week
            and percent(ref_fedex) == config_percent(config_fedex)
            and percent(ref_tool) == config_percent(config_tool),
            (
                f"{fuel_ref_source}={ref_week}, {percent(ref_fedex)} + buffer => {percent(ref_tool)}; "
                f"github={config_week}, {config_percent(config_fedex)} => {config_percent(config_tool)}"
            ),
        ))
        results.append(CheckResult(
            "fedex_table_version",
            fuel_ref.get("sources", {}).get("fedex_fuel_table") == config["fuel_table_url"],
            "Official fuel reference and configured APAC table URL must agree",
        ))

    official_dhl_weeks, dhl_official_status = load_official_dhl_fuel()
    results.append(CheckResult(
        "official_dhl_fuel_source",
        bool(official_dhl_weeks),
        dhl_official_status if official_dhl_weeks else f"error={dhl_official_status}",
    ))
    if official_dhl_weeks:
        official_dhl_cur = next((w for w in official_dhl_weeks if w["start"] <= today <= w["end"]), None)
        github_dhl_cur = next((w for w in (dhl_fuel.get("weeks") or []) if w["start"] <= today <= w["end"]), None)
        results.append(CheckResult(
            "official_vs_github_dhl_fuel",
            bool(official_dhl_cur and github_dhl_cur and official_dhl_cur == github_dhl_cur),
            f"official={official_dhl_cur}, github={github_dhl_cur}",
        ))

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

    title_matches = re.findall(r"运费核价助手", site_html)
    results.append(
        CheckResult(
            "site_identity",
            bool(title_matches),
            f"title_matches={len(title_matches)}",
        )
    )

    output = {
        "status": "OK" if all(item.ok for item in results) else "NEED_REVIEW",
        "deployed_rates_status": deployed_status,
        "upcoming_rates_status": upcoming_status,
        "fuel_reference_source": fuel_ref_source,
        "official_table_notice": notice,
        "fuel_week": config_week,
        "fedex_fuel_rate": config_percent(config_fedex),
        "tool_fuel_rate": config_percent(config_tool),
        "dhl_demand_free_status": dhl_demand_free_status,
        "ecb_reference_status": reference_status,
        "ecb_reference_date": exchange.get("date"),
        "checks": [
            {"name": item.name, "ok": item.ok, "detail": item.detail}
            for item in results
        ],
    }
    print(json.dumps(output, ensure_ascii=False, indent=2))
    return 0 if output["status"] == "OK" else 1


if __name__ == "__main__":
    sys.exit(main())
