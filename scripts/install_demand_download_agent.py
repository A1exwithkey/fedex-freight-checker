"""Install the current user's FedEx demand archive & auto-publish agent on macOS."""

import argparse
import os
import plistlib
import subprocess
import sys
from pathlib import Path

import pypdf  # Verify the selected interpreter has the archive dependency.


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive-only", action="store_true",
                        help="Run download_demand_pdf.py without GitHub auto-publication")
    args = parser.parse_args()

    label = "com.fedex.demand-pdf"
    domain = f"gui/{os.getuid()}"
    target = f"{domain}/{label}"
    home = Path.home()
    agent = home / "Library/LaunchAgents" / f"{label}.plist"
    logs = home / "Library/Logs/FedExDemand"
    logs.mkdir(parents=True, exist_ok=True)
    agent.parent.mkdir(parents=True, exist_ok=True)

    if args.archive_only:
        script = Path(__file__).resolve().with_name("download_demand_pdf.py")
        program_args = [sys.executable, "-B", str(script)]
        out_log, err_log = logs / "download.log", logs / "download.err"
    else:
        script = Path(__file__).resolve().with_name("auto_publish_demand.py")
        program_args = [sys.executable, "-B", str(script), "--publish"]
        out_log, err_log = logs / "publish.log", logs / "publish.err"

    payload = {
        "Label": label,
        "ProgramArguments": program_args,
        "RunAtLoad": True,
        # Every Monday (1) and Thursday (4) at 16:37 local (Beijing) time.
        "StartCalendarInterval": [
            {"Weekday": weekday, "Hour": 16, "Minute": 37} for weekday in (1, 4)
        ],
        # Covers missed starts and fetch failures; the script gates Beijing slots.
        "StartInterval": 1800,
        "StandardOutPath": str(out_log),
        "StandardErrorPath": str(err_log),
    }
    ctl = "/bin/launchctl"
    subprocess.run([ctl, "print", domain], check=True, stdout=subprocess.DEVNULL)
    if subprocess.run([ctl, "print", target], capture_output=True).returncode == 0:
        subprocess.run([ctl, "bootout", target], check=True)
    agent.write_bytes(plistlib.dumps(payload))
    subprocess.run(["/usr/bin/plutil", "-lint", str(agent)], check=True)
    subprocess.run([ctl, "bootstrap", domain, str(agent)], check=True)
    mode = "archive-only" if args.archive_only else "auto-publish"
    print(f"Loaded {target} ({mode}, Mon/Thu 16:37) with pypdf {pypdf.__version__}")


if __name__ == "__main__":
    main()
