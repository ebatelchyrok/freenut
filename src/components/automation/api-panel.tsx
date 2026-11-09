"use client";

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CodeSnippet } from "@/components/ui/code-snippet";

interface ApiSettings {
  api_enabled?: boolean;
  api_token?: string | null;
}

function Example({ title, code }: { title: string; code: string }) {
  return (
    <div className="grid gap-1.5">
      <p className="text-sm font-medium">{title}</p>
      <CodeSnippet code={code} multiline />
    </div>
  );
}

/**
 * How to drive FreeNut from code: the scenario REST API, a
 * Dolphin{anty}-compatible start endpoint and raw WebDriver BiDi for
 * Puppeteer / Playwright / Selenium.
 */
export function AutomationApiPanel({
  scenarioId,
  profileId,
}: {
  scenarioId?: string;
  profileId?: string;
}) {
  const { t } = useTranslation();
  const [port, setPort] = useState<number | null>(null);
  const [token, setToken] = useState<string>("");
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [settings, status] = await Promise.all([
          invoke<ApiSettings>("get_app_settings"),
          invoke<number | null>("get_api_server_status"),
        ]);
        if (cancelled) return;
        setEnabled(Boolean(settings.api_enabled));
        setToken(settings.api_token ?? "");
        setPort(status ?? null);
      } catch {
        // Settings unavailable: placeholders below still explain the API.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const base = `http://127.0.0.1:${port ?? 10108}`;
  const auth = `Authorization: Bearer ${token ? "$FREENUT_TOKEN" : "TOKEN"}`;
  const sid = scenarioId ?? "SCENARIO_ID";
  const pid = profileId ?? "PROFILE_ID";

  const runScenario = `curl -X POST ${base}/v1/scenarios/${sid}/run \\
  -H "${auth}" -H "Content-Type: application/json" \\
  -d '{"profile_ids": ["${pid}"], "concurrency": 3, "headless": true,
       "variables": {"query": "hello"}}'

# progress, logs and extracted variables
curl ${base}/v1/automation/runs/RUN_ID -H "${auth}"`;

  const execute = `curl -X POST ${base}/v1/automation/execute \\
  -H "${auth}" -H "Content-Type: application/json" \\
  -d '{"profile_ids": ["${pid}"], "headless": true, "scenario": {
        "id": "", "name": "inline", "variables": {},
        "steps": [
          {"id": "1", "type": "navigate", "url": "https://example.com"},
          {"id": "2", "type": "extract", "selector": "h1", "save_as": "title"}
        ]}}'`;

  const dolphin = `# Dolphin{anty}-compatible: existing scripts only change the port
curl "${base}/v1.0/browser_profiles/${pid}/start?automation=1&headless=1" -H "${auth}"
# -> {"success":true,"automation":{"port":PORT,"wsEndpoint":"/session","protocol":"webDriverBiDi"}}
curl "${base}/v1.0/browser_profiles/${pid}/stop" -H "${auth}"`;

  const puppeteer = `import puppeteer from "puppeteer-core";

const res = await fetch("${base}/v1.0/browser_profiles/${pid}/start?automation=1", {
  headers: { Authorization: "Bearer " + process.env.FREENUT_TOKEN },
});
const { automation } = await res.json();
const browser = await puppeteer.connect({
  browserWSEndpoint: \`ws://127.0.0.1:\${automation.port}\${automation.wsEndpoint}\`,
  protocol: "webDriverBiDi",
});
const [page] = await browser.pages();
await page.goto("https://example.com");
console.log(await page.title());
await browser.disconnect();`;

  const python = `import os, requests

base = "${base}"
headers = {"Authorization": "Bearer " + os.environ["FREENUT_TOKEN"]}
info = requests.get(f"{base}/v1.0/browser_profiles/${pid}/start?automation=1",
                    headers=headers).json()["automation"]

# Raw WebDriver BiDi over websocket (pip install websockets)
import asyncio, json, websockets
async def main():
    async with websockets.connect(f"ws://127.0.0.1:{info['port']}/session") as ws:
        await ws.send(json.dumps({"id": 1, "method": "session.new",
                                  "params": {"capabilities": {}}}))
        print(await ws.recv())
asyncio.run(main())`;

  return (
    <div className="grid gap-5">
      <div className="rounded-lg border bg-foreground/[0.03] p-3 text-sm">
        {port ? (
          <p>{t("automation.api.running", { url: base })}</p>
        ) : (
          <p className="text-warning-text">
            {enabled
              ? t("automation.api.notRunning")
              : t("automation.api.disabled")}
          </p>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          {t("automation.api.tokenHint")}
        </p>
      </div>
      <Example title={t("automation.api.runScenario")} code={runScenario} />
      <Example title={t("automation.api.execute")} code={execute} />
      <Example title={t("automation.api.dolphin")} code={dolphin} />
      <Example title={t("automation.api.puppeteer")} code={puppeteer} />
      <Example title={t("automation.api.python")} code={python} />
    </div>
  );
}
