"""python profiles_report.py [out.csv]

Writes a CSV of every profile: name, engine, version, tags, proxy, running
state and last launch time. Opens fine in Excel.
"""
import csv
import sys
from datetime import datetime

from freenut import api

out = sys.argv[1] if len(sys.argv) > 1 else "profiles.csv"
proxies = {p["id"]: p for p in api("/v1/proxies")}
rows = api("/v1/profiles")["profiles"]

with open(out, "w", newline="", encoding="utf-8-sig") as f:
    w = csv.writer(f, delimiter=";")
    w.writerow(["name", "browser", "version", "tags", "proxy", "running", "last_launch", "id"])
    for p in sorted(rows, key=lambda r: r["name"].lower()):
        proxy = proxies.get(p.get("proxy_id") or "")
        proxy_text = ""
        if proxy:
            s = proxy["proxy_settings"]
            proxy_text = f"{proxy['name']} ({s['proxy_type']}://{s['host']}:{s['port']})"
        last = p.get("last_launch")
        last_text = datetime.fromtimestamp(last).strftime("%Y-%m-%d %H:%M") if last else ""
        w.writerow([
            p["name"], p["browser"], p["version"], ", ".join(p.get("tags") or []),
            proxy_text, "yes" if p.get("is_running") else "", last_text, p["id"],
        ])
print(f"{len(rows)} profiles -> {out}")
