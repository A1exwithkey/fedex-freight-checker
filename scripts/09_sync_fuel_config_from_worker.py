#!/usr/bin/env python3
"""Sync vercel_app/data/rate_config.json from the public fuel Worker.

Current-week runs use the public Worker endpoint. Advance runs use the
existing EIA/FedEx source calculation and only stage the following week.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import runpy
import subprocess
import sys
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo


WORKER_URL = os.environ.get(
    "FUEL_WORKER_URL",
    "https://fedex-fuel-surcharge-checker.a1exwithkey.workers.dev/fuel-current",
)
CONFIG_PATH = Path(os.environ.get("RATE_CONFIG_PATH", "vercel_app/data/rate_config.json"))
BEIJING = ZoneInfo("Asia/Shanghai")


def fetch_text(url: str, timeout: int = 20, *, user_agent: str = "fedex-fuel-sync/1.0") -> str:
    request = Request(url, headers={"user-agent": user_agent})
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.read().decode("utf-8")
    except (URLError, OSError) as error:
        if isinstance(error, HTTPError) and error.code == 403:
            raise
        return fetch_text_with_curl(url, timeout, error, user_agent)


def fetch_text_with_curl(url: str, timeout: int, original_error: BaseException, user_agent: str) -> str:
    try:
        result = subprocess.run(
            ["curl", "-fsSL", "--max-time", str(timeout), "-A", user_agent, url],
            check=True,
            capture_output=True,
            text=True,
        )
        return result.stdout
    except (FileNotFoundError, subprocess.CalledProcessError) as curl_error:
        raise RuntimeError(f"{url} fetch failed: {original_error}; curl fallback failed: {curl_error}") from curl_error


def load_json(path: Path) -> dict[str, Any]:
    config = json.loads(path.read_text(encoding="utf-8"))
    validate_fuel_schedule(config)
    return config


def save_json(path: Path, payload: dict[str, Any]) -> None:
    validate_fuel_schedule(payload)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def today_utc_date() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%d")


def week_start(today: date) -> date:
    return today - timedelta(days=today.weekday())


def fuel_week_label(monday: date) -> str:
    return f"{monday} 至 {monday + timedelta(days=6)}"


def build_fuel_item(worker: dict[str, Any]) -> dict[str, Any]:
    apply_week = worker.get("fedex_apply_week") or {}
    required = [
        apply_week.get("start_date"),
        apply_week.get("end_date"),
        apply_week.get("label"),
        worker.get("fedex_fuel_rate_percent"),
        worker.get("fuel_buffer_percent"),
        worker.get("tool_fuel_rate_percent"),
    ]
    if any(value is None for value in required):
        raise ValueError("Worker payload is missing publishable fuel fields.")

    return {
        "start_date": apply_week["start_date"],
        "end_date": apply_week["end_date"],
        "label": apply_week["label"],
        "fedex_fuel_rate": round(float(worker["fedex_fuel_rate_percent"]) / 100, 6),
        "fuel_buffer_rate": round(float(worker["fuel_buffer_percent"]) / 100, 6),
        "default_fuel_rate": round(float(worker["tool_fuel_rate_percent"]) / 100, 6),
    }


def validate_rates(item: dict[str, Any]) -> None:
    fedex, buffer, total = (item[key] for key in ("fedex_fuel_rate", "fuel_buffer_rate", "default_fuel_rate"))
    if not (all(type(rate) in (int, float) for rate in (fedex, buffer, total))
            and 0 < fedex <= 1 and 0 < total <= 1 and buffer >= 0
            and math.isclose(fedex + buffer, total, abs_tol=0.000002)):
        raise ValueError("Worker fuel rates are invalid or inconsistent.")


def validate_fuel_schedule(config: dict[str, Any]) -> None:
    schedule = config.get("fuel_schedule", [])
    if not isinstance(schedule, list):
        raise ValueError("Fuel schedule must be a list.")
    previous = date.min
    for row in schedule:
        monday = date.fromisoformat(row["start_date"])
        if (monday <= previous or monday != week_start(monday)
                or row["start_date"] != str(monday)
                or row["end_date"] != str(monday + timedelta(days=6))
                or row["label"] != fuel_week_label(monday)):
            raise ValueError("Fuel schedule must contain unique, ordered Beijing Monday-Sunday periods.")
        validate_rates(row)
        previous = monday


def published_week(config: dict, today: date) -> dict | None:
    start = week_start(today)
    end = start + timedelta(days=6)
    label = fuel_week_label(start)
    matches = [row for row in config.get("fuel_schedule", []) if row["start_date"] == str(start)]
    if matches:
        row = matches[0]
        if len(matches) != 1 or row["end_date"] != str(end) or row["label"] != label:
            raise ValueError(f"Ambiguous or invalid fuel schedule for {label}")
    elif config.get("fuel_effective_label") == label:
        row = {**config, "label": label, "start_date": str(start), "end_date": str(end)}
    else:
        return None
    validate_rates(row)
    return row


def merge_schedule(config: dict[str, Any], next_item: dict[str, Any]) -> list[dict[str, Any]]:
    schedule = config.get("fuel_schedule") if isinstance(config.get("fuel_schedule"), list) else []
    merged_schedule = [
        item for item in schedule if item.get("start_date") != next_item["start_date"]
    ]
    merged_schedule.append(next_item)
    return sorted(merged_schedule, key=lambda item: str(item.get("start_date", "")))[-4:]


def sync_config(
    config: dict[str, Any], worker: dict[str, Any], today: date | None = None
) -> tuple[dict[str, Any], bool]:
    if worker.get("status") != "OK":
        raise ValueError(f"Worker status is not OK: {worker.get('status')}. {worker.get('note', '')}")

    next_item = build_fuel_item(worker)
    today = today or datetime.now(BEIJING).date()
    start = week_start(today)
    if (next_item["start_date"] != str(start) or next_item["end_date"] != str(start + timedelta(days=6))
            or next_item["label"] != fuel_week_label(start)):
        raise ValueError(f"Worker fuel week does not cover the current Beijing week: {next_item['label']}")
    validate_rates(next_item)
    current_label = config.get("fuel_effective_label")
    if str(current_label or "")[:10] > next_item["start_date"]:
        raise ValueError("Refusing to replace a newer fuel week.")
    active = published_week(config, today)
    if active and all(active.get(key) == val for key, val in next_item.items()):
        return config, False
    current_default = config.get("default_fuel_rate")
    changed = current_label != next_item["label"] or float(current_default) != float(next_item["default_fuel_rate"])
    merged_schedule = merge_schedule(config, next_item)

    next_config = {
        **config,
        "web_version": next_item["start_date"],
        "fuel_effective_label": next_item["label"],
        "fedex_fuel_rate": next_item["fedex_fuel_rate"],
        "fuel_buffer_rate": next_item["fuel_buffer_rate"],
        "default_fuel_rate": next_item["default_fuel_rate"],
        "fuel_schedule": merged_schedule,
        "fuel_update_method": "Auto synced from Cloudflare Worker public fuel endpoint by GitHub Actions watchdog.",
        "updated_at": today_utc_date(),
    }

    return next_config, changed or config.get("fuel_schedule") != merged_schedule


def stage_next_week(
    config: dict[str, Any], payload: dict[str, Any], monday: date
) -> tuple[dict[str, Any], str]:
    week = payload.get("fedex_apply_week") or {}
    if (payload.get("status") == "NEXT_WEEK_PENDING" and week.get("start_date")
            and date.fromisoformat(week["start_date"]) < monday):
        return config, "NEXT_WEEK_PENDING"
    if payload.get("status") != "OK":
        raise ValueError("Could not calculate fuel rates for the next Beijing week.")
    item = build_fuel_item(payload)
    if (item["start_date"] != str(monday) or item["label"] != fuel_week_label(monday)
            or item["end_date"] != str(monday + timedelta(days=6))):
        raise ValueError("Next fuel week has invalid dates.")
    validate_rates(item)
    schedule = merge_schedule(config, item)
    if schedule == config.get("fuel_schedule"):
        return config, "UNCHANGED"
    return {**config, "fuel_schedule": schedule}, "STAGED"


def prepare_next_week(config: dict[str, Any], today: date) -> int:
    monday = week_start(today) + timedelta(days=7)
    source = runpy.run_path(str(Path(__file__).with_name("06_check_fedex_fuel_official_sources.py")))
    payload = source["build_payload"](float(config["fuel_buffer_rate"]), as_of=monday, fetch_html=fetch_text)
    latest_observation = payload.get("newest_eia_price")
    if not latest_observation:
        raise ValueError("No EIA weekly observations could be parsed.")
    staged, status = stage_next_week(config, payload, monday)
    if status == "STAGED":
        save_json(CONFIG_PATH, staged)
    print(json.dumps({
        "status": status,
        "fuel_week": fuel_week_label(monday),
        "newest_eia_week_end_date": latest_observation["week_end_date"],
        "eia_source": payload["sources"]["eia_weekly_usgc_jet_fuel"],
    }, ensure_ascii=False))
    return 0


def main(*, skip_if_current: bool = False, prepare_next: bool = False) -> int:
    config = load_json(CONFIG_PATH)
    today = datetime.now(BEIJING).date()
    if prepare_next:
        return prepare_next_week(config, today)
    current_week = fuel_week_label(week_start(today))
    if skip_if_current and published_week(config, today):
        print(json.dumps({"status": "ALREADY_CURRENT", "fuel_week": current_week}, ensure_ascii=False))
        return 0

    try:
        worker = json.loads(fetch_text(WORKER_URL))
        next_config, changed = sync_config(config, worker, today)
    except (ValueError, RuntimeError, OSError) as error:
        if not skip_if_current:
            raise
        print(f"Worker unavailable or invalid ({type(error).__name__}); checking EIA directly.", file=sys.stderr)
        source = runpy.run_path(str(Path(__file__).with_name("06_check_fedex_fuel_official_sources.py")))
        worker = source["build_payload"](float(config["fuel_buffer_rate"]), as_of=today,
                                         fetch_html=fetch_text)
        next_config, changed = sync_config(config, worker, today)
        next_config["fuel_update_method"] = "GitHub Actions direct EIA fallback."

    if changed:
        save_json(CONFIG_PATH, next_config)

    print(json.dumps({
        "status": "UPDATED" if changed else "UNCHANGED",
        "worker_checked_at_utc": worker.get("checked_at_utc"),
        "eia_source": (worker.get("sources") or {}).get("eia_weekly_usgc_jet_fuel"),
        "fuel_week": worker.get("fedex_apply_week", {}).get("label"),
        "fedex_fuel_rate_percent": worker.get("fedex_fuel_rate_percent"),
        "tool_fuel_rate_percent": worker.get("tool_fuel_rate_percent"),
        "config_path": str(CONFIG_PATH),
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--skip-if-current", action="store_true",
                      help="Skip network access if this Beijing week is already published.")
    mode.add_argument("--prepare-next-week", action="store_true",
                      help="Stage the next Beijing week without changing the active rate.")
    args = parser.parse_args()
    try:
        raise SystemExit(main(skip_if_current=args.skip_if_current, prepare_next=args.prepare_next_week))
    except Exception as error:
        print(json.dumps({"status": "ERROR", "error": str(error)}, ensure_ascii=False, indent=2), file=sys.stderr)
        raise SystemExit(1)
