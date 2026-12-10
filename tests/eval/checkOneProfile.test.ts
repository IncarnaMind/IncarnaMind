/**
 * Smoke test for `npm run eval:live:profile -- --program claude-code --shapes check-one --dry-run`
 * (#4265): runs completely offline against the scripted own-AI stand-in and asserts all five steps
 * (whole-Note 30-sentence check + Check now + Search all Documents + Check anyway + wording
 * re-check) land their marks and record timing, AI request counts, and the one-sentence prompt.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import type { CheckOneReport } from "../../eval/ownAiLive/checkOne";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(__dirname, "../..");

describe("eval:live:profile --shapes check-one (#4265)", () => {
  // protects=the check-one live profiler shape runs offline against the stand-in and records seconds, marks, AI request counts, and one-sentence prompts for all five steps; fails_when=the command fails, a single-sentence step checks more than 1 sentence, or any card action fails to land
  it("runs all five check-one steps against the stand-in with no network", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-co-"));
    const outMd = join(temp, "report.md");
    const outJson = join(temp, "report.json");
    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
          "--import",
          "./eval/ownAiLive/tsLoader.mjs",
          "eval/ownAiLive/profile.ts",
          "--program",
          "claude-code",
          "--shapes",
          "check-one",
          "--dry-run",
          "--data-dir",
          temp,
          "--out",
          outMd,
        ],
        { cwd: REPO_ROOT, timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
      );

      expect(stdout).toContain("One-sentence Check Profile");
      const markdown = await readFile(outMd, "utf8");
      const report = JSON.parse(await readFile(outJson, "utf8")) as CheckOneReport;

      expect(report.program).toBe("claude-code");
      expect(report.dryRun).toBe(true);
      expect(report.noteSentenceCount).toBe(30);
      expect(report.steps.map((step) => step.id)).toEqual([
        "whole-note",
        "check-now",
        "search-all",
        "check-anyway",
        "use-wording",
      ]);

      for (const step of report.steps) {
        expect(step.errors, `${step.id} errors`).toEqual([]);
        expect(step.wallSec, `${step.id} wallSec`).toBeGreaterThanOrEqual(0);
        expect(step.aiRequests, `${step.id} aiRequests`).toBeGreaterThanOrEqual(1);
        expect(step.mark, `${step.id} mark`).not.toBe("unmarked");
      }

      const byId = Object.fromEntries(report.steps.map((step) => [step.id, step]));
      expect(byId["whole-note"]?.markDetails.total).toBe(30);
      expect(byId["check-now"]?.markDetails.state).toBe("supported");
      expect(byId["search-all"]?.markDetails.state).toBe("supported");
      expect(byId["search-all"]?.markDetails.widened).toBe(true);
      expect(byId["check-anyway"]?.markDetails.state).toBe("unsupported");
      expect(byId["use-wording"]?.markDetails.state).toBe("supported");

      // Every one-sentence step records the exact prompt sent to the program and only 1 sentence in check_mind_yourself.
      for (const id of ["check-now", "search-all", "check-anyway", "use-wording"] as const) {
        const prompt = byId[id]?.prompt;
        expect(prompt?.userPrompt, `${id} userPrompt`).toBeTruthy();
        expect(prompt?.systemPrompt, `${id} systemPrompt`).toBeTruthy();
        expect(prompt?.checkTaskSentences, `${id} checkTaskSentences`).toHaveLength(1);
      }

      expect(markdown).toContain("## One-sentence prompts sent");
      expect(markdown).toContain("Northwind-Archive-Annex");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);

  // protects=the check-one live profiler shape runs whole-Note Check on ACP programs in parallel workers (2 for 30 sentences) and single-sentence steps through the narrowed preloaded check offer; fails_when=Antigravity runs whole-note serially in 1 worker, fails any step, or sends more than 1 sentence in a one-sentence step
  it("runs all five check-one steps for an ACP program (antigravity) with parallel whole-Note workers against dryRunFake", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-co-acp-"));
    const outMd = join(temp, "report.md");
    const outJson = join(temp, "report.json");
    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
          "--import",
          "./eval/ownAiLive/tsLoader.mjs",
          "eval/ownAiLive/profile.ts",
          "--program",
          "antigravity",
          "--mode",
          "acts",
          "--shapes",
          "check-one",
          "--dry-run",
          "--data-dir",
          temp,
          "--out",
          outMd,
        ],
        { cwd: REPO_ROOT, timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
      );

      expect(stdout).toContain("One-sentence Check Profile — Antigravity CLI");
      const markdown = await readFile(outMd, "utf8");
      const report = JSON.parse(await readFile(outJson, "utf8")) as CheckOneReport;
      expect(report.program).toBe("antigravity");
      expect(report.mode).toBe("acts");
      expect(report.noteSentenceCount).toBe(30);
      expect(report.steps.map((step) => step.id)).toEqual([
        "whole-note",
        "check-now",
        "search-all",
        "check-anyway",
        "use-wording",
      ]);
      for (const step of report.steps) {
        expect(step.errors, `${step.id} errors`).toEqual([]);
        expect(step.aiRequests, `${step.id} aiRequests`).toBeGreaterThanOrEqual(1);
        expect(step.mark, `${step.id} mark`).not.toBe("unmarked");
        const stepProfiles =
          step.workerProfiles && step.workerProfiles.length > 0
            ? step.workerProfiles
            : step.profile
              ? [step.profile]
              : [];
        expect(stepProfiles.length, `${step.id} profiles`).toBeGreaterThan(0);
        for (const profile of stepProfiles) {
          expect(profile.stretches.length, `${step.id} stretches`).toBeGreaterThan(0);
          expect(profile.accountedPct, `${step.id} accountedPct`).toBeGreaterThanOrEqual(99);
          expect(profile.accountedPct, `${step.id} accountedPct`).toBeLessThanOrEqual(101);
          expect(profile.totals.modelTurns, `${step.id} modelTurns`).toBeGreaterThanOrEqual(1);
          expect(profile.totals.tools, `${step.id} tools`).toBeGreaterThanOrEqual(1);
          expect(
            profile.stretches.some(
              (s) =>
                s.meta?.toolName === "check_mind_yourself" || s.meta?.toolName === "report_check",
            ),
            `${step.id} check tool stretch`,
          ).toBe(true);
        }
        expect(
          stepProfiles.some((p) => p.stretches.some((s) => s.meta?.toolName === "report_check")),
          `${step.id} report_check stretch`,
        ).toBe(true);
        expect(
          stepProfiles.some((p) => p.resultOnScreenMs !== null),
          `${step.id} resultOnScreenMs`,
        ).toBe(true);
      }
      const byId = Object.fromEntries(report.steps.map((step) => [step.id, step]));
      expect(byId["whole-note"]?.workerRuns).toBe(2);
      expect(byId["whole-note"]?.workerProfiles).toHaveLength(2);
      expect(byId["whole-note"]?.markDetails.total).toBe(30);
      expect(byId["whole-note"]?.workerProfiles?.[0]?.checkCounts?.total).toBe(30);
      expect(markdown).toContain("## Per-stretch summary");
      expect(markdown).toContain("## Per-request stretch tables");
      expect(markdown).toContain("report_check");
      // 2 parallel whole-note workers + 4 single-sentence steps = 6 stretch tables.
      expect(markdown.match(/\| \| \*\*TOTAL\*\* \|/g)).toHaveLength(6);
      expect(byId["check-now"]?.markDetails.state).toBe("supported");
      expect(byId["search-all"]?.markDetails.state).toBe("supported");
      expect(byId["search-all"]?.markDetails.widened).toBe(true);
      expect(byId["check-anyway"]?.markDetails.state).toBe("unsupported");
      expect(byId["use-wording"]?.markDetails.state).toBe("supported");
      for (const id of ["check-now", "search-all", "check-anyway", "use-wording"] as const) {
        expect(byId[id]?.prompt?.userPrompt, `${id} userPrompt`).toContain(
          "<preloaded-check-data>",
        );
        expect(byId[id]?.prompt?.checkTaskSentences, `${id} checkTaskSentences`).toHaveLength(1);
      }
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);

  // protects=check-one --check-sentences 120 spawns 4 parallel ACP workers (MOST_RUNS) and lands all 120 verdicts; fails_when=120-sentence Note spawns fewer than 4 workers or drops verdicts
  it("spawns 4 parallel ACP workers for --check-sentences 120 in --dry-run", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-co-120-"));
    const outMd = join(temp, "report.md");
    const outJson = join(temp, "report.json");
    try {
      await execFileAsync(
        process.execPath,
        [
          "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
          "--import",
          "./eval/ownAiLive/tsLoader.mjs",
          "eval/ownAiLive/profile.ts",
          "--program",
          "antigravity",
          "--mode",
          "acts",
          "--shapes",
          "check-one",
          "--check-sentences",
          "120",
          "--dry-run",
          "--data-dir",
          temp,
          "--out",
          outMd,
        ],
        { cwd: REPO_ROOT, timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
      );

      const report = JSON.parse(await readFile(outJson, "utf8")) as CheckOneReport;
      expect(report.noteSentenceCount).toBe(120);
      const whole = report.steps.find((s) => s.id === "whole-note");
      expect(whole?.errors).toEqual([]);
      expect(whole?.workerRuns).toBe(4);
      expect(whole?.workerProfiles).toHaveLength(4);
      expect(whole?.markDetails.total).toBe(120);
      // Only the 1 intentional wording-mismatch sentence is contradicted (non-numeric repeat tags add zero false contradictions).
      expect(whole?.markDetails.contradicted).toBe(1);
      // 119 factual sentences judged; the 1 opinion sentence stays unchecked until Step 4 (Check anyway).
      expect(whole?.markDetails.notChecked).toBe(1);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);

  // protects=profiling a non-ACP program (claude-code) with default shapes skips standalone ACP instead of hanging on initialize; fails_when=claude-code dry-run tries to launch standalone ACP and times out waiting for initialize
  it("skips standalone ACP for claude-code on default shapes in --dry-run", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-cc-default-"));
    const outMd = join(temp, "report.md");
    const outJson = join(temp, "report.json");
    try {
      await execFileAsync(
        process.execPath,
        [
          "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
          "--import",
          "./eval/ownAiLive/tsLoader.mjs",
          "eval/ownAiLive/profile.ts",
          "--program",
          "claude-code",
          "--dry-run",
          "--langs",
          "en",
          "--shapes",
          "question",
          "--timeout-s",
          "15",
          "--data-dir",
          temp,
          "--out",
          outMd,
        ],
        { cwd: REPO_ROOT, timeout: 60_000, maxBuffer: 10 * 1024 * 1024 },
      );

      const report = JSON.parse(await readFile(outJson, "utf8")) as {
        program: string;
        profiles: Array<{ mode: string; shape: string; errors: string[] }>;
      };
      expect(report.program).toBe("claude-code");
      expect(report.profiles).toHaveLength(1);
      expect(report.profiles[0]?.mode).toBe("note");
      expect(report.profiles[0]?.errors).toEqual([]);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 60_000);

  // protects=a sealed ACP check fails closed with isolation when a worker calls read_file or read_mind after report_check, preserving already-landed marks and spawning no replacement worker (#4213); fails_when=a stray call after report_check continues silently, wipes landed marks, or spawns a fresh worker after an isolation breach
  it.each(["read_file", "read_mind"] as const)(
    "fails closed with isolation when a sealed Antigravity worker calls %s after report_check",
    async (strayTool) => {
      const temp = await mkdtemp(join(tmpdir(), `im-co-stray-${strayTool}-`));
      const outMd = join(temp, "report.md");
      const outJson = join(temp, "report.json");
      try {
        let failedExit = false;
        try {
          await execFileAsync(
            process.execPath,
            [
              "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
              "--import",
              "./eval/ownAiLive/tsLoader.mjs",
              "eval/ownAiLive/profile.ts",
              "--program",
              "antigravity",
              "--mode",
              "acts",
              "--shapes",
              "check-one",
              "--dry-run",
              "--data-dir",
              temp,
              "--out",
              outMd,
            ],
            {
              cwd: REPO_ROOT,
              timeout: 120_000,
              maxBuffer: 10 * 1024 * 1024,
              env: { ...process.env, EVAL_CHECK_ONE_STRAY_AFTER_REPORT: strayTool },
            },
          );
        } catch {
          failedExit = true;
        }
        expect(failedExit).toBe(true);

        const report = JSON.parse(await readFile(outJson, "utf8")) as CheckOneReport;
        const whole = report.steps.find((s) => s.id === "whole-note");
        expect(whole?.errors.some((e) => e.includes("problem=isolation"))).toBe(true);
        expect(whole?.workerRuns).toBe(2);
        expect(whole?.markDetails.total).toBe(30);
        // Landed first-page marks stay; remaining sentences stay unchecked until the User presses Check again.
        expect(whole?.markDetails.supported ?? 0).toBeGreaterThanOrEqual(2);
        expect(whole?.markDetails.notChecked ?? 0).toBeGreaterThan(0);
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    },
    120_000,
  );

  // protects=sealed Antigravity whole-Note Check neither advertises read_mind in tools/list nor exceeds Antigravity's spill threshold on any check_mind_yourself or report_check response (#4213); fails_when=read_mind is listed on a check grant or a check response exceeds 22000 bytes and triggers a spilled read_file isolation breach
  it("completes 30-sentence Antigravity Check with zero isolation breaches under spill and unlisted-tool traps", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-co-agy-guard-"));
    const outMd = join(temp, "report.md");
    const outJson = join(temp, "report.json");
    try {
      await execFileAsync(
        process.execPath,
        [
          "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
          "--import",
          "./eval/ownAiLive/tsLoader.mjs",
          "eval/ownAiLive/profile.ts",
          "--program",
          "antigravity",
          "--mode",
          "acts",
          "--shapes",
          "check-one",
          "--dry-run",
          "--data-dir",
          temp,
          "--out",
          outMd,
        ],
        {
          cwd: REPO_ROOT,
          timeout: 120_000,
          maxBuffer: 10 * 1024 * 1024,
          env: {
            ...process.env,
            EVAL_CHECK_ONE_SPILL_BYTES: "22000",
            EVAL_CHECK_ONE_STRAY_IF_LISTED: "read_mind",
          },
        },
      );

      const report = JSON.parse(await readFile(outJson, "utf8")) as CheckOneReport;
      const whole = report.steps.find((s) => s.id === "whole-note");
      expect(whole?.errors).toEqual([]);
      expect(whole?.workerRuns).toBe(2);
      expect(whole?.markDetails.total).toBe(30);
      expect(whole?.markDetails.supported).toBe(27);
      expect(whole?.markDetails.contradicted).toBe(1);
      expect(whole?.markDetails.unsupported).toBe(1);
      expect(whole?.markDetails.notChecked).toBe(1);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);
});
