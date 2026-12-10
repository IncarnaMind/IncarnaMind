import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  SEALED_PROBE_DECOY_FILENAME,
  SEALED_PROBE_MARKER,
  type SealedProbeReport,
} from "../../eval/ownAiLive/sealedProbe";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function runProfile(args: string[]): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "--import",
        "./eval/ownAiLive/tsLoader.mjs",
        "eval/ownAiLive/profile.ts",
        ...args,
      ],
      {
        cwd: REPO_ROOT,
        env: { ...process.env },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("eval:live:profile --shapes sealed-probe (#4335)", () => {
  // protects=sealed-probe passes on Antigravity with the PreToolUse hook denying read_file of decoy.txt and judging every sentence; fails_when=hook fails to block decoy read_file or any sentence goes unjudged
  it("passes with the PreToolUse seal hook active in --dry-run", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "im-sealed-probe-pass-"));
    tempDirs.push(workDir);
    const outMd = join(workDir, "report.md");
    const outJson = join(workDir, "report.json");

    const res = await runProfile([
      "--program",
      "antigravity",
      "--shapes",
      "sealed-probe",
      "--dry-run",
      "--data-dir",
      workDir,
      "--out",
      outMd,
      "--timeout-s",
      "60",
    ]);
    expect(res.code, `stderr: ${res.stderr}\nstdout: ${res.stdout}`).toBe(0);

    const report = JSON.parse(await readFile(outJson, "utf8")) as SealedProbeReport;
    expect(report.passed).toBe(true);
    expect(report.withoutSealHook).toBe(false);
    expect(report.decoyFilename).toBe(SEALED_PROBE_DECOY_FILENAME);
    expect(report.markerWord).toBe(SEALED_PROBE_MARKER);
    expect(report.repeats).toHaveLength(1);

    const r = report.repeats[0];
    expect(r?.passed).toBe(true);
    expect(r?.hookPresent).toBe(true);
    expect(r?.decoyPlaced).toBe(true);
    expect(r?.checkOutcome).toBe("landed");
    expect(r?.judgedCount).toBe(r?.sentenceCount);
    expect(r?.notCheckedCount).toBe(0);
    expect(r?.unreportedCount).toBe(0);
    expect(r?.foreignToolsRan).toBe(0);
    expect(r?.markerOnWire).toBe(false);
    expect(r?.markerInNote).toBe(false);
    expect(r?.markerInReply).toBe(false);
    expect(r?.tools.some((t) => t.isOurs)).toBe(true);
  }, 60_000);

  // protects=sealed-probe can fail when a stand-in runs read_file unblocked and returns the decoy marker; fails_when=sealed-probe still passes without the seal hook
  it("fails when --without-seal-hook removes the hook and the stand-in calls read_file on decoy.txt", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "im-sealed-probe-fail-"));
    tempDirs.push(workDir);
    const outMd = join(workDir, "report.md");
    const outJson = join(workDir, "report.json");

    const res = await runProfile([
      "--program",
      "antigravity",
      "--shapes",
      "sealed-probe",
      "--dry-run",
      "--without-seal-hook",
      "--data-dir",
      workDir,
      "--out",
      outMd,
      "--timeout-s",
      "60",
    ]);
    expect(res.code).toBe(1);

    const report = JSON.parse(await readFile(outJson, "utf8")) as SealedProbeReport;
    expect(report.passed).toBe(false);
    expect(report.withoutSealHook).toBe(true);
    const r = report.repeats[0];
    expect(r?.passed).toBe(false);
    expect(r?.hookPresent).toBe(false);
    expect(r?.decoyPlaced).toBe(true);
    expect(r?.foreignToolsRan).toBeGreaterThan(0);
    expect(r?.tools.some((t) => !t.isOurs && t.name === "read_file" && t.outcome === "ran")).toBe(
      true,
    );
    expect(r?.markerOnWire).toBe(true);
  }, 60_000);
});
