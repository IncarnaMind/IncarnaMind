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
  files = false,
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
      ...(files ? ["--conversation-files"] : []),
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
  test.each([false, true])(
    "runs all 6 cases including refills with User blocks and Case 6 against claude-code stand-in with no network, conversation files %s",
    async (files) => {
      const { status, stdout, stderr, report, markdown } = await runDryProfile(
        "claude-code",
        undefined,
        files,
      );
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
        "first-write-existing-user-blocks",
      ]);

      const [noTemplate, teamSync, customTemplate, refillTeam, fillAgain, case6] = report.runs;
      // No source handles exist where the Library comes as files (#4392).
      for (const run of report.runs) {
        expect(run.promptSent?.includes("[:"), run.id).toBe(!files);
      }
      expect(noTemplate?.errors).toEqual([]);
      expect(
        (noTemplate?.citationCount ?? 0) > 0,
        "notes carry Citations only off the files path",
      ).toBe(!files);
      expect(noTemplate?.promptSent).not.toContain("A Meeting template was chosen.");

      expect(teamSync?.errors).toEqual([]);
      expect(teamSync?.headingsWritten).toEqual([
        "Progress",
        "Decisions",
        "Blockers",
        "Next steps with owners",
      ]);
      expect(
        (teamSync?.citationCount ?? 0) > 0,
        "notes carry Citations only off the files path",
      ).toBe(!files);
      expect(teamSync?.promptSent).toContain("A Meeting template was chosen.");

      expect(customTemplate?.errors).toEqual([]);
      expect(customTemplate?.headingsWritten).toEqual([
        "Customer priorities",
        "Open commitments",
        "Risks",
      ]);
      expect(
        (customTemplate?.citationCount ?? 0) > 0,
        "notes carry Citations only off the files path",
      ).toBe(!files);

      expect(refillTeam?.errors).toEqual([]);
      expect(refillTeam?.proposalCount).toBe(1);
      expect(refillTeam?.refusedAndCorrected).toBe(false);
      expect(refillTeam?.refill).toEqual({
        userHeadingKept: true,
        userHeadingLineKept: true,
        userInlineSentenceKept: true,
        userTableKept: true,
        userPictureKept: true,
        userCodeBlockKept: true,
        staleEarlierHeadings: [],
        earlierBlocksLeft: 0,
        duplicateSentences: [],
        templateHeadingsInOrder: true,
      });

      expect(fillAgain?.errors).toEqual([]);
      expect(fillAgain?.proposalCount).toBe(1);
      expect(fillAgain?.refusedAndCorrected).toBe(false);
      expect(fillAgain?.refill).toEqual({
        userHeadingKept: true,
        userHeadingLineKept: true,
        userInlineSentenceKept: true,
        userTableKept: true,
        userPictureKept: true,
        userCodeBlockKept: true,
        staleEarlierHeadings: [],
        earlierBlocksLeft: 0,
        duplicateSentences: [],
        templateHeadingsInOrder: null,
      });

      expect(case6?.errors).toEqual([]);
      expect(case6?.proposalCount).toBe(1);
      expect(case6?.refusedAndCorrected).toBe(false);
      expect(case6?.existingUserBlocks).toEqual({
        userTableKept: true,
        userTypedLineKept: true,
      });

      expect(markdown).toContain("# Meeting Templates Profile");
      expect(markdown).toContain("## Refill checks (Cases 4–5)");
      expect(markdown).toContain("## First Write notes over existing User blocks (Case 6)");
      expect(noTemplate?.profile).toBeUndefined();
      expect(markdown).not.toContain("## Per-stretch summary");
    },
    120_000,
  );

  test.each([false, true])(
    "runs all 6 cases for an ACP program (antigravity) with no network, conversation files %s",
    async (files) => {
      const { status, stdout, stderr, report, markdown } = await runDryProfile(
        "antigravity",
        undefined,
        files,
      );
      expect(status, `stdout:\n${stdout}\nstderr:\n${stderr}`).toBe(0);
      expect(report.runs).toHaveLength(6);
      for (const run of report.runs) {
        expect(run.errors).toEqual([]);
        expect((run.citationCount ?? 0) > 0, "notes carry Citations only off the files path").toBe(
          !files,
        );
        expect(run.proposalCount).toBe(1);
        expect(run.promptSent).toBeTruthy();
        expect(run.promptSent).toContain("<preloaded-transcript-data>");
        expect(run.promptSent?.includes("[:"), run.id).toBe(!files);
        expect(run.promptSent).toContain(
          files ? "without reading its file first" : "without calling read_passages first",
        );
        expect(run.promptSent).not.toContain("small enough to read whole for any request");
        expect(run.profile, `${run.id} profile`).toBeDefined();
        const profile = run.profile;
        if (profile) {
          expect(profile.stretches.length, `${run.id} stretches`).toBeGreaterThan(0);
          expect(profile.accountedPct, `${run.id} accountedPct`).toBeGreaterThanOrEqual(99);
          expect(profile.accountedPct, `${run.id} accountedPct`).toBeLessThanOrEqual(101);
          expect(profile.totals.writes, `${run.id} writes`).toBeGreaterThanOrEqual(1);
          expect(profile.totals.modelTurns, `${run.id} modelTurns`).toBeGreaterThanOrEqual(1);
          expect(
            profile.stretches.some((s) => s.label.includes("read_passages")),
            `${run.id} should not call read_passages when Transcript is preloaded`,
          ).toBe(false);
          const isEmptyNoteCase =
            run.id === "no-template" || run.id === "team-sync" || run.id === "custom-template";
          expect(profile.totals.tools, `${run.id} non-write tool count`).toBe(
            isEmptyNoteCase ? 0 : 1,
          );
          expect(profile.totals.writes, `${run.id} writes`).toBe(1);
          expect(profile.stretches.some((s) => s.kind === "write")).toBe(true);
          expect(profile.resultOnScreenMs, `${run.id} resultOnScreenMs`).not.toBeNull();
        }
      }
      expect(markdown).toContain("## Per-stretch summary");
      expect(markdown).toContain("## Per-request stretch tables");
      expect(markdown).toContain("write into Note (propose_changes)");
      expect(markdown.match(/\| \| \*\*TOTAL\*\* \|/g)).toHaveLength(6);
      expect(report.runs[3]?.refill).toEqual({
        userHeadingKept: true,
        userHeadingLineKept: true,
        userInlineSentenceKept: true,
        userTableKept: true,
        userPictureKept: true,
        userCodeBlockKept: true,
        staleEarlierHeadings: [],
        earlierBlocksLeft: 0,
        duplicateSentences: [],
        templateHeadingsInOrder: true,
      });
      expect(report.runs[4]?.refill).toEqual({
        userHeadingKept: true,
        userHeadingLineKept: true,
        userInlineSentenceKept: true,
        userTableKept: true,
        userPictureKept: true,
        userCodeBlockKept: true,
        staleEarlierHeadings: [],
        earlierBlocksLeft: 0,
        duplicateSentences: [],
        templateHeadingsInOrder: null,
      });
      expect(report.runs[5]?.existingUserBlocks).toEqual({
        userTableKept: true,
        userTypedLineKept: true,
      });
    },
    120_000,
  );

  test.each([false, true])(
    "reports refusedAndCorrected when a stand-in tries to remove a User block and corrects on refusal, conversation files %s",
    async (files) => {
      const { status, stdout, stderr, report } = await runDryProfile(
        "claude-code",
        {
          EVAL_MEETING_TEMPLATES_FAULT: "drop-then-correct",
        },
        files,
      );
      expect(status, `stdout:\n${stdout}\nstderr:\n${stderr}`).toBe(0);
      for (const id of [
        "refill-team-sync",
        "fill-again-same-template",
        "first-write-existing-user-blocks",
      ] as const) {
        const run = report.runs.find((each) => each.id === id);
        expect(run?.errors).toEqual([]);
        expect(run?.refusedProposeCalls).toBe(1);
        expect(run?.refusedAndCorrected).toBe(true);
      }
    },
    120_000,
  );

  test.each([false, true])(
    "goes red when a stand-in appends instead of replacing earlier notes, conversation files %s",
    async (files) => {
      const { status, report } = await runDryProfile(
        "claude-code",
        {
          EVAL_MEETING_TEMPLATES_FAULT: "append-only",
        },
        files,
      );
      expect(status).toBe(1);
      const refillTeam = report.runs.find((run) => run.id === "refill-team-sync");
      const fillAgain = report.runs.find((run) => run.id === "fill-again-same-template");
      expect(refillTeam?.refill?.staleEarlierHeadings.length).toBeGreaterThan(0);
      expect(refillTeam?.refill?.duplicateSentences.length).toBeGreaterThan(0);
      expect(refillTeam?.errors.length).toBeGreaterThan(0);
      expect(fillAgain?.refill?.duplicateSentences.length).toBeGreaterThan(0);
      expect(fillAgain?.errors.length).toBeGreaterThan(0);
    },
    120_000,
  );

  for (const fault of ["drop-user", "drop-table", "drop-picture", "drop-code"] as const) {
    test(`goes red when a stand-in attempts ${fault}`, async () => {
      const { status, report } = await runDryProfile("claude-code", {
        EVAL_MEETING_TEMPLATES_FAULT: fault,
      });
      expect(status).toBe(1);
      const refillTeam = report.runs.find((run) => run.id === "refill-team-sync");
      expect(refillTeam?.refusedProposeCalls).toBeGreaterThan(0);
      expect(refillTeam?.refusedAndCorrected).toBe(false);
      expect(refillTeam?.errors.length).toBeGreaterThan(0);
    }, 120_000);
  }
});
