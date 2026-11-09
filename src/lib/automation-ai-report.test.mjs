import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAutomationAiReport,
  redactAutomationDiagnostic,
} from "./automation-ai-report.ts";

test("omits variables and screenshots and identifies missing DOM and console", () => {
  const run = { scenario_name: "Test", total_steps: 2 };
  const profile = {
    profile_name: "P",
    status: "failed",
    steps_done: 1,
    error: "Oops",
    logs: [{ time: 1, level: "step", message: "▶ click: #save" }],
    variables: { password: "never-include-me" },
    screenshots: ["/secret/path"],
  };
  const report = buildAutomationAiReport(run, profile);
  assert.match(report, /Last recorded step: ▶ click: #save/);
  assert.match(report, /Page DOM: not collected/);
  assert.match(report, /Browser console: not collected/);
  assert.doesNotMatch(report, /never-include-me|\/secret\/path/);
});
test("redacts common credentials and URL query strings", () => {
  const value = redactAutomationDiagnostic(
    "password=abc token:xyz Bearer aaa https://u:p@example.com/test?key=secret#x",
  );
  for (const secret of ["abc", "xyz", "aaa", "secret", "u:p"])
    assert.ok(!value.includes(secret));
  assert.match(value, /example\.com\/test\?\[redacted\]/);
});
test("only includes last 40 events", () => {
  const logs = Array.from({ length: 50 }, (_, i) => ({
    time: 1,
    level: "info",
    message: `event-${i}`,
  }));
  const report = buildAutomationAiReport(
    { scenario_name: "S", total_steps: 0 },
    { profile_name: "P", status: "success", steps_done: 0, logs },
  );
  assert.doesNotMatch(report, /event-9\b/);
  assert.match(report, /event-10\b/);
});
test("includes explicitly collected raw diagnostics and their coverage status", () => {
  const report = buildAutomationAiReport(
    { scenario_name: "S", total_steps: 1 },
    { profile_name: "P", status: "failed", steps_done: 0, logs: [] },
    {
      dom: "<main>fixture-secret</main>",
      dom_status: "top-level only",
      console: ["[error] fixture-console"],
      console_status: "partial",
    },
  );
  assert.match(report, /fixture-secret/);
  assert.match(report, /fixture-console/);
  assert.match(report, /top-level only/);
  assert.doesNotMatch(report, /Page DOM: not collected/);
});
test("marks the failing block, its path and redacts typed values", () => {
  const scenario = {
    steps: [
      { id: "a", type: "navigate", url: "https://example.com/x?token=1" },
      {
        id: "b",
        type: "if",
        then: [{ id: "c", type: "type", selector: "#pwd", value: "hunter2" }],
        else: [{ id: "d", type: "click", selector: "#x" }],
      },
    ],
  };
  const report = buildAutomationAiReport(
    { scenario_name: "S", total_steps: 4 },
    {
      profile_name: "P",
      status: "failed",
      steps_done: 2,
      logs: [],
      visited_steps: ["a", "b", "c"],
      failed_step: "c",
    },
    {
      dom: null,
      dom_status: "x",
      console: [],
      console_status: "y",
      url: "https://example.com/login?next=1",
    },
    scenario,
  );
  assert.match(report, /Failed step: #2 if › then #1 type/);
  assert.match(report, /✓ navigate/);
  assert.match(report, /✗ \[then\] type/);
  assert.match(report, /· \[else\] click/);
  assert.match(report, /Page URL: https:\/\/example\.com\/login\?\[redacted\]/);
  assert.doesNotMatch(report, /hunter2/);
});
test("reports a failed block that no longer exists in the scenario", () => {
  const report = buildAutomationAiReport(
    { scenario_name: "S", total_steps: 1 },
    {
      profile_name: "P",
      status: "failed",
      steps_done: 0,
      logs: [],
      failed_step: "gone",
    },
    null,
    { steps: [{ id: "a", type: "click" }] },
  );
  assert.match(report, /id gone \(not found/);
  assert.match(report, /· click/);
});

test("hides the password, mail password, 2FA key and seed of a saved account", () => {
  const report = buildAutomationAiReport(
    { scenario_name: "S", total_steps: 1 },
    {
      profile_name: "P",
      status: "failed",
      steps_done: 0,
      logs: [],
      visited_steps: ["s"],
      failed_step: "s",
    },
    null,
    {
      steps: [
        {
          id: "s",
          type: "save_account",
          login: "{{fake.username}}",
          password: "pw-plain-1",
          email_password: "mail-plain-2",
          totp: "JBSWY3DPEHPK3PXP",
          seed: "abandon ability able about above absent",
        },
      ],
    },
  );
  assert.match(report, /\{\{fake\.username\}\}/);
  assert.match(report, /redacted, 39 chars/);
  assert.doesNotMatch(
    report,
    /pw-plain-1|mail-plain-2|JBSWY3DPEHPK3PXP|abandon ability/,
  );
});
