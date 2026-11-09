"""python run_scenario.py <scenario id> [tag] [concurrency]

Runs a saved scenario on every Camoufox profile with the tag, waits for the
result and prints a per-profile report. Without arguments lists scenarios.
"""
import sys
import time

from freenut import api, profiles

args = sys.argv[1:]
if not args:
    for s in api("/v1/scenarios"):
        print(f"  {s['id']}  {s['name']}")
    sys.exit(0)

scenario_id = args[0]
tag = args[1] if len(args) > 1 else None
concurrency = int(args[2]) if len(args) > 2 else 3

targets = [p for p in profiles(tag=tag) if p["browser"] == "camoufox"]
print(f"Running on {len(targets)} profiles...")
run = api(
    f"/v1/scenarios/{scenario_id}/run",
    "POST",
    {"profile_ids": [p["id"] for p in targets], "concurrency": concurrency, "headless": True},
)
while not run.get("finished_at"):
    time.sleep(3)
    run = api(f"/v1/automation/runs/{run['id']}")
    done = sum(1 for p in run["profiles"] if p.get("finished_at"))
    print(f"\r{done}/{len(run['profiles'])} done", end="", flush=True)

print(f"\n{run['status']}")
for p in run["profiles"]:
    extra = f"  {p['error']}" if p.get("error") else ""
    found = {k: v for k, v in (p.get("variables") or {}).items() if v}
    print(f"{p['status']:<9} {p['profile_name']}{extra}  {found or ''}")
