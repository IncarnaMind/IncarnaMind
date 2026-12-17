import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import { processFile } from "../../src/core/documents/processing";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
test("lines", { timeout: 300_000 }, async () => {
  const out = process.env.PROBE_DIR ?? "";
  for (const name of (process.env.PROBE_FILES ?? "").split("|")) {
    const target = join(out, `${name.replaceAll("/", "__")}.jsonl`);
    rmSync(target, { force: true });
    process.env.PROBE_LINES = target;
    await processFile({ task: "process", documentId: name, kind: "pdf", file: join(ROOT, name) });
  }
});
