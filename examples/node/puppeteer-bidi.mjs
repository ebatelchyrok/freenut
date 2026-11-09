// node puppeteer-bidi.mjs "<profile name>" [url]
// Starts a Camoufox profile and drives it with Puppeteer over WebDriver BiDi.
import puppeteer from "puppeteer-core";
import { api, profiles } from "./api.mjs";

const [name = "", url = "https://ipinfo.io/json"] = process.argv.slice(2);
const [profile] = await profiles({ name });
if (!profile) throw new Error(`No profile matches "${name}"`);

const run = await api(`/v1/profiles/${profile.id}/run`, {
  method: "POST",
  body: { headless: false },
});
console.log(`Started ${profile.name}: ${run.protocol} ${run.ws_endpoint}`);

const browser = await puppeteer.connect({
  browserWSEndpoint: run.ws_endpoint,
  protocol: "webDriverBiDi",
});
const [page] = await browser.pages();
await page.goto(url, { waitUntil: "load" });
console.log(await page.title(), "\n", await page.evaluate(() => document.body.innerText.slice(0, 500)));
await page.screenshot({ path: `${profile.name}.png` });

await browser.disconnect();
await api(`/v1/profiles/${profile.id}/kill`, { method: "POST" });
