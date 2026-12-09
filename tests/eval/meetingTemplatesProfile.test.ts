import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { MeetingTemplatesReport } from "../../eval/ownAiLive/meetingTemplates";

const REPO_ROOT = resolve(__dirname, "../..");

const createdDirs: string[] = [];

afterEach(async () => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function runDryProfile(
  program: "claude-code" | "antigravity",
  extraEnv?: Record<string, string>,
): Promise<{
  status: number | null;
  stdout: string;
  stderr: string;
  report: MeetingTemplatesReport;
  markdown: string;
}> {
  const dir = await mkdtemp(join(tmpdir(), `meeting-templates-eval-${program}-`));
  createdDirs.push(dir);
  const outMd = join(dir, "report.md");
  const outJson = join(dir, "report.json");
  const res = spawnSync(
    process.execPath,
    [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--import",
      "./eval/ownAiLive/tsLoader.mjs",
      "eval/ownAiLive/profile.ts",
      "--program",
      program,
      "--shapes",
      "meeting-templates",
      "--dry-run",
      "--out",
      outMd,
    ],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, ...extraEnv },
    },
  );
  let rawJson: string;
  try {
    rawJson = await readFile(outJson, "utf8");
  } catch (error) {
    throw new Error(
      `Failed to read ${outJson} (status=${res.status}):\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
      { cause: error },
    );
  }
  const report = JSON.parse(rawJson) as MeetingTemplatesReport;
  const markdown = await readFile(outMd, "utf8");
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, report, markdown };
}

describe("eval:live:profile --shapes meeting-templates (#4270)", () => {
  test("runs all 5 cases including refills with User edits against claude-code stand-in with no network", async () => {
    const { status, stdout, stderr, report, markdown } = await runDryProfile("claude-code");
    expect(status, `stdout:\n${stdout}\nstderr:\n${stderr}`).toBe(0);
    expect(report.program).toBe("claude-code");
    expect(report.dryRun).toBe(true);
    expect(report.transcriptLines.length).toBe(8);
    expect(
      report.transcriptLines.every(
        (line) =>
          !/^(Progress update|Decision|Blocker|Next step|Customer priority|Open commitment|Risk):/i.test(
            line,
          ),
      ),
    ).toBe(true);
    expect(report.runs.map((run) => run.id)).toEqual([
      "no-template",
      "team-sync",
      "custom-template",
      "refill-team-sync",
      "fill-again-same-template",
    ]);

    const [noTemplate, teamSync, customTemplate, refillTeam, fillAgain] = report.runs;
    expect(noTemplate?.errors).toEqual([]);
    expect(noTemplate?.citationCount).toBeGreaterThan(0);
    expect(noTemplate?.promptSent).not.toContain("A Meeting template was chosen.");

    expect(teamSync?.errors).toEqual([]);
    expect(teamSync?.headingsWritten).toEqual([
      "Progress",
      "Decisions",
      "Blockers",
      "Next steps with owners",
    ]);
    expect(teamSync?.citationCount).toBeGreaterThan(0);
    expect(teamSync?.promptSent).toContain("A Meeting template was chosen.");

    expect(customTemplate?.errors).toEqual([]);
    expect(customTemplate?.headingsWritten).toEqual([
      "Customer priorities",
      "Open commitments",
      "Risks",
    ]);
    expect(customTemplate?.citationCount).toBeGreaterThan(0);

    expect(refillTeam?.errors).toEqual([]);
    expect(refillTeam?.proposalCount).toBe(1);
    expect(refillTeam?.refill).toEqual({
      userHeadingKept: true,
      userHeadingLineKept: true,
      userInlineSentenceKept: true,
      staleEarlierHeadings: [],
      duplicateSentences: [],
      templateHeadingsInOrder: true,
    });

    expect(fillAgain?.errors).toEqual([]);
    expect(fillAgain?.proposalCount).toBe(1);
    expect(fillAgain?.refill).toEqual({
      userHeadingKept: true,
      userHeadingLineKept: true,
      userInlineSentenceKept: true,
      staleEarlierHeadings: [],
      duplicateSentences: [],
      templateHeadingsInOrder: null,
    });

    expect(markdown).toContain("# Meeting Templates Profile");
    expect(markdown).toContain("## Refill checks (Cases 4–5)");
  }, 120_000);

  test("runs all 5 cases for an ACP program (antigravity) with no network", async () => {
    const { status, stdout, stderr, report } = await runDryProfile("antigravity");
    expect(status, `stdout:\n${stdout}\nstderr:\n${stderr}`).toBe(0);
    expect(report.runs).toHaveLength(5);
    for (const run of report.runs) {
      expect(run.errors).toEqual([]);
      expect(run.citationCount).toBeGreaterThan(0);
      expect(run.proposalCount).toBe(1);
      expect(run.promptSent).toBeTruthy();
    }
    expect(report.runs[3]?.refill).toEqual({
      userHeadingKept: true,
      userHeadingLineKept: true,
      userInlineSentenceKept: true,
      staleEarlierHeadings: [],
      duplicateSentences: [],
      templateHeadingsInOrder: true,
    });
    expect(report.runs[4]?.refill).toEqual({
      userHeadingKept: true,
      userHeadingLineKept: true,
      userInlineSentenceKept: true,
      staleEarlierHeadings: [],
      duplicateSentences: [],
      templateHeadingsInOrder: null,
    });
  }, 120_000);

  test("goes red when a stand-in appends instead of replacing earlier notes", async () => {
    const { status, report } = await runDryProfile("claude-code", {
      EVAL_MEETING_TEMPLATES_FAULT: "append-only",
    });
    expect(status).toBe(1);
    const refillTeam = report.runs.find((run) => run.id === "refill-team-sync");
    const fillAgain = report.runs.find((run) => run.id === "fill-again-same-template");
    expect(refillTeam?.refill?.staleEarlierHeadings.length).toBeGreaterThan(0);
    expect(refillTeam?.refill?.duplicateSentences.length).toBeGreaterThan(0);
    expect(refillTeam?.errors.length).toBeGreaterThan(0);
    expect(fillAgain?.refill?.duplicateSentences.length).toBeGreaterThan(0);
    expect(fillAgain?.errors.length).toBeGreaterThan(0);
  }, 120_000);

  test("goes red when a stand-in drops the User's heading and sentences", async () => {
    const { status, report } = await runDryProfile("claude-code", {
      EVAL_MEETING_TEMPLATES_FAULT: "drop-user",
    });
    expect(status).toBe(1);
    const refillTeam = report.runs.find((run) => run.id === "refill-team-sync");
    const fillAgain = report.runs.find((run) => run.id === "fill-again-same-template");
    expect(refillTeam?.refill?.userHeadingKept).toBe(false);
    expect(refillTeam?.refill?.userHeadingLineKept).toBe(false);
    expect(refillTeam?.refill?.userInlineSentenceKept).toBe(false);
    expect(refillTeam?.errors.length).toBeGreaterThan(0);
    expect(fillAgain?.refill?.userHeadingKept).toBe(false);
    expect(fillAgain?.refill?.userHeadingLineKept).toBe(false);
    expect(fillAgain?.refill?.userInlineSentenceKept).toBe(false);
    expect(fillAgain?.errors.length).toBeGreaterThan(0);
  }, 120_000);
});
