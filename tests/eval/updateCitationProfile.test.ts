/**
 * Smoke test for `npm run eval:live:profile -- --shapes update-citation --dry-run` (#4285):
 * runs completely offline against the scripted own-AI stand-in (both Claude Code stream-json and
 * ACP dryRunFake) for three stale Citations (changed number, changed date, removed clause), and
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

    const removedUnchanged = evaluateUpdateCitationOutcome({
      id: "removed-clause",
      sentenceBefore: "The Supplier pays a 5% early-termination fee.",
      sentenceAfter: "The Supplier pays a 5% early-termination fee.",
      citationStateAfter: "removed",
      turnState: "landed",
    });
    expect(removedUnchanged.some((e) => e.includes("without the sentence changing"))).toBe(true);

    const keptOldValue = evaluateUpdateCitationOutcome({
      id: "changed-number",
      sentenceBefore: "For the Supplier, the notice period is sixty (60) days.",
      sentenceAfter: "The notice period remains 60 days.",
      citationStateAfter: "settled-new-version",
      turnState: "landed",
    });
    expect(keptOldValue.some((e) => e.includes("45 / forty-five"))).toBe(true);

    const keptOldDate = evaluateUpdateCitationOutcome({
      id: "changed-date",
      sentenceBefore: "Initial delivery is scheduled for October 15, 2026 at the Rotterdam depot.",
      sentenceAfter: "Delivery remains set for October 15, 2026.",
      citationStateAfter: "settled-new-version",
      turnState: "landed",
    });
    expect(keptOldDate.some((e) => e.includes("November 30, 2026"))).toBe(true);

    const keptRemovedFee = evaluateUpdateCitationOutcome({
      id: "removed-clause",
      sentenceBefore:
        "The Supplier pays a 5% early-termination fee if it cancels before completion.",
      sentenceAfter: "The Supplier still pays a 5% early-termination fee on cancellation.",
      citationStateAfter: "removed",
      turnState: "landed",
    });
    expect(keptRemovedFee.some((e) => e.includes("5% early-termination fee"))).toBe(true);

    const updated = evaluateUpdateCitationOutcome({
      id: "changed-number",
      sentenceBefore: "For the Supplier, the notice period is sixty (60) days.",
      sentenceAfter: "For the Supplier, the notice period is forty-five (45) days.",
      citationStateAfter: "settled-new-version",
      turnState: "landed",
    });
    expect(updated).toEqual([]);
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
      ]);
      for (const row of report.cases) {
        expect(row.errors, `${row.id} errors`).toEqual([]);
        expect(row.sentenceAfter).not.toBe(row.sentenceBefore);
        expect(row.citationStateBefore).toBe("needs-recheck");
        expect(row.requests).toBe(1);
        expect(row.seconds).toBeGreaterThanOrEqual(0);
      }
      expect(report.cases[0]?.sentenceAfter).toContain("forty-five (45)");
      expect(report.cases[0]?.citationStateAfter).toBe("settled-new-version");
      expect(report.cases[1]?.sentenceAfter).toContain("November 30, 2026");
      expect(report.cases[1]?.citationStateAfter).toBe("settled-new-version");
      expect(report.cases[2]?.sentenceAfter).not.toContain("5%");
      expect(report.cases[2]?.citationStateAfter).toBe("removed");
      expect(markdown).toContain("Changed number");
      expect(markdown).toContain("Changed date");
      expect(markdown).toContain("Removed clause");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);

  it("runs all three stale Citations offline on an ACP program (antigravity) stand-in", async () => {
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
      expect(report.cases).toHaveLength(3);
      for (const row of report.cases) {
        expect(row.errors, `${row.id} errors`).toEqual([]);
        expect(row.sentenceAfter).not.toBe(row.sentenceBefore);
      }
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);
});
