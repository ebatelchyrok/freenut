"""Tiny client for the FreeNut local API (standard library only)."""
import json
import os
import urllib.error
import urllib.request

API = os.environ.get("FREENUT_API", "http://127.0.0.1:10108")
TOKEN = os.environ.get("FREENUT_TOKEN", "")


def api(path, method="GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("Authorization", f"Bearer {TOKEN}")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            text = resp.read().decode()
    except urllib.error.HTTPError as err:
        raise SystemExit(f"{method} {path} -> HTTP {err.code}: {err.read().decode()}")
    return json.loads(text) if text else None


def profiles(tag=None, name=None):
    items = api("/v1/profiles")["profiles"]
    return [
        p
        for p in items
        if (not tag or tag in (p.get("tags") or []))
        and (not name or name.lower() in p["name"].lower())
    ]
