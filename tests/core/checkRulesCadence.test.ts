/**
 * Configurable cadence for repeating full judging rules on handed-on Check pages (#4232):
 * - Default (`"every"`) stays byte-identical to repeating full rules on every handed-on page.
 * - `"first"` sends full rules on the first page of each session and a short heading reminder
 *   after, repeating full rules if the rule set widens or `check_mind_yourself` is called again.
 * - `{ every: N }` repeats full rules on page 1 and again every Nth page after, sending the short
 *   heading reminder in between.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  type CheckRulesCadence,
  createCheckRulesTracker,
  formatCheckRulesCadence,
  parseCheckRulesCadence,
} from "../../src/core/agents/checkRulesPaging";
import {
  type JudgingRules,
  RULES_GIVEN,
  rulesReminderLine,
  rulesText,
} from "../../src/core/agents/ownCheck";
import {
  ANTIGRAVITY_RESULT_BYTES,
  RESULT_BYTES,
  type ResultBound,
  resultFits,
} from "../../src/core/agents/resultBound";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { called, citeOf, mindIdOf, runner } from "../helpers/ownRunShared";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const BASE_NEED: JudgingRules = {
  given: true,
  folderId: "folder-1",
  framed: false,
  sheets: true,
  notRead: false,
  rows: false,
};

function makeTracker(cadence?: CheckRulesCadence, boundBytes = RESULT_BYTES) {
  const bound: ResultBound = { bytes: boundBytes, tokens: Number.POSITIVE_INFINITY };
  let n = 0;
  return createCheckRulesTracker({
    bound,
    fits: (value) => resultFits(value, bound),
    withNarrowRules: (rules) => rules,
    joinLeft: (...parts) => parts.filter((p): p is string => Boolean(p)).join(" ") || undefined,
    t: (key, params) => translate("en", key, params),
    newTask: () => `t-${++n}`,
    cadence,
  });
}

function buildWorkbook(rows: number): { xlsx: Uint8Array; ledger: string } {
  const wb = new WorkbookBuilder();
  wb.sheet("Cover_Units")
    .text("A1", "Northwind Regional Terminal Schedule 2026")
    .text("A2", "Units: Revenue in USD millions; Cargo in thousand metric tons; Berths; Crew.");
  const sheet = wb
    .sheet("Schedule")
    .text("A1", "Terminal")
    .text("B1", "Revenue")
    .text("C1", "Cargo")
    .text("D1", "Berths")
    .text("E1", "Crew");
  const lines = ["# Regional Terminal Ledger 2026", ""];
  for (let i = 1; i <= rows; i += 1) {
    const code = `T${String(i).padStart(3, "0")}`;
    const r = i + 1;
    const rev = 10 + i;
    const cargo = 200 + i * 5;
    const berths = 3 + (i % 6);
    const crew = 80 + i * 2;
    sheet
      .text(`A${r}`, `Terminal ${code}`)
      .number(`B${r}`, rev)
      .number(`C${r}`, cargo)
      .number(`D${r}`, berths)
      .number(`E${r}`, crew);
    lines.push(
      `Terminal ${code}: revenue was ${rev} USD million, cargo was ${cargo} thousand metric tons, berths ${berths}, crew ${crew}.`,
    );
  }
  return { xlsx: wb.xlsx(), ledger: `${lines.join("\n")}\n` };
}

describe("check-rules repetition cadence (#4232)", () => {
  it("parses and formats cadence values and validates invalid input", () => {
    expect(parseCheckRulesCadence("every")).toBe("every");
    expect(parseCheckRulesCadence("every-1")).toBe("every");
    expect(parseCheckRulesCadence("first")).toBe("first");
    expect(parseCheckRulesCadence("every-5")).toEqual({ every: 5 });
    expect(parseCheckRulesCadence("every:3")).toEqual({ every: 3 });
    expect(parseCheckRulesCadence("4")).toEqual({ every: 4 });
    expect(formatCheckRulesCadence("every")).toBe("every");
    expect(formatCheckRulesCadence("first")).toBe("first");
    expect(formatCheckRulesCadence({ every: 5 })).toBe("every-5");
    expect(() => parseCheckRulesCadence("0")).toThrow(/Invalid check-rules cadence/);
    expect(() => parseCheckRulesCadence("never")).toThrow(/Invalid check-rules cadence/);
  });

  it("default (every) repeats full rules on every handed-on page; first sends a short heading reminder after page 1", () => {
    const full = rulesText(BASE_NEED);
    const repeatedPrefix = translate("en", "agents.check.rulesRepeated");

    const def = makeTracker();
    const d1 = def.howFor("m1", BASE_NEED, "call");
    expect(d1.how).toBe(full);
    expect(d1.sent).toEqual(BASE_NEED);
    def.commit({ mindId: "m1", sent: d1.sent });
    const d2 = def.howFor("m1", BASE_NEED, "handed");
    expect(d2.how).toBe(`${repeatedPrefix}\n${full}`);
    expect(d2.sent).toEqual(BASE_NEED);

    const first = makeTracker("first");
    const f1 = first.howFor("m1", BASE_NEED, "call");
    expect(f1.how).toBe(full);
    first.commit({ mindId: "m1", sent: f1.sent });

    const f2 = first.howFor("m1", BASE_NEED, "handed");
    expect(f2.sent).toBeUndefined();
    expect(f2.how).toBe(rulesReminderLine(BASE_NEED));
    expect(Buffer.byteLength(f2.how, "utf8")).toBeLessThan(1200);
    expect(f2.how).toContain("Workbook `sheets` context");
    expect(f2.how).toContain("Claim scope");
    expect(f2.how).toContain("Reading sentences & figures");
    expect(f2.how).toContain("Verdicts");
    expect(f2.how).toContain("Evidence & `report_check`");
    expect(f2.how).toContain("check_mind_yourself");
    first.commit({ mindId: "m1", handed: true });

    const f3 = first.howFor("m1", BASE_NEED, "handed");
    expect(f3.sent).toBeUndefined();
    expect(f3.how).toBe(rulesReminderLine(BASE_NEED));

    // Widening the rule set (e.g. notRead becomes true) sends full rules again.
    const widened = { ...BASE_NEED, notRead: true };
    const f4 = first.howFor("m1", widened, "handed");
    expect(f4.sent).toEqual(widened);
    expect(f4.how).toBe(rulesText(widened));
    first.commit({ mindId: "m1", sent: f4.sent, handed: true });

    // A direct call (e.g. after compaction) always returns full rules again.
    const f5 = first.howFor("m1", widened, "call");
    expect(f5.sent).toEqual(widened);
    expect(f5.how).toBe(rulesText(widened));

    // On a tight bound where full rules never fit a handed-on page (e.g. Antigravity 10 KB),
    // handed-on pages keep RULES_GIVEN unchanged.
    const tight = makeTracker("first", ANTIGRAVITY_RESULT_BYTES);
    const t1 = tight.howFor("m1", BASE_NEED, "call");
    tight.commit({ mindId: "m1", sent: t1.sent });
    expect(tight.howFor("m1", BASE_NEED, "handed")).toEqual({ how: RULES_GIVEN });
  });

  it("every-N repeats full rules on page 1 and every Nth page after, without advancing on uncommitted probes", () => {
    const tracker = makeTracker({ every: 3 });
    const full = rulesText(BASE_NEED);
    const repeated = `${translate("en", "agents.check.rulesRepeated")}\n${full}`;
    const reminder = rulesReminderLine(BASE_NEED);

    // Page 1 (call): full rules
    const p1 = tracker.howFor("m1", BASE_NEED, "call");
    expect(p1.how).toBe(full);
    tracker.commit({ mindId: "m1", sent: p1.sent });

    // Multiple probes before commit must not advance the counter.
    for (let probe = 0; probe < 5; probe += 1) {
      expect(tracker.howFor("m1", BASE_NEED, "handed").how).toBe(reminder);
    }

    // Page 2 (handed #1): reminder
    const p2 = tracker.howFor("m1", BASE_NEED, "handed");
    expect(p2.how).toBe(reminder);
    expect(p2.sent).toBeUndefined();
    tracker.commit({ mindId: "m1", handed: true });

    // Page 3 (handed #2): reminder
    const p3 = tracker.howFor("m1", BASE_NEED, "handed");
    expect(p3.how).toBe(reminder);
    expect(p3.sent).toBeUndefined();
    tracker.commit({ mindId: "m1", handed: true });

    // Page 4 (handed #3 -> every 3rd page after page 1): full rules again
    const p4 = tracker.howFor("m1", BASE_NEED, "handed");
    expect(p4.how).toBe(repeated);
    expect(p4.sent).toEqual(BASE_NEED);
    tracker.commit({ mindId: "m1", sent: p4.sent, handed: true });

    // Page 5 (handed #1 after refresh): reminder again
    const p5 = tracker.howFor("m1", BASE_NEED, "handed");
    expect(p5.how).toBe(reminder);
    tracker.commit({ mindId: "m1", handed: true });

    // Ending the check clears cadence state cleanly.
    tracker.commit({ mindId: "m1", ended: true });
    const afterEnd = tracker.howFor("m1", BASE_NEED, "call");
    expect(afterEnd.how).toBe(full);
  });

  it("applies every, first, and every-2 through the core's sealed workbook Check and packs more cells on reminder pages", async () => {
    const runArm = async (cadence?: CheckRulesCadence, cap = 50) => {
      const sessions: { howLengths: number[]; cellsPerPage: number[]; pageBytes: number[] }[] = [];
      const { adapter: ownAi } = runner(async (agent, request) => {
        const session = {
          howLengths: [] as number[],
          cellsPerPage: [] as number[],
          pageBytes: [] as number[],
        };
        sessions.push(session);
        const mindId = mindIdOf(request);
        let draw = (await called(agent, "check_mind_yourself", { mindId })).given as {
          task?: string;
          how?: string;
          sentences?: { n: number; text: string; cell?: string }[];
          passages?: { ref: string; text: string }[];
        };
        let guard = 0;
        while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 40) {
          guard += 1;
          session.howLengths.push(Buffer.byteLength(draw.how ?? "", "utf8"));
          session.cellsPerPage.push(
            draw.sentences.filter((s) => typeof s.cell === "string").length,
          );
          session.pageBytes.push(Buffer.byteLength(JSON.stringify(draw), "utf8"));
          const results = draw.sentences.map((s) => {
            const matched = (draw.passages ?? []).find((p) => p.text.includes(s.text));
            const cite =
              (matched ? citeOf(matched.text, s.text) : null) ??
              (draw.passages ?? [])
                .map((p) => citeOf(p.text, s.text))
                .find((c): c is string => c !== null) ??
              "";
            return {
              n: s.n,
              verdict: cite ? "supported" : "not found",
              cites: cite ? [cite] : [],
              explanation: "Verified against ledger.",
            };
          });
          draw = (
            await called(agent, "report_check", {
              mindId,
              task: draw.task,
              results,
            })
          ).given as typeof draw;
        }
        return { kind: "finished", reply: "Checked." };
      });

      const { core } = await startAgentsCore(
        checkingModel({}),
        {
          ownAi,
          workbookCellPageCap: cap,
          ...(cadence !== undefined && { checkRulesCadence: cadence }),
        },
        { modelSetUp: false },
      );
      try {
        const { xlsx, ledger } = buildWorkbook(80); // 320 typed cells across 80 rows
        const sources = await createSourceFolder();
        const [ledgerDoc, wbDoc] = await addAndProcess(core, [
          await writeSourceFile(sources, "Ledger.md", ledger),
          await writeSourceFile(sources, "Terminals.xlsx", xlsx),
        ]);
        if (!ledgerDoc || !wbDoc) throw new Error("Documents were not added.");
        const folder = await core.createLibraryGroup({ name: "Terminals", description: "" });
        await core.assignDocumentGroup(ledgerDoc.id, folder.id);
        await core.assignDocumentGroup(wbDoc.id, folder.id);
        await core.setOwnAiProgram("claude-code", true);

        const ends: OwnAiCheckEnd[] = [];
        core.on("agents.ownCheck", (end) => ends.push(end));
        const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
        expect(started.kind).toBe("own-ai");
        await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
        expect(ends[0]?.outcome).toBe("landed");
        const active = sessions.filter((s) => s.howLengths.length > 0);
        return {
          sessions: active,
          allCells: active.flatMap((s) => s.cellsPerPage),
          allBytes: active.flatMap((s) => s.pageBytes),
        };
      } finally {
        await core.close();
      }
    };

    const armEvery = await runArm();
    const armFirst = await runArm("first");
    const armEvery2 = await runArm({ every: 2 }, 20);

    // All pages across every worker stay within the 32,000 B bound.
    for (const arm of [armEvery, armFirst, armEvery2]) {
      expect(Math.max(...arm.allBytes)).toBeLessThanOrEqual(RESULT_BYTES);
    }

    // Default ("every"): every page of every session carries full rules (> 10 KB).
    expect(armEvery.sessions.every((s) => s.howLengths.every((len) => len > 10_000))).toBe(true);

    // "first": page 1 of each session carries full rules; every handed-on page carries the short reminder (< 1.5 KB).
    expect(armFirst.sessions.every((s) => (s.howLengths[0] ?? 0) > 10_000)).toBe(true);
    const firstHanded = armFirst.sessions.flatMap((s) => s.howLengths.slice(1));
    expect(firstHanded.length).toBeGreaterThan(0);
    expect(firstHanded.every((len) => len < 1_500)).toBe(true);
    // Dropping 17 KB of repeated rules allows larger pages and fewer round trips.
    expect(Math.max(...armFirst.allCells)).toBeGreaterThan(Math.max(...armEvery.allCells));
    expect(armFirst.allBytes.length).toBeLessThan(armEvery.allBytes.length);

    // "every-2": within each session, index 0, 2, 4... carry full rules (> 10 KB) and 1, 3, 5... carry the short reminder (< 1.5 KB).
    expect(armEvery2.sessions.some((s) => s.howLengths.length >= 3)).toBe(true);
    for (const session of armEvery2.sessions) {
      for (let i = 0; i < session.howLengths.length; i += 1) {
        if (i % 2 === 0) expect(session.howLengths[i]).toBeGreaterThan(10_000);
        else expect(session.howLengths[i]).toBeLessThan(1_500);
      }
    }
  }, 120_000);
});
