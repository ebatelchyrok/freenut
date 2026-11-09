#!/usr/bin/env node
// `pnpm clean:stale`: deletes what newer FreeNut trees no longer have.
//
// Unpacking an archive over an existing checkout adds and replaces files but
// never removes one, so a dropped file stays behind and tools still read it:
// the nine locales cut in step7 made `pnpm test:i18n-parity` fail with
// "de.json is missing 46 key(s)". Only the paths listed here are touched.
import { existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const REMOVED = [
  // step7: the interface ships in English and Russian only.
  "src/i18n/locales/de.json",
  "src/i18n/locales/es.json",
  "src/i18n/locales/fr.json",
  "src/i18n/locales/ja.json",
  "src/i18n/locales/ko.json",
  "src/i18n/locales/pt.json",
  "src/i18n/locales/tr.json",
  "src/i18n/locales/vi.json",
  "src/i18n/locales/zh.json",
  // step8b: `next dev` worked in dist/dev, inside the folder Tauri embeds
  // (cache included). It now uses .next, see next.config.ts.
  "dist/dev",
];

export function removeStale(root = ROOT, paths = REMOVED) {
  const removed = [];
  for (const path of paths) {
    const file = join(root, ...path.split("/"));
    if (!existsSync(file)) continue;
    rmSync(file, { force: true, recursive: true });
    removed.push(path);
  }
  return removed;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const removed = removeStale();
  console.log(
    removed.length === 0
      ? "clean:stale: nothing left over"
      : `clean:stale: removed ${removed.length}\n  ${removed.join("\n  ")}`,
  );
}
