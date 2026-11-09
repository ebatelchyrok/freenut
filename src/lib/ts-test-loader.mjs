// Loads TypeScript modules of src/lib with Node's own type stripping: they
// are copied to a temporary folder with ".ts" added to relative imports and
// the Tauri API replaced by a stub, then the copy is imported.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LIB = dirname(fileURLToPath(import.meta.url));
const INVOKE = /^import \{ invoke \} from "@tauri-apps\/api\/core";$/m;
const INVOKE_STUB =
  'const invoke = async () => {\n  throw new Error("No backend in unit tests");\n};';

/** Imports `src/lib/<name>.ts` and the local modules it uses. */
export async function importLib(name) {
  const dir = mkdtempSync(join(tmpdir(), "freenut-lib-"));
  writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
  const pending = [name];
  const copied = new Set();
  while (pending.length > 0) {
    const current = pending.pop();
    if (copied.has(current)) continue;
    copied.add(current);
    const source = readFileSync(join(LIB, `${current}.ts`), "utf8")
      .replace(INVOKE, INVOKE_STUB)
      // JSON data is not copied: import it from src/lib itself.
      .replace(
        /from "\.\/([\w.-]+\.json)"/g,
        (_, file) => `from "${pathToFileURL(join(LIB, file)).href}"`,
      )
      .replace(/from "\.\/([\w-]+)";/g, (_, dependency) => {
        pending.push(dependency);
        return `from "./${dependency}.ts";`;
      });
    writeFileSync(join(dir, `${current}.ts`), source);
  }
  return import(pathToFileURL(join(dir, `${name}.ts`)).href);
}
