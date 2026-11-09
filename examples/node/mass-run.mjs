// node mass-run.mjs <scenario id> [tag] [concurrency]
// Runs a saved scenario on every profile with the tag and waits for the report.
import { api, profiles, sleep } from "./api.mjs";

const [scenarioId, tag, concurrency = "3"] = process.argv.slice(2);
if (!scenarioId) {
  const list = await api("/v1/scenarios");
  console.log("Scenarios:");
  for (const s of list) console.log(`  ${s.id}  ${s.name}`);
  process.exit(0);
}
const targets = (await profiles({ tag })).filter((p) => p.browser === "camoufox");
console.log(`Running on ${targets.length} profiles…`);
let run = await api(`/v1/scenarios/${scenarioId}/run`, {
  method: "POST",
  body: {
    profile_ids: targets.map((p) => p.id),
    concurrency: Number(concurrency),
    headless: true,
  },
});
const runId = run.id;
while (!run.finished_at) {
  await sleep(3000);
  run = await api(`/v1/automation/runs/${runId}`);
  const done = run.profiles.filter((p) => p.finished_at).length;
  process.stdout.write(`\r${done}/${run.profiles.length} done`);
}
console.log(`\n${run.status}`);
for (const p of run.profiles) {
  console.log(`${p.status.padEnd(9)} ${p.profile_name}${p.error ? `  ${p.error}` : ""}`);
}
