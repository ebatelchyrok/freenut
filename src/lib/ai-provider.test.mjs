import assert from "node:assert/strict";
import test from "node:test";
import { aiNeedsNoKey } from "./ai-provider.ts";

test("classifies exact hosts, not lookalike domains or query text", () => {
  assert.equal(aiNeedsNoKey("http://localhost:11434/v1"), "local");
  assert.equal(aiNeedsNoKey("http://[::1]:1234/v1"), "local");
  assert.equal(aiNeedsNoKey("https://text.pollinations.ai/openai"), "free");
  for (const url of [
    "https://localhost.evil.test",
    "https://pollinations.ai.evil.test",
    "https://evil.test/path/pollinations.ai",
    "file://localhost/",
    "bad url",
  ]) {
    assert.equal(aiNeedsNoKey(url), null, url);
  }
});
