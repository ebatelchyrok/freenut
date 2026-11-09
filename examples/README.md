# FreeNut scripts

Ready-to-use scripts for the local API. Turn the API on in
**Integrations → Local API** and copy the token, then:

```bash
export FREENUT_TOKEN=...            # Bearer token from Integrations
export FREENUT_API=http://127.0.0.1:10108   # default port
```

| Script | What it does |
| --- | --- |
| `node/puppeteer-bidi.mjs` | Starts a Camoufox profile and drives it with Puppeteer over WebDriver BiDi |
| `node/mass-run.mjs` | Runs a saved scenario on every profile with a tag and prints a report |
| `node/create-profiles.mjs` | Creates N Camoufox profiles, one proxy each, from `proxies.txt` |
| `python/run_scenario.py` | Same as `mass-run`, standard library only (`freenut.py` is the shared client) |
| `python/profiles_report.py` | CSV of every profile: name, tags, proxy, running, last launch |
| `windows/start-profiles.ps1` | Starts (or `-Stop`s) profiles by name or tag from PowerShell, optionally opening a URL |

`npm i puppeteer-core` is the only dependency (for `puppeteer-bidi.mjs`).
The rest need nothing beyond Node 18+ or Python 3.9+.

Dolphin{anty} scripts work too: point them at `FREENUT_API` instead of
`http://localhost:3001` and use `/v1.0/browser_profiles/{id}/start?automation=1`.
