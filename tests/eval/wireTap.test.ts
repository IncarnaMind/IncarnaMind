import { type ChildProcessByStdio, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";

const TAP = fileURLToPath(new URL("../../eval/ownAiLive/wireTap.mjs", import.meta.url));
// About the size of a model catalog a program prints, far past what a pipe holds.
const BYTES = 1_000_000;

let folder: string;
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

/** The tap around a stand-in program that prints `BYTES` bytes and exits with code 7. */
async function startTap(
  source = `process.stdout.write("x".repeat(${BYTES}), () => process.exit(7));\n`,
): Promise<ChildProcessByStdio<Writable, Readable, null>> {
  folder = await mkdtemp(join(tmpdir(), "wire-tap-"));
  const program = join(folder, "program.mjs");
  await writeFile(program, source);
  const config = join(folder, "tap.json");
  await writeFile(
    config,
    JSON.stringify({ command: process.execPath, prefixArgs: [program], program: "stand-in" }),
  );
  return spawn(process.execPath, [TAP, "--tap-config", config], {
    stdio: ["pipe", "pipe", "inherit"],
  });
}

const ended = (tap: ChildProcessByStdio<Writable, Readable, null>) =>
  new Promise<number | null>((done) => tap.once("close", (code) => done(code)));

describe("the measuring program's wire tap", () => {
  test.skipIf(process.platform === "win32")(
    "stops its program even if it ignores termination",
    async () => {
      const tap = await startTap(
        'process.on("SIGTERM", () => {}); process.stdout.write(String(process.pid) + "\\n"); setInterval(() => {}, 1000);',
      );
      const childPid = await new Promise<number>((resolve) =>
        tap.stdout.once("data", (chunk: Buffer) => resolve(Number(chunk.toString().trim()))),
      );
      const closed = ended(tap);
      tap.kill("SIGTERM");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stopped = await Promise.race([
        closed.then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), 8000);
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (!stopped) {
        process.kill(childPid, "SIGKILL");
        tap.kill("SIGKILL");
        await closed;
      }
      expect(stopped).toBe(true);
    },
    15_000,
  );
  test("a reader that stops after the first chunk for a second gets every byte and the program's own exit code", async () => {
    const tap = await startTap();
    tap.stdin.end();
    const closed = ended(tap);
    let received = 0;
    tap.stdout.once("data", () => {
      tap.stdout.pause();
      setTimeout(() => tap.stdout.resume(), 1_000);
    });
    tap.stdout.on("data", (chunk: Buffer) => {
      received += chunk.length;
    });
    expect(await closed).toBe(7);
    expect(received).toBe(BYTES);
  });

  test("a reader that goes away after the first chunk doesn't keep the tap running", async () => {
    const tap = await startTap();
    tap.stdin.end();
    const closed = ended(tap);
    tap.stdout.once("data", () => tap.stdout.destroy());
    const gone = await Promise.race([
      closed.then(() => true),
      new Promise<boolean>((done) => setTimeout(() => done(false), 10_000)),
    ]);
    if (!gone) tap.kill("SIGKILL");
    expect(gone).toBe(true);
  });
});
