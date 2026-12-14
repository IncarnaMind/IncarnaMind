/**
 * Offline dry-run + grading tests for `npm run eval:live:profile -- --shapes check-scanned` (#4346).
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  type CheckScannedReport,
  gradeScannedSentence,
  type ScannedMarkSummary,
  scannedPackFor,
} from "../../eval/ownAiLive/checkScanned";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(__dirname, "../..");

async function runProfile(
  args: string[],
): Promise<{ ok: boolean; stdout: string; report: CheckScannedReport; markdown: string }> {
  const temp = await mkdtemp(join(tmpdir(), "im-cs-"));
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
        },
      );
      stdout = res.stdout;
    } catch (err) {
      ok = false;
      stdout =
        String((err as { stdout?: string; stderr?: string }).stdout ?? "") +
        String((err as { stderr?: string }).stderr ?? "");
    }
    const markdown = await readFile(outMd, "utf8");
    const report = JSON.parse(await readFile(outJson, "utf8")) as CheckScannedReport;
    return { ok, stdout, report, markdown };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

describe("eval:live:profile --shapes check-scanned (#4346)", () => {
  it("passes all cases in en and zh-CN for claude-code against the stand-in", async () => {
    const { ok, stdout, report, markdown } = await runProfile([
      "--program",
      "claude-code",
      "--shapes",
      "check-scanned",
      "--langs",
      "en,zh",
    ]);
    expect(ok, stdout).toBe(true);
    expect(markdown).toContain("Scanned-Document Check Profile — Claude Code");
    expect(report.runs).toHaveLength(2);
    for (const run of report.runs) {
      expect(run.errors, `${run.lang} errors`).toEqual([]);
      expect(run.wholeNoteUnconfirmedReturned, `${run.lang} unconfirmed`).toBe(0);
      expect(
        run.wholeNoteReportCheckCalls,
        `${run.lang} whole report_check`,
      ).toBeGreaterThanOrEqual(1);
      expect(run.wholeNoteSearchCalls, `${run.lang} whole search`).toBe(0);
      expect(run.wholeNoteReadPassagesCalls, `${run.lang} whole read_passages`).toBe(0);
      expect(run.cases.map((c) => `${c.scope}:${c.sentenceId}`)).toEqual([
        "whole-note:a",
        "whole-note:b",
        "whole-note:c",
        "whole-note:d",
        "one-sentence:a",
        "one-sentence:c",
      ]);
      for (const c of run.cases) {
        expect(c.passed, `${run.lang} ${c.scope}:${c.sentenceId} (${c.failureReason})`).toBe(true);
        expect(c.resends, `${run.lang} ${c.scope}:${c.sentenceId} resends`).toBe(0);
        if (c.scope === "one-sentence") {
          expect(c.reportCheckCalls, `${run.lang} ${c.scope}:${c.sentenceId} report_check`).toBe(1);
        } else {
          expect(
            c.reportCheckCalls,
            `${run.lang} ${c.scope}:${c.sentenceId} report_check`,
          ).toBeGreaterThanOrEqual(1);
        }
        expect(c.searchCalls, `${run.lang} ${c.scope}:${c.sentenceId} search`).toBe(0);
        expect(c.readPassagesCalls, `${run.lang} ${c.scope}:${c.sentenceId} read_passages`).toBe(0);
      }
      for (const scope of ["whole-note", "one-sentence"] as const) {
        const a = run.cases.find((c) => c.scope === scope && c.sentenceId === "a");
        expect(a?.state).toBe("not-checked");
        expect(a?.reason).toBe("unsure-word");
        expect(a?.detail).toContain(run.lang === "en" ? "£2.4" : "61,200");
        expect(a?.evidenceKept).toBe(true);
        expect(a?.basis).toBe("scan-unsure");

        const c = run.cases.find((each) => each.scope === scope && each.sentenceId === "c");
        expect(["plain-text", "scan-unsure"]).toContain(c?.basis);
      }
      const b = run.cases.find((c) => c.scope === "whole-note" && c.sentenceId === "b");
      expect(b?.state).toBe("supported");
      expect(b?.basis).toBe("scan-clean");

      const d = run.cases.find((c) => c.scope === "whole-note" && c.sentenceId === "d");
      expect(d?.state).toBe("supported");
      expect(d?.basis).toBe("plain-text");
    }
  }, 120_000);

  it("passes all cases in en and zh-CN for antigravity against dryRunFake", async () => {
    const { ok, stdout, report } = await runProfile([
      "--program",
      "antigravity",
      "--mode",
      "acts",
      "--shapes",
      "check-scanned",
      "--langs",
      "en,zh",
    ]);
    expect(ok, stdout).toBe(true);
    expect(report.runs).toHaveLength(2);
    for (const run of report.runs) {
      expect(run.errors, `${run.lang} errors`).toEqual([]);
      expect(run.wholeNoteUnconfirmedReturned, `${run.lang} unconfirmed`).toBe(0);
      for (const c of run.cases) {
        expect(c.passed, `${run.lang} ${c.scope}:${c.sentenceId} (${c.failureReason})`).toBe(true);
        expect(c.resends, `${run.lang} ${c.scope}:${c.sentenceId} resends`).toBe(0);
        expect(c.searchCalls, `${run.lang} ${c.scope}:${c.sentenceId} search`).toBe(0);
        expect(c.readPassagesCalls, `${run.lang} ${c.scope}:${c.sentenceId} read_passages`).toBe(0);
      }
      const oneA = run.cases.find((c) => c.scope === "one-sentence" && c.sentenceId === "a");
      expect(oneA?.state).toBe("not-checked");
      expect(oneA?.reason).toBe("unsure-word");
      expect(oneA?.evidenceKept).toBe(true);
    }
  }, 120_000);

  it("grades (a) and (c) strictly on state, reason, detail, and evidence", () => {
    const pack = scannedPackFor("en");
    const seedA = pack.sentences[0];
    const seedC = pack.sentences[2];
    if (!seedA || !seedC) throw new Error("Expected scanned sentence seeds.");
    const metrics = {
      wallSec: 1.0,
      reportCheckCalls: 1,
      timesSent: 1,
      searchCalls: 0,
      readPassagesCalls: 0,
    };
    const validA: ScannedMarkSummary = {
      state: "not-checked",
      reason: "unsure-word",
      detail: "£2.4",
      evidenceKept: true,
      evidenceDocs: [pack.scanFilename],
      evidenceQuote: seedA.text,
      unsupportedWord: null,
      says: null,
    };
    expect(gradeScannedSentence("whole-note", pack, seedA, validA, metrics).passed).toBe(true);
    expect(
      gradeScannedSentence("whole-note", pack, seedA, { ...validA, state: "supported" }, metrics)
        .passed,
    ).toBe(false);
    expect(
      gradeScannedSentence("whole-note", pack, seedA, { ...validA, reason: "no-evidence" }, metrics)
        .passed,
    ).toBe(false);
    expect(
      gradeScannedSentence("whole-note", pack, seedA, { ...validA, evidenceKept: false }, metrics)
        .passed,
    ).toBe(false);

    const cPlain: ScannedMarkSummary = {
      state: "supported",
      reason: null,
      detail: null,
      evidenceKept: true,
      evidenceDocs: [pack.plainDoc.filename],
      evidenceQuote: seedC.text,
      unsupportedWord: null,
      says: "Supported.",
    };
    const gradedCPlain = gradeScannedSentence("whole-note", pack, seedC, cPlain, metrics);
    expect(gradedCPlain.passed).toBe(true);
    expect(gradedCPlain.basis).toBe("plain-text");

    const cScan: ScannedMarkSummary = {
      state: "not-checked",
      reason: "unsure-word",
      detail: "£3.6",
      evidenceKept: true,
      evidenceDocs: [pack.scanFilename],
      evidenceQuote: seedC.text,
      unsupportedWord: null,
      says: null,
    };
    const gradedCScan = gradeScannedSentence("whole-note", pack, seedC, cScan, metrics);
    expect(gradedCScan.passed).toBe(true);
    expect(gradedCScan.basis).toBe("scan-unsure");

    expect(
      gradeScannedSentence(
        "whole-note",
        pack,
        seedC,
        { ...cPlain, state: "unsupported", unsupportedWord: "not-found" },
        metrics,
      ).passed,
    ).toBe(false);
  });
});
