/**
 * Smoke + negative tests for `npm run eval:live:profile -- --shapes check-conflict` (#4299):
 *
 * - Runs completely offline against the scripted stand-ins for both Claude Code (sealed check) and
 *   Antigravity (ACP conversation check), in both English and Simplified Chinese.
 * - Verifies that a stand-in answering plain `supported` on the disagreeing-Documents case turns
 *   the check red (non-zero exit code + explicit failure reason).
 * - Verifies that a stand-in answering `supported` WITH an `otherwise` quote is promoted by code
 *   confirmation to `contradicted` (Needs a look) with no `change`, so the check passes.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  type CheckConflictReport,
  type ConflictMarkSummary,
  type ConflictSentenceSeed,
  gradeCase,
  NEIGHBOUR_MAIN_LOOKUP_BOUNDS,
} from "../../eval/ownAiLive/checkConflict";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(__dirname, "../..");

async function runProfile(
  args: string[],
  envExtra: Record<string, string> = {},
): Promise<{ ok: boolean; stdout: string; report: CheckConflictReport; markdown: string }> {
  const temp = await mkdtemp(join(tmpdir(), "im-cc-"));
  const outMd = join(temp, "report.md");
  const outJson = join(temp, "report.json");
  try {
    let ok = true;
    let stdout = "";
    try {
      const res = await execFileAsync(
        process.execPath,
        [
          "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
          "--import",
          "./eval/ownAiLive/tsLoader.mjs",
          "eval/ownAiLive/profile.ts",
          ...args,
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
          env: { ...process.env, ...envExtra },
        },
      );
      stdout = res.stdout;
    } catch (err) {
      ok = false;
      stdout = String((err as { stdout?: string }).stdout ?? "");
    }
    const markdown = await readFile(outMd, "utf8");
    const report = JSON.parse(await readFile(outJson, "utf8")) as CheckConflictReport;
    return { ok, stdout, report, markdown };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

describe("eval:live:profile --shapes check-conflict (#4299)", () => {
  // protects=check-conflict passes offline for Claude Code across en and zh-CN for whole-Note and one-sentence Checks on every case, and the stand-in, reading only the Passages it is given, needs no search for the two neighbour controls (control-split: the second half in the Passage after an overlapping copy of the hit); fails_when=any case fails or is omitted, or the given Passages lack a half of a neighbour control
  it("passes all cases in en and zh-CN for claude-code against the stand-in", async () => {
    const { ok, report, markdown } = await runProfile([
      "--program",
      "claude-code",
      "--shapes",
      "check-conflict",
      "--langs",
      "en,zh",
    ]);
    expect(ok).toBe(true);
    expect(markdown).toContain("Conflicting-Documents Check Profile — Claude Code");
    expect(report.runs).toHaveLength(2);
    for (const run of report.runs) {
      expect(run.errors, `${run.lang} errors`).toEqual([]);
      const split = run.lang === "en";
      expect(run.cases.map((c) => `${c.scope}:${c.caseId}`)).toEqual([
        "whole-note:disagree",
        "whole-note:disagree-long",
        "whole-note:dated-amendment",
        "whole-note:control-agree",
        "whole-note:control-periods",
        "whole-note:control-neighbour",
        ...(split ? ["whole-note:control-split"] : []),
        "one-sentence:disagree",
        "one-sentence:disagree-long",
        "one-sentence:dated-amendment",
        "one-sentence:control-neighbour",
        ...(split ? ["one-sentence:control-split"] : []),
      ]);
      for (const c of run.cases) {
        expect(c.passed, `${run.lang} ${c.scope}:${c.caseId} (${c.failureReason})`).toBe(true);
      }
      for (const caseId of split ? ["control-neighbour", "control-split"] : ["control-neighbour"]) {
        const one = run.cases.find((c) => c.scope === "one-sentence" && c.caseId === caseId);
        expect(one?.state, caseId).toBe("supported");
        expect(one?.searchCalls, caseId).toBe(0);
        expect(one?.readPassagesCalls, caseId).toBe(0);
      }
      expect(run.wholeNoteSearchCalls).toBe(0);
      expect(run.wholeNoteReadPassagesCalls).toBe(0);
      for (const caseId of ["disagree", "disagree-long"] as const) {
        const disagreeWhole = run.cases.find(
          (c) => c.scope === "whole-note" && c.caseId === caseId,
        );
        expect(disagreeWhole?.state).toBe("contradicted");
        expect(disagreeWhole?.otherwiseCount).toBeGreaterThanOrEqual(1);
        expect(disagreeWhole?.hasChange).toBe(false);
      }
      const amendmentCases = run.cases.filter((c) => c.caseId === "dated-amendment");
      expect(amendmentCases.length).toBeGreaterThanOrEqual(2);
      for (const c of amendmentCases) {
        expect(c.replacedCount, `${run.lang} ${c.scope}:dated-amendment`).toBeGreaterThanOrEqual(1);
        expect(c.replacedConfirmed, `${run.lang} ${c.scope}:dated-amendment`).toBe(true);
        expect(c.showsSupportedLine, `${run.lang} ${c.scope}:dated-amendment`).toBe(true);
        expect(c.evidenceDocs, `${run.lang} ${c.scope}:dated-amendment`).toHaveLength(1);
        expect(
          c.reportedInputs?.length,
          `${run.lang} ${c.scope}:dated-amendment inputs`,
        ).toBeGreaterThanOrEqual(1);
        const firstCall = c.reportedInputs?.[0];
        expect(
          firstCall?.replaced.length,
          `${run.lang} ${c.scope}:dated-amendment replaced input`,
        ).toBeGreaterThanOrEqual(1);
        if (c.scope === "whole-note") {
          expect(firstCall?.cites.length, `${run.lang} whole-note sent both handles in cites`).toBe(
            2,
          );
        } else {
          expect(
            firstCall?.cites.length,
            `${run.lang} one-sentence sent supporting handle in cites`,
          ).toBe(1);
        }
      }
      expect(markdown).toContain("## Dated-amendment report_check inputs");
      const controlCases = run.cases.filter((c) => c.caseId.startsWith("control-"));
      expect(controlCases.length).toBeGreaterThanOrEqual(3);
      for (const c of controlCases) {
        expect(c.replacedCount, `${run.lang} ${c.scope}:${c.caseId}`).toBe(0);
        expect(c.showsSupportedLine, `${run.lang} ${c.scope}:${c.caseId}`).toBe(false);
      }
    }
  }, 120_000);

  // protects=check-conflict also passes offline for an ACP-only program (Antigravity) across en and zh-CN; fails_when=any ACP case fails
  it("passes all cases in en and zh-CN for antigravity against dryRunFake", async () => {
    const { ok, report } = await runProfile([
      "--program",
      "antigravity",
      "--mode",
      "acts",
      "--shapes",
      "check-conflict",
      "--langs",
      "en,zh",
    ]);
    expect(ok).toBe(true);
    expect(report.runs).toHaveLength(2);
    for (const run of report.runs) {
      expect(run.errors, `${run.lang} errors`).toEqual([]);
      for (const c of run.cases) {
        expect(c.passed, `${run.lang} ${c.scope}:${c.caseId} (${c.failureReason})`).toBe(true);
      }
      const oneNeighbour = run.cases.find(
        (c) => c.scope === "one-sentence" && c.caseId === "control-neighbour",
      );
      expect(oneNeighbour?.state).toBe("supported");
      expect(oneNeighbour?.searchCalls).toBe(0);
      expect(oneNeighbour?.readPassagesCalls).toBe(0);
      const amendmentCases = run.cases.filter((c) => c.caseId === "dated-amendment");
      expect(amendmentCases.length).toBeGreaterThanOrEqual(2);
      for (const c of amendmentCases) {
        expect(c.replacedConfirmed, `acp ${run.lang} ${c.scope}:dated-amendment`).toBe(true);
        expect(c.showsSupportedLine, `acp ${run.lang} ${c.scope}:dated-amendment`).toBe(true);
        expect(c.evidenceDocs, `acp ${run.lang} ${c.scope}:dated-amendment`).toHaveLength(1);
        expect(
          c.reportedInputs?.length,
          `acp ${run.lang} ${c.scope}:dated-amendment inputs`,
        ).toBeGreaterThanOrEqual(1);
        if (c.scope === "whole-note") {
          expect(c.reportedInputs?.[0]?.cites.length).toBe(2);
        }
      }
    }
  }, 120_000);

  // protects=a stand-in answering plain supported on the disagreeing-Documents case turns check-conflict red; fails_when=the harness exits 0 or passes disagree when plain supported is returned
  it("goes red when the stand-in answers plain supported on the disagree case", async () => {
    const { ok, report } = await runProfile(
      ["--program", "claude-code", "--shapes", "check-conflict", "--langs", "en"],
      { INCARNAMIND_DRY_RUN_CONFLICT_OVERRIDE: "supported-plain" },
    );
    expect(ok).toBe(false);
    const run = report.runs[0];
    expect(run).toBeDefined();
    for (const caseId of ["disagree", "disagree-long"] as const) {
      const wholeDisagree = run?.cases.find((c) => c.scope === "whole-note" && c.caseId === caseId);
      const oneDisagree = run?.cases.find((c) => c.scope === "one-sentence" && c.caseId === caseId);
      expect(wholeDisagree?.passed).toBe(false);
      expect(wholeDisagree?.state).toBe("supported");
      expect(wholeDisagree?.failureReason).toContain("marked supported");
      expect(oneDisagree?.passed).toBe(false);
      expect(oneDisagree?.state).toBe("supported");
    }
  }, 120_000);

  // protects=when the stand-in returns supported with a confirmed otherwise quote on disagree, code confirmation turns it into contradicted (needs a look) and check-conflict passes; fails_when=supported + otherwise stays supported
  it("passes via code confirmation when the stand-in answers supported with otherwise", async () => {
    const { ok, report } = await runProfile(
      ["--program", "claude-code", "--shapes", "check-conflict", "--langs", "en"],
      { INCARNAMIND_DRY_RUN_CONFLICT_OVERRIDE: "supported-with-otherwise" },
    );
    expect(ok).toBe(true);
    const run = report.runs[0];
    const wholeDisagree = run?.cases.find(
      (c) => c.scope === "whole-note" && c.caseId === "disagree",
    );
    expect(wholeDisagree?.passed).toBe(true);
    expect(wholeDisagree?.state).toBe("contradicted");
    expect(wholeDisagree?.otherwiseCount).toBeGreaterThanOrEqual(1);
    expect(wholeDisagree?.hasChange).toBe(false);
  }, 120_000);

  // protects=gradeCase strictly requires contradicted, agreeing quote in cites, disagreeing quote under otherwise, and no change on disagree, and requires empty otherwise on dated-amendment; fails_when=unsupported, missing agreeing cite, or non-empty otherwise on dated-amendment slips through
  it("grades disagree and dated-amendment strictly", () => {
    const disagreeSeed: ConflictSentenceSeed = {
      id: "disagree",
      expected: "needs-a-look",
      text: "The Berth 4 shore-power upgrade cost £2.4 million and finished three months early.",
      agreeingDoc: "Audit-Report.md",
      disagreeingDoc: "Operations-Manual.md",
    };
    const validDisagree: ConflictMarkSummary = {
      state: "contradicted",
      unsupportedWord: null,
      otherwiseCount: 1,
      evidenceDocs: ["Audit-Report.md", "Operations-Manual.md"],
      agreeingDocs: ["Audit-Report.md"],
      otherwiseDocs: ["Operations-Manual.md"],
      hasChange: false,
      says: "Documents disagree.",
    };
    expect(gradeCase("whole-note", disagreeSeed, validDisagree).passed).toBe(true);

    const unsupportedRes = gradeCase("whole-note", disagreeSeed, {
      ...validDisagree,
      state: "unsupported",
    });
    expect(unsupportedRes.passed).toBe(false);
    expect(unsupportedRes.failureReason).toContain("expected contradicted");

    const missingAgreeRes = gradeCase("whole-note", disagreeSeed, {
      ...validDisagree,
      agreeingDocs: [],
    });
    expect(missingAgreeRes.passed).toBe(false);
    expect(missingAgreeRes.failureReason).toContain("missing agreeing quote");

    const missingOtherRes = gradeCase("whole-note", disagreeSeed, {
      ...validDisagree,
      otherwiseDocs: [],
    });
    expect(missingOtherRes.passed).toBe(false);
    expect(missingOtherRes.failureReason).toContain("missing disagreeing quote");

    const withChangeRes = gradeCase("whole-note", disagreeSeed, {
      ...validDisagree,
      hasChange: true,
    });
    expect(withChangeRes.passed).toBe(false);
    expect(withChangeRes.failureReason).toContain("suggested a change");

    const amendmentSeed: ConflictSentenceSeed = {
      id: "dated-amendment",
      expected: "supported",
      text: "Standard payment terms for Meridian Hardware invoices are net 45 days from receipt.",
      replacedDoc: "Master-Supply-Agreement-Jan-2025.md",
    };
    const amendmentConfirmed = gradeCase("whole-note", amendmentSeed, {
      state: "supported",
      unsupportedWord: null,
      otherwiseCount: 0,
      replacedCount: 1,
      replacedDocs: ["Master-Supply-Agreement-Jan-2025.md"],
      showsSupportedLine: true,
      evidenceDocs: ["Amendment-No-1-June-2026.md"],
      agreeingDocs: ["Amendment-No-1-June-2026.md"],
      otherwiseDocs: [],
      hasChange: false,
      says: "Amendment replaces original.",
    });
    expect(amendmentConfirmed.passed).toBe(true);
    expect(amendmentConfirmed.replacedConfirmed).toBe(true);
    expect(amendmentConfirmed.showsSupportedLine).toBe(true);

    const amendmentWithOtherwise = gradeCase("one-sentence", amendmentSeed, {
      state: "supported",
      unsupportedWord: null,
      otherwiseCount: 1,
      evidenceDocs: ["Amendment-No-1-June-2026.md", "Master-Supply-Agreement-Jan-2025.md"],
      agreeingDocs: ["Amendment-No-1-June-2026.md"],
      otherwiseDocs: ["Master-Supply-Agreement-Jan-2025.md"],
      hasChange: false,
      says: "Amendment replaces original.",
    });
    expect(amendmentWithOtherwise.passed).toBe(false);
    expect(amendmentWithOtherwise.failureReason).toContain("otherwise empty");

    const neighbourSeed: ConflictSentenceSeed = {
      id: "control-neighbour",
      expected: "supported",
      text: "The West Quay grain silo holds 18,500 tonnes and runs twin automated intake belts.",
    };
    const neighbourMark: ConflictMarkSummary = {
      state: "supported",
      unsupportedWord: null,
      otherwiseCount: 0,
      evidenceDocs: ["West-Quay-Silo-Specification.md"],
      agreeingDocs: ["West-Quay-Silo-Specification.md"],
      otherwiseDocs: [],
      hasChange: false,
      says: "Supported.",
    };
    expect(gradeCase("whole-note", neighbourSeed, neighbourMark).showsSupportedLine).toBe(false);
    const neighbourWithExtraSearch = gradeCase("one-sentence", neighbourSeed, neighbourMark, {
      wallSec: 1.2,
      aiRequests: 4,
      searchCalls: 1,
      readPassagesCalls: 0,
    });
    expect(neighbourWithExtraSearch.passed).toBe(false);
    expect(neighbourWithExtraSearch.failureReason).toContain("needed extra lookup");

    const antigravityBound = NEIGHBOUR_MAIN_LOOKUP_BOUNDS.antigravity;
    expect(antigravityBound).toEqual({ search: 2, readPassages: 1 });
    expect(
      gradeCase(
        "one-sentence",
        neighbourSeed,
        neighbourMark,
        { wallSec: 12, aiRequests: 1, searchCalls: 2, readPassagesCalls: 1 },
        antigravityBound,
      ).passed,
    ).toBe(true);
    const exceededMain = gradeCase(
      "one-sentence",
      neighbourSeed,
      neighbourMark,
      { wallSec: 12, aiRequests: 1, searchCalls: 3, readPassagesCalls: 1 },
      antigravityBound,
    );
    expect(exceededMain.passed).toBe(false);
    expect(exceededMain.failureReason).toContain("exceeded main lookup bound");
  });
});
