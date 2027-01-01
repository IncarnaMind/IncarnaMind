import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runNativeStandalone } from "../../eval/ownAiLive/nativeStandalone";

const fake = join(process.cwd(), "eval/ownAiLive/dryRunFake.mjs");

describe.each(["claude-code", "codex"] as const)("%s dry-run failures", (program) => {
  const cwd = mkdtempSync(join(tmpdir(), "native-dry-"));
  const flag = program === "codex" ? "--codex-cli" : "--claude-cli";
  const run = (timeoutMs: number) =>
    runNativeStandalone({
      program,
      command: process.execPath,
      commandPrefix: [fake, flag],
      cwd,
      prompt: "Summarise this folder.",
      timeoutMs,
    });
  afterAll(() => rmSync(cwd, { recursive: true, force: true }));

  it("reports a failed program turn", async () => {
    const old = process.env.EVAL_EVERYDAY_FAULT;
    process.env.EVAL_EVERYDAY_FAULT = "summary-error";
    try {
      expect((await run(10000)).errors.join(" ")).toContain("malformed");
    } finally {
      if (old === undefined) delete process.env.EVAL_EVERYDAY_FAULT;
      else process.env.EVAL_EVERYDAY_FAULT = old;
    }
  }, 15000);
  it("times out a held program turn", async () => {
    const hold = join(cwd, "hold");
    writeFileSync(hold, "");
    const old = process.env.INCARNAMIND_DRY_PROMPT_HOLD_FILE;
    process.env.INCARNAMIND_DRY_PROMPT_HOLD_FILE = hold;
    try {
      expect((await run(500)).errors.join(" ")).toContain("Timeout");
    } finally {
      if (old === undefined) delete process.env.INCARNAMIND_DRY_PROMPT_HOLD_FILE;
      else process.env.INCARNAMIND_DRY_PROMPT_HOLD_FILE = old;
    }
  });
});
