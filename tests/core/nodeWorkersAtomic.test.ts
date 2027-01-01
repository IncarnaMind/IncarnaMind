import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, test } from "vitest";
import { buildNodeWorker } from "../setup/nodeWorkers";

function pingWorker(workerFile: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerFile);
    let settled = false;
    const finish = (err: Error | null, reply?: string) => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      if (err) reject(err);
      else resolve(reply ?? "");
    };
    worker.once("message", (msg: { reply?: string }) => finish(null, msg.reply ?? ""));
    worker.once("error", (err) => finish(err));
    worker.once("exit", (code) => finish(new Error(`Worker exited early (exit code ${code}).`)));
    worker.postMessage({ ping: true });
  });
}

describe("nodeWorkers atomic bundle publishing", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  test("never exposes a truncated or empty worker bundle during concurrent rebuilds", async () => {
    const dir = mkdtempSync(join(tmpdir(), "node-workers-atomic-"));
    dirs.push(dir);
    const entry = join(dir, "sampleWorker.ts");
    const outDir = join(dir, "cache");
    const padding = "x".repeat(64 * 1024);
    writeFileSync(
      entry,
      [
        `import { parentPort } from "node:worker_threads";`,
        `const pad = ${JSON.stringify(padding)};`,
        `parentPort?.on("message", () => parentPort?.postMessage({ reply: "ok:" + pad.length }));`,
      ].join("\n"),
    );

    const { outFile } = await buildNodeWorker(entry, outDir);
    let stop = false;
    const errors: string[] = [];

    const reader = (async () => {
      while (!stop) {
        try {
          const text = readFileSync(outFile, "utf8");
          if (text.length === 0) errors.push("observed 0-byte bundle");
          const reply = await pingWorker(outFile);
          if (reply !== `ok:${padding.length}`) errors.push(`unexpected reply: ${reply}`);
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
      }
    })();

    const rebuilder = (async () => {
      for (let i = 0; i < 6; i += 1) {
        await buildNodeWorker(entry, outDir);
      }
      stop = true;
    })();

    await Promise.all([reader, rebuilder]);
    expect(errors).toEqual([]);
    expect(readdirSync(outDir).filter((name) => name.startsWith(".stage-"))).toEqual([]);
  });
});
