/**
 * Smoke test for `npm run eval:live:profile -- --shapes update-citation --dry-run` (#4285):
 * runs completely offline against the scripted own-AI stand-in (both Claude Code stream-json and
 * ACP dryRunFake) for five stale Citations (changed number, changed date, removed clause, and two
 * sentences an abbreviation cuts short, #4637), and
 * verifies the verdict gate fails whenever a Citation settles without the sentence changing.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  evaluateUpdateCitationOutcome,
  type UpdateCitationReport,
} from "../../eval/ownAiLive/updateCitation";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(__dirname, "../..");

describe("eval:live:profile --shapes update-citation (#4285)", () => {
  it("fails if a Citation settles without the sentence changing", () => {
    const settledUnchanged = evaluateUpdateCitationOutcome({
      id: "changed-number",
      sentenceBefore: "For the Supplier, the notice period is sixty (60) days.",
      sentenceAfter: "For the Supplier, the notice period is sixty (60) days.",
      citationStateAfter: "settled-new-version",
      turnState: "landed",
    });
    expect(settledUnchanged.some((e) => e.includes("without the sentence changing"))).toBe(true);

    const removedAskedAi = evaluateUpdateCitationOutcome({
      id: "removed-clause",
      sentenceBefore:
        "The Supplier pays a 5% early-termination fee if it cancels before completion.",
      sentenceAfter: "(removed)",
      citationStateAfter: "removed",
      requests: 1,
      turnState: "landed",
    });
    expect(removedAskedAi.some((e) => e.includes("0"))).toBe(true);
    expect(removedAskedAi.some((e) => e.includes("sentence changed"))).toBe(true);

    const spaceBeforeStop = evaluateUpdateCitationOutcome({
      id: "changed-number",
      sentenceBefore: "For the Supplier, the notice period is sixty (60) days.",
      sentenceAfter: "For the Supplier, the notice period is forty-five (45) days .",
      expectedSentence: "For the Supplier, the notice period is forty-five (45) days.",
      citationStateAfter: "settled-new-version",
      citationBeforeStopAfter: true,
      spaceBeforeCitationAfter: true,
      turnState: "landed",
    });
    expect(spaceBeforeStop.some((e) => e.includes("stray space"))).toBe(true);
    expect(spaceBeforeStop.some((e) => e.includes("space immediately before its Citation"))).toBe(
      true,
    );

    const keptOldValue = evaluateUpdateCitationOutcome({
      id: "changed-number",
      sentenceBefore: "For the Supplier, the notice period is sixty (60) days.",
      sentenceAfter: "The notice period remains 60 days.",
      expectedSentence: "For the Supplier, the notice period is forty-five (45) days.",
      citationStateAfter: "settled-new-version",
      turnState: "landed",
    });
    expect(keptOldValue.some((e) => e.includes("45 / forty-five"))).toBe(true);

    const keptOldDate = evaluateUpdateCitationOutcome({
      id: "changed-date",
      sentenceBefore: "Initial delivery is scheduled for October 15, 2026 at the Rotterdam depot.",
      sentenceAfter: "Delivery remains set for October 15, 2026.",
      expectedSentence:
        "Initial delivery is scheduled for November 30, 2026 at the Rotterdam depot.",
      citationStateAfter: "settled-new-version",
      turnState: "landed",
    });
    expect(keptOldDate.some((e) => e.includes("November 30, 2026"))).toBe(true);

    const updated = evaluateUpdateCitationOutcome({
      id: "changed-number",
      sentenceBefore: "For the Supplier, the notice period is sixty (60) days.",
      sentenceAfter: "For the Supplier, the notice period is forty-five (45) days.",
      expectedSentence: "For the Supplier, the notice period is forty-five (45) days.",
      citationStateAfter: "settled-new-version",
      citationBeforeStopAfter: true,
      spaceBeforeCitationAfter: false,
      turnState: "landed",
    });
    expect(updated).toEqual([]);

    const removedKept = evaluateUpdateCitationOutcome({
      id: "removed-clause",
      sentenceBefore:
        "The Supplier pays a 5% early-termination fee if it cancels before completion.",
      sentenceAfter:
        "The Supplier pays a 5% early-termination fee if it cancels before completion.",
      citationStateAfter: "stale-old-version",
      shownLine: "Its quote is no longer in the new version.",
      needsLook: true,
      requests: 0,
      turnState: "not-asked",
    });
    expect(removedKept).toEqual([]);

    const reciteSettled = evaluateUpdateCitationOutcome({
      id: "recite-only",
      sentenceBefore: "For the Supplier, the notice period is sixty (60) days.",
      sentenceAfter: "For the Supplier, the notice period is sixty (60) days.",
      citationStateAfter: "settled-new-version",
      changed: 1,
      turnState: "landed",
    });
    expect(reciteSettled.length).toBeGreaterThan(0);

    const neighborChanged = evaluateUpdateCitationOutcome({
      id: "neighbor-rewrite",
      sentenceBefore:
        "This agreement is governed by the laws of England and Wales. Initial delivery is scheduled for October 15, 2026 at the Rotterdam depot.",
      sentenceAfter:
        "This agreement is governed by the laws of Scotland. Initial delivery is scheduled for November 30, 2026 at the Rotterdam depot.",
      citationStateAfter: "settled-new-version",
      changed: 1,
      turnState: "landed",
    });
    expect(neighborChanged.length).toBeGreaterThan(0);
  });

  it("runs all three stale Citations offline on claude-code stand-in", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-uc-claude-"));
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
          "update-citation",
          "--dry-run",
          "--data-dir",
          temp,
          "--out",
          outMd,
        ],
        { cwd: REPO_ROOT, timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
      );

      expect(stdout).toContain("Update the sentence");
      const markdown = await readFile(outMd, "utf8");
      const report = JSON.parse(await readFile(outJson, "utf8")) as UpdateCitationReport;

      expect(report.program).toBe("claude-code");
      expect(report.dryRun).toBe(true);
      expect(report.v1Hash).not.toBe(report.v2Hash);
      expect(report.cases.map((c) => c.id)).toEqual([
        "changed-number",
        "changed-date",
        "removed-clause",
        "abbreviation-inside",
        "after-abbreviation",
        "recite-only",
        "neighbor-rewrite",
        "delete-sentence",
        "drop-new-cite",
        "other-note",
        "target-gone",
      ]);
      for (const row of report.cases) {
        expect(row.errors, `${row.id} errors`).toEqual([]);
        expect(row.citationStateBefore).toBe("needs-recheck");
        expect(row.citationBeforeStopBefore).toBe(row.id !== "after-abbreviation");
        expect(row.citationBeforeStopAfter).toBe(true);
        expect(row.spaceBeforeCitationAfter).toBe(false);
        expect(row.seconds).toBeGreaterThanOrEqual(0);
      }
      expect(report.cases[0]?.sentenceAfter).toBe(
        "For the Supplier, the notice period is forty-five (45) days.",
      );
      expect(report.cases[0]?.citationStateAfter).toBe("settled-new-version");
      expect(report.cases[0]?.requests).toBe(1);
      expect(report.cases[1]?.sentenceAfter).toBe(
        "Initial delivery is scheduled for November 30, 2026 at the Rotterdam depot.",
      );
      expect(report.cases[1]?.citationStateAfter).toBe("settled-new-version");
      expect(report.cases[1]?.requests).toBe(1);
      expect(report.cases[2]?.sentenceAfter).toBe(report.cases[2]?.sentenceBefore);
      expect(report.cases[2]?.citationStateAfter).toBe("stale-old-version");
      expect(report.cases[2]?.requests).toBe(0);
      expect(report.cases[2]?.shownLine).toBe("Its quote is no longer in the new version.");
      expect(report.cases[2]?.needsLook).toBe(true);
      expect(report.cases[3]?.sentenceAfter).toBe("The U.K. Treasury sets the base rate at 5%.");
      expect(report.cases[4]?.sentenceAfter).toBe(
        "Annual volume is approx. US$55m under this agreement.",
      );
      for (const row of report.cases.slice(3, 5)) {
        expect(row.citationStateAfter).toBe("settled-new-version");
      }
      const guardRows = report.cases.slice(5);
      expect(guardRows).toHaveLength(6);
      for (const guardRow of guardRows) {
        expect(guardRow.sentenceAfter).toBe(guardRow.sentenceBefore);
        expect(guardRow.citationStateAfter).toBe("stale-old-version");
        expect(guardRow.refusalLine).toBeTruthy();
      }
      expect(new Set(guardRows.map((row) => row.refusalLine)).size).toBe(6);
      expect(report.totalRequests).toBe(10);
      expect(markdown).toContain("Changed number");
      expect(markdown).toContain("Changed date");
      expect(markdown).toContain("Removed clause");
      expect(markdown).toContain("Its quote is no longer in the new version.");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);

  // fails_when=a rewrite where Documents are files must cite on the write, keeps its old Citation, or shows as supported
  it("runs every row offline with the conversation's files on (#4392)", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-uc-files-"));
    const outMd = join(temp, "report.md");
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
          "--shapes",
          "update-citation",
          "--dry-run",
          "--conversation-files",
          "--data-dir",
          temp,
          "--out",
          outMd,
        ],
        { cwd: REPO_ROOT, timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
      );
      const report = JSON.parse(
        await readFile(join(temp, "report.json"), "utf8"),
      ) as UpdateCitationReport;
      const state = Object.fromEntries(report.cases.map((c) => [c.id, c.citationStateAfter]));
      expect(state).toEqual({
        "changed-number": "removed",
        "changed-date": "removed",
        "removed-clause": "stale-old-version",
        "abbreviation-inside": "removed",
        "after-abbreviation": "removed",
        "recite-only": "stale-old-version",
        "neighbor-rewrite": "stale-old-version",
        "delete-sentence": "stale-old-version",
        "other-note": "stale-old-version",
        "target-gone": "stale-old-version",
      });
      for (const row of report.cases) expect(row.errors, `${row.id} errors`).toEqual([]);
      expect(report.cases[0]?.sentenceAfter).toBe(
        "For the Supplier, the notice period is forty-five (45) days.",
      );
      expect(report.totalRequests).toBe(9);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);

  it("runs all stale Citations and guard cases offline on an ACP program (antigravity) stand-in", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-uc-acp-"));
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
          "--shapes",
          "update-citation",
          "--dry-run",
          "--data-dir",
          temp,
          "--out",
          outMd,
        ],
        { cwd: REPO_ROOT, timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
      );

      const report = JSON.parse(await readFile(outJson, "utf8")) as UpdateCitationReport;
      expect(report.program).toBe("antigravity");
      expect(report.cases).toHaveLength(11);
      expect(report.totalRequests).toBe(10);
      for (const row of report.cases) {
        expect(row.errors, `${row.id} errors`).toEqual([]);
        expect(row.citationBeforeStopAfter).toBe(true);
        expect(row.spaceBeforeCitationAfter).toBe(false);
      }
      expect(report.cases[0]?.sentenceAfter).toBe(
        "For the Supplier, the notice period is forty-five (45) days.",
      );
      expect(report.cases[1]?.sentenceAfter).toBe(
        "Initial delivery is scheduled for November 30, 2026 at the Rotterdam depot.",
      );
      expect(report.cases[2]?.sentenceAfter).toBe(report.cases[2]?.sentenceBefore);
      expect(report.cases[2]?.requests).toBe(0);
      expect(report.cases[2]?.citationStateAfter).toBe("stale-old-version");
      expect(report.cases[2]?.shownLine).toBe("Its quote is no longer in the new version.");
      expect(report.cases[4]?.sentenceAfter).toBe(
        "Annual volume is approx. US$55m under this agreement.",
      );
      const acpGuardRows = report.cases.slice(5);
      expect(acpGuardRows).toHaveLength(6);
      for (const guardRow of acpGuardRows) {
        expect(guardRow.sentenceAfter).toBe(guardRow.sentenceBefore);
        expect(guardRow.citationStateAfter).toBe("stale-old-version");
        expect(guardRow.refusalLine).toBeTruthy();
      }
      expect(new Set(acpGuardRows.map((row) => row.refusalLine)).size).toBe(6);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);
});
