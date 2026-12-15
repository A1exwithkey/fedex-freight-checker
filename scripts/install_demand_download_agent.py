"""Install the current user's FedEx PDF downloader on macOS."""

import os
import plistlib
import subprocess
import sys
from pathlib import Path

import pypdf  # Verify the selected interpreter has the archive dependency.


def main():
    label = "com.fedex.demand-pdf"
    domain = f"gui/{os.getuid()}"
    target = f"{domain}/{label}"
    home = Path.home()
    agent = home / "Library/LaunchAgents" / f"{label}.plist"
    logs = home / "Library/Logs/FedExDemand"
    logs.mkdir(parents=True, exist_ok=True)
    agent.parent.mkdir(parents=True, exist_ok=True)
    script = Path(__file__).resolve().with_name("download_demand_pdf.py")
    payload = {
        "Label": label,
        "ProgramArguments": [sys.executable, "-B", str(script)],
        "RunAtLoad": True,
        "StartCalendarInterval": [
            {"Day": day, "Hour": 16, "Minute": 37} for day in (1, 15)
        ],
        # Covers missed starts and fetch failures; the script gates Beijing slots.
        "StartInterval": 1800,
        "StandardOutPath": str(logs / "download.log"),
        "StandardErrorPath": str(logs / "download.err"),
    }
    ctl = "/bin/launchctl"
    subprocess.run([ctl, "print", domain], check=True, stdout=subprocess.DEVNULL)
    if subprocess.run([ctl, "print", target], capture_output=True).returncode == 0:
        subprocess.run([ctl, "bootout", target], check=True)
    agent.write_bytes(plistlib.dumps(payload))
    subprocess.run(["/usr/bin/plutil", "-lint", str(agent)], check=True)
    subprocess.run([ctl, "bootstrap", domain, str(agent)], check=True)
    print(f"Loaded {target} with pypdf {pypdf.__version__}")


if __name__ == "__main__":
    main()
