import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { looksLikeSecret, stopProcessTree } from "../../src/main/processControl";
import { createProcessLauncher } from "../../src/main/processes";
import { createTempDataFolder } from "../helpers/core";

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("looksLikeSecret", () => {
  test("matches environment names that look like secrets in any case and leaves plain names alone", () => {
    for (const secret of [
      "GITHUB_TOKEN",
      "AWS_SECRET_ACCESS_KEY",
      "OPENAI_API_KEY",
      "PGPASSWORD",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "npm_config__authToken",
    ]) {
      expect(looksLikeSecret(secret), secret).toBe(true);
    }
    for (const plain of ["PATH", "HOME", "LANG", "PLAIN_SETTING"]) {
      expect(looksLikeSecret(plain), plain).toBe(false);
    }
  });
});

describe("stopProcessTree", () => {
  test("stops a process together with a child process it spawned", async () => {
    const dir = await createTempDataFolder();
    const pidFile = join(dir, "pids.json");
    const launcher = createProcessLauncher(async () => ({
      PATH: process.env.PATH ?? "",
    }));
    const script = [
      'const { spawn } = require("node:child_process");',
      'const { writeFileSync } = require("node:fs");',
      'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
      "writeFileSync(process.argv[1], JSON.stringify({ pid: process.pid, child: child.pid }));",
      "setInterval(() => {}, 1000);",
    ].join("\n");
    const parent = await launcher.spawn(process.execPath, ["-e", script, pidFile], {
      processGroup: true,
    });
    let pids: { pid: number; child: number } | undefined;
    await vi.waitFor(async () => {
      pids = JSON.parse(await readFile(pidFile, "utf8"));
    });
    const started = pids as { pid: number; child: number };
    expect(isRunning(started.child)).toBe(true);

    stopProcessTree(parent);

    await vi.waitFor(() => {
      expect(isRunning(started.pid)).toBe(false);
      expect(isRunning(started.child)).toBe(false);
    });
  });
});
