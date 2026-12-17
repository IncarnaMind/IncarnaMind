import { mkdirSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import { processFile } from "../../src/core/documents/processing";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = process.env.PROBE_OUT ?? "";
async function pdfsUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await pdfsUnder(path)));
    else if (entry.name.toLowerCase().endsWith(".pdf")) found.push(path);
  }
  return found;
}
test("dump", { timeout: 300_000 }, async () => {
  mkdirSync(OUT, { recursive: true });
  for (const file of await pdfsUnder(join(ROOT, process.env.PROBE_ROOT ?? "eval"))) {
    const name = relative(ROOT, file).split(sep).join("/");
    const read = await processFile({ task: "process", documentId: name, kind: "pdf", file });
    if (read.outcome !== "ready") continue;
    if (!read.pages.some((p) => /\p{Script=Han}/u.test(p.text))) continue;
    const text = read.pages.map((p) => "=== p" + p.page + "\n" + p.text).join("\n");
    writeFileSync(join(OUT, name.replaceAll("/", "__") + ".txt"), text);
  }
});
