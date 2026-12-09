/**
 * Smoke test for `npm run eval:live:profile -- --program <id> --shapes meeting-templates --dry-run`
 * (#4270): runs completely offline against the scripted own-AI stand-in and asserts all three runs
 * (no template, built-in Team sync, custom customer-review) write the expected headings with
 * Citations and record seconds, AI request counts, and exact prompts sent.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import type { MeetingTemplatesReport } from "../../eval/ownAiLive/meetingTemplates";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(__dirname, "../..");

describe("eval:live:profile --shapes meeting-templates (#4270)", () => {
  // protects=the meeting-templates live profiler shape runs offline against the stand-in for no template, a built-in template, and a custom template on one seeded Transcript, reporting headings written, seconds, AI requests, and prompts sent; fails_when=any run fails, omits template headings, writes zero citations, or drops the prompt sent
  it("runs no-template and two templates against the claude-code stand-in with no network", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-mt-"));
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
          "meeting-templates",
          "--dry-run",
          "--data-dir",
          temp,
          "--out",
          outMd,
        ],
        { cwd: REPO_ROOT, timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
      );

      expect(stdout).toContain("Meeting Templates Profile — Claude Code");
      const markdown = await readFile(outMd, "utf8");
      const report = JSON.parse(await readFile(outJson, "utf8")) as MeetingTemplatesReport;

      expect(report.program).toBe("claude-code");
      expect(report.dryRun).toBe(true);
      expect(report.runs.map((run) => run.id)).toEqual([
        "no-template",
        "team-sync",
        "custom-template",
      ]);

      for (const run of report.runs) {
        expect(run.errors, `${run.id} errors`).toEqual([]);
        expect(run.wallSec, `${run.id} wallSec`).toBeGreaterThanOrEqual(0);
        expect(run.aiRequests, `${run.id} aiRequests`).toBeGreaterThanOrEqual(1);
        expect(run.citationCount, `${run.id} citations`).toBeGreaterThanOrEqual(1);
        expect(run.promptSent, `${run.id} promptSent`).toBeTruthy();
      }

      const byId = Object.fromEntries(report.runs.map((run) => [run.id, run]));
      expect(byId["no-template"]?.promptSent).not.toContain("A Meeting template was chosen.");
      expect(byId["team-sync"]?.headingsWritten).toEqual([
        "Progress",
        "Decisions",
        "Blockers",
        "Next steps with owners",
      ]);
      expect(byId["team-sync"]?.promptSent).toContain("A Meeting template was chosen.");
      expect(byId["custom-template"]?.headingsWritten).toEqual([
        "Customer priorities",
        "Open commitments",
        "Risks",
      ]);
      expect(byId["custom-template"]?.promptSent).toContain("Customer priorities");
      expect(markdown).toContain("## Prompts sent");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);

  // protects=the meeting-templates live profiler shape also dry-runs offline for an ACP program (antigravity) with no network; fails_when=the ACP stand-in drops template headings or fails any run
  it("runs no-template and two templates for an ACP program (antigravity) with no network", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-mt-acp-"));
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
          "meeting-templates",
          "--dry-run",
          "--data-dir",
          temp,
          "--out",
          outMd,
        ],
        { cwd: REPO_ROOT, timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
      );

      expect(stdout).toContain("Meeting Templates Profile — Antigravity CLI");
      const report = JSON.parse(await readFile(outJson, "utf8")) as MeetingTemplatesReport;
      expect(report.runs.map((run) => run.id)).toEqual([
        "no-template",
        "team-sync",
        "custom-template",
      ]);
      const byId = Object.fromEntries(report.runs.map((run) => [run.id, run]));
      for (const run of report.runs) {
        expect(run.errors, `${run.id} errors`).toEqual([]);
        expect(run.citationCount, `${run.id} citations`).toBeGreaterThanOrEqual(1);
        expect(run.promptSent, `${run.id} promptSent`).toBeTruthy();
      }
      expect(byId["team-sync"]?.headingsWritten).toEqual([
        "Progress",
        "Decisions",
        "Blockers",
        "Next steps with owners",
      ]);
      expect(byId["custom-template"]?.headingsWritten).toEqual([
        "Customer priorities",
        "Open commitments",
        "Risks",
      ]);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);
});
