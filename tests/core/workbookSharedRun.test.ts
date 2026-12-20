/**
 * A workbook's check run on the User's own AI in parallel shared runs (#3920 × #3946):
 * protects the join invariants between per-cell workbook checks and multi-run shared draws.
 */

import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { MIND_SETTINGS_FIELD, type OwnAiCheckEnd, type OwnAiCheckProgress } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { readMindCheck } from "../../src/shared/mindCheck";
import { parseWorkbookSkipKey } from "../../src/shared/workbookTable";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { readMind } from "../helpers/minds";
import { type Agent, called, citeOf, mindIdOf, type RunEnd, runner } from "../helpers/ownRunShared";

interface WorkbookGiven {
  task?: string;
  sentences?: {
    n: number;
    text: string;
    cell?: string;
    row?: string;
    column?: string;
    passages?: string[];
    cited?: string[];
  }[];
  passages?: { ref: string; passageId: string; text?: string; held?: true }[];
  sheets?: string[];
  sheetsNext?: number;
  how?: string;
  left?: number;
  next?: string | null;
  marked?: number;
  unconfirmed?: number[];
  unreported?: number[];
}

async function callWorkbookTool(agent: Agent, name: string, args: Record<string, unknown>) {
  const result = await called(agent, name, args);
  return { ...result, given: result.given as WorkbookGiven };
}

async function setUpSharedWorkbook(options: {
  ownAi: OwnAiRunner;
  book: WorkbookBuilder;
  docs: { name: string; body: string }[];
}) {
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: options.ownAi },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const addedDocs = await addAndProcess(
    core,
    await Promise.all(options.docs.map((doc) => writeSourceFile(sources, doc.name, doc.body))),
  );
  const folder = await core.createLibraryGroup({ name: "Finance", description: "Reports." });
  for (const doc of addedDocs) await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: false,
  });
  const [model] = await addAndProcess(core, [
    await writeSourceFile(sources, "Model.xlsx", options.book.xlsx()),
  ]);
  if (!model) throw new Error("The workbook wasn't read.");
  await core.assignDocumentGroup(model.id, folder.id);
  // Its check made and not yet started: no agent by that pairing runs it.
  const made = await core.checkItem({
    item: { kind: "file", documentId: model.id },
    pairingId: "none",
  });
  if (made.kind === "refused") throw new Error(`Workbook not checked: ${made.made.reason}`);
  const mindId = made.targetId;
  const client = await connectToFileCheck(core, model.id);
  await client.settled();

  const ends: OwnAiCheckEnd[] = [];
  const progress: OwnAiCheckProgress[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  core.on("agents.ownCheckProgress", (each) => progress.push(each));
  const ended = () =>
    expect
      .poll(() => ends.length, { timeout: 30_000 })
      .toBeGreaterThan(0)
      .then(() => ends);

  return { core, client, mindId, docs: addedDocs, folder, ends, progress, ended };
}

/** Maps each page Passage ref to its text, resolving held Passages from this session's cache. */
function passagesFor(given: WorkbookGiven, seen: Map<string, string>): Map<string, string> {
  const passages = new Map<string, string>();
  for (const p of given.passages ?? []) {
    if (p.text !== undefined) {
      seen.set(p.passageId, p.text);
      passages.set(p.ref, p.text);
    } else if (p.held) {
      const heldText = seen.get(p.passageId);
      if (heldText !== undefined) passages.set(p.ref, heldText);
    }
  }
  return passages;
}

/** Finds a Passage Citation for a workbook cell using its row label or value, or falls back to nothing to check for label cells. */
function judgeCell(
  sentence: NonNullable<WorkbookGiven["sentences"]>[number],
  passages: ReadonlyMap<string, string>,
  fallbackCite?: string,
) {
  if (!/^\d/.test(sentence.text)) {
    return { n: sentence.n, verdict: "nothing to check" };
  }
  const needle = sentence.row ? `${sentence.row} is ${sentence.text}` : sentence.text;
  for (const ref of sentence.passages ?? []) {
    const cite = citeOf(passages.get(ref) ?? "", needle);
    if (cite) return { n: sentence.n, verdict: "supported", cites: [cite] };
  }
  if (fallbackCite) return { n: sentence.n, verdict: "supported", cites: [fallbackCite] };
  return { n: sentence.n, verdict: "not found", cites: [] };
}

describe("workbook per-cell checks across shared parallel own-AI runs (#3920 × #3946)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=Join #8: unlandMoved recognizes per-cell "cell:" skip keys via resolvedBasis so nothing-to-check workbook cells stay in share.landed and progress reaches done === total, AND releases a landed workbook cell whose Document changed mid-check at most once (share.rechecked); fails_when=nothing-to-check cells are dropped from share.landed or needs-recheck cells are never released or released more than once
  it("keeps nothing-to-check workbook cells in share.landed and re-checks a changed Document once", async () => {
    const book = new WorkbookBuilder();
    book
      .sheet("Plan")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("C1", "Status")
      .text("A2", "Alpha")
      .number("B2", 110)
      .text("C2", "Signed")
      .text("A3", "Beta")
      .number("B3", 220)
      .text("C3", "Draft")
      .text("A4", "Gamma")
      .number("B4", 330)
      .text("C4", "Final");

    let updateDocA = async () => undefined;
    const drawnCells: string[][] = [];

    const run = runner(async (agent, request): Promise<RunEnd> => {
      const mindId = mindIdOf(request);
      const seenPassages = new Map<string, string>();
      let { given } = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
      while ((given.sentences ?? []).length > 0 && given.task) {
        drawnCells.push((given.sentences ?? []).map((s) => s.cell ?? s.text));
        const passages = passagesFor(given, seenPassages);
        const rep = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: given.task,
          results: (given.sentences ?? []).map((s) => judgeCell(s, passages)),
        });
        expect(rep.refused).toBe(false);
        if (drawnCells.length === 1) await updateDocA();
        given = rep.given;
      }
      // Second change to DocA after the once-only recheck must NOT release Plan!B2 again.
      await updateDocA();
      const afterSecond = (await callWorkbookTool(agent, "check_mind_yourself", { mindId })).given;
      drawnCells.push((afterSecond.sentences ?? []).map((s) => s.cell ?? s.text));
      return { kind: "finished", reply: "" };
    });

    const env = await setUpSharedWorkbook({
      ownAi: run.adapter,
      book,
      docs: [
        { name: "DocA.md", body: "# DocA\n\nAlpha is 110.\n" },
        { name: "DocB.md", body: "# DocB\n\nBeta is 220.\n\nGamma is 330.\n" },
      ],
    });
    try {
      const docA = env.docs[0];
      if (!docA) throw new Error("DocA missing.");
      let rev = 0;
      updateDocA = async () => {
        rev += 1;
        const before = (await env.core.listDocuments()).find((d) => d.id === docA.id);
        await writeFile(docA.path, `# DocA\n\nAlpha is 110.\n\nRevision note ${rev}.\n`);
        await env.core.reconcileDocuments();
        await waitForDocuments(env.core, (documents) => {
          const now = documents.find((d) => d.id === docA.id);
          expect(now?.contentHash).not.toBe(before?.contentHash);
          expect(now?.status).toBe("ready");
        });
      };

      await env.core.checkWithOwnAi(env.mindId);
      expect((await env.ended())[0]).toMatchObject({ outcome: "landed", problem: null });

      // Draw 1: "Plan", B2, C2 -> DocA changes -> Draw 2: B3, C3, B4, C4 -> Draw 3: ONLY B2 (re-checked
      // once, NOT "Plan"/C2/C3/C4 which were skipped as nothing-to-check!) -> second DocA change -> Draw 4: [].
      // The row labels are no items (#3506).
      expect(drawnCells).toEqual([
        ["Plan", "Plan!B2", "Plan!C2"],
        ["Plan!B3", "Plan!C3", "Plan!B4", "Plan!C4"],
        ["Plan!B2"],
        [],
      ]);

      // Sheet heading + 3 status cells were skipped and stayed in share.landed -> progress reached 7/7.
      expect(env.progress.at(-1)).toMatchObject({ mindId: env.mindId, done: 7, total: 7 });
      await env.client.settled();
      const spans = claimSpans(readMind(env.client), null);
      expect(spans.map((s) => s.sentence.text)).toEqual(["110", "220", "330"]);
      const saved = readMindCheck(env.client.doc.getMap(MIND_SETTINGS_FIELD));
      const cellSkips = (saved?.skipped ?? []).filter((k) => parseWorkbookSkipKey(k) !== null);
      expect(cellSkips).toHaveLength(3);
    } finally {
      await env.core.close();
    }
  });

  // protects=Join #10: a 4-run parallel shared check across a multi-sheet workbook hands every cell out once with cell/row/column/passages/sheets, keeps payloads under DRAWN_RESULT_BYTES, and refreshes sheets on report_check if a sheet changes mid-check; fails_when=concurrent runs drop/duplicate cells, lose cell/sheets metadata, or fail structured output validation
  it("runs four parallel shared draws across a multi-sheet workbook with cell, sheets, and live sheet refresh", async () => {
    const book = new WorkbookBuilder();
    book.sheet("Cover").text("A1", "All amounts in £ thousands.");
    const budget = book.sheet("Budget").text("A1", "Line").text("B1", "FY26");
    const actual = book.sheet("Actual").text("A1", "Line").text("B1", "FY26");
    const docLines = ["# Multi-sheet facts"];
    for (let i = 1; i <= 12; i++) {
      budget.text(`A${i + 1}`, `Budget Item ${i}`).number(`B${i + 1}`, 200 + i);
      actual.text(`A${i + 1}`, `Actual Item ${i}`).number(`B${i + 1}`, 300 + i);
      docLines.push(`Budget Item ${i} is ${200 + i}.`);
      docLines.push(`Actual Item ${i} is ${300 + i}.`);
    }

    const expectedTotal = 25 + 25; // 2 sheet headings + 48 cells (Cover stays in sheets only) -> ceil(50 / 15) = 4 runs
    const waiting: (() => void)[] = [];
    const syncFour = () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length === 4) for (const go of waiting) go();
      });

    const drawnAll: NonNullable<WorkbookGiven["sentences"]> = [];
    const initialSheets: (string[] | undefined)[] = [];
    const initialHows: (string | undefined)[] = [];
    const followUpSheets: (string[] | undefined)[] = [];
    const bytes: number[] = [];

    const run = runner(async (agent, request): Promise<RunEnd> => {
      const mindId = mindIdOf(request);
      const first = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
      bytes.push(first.bytes);
      initialSheets.push(first.given.sheets);
      initialHows.push(first.given.how);
      await syncFour();

      let given = first.given;
      let isFirst = true;
      const seenPassages = new Map<string, string>();
      while ((given.sentences ?? []).length > 0 && given.task) {
        drawnAll.push(...(given.sentences ?? []));
        const passages = passagesFor(given, seenPassages);
        const rep = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: given.task,
          results: (given.sentences ?? []).map((s) => judgeCell(s, passages)),
        });
        expect(rep.refused).toBe(false);
        bytes.push(rep.bytes);
        if (!isFirst || (rep.given.sentences ?? []).length > 0) {
          followUpSheets.push(rep.given.sheets);
        }
        isFirst = false;
        given = rep.given;
      }
      return { kind: "finished", reply: "" };
    });

    const env = await setUpSharedWorkbook({
      ownAi: run.adapter,
      book,
      docs: [{ name: "Facts.md", body: docLines.join("\n\n") }],
    });
    try {
      await env.core.checkWithOwnAi(env.mindId);
      expect((await env.ended())[0]).toMatchObject({ outcome: "landed", problem: null });
      expect(run.runs).toHaveLength(4);
      expect(drawnAll).toHaveLength(expectedTotal);
      // Every item drawn exactly once with unique n; all 48 table cells carry valid A1 cell coordinates.
      expect(new Set(drawnAll.map((s) => s.n)).size).toBe(expectedTotal);
      const cellItems = drawnAll.filter((s) => s.cell !== undefined);
      expect(cellItems).toHaveLength(48);
      expect(new Set(cellItems.map((s) => s.cell)).size).toBe(48);
      for (const item of cellItems) expect(item.cell).toMatch(/^(Budget|Actual)![A-Z]+\d+$/);
      // Every run's initial check_mind_yourself received all 3 sheets, under the line naming their
      // rows without figures (#3986); unchanged follow-ups omitted sheets.
      for (const sheets of initialSheets) {
        expect(sheets).toHaveLength(4);
        expect(sheets?.[0]).toMatch(/^Rows without figures: /);
        expect(sheets?.[1]).toContain("All amounts in £ thousands.");
      }
      expect(followUpSheets.every((s) => s === undefined)).toBe(true);
      // Each run's report instruction asks rows beside the task, as the line above its sheets does.
      for (const how of initialHows) {
        expect(how).toContain(
          'Then call `report_check` with the task given here, `rows` (for each row the line above `sheets` lists, "all" or the figures it applies to) and a result for every one of its sentences: ',
        );
      }
      expect(Math.max(...bytes)).toBeLessThan(40_000);
      expect(env.progress.at(-1)).toMatchObject({
        mindId: env.mindId,
        done: expectedTotal,
        total: expectedTotal,
      });
      await env.client.settled();
      // 24 numeric cells (12 Budget + 12 Actual) marked supported; 25 non-numeric label/cover cells skipped.
      const spans = claimSpans(readMind(env.client), null);
      expect(spans).toHaveLength(24);
      expect(spans.every((s) => s.check.state === "supported")).toBe(true);
    } finally {
      await env.core.close();
    }
  });

  it("multi-part shared check Task 1 (with omitted cross-sheet rows) -> Task 2 (unchanged sheets omitted) lands cleanly without deadlocking (#3974)", async () => {
    const book = new WorkbookBuilder();
    book
      .sheet("PL")
      .text("A1", "Line item")
      .text("B1", "FY24")
      .text("A2", "Revenue")
      .number("B2", 45000)
      .text("A3", "Gross Margin")
      .number("B3", 12000)
      .text("A4", "Operating Profit")
      .number("B4", 8000)
      .text("A5", "Net Profit")
      .number("B5", 5000);
    const notes = book.sheet("Notes").text("A1", "Notes to the Financial Statements");
    for (let r = 2; r <= 41; r++) {
      notes.text(`A${r}`, `Note ${r - 1}: Disclosure ${r - 1} ${"n".repeat(3_000)}`);
    }
    notes.text("A42", "Units: £ thousands");

    let task1Paged = false;
    let task1OmittedCrossSheet = false;
    let task2Landed = 0;
    let task2SawOmittedSheets = false;
    const ownAi = runner(async (agent, request): Promise<RunEnd> => {
      const mindId = mindIdOf(request);
      const t1 = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
      let cur: WorkbookGiven = t1.given;
      let taskIndex = 0;
      while ((cur.sentences ?? []).length > 0 && cur.task) {
        const omittedNotice = /Sheet “Notes”: commentary rows .+ not given \(past the 4-part cap\)/;
        if (taskIndex === 0 && cur.sheetsNext !== undefined) task1Paged = true;
        if (taskIndex === 0 && omittedNotice.test(cur.how ?? "")) task1OmittedCrossSheet = true;
        let offset = cur.sheetsNext;
        while (offset !== undefined) {
          const p = await callWorkbookTool(agent, "check_mind_yourself", {
            mindId,
            sheetsFrom: offset,
          });
          if (taskIndex === 0 && omittedNotice.test(p.given.how ?? "")) {
            task1OmittedCrossSheet = true;
          }
          offset = p.given.sheetsNext;
        }
        const rep = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: cur.task,
          results: (cur.sentences ?? []).map((s) => ({
            n: s.n,
            verdict: "not found",
            explanation: `Task ${taskIndex + 1}.`,
          })),
        });
        if (taskIndex === 1) task2Landed += rep.given.marked ?? 0;
        const nextTask = rep.given;
        if (
          taskIndex === 0 &&
          nextTask.task &&
          (nextTask.sentences ?? []).length > 0 &&
          nextTask.sheets === undefined
        ) {
          task2SawOmittedSheets = true;
        }
        cur = nextTask;
        taskIndex += 1;
      }
      return { kind: "finished", reply: "" };
    });
    const env = await setUpSharedWorkbook({
      ownAi: ownAi.adapter,
      book,
      docs: [{ name: "Ref.md", body: "# Ref\n\nRevenue is 45000.\n" }],
    });
    try {
      await env.core.checkWithOwnAi(env.mindId);
      expect((await env.ended())[0]).toMatchObject({ outcome: "landed", problem: null });
      expect(task1Paged).toBe(true);
      expect(task1OmittedCrossSheet).toBe(true);
      expect(task2SawOmittedSheets).toBe(true);
      expect(task2Landed).toBeGreaterThan(0);
    } finally {
      await env.core.close();
    }
  });

  // protects=per-task sheetsFrom isolation across parallel shared runs: Run A's sheetsFrom reads never credit Run B's task, a run holding no task is refused in plain words, and both runs finish and land cleanly (#3974); fails_when=sheetsFrom credits activeForMind(mind.id) so Run A satisfies Run B's gate without Run B reading row 331
  it("isolates sheetsFrom per task across parallel shared runs so Run A cannot credit Run B (#3974)", async () => {
    const book = new WorkbookBuilder();
    const pl = book
      .sheet("PL")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("C1", "Prior")
      .text("A2", "Item 2")
      .number("B2", 102)
      .number("C2", 92)
      .text("A3", "Item 3")
      .number("B3", 103);
    // Run A draws PL, PL!B2 and PL!C2, so PL!B3 falls to Run B; the row labels are no items (#3506).
    for (let r = 4; r <= 330; r++) {
      pl.text(`A${r}`, `Note ${r}: Disclosure ${r} ${"p".repeat(100)}`);
    }
    pl.text("A331", "PL figures are stated in £ thousands.");

    let nextRunIdx = 0;
    const runADrew = Promise.withResolvers<void>();
    const runBDrew = Promise.withResolvers<void>();
    const runAReadPart2 = Promise.withResolvers<void>();
    const probeDone = Promise.withResolvers<void>();

    let noTaskRefused = false;
    let runATask = "";
    let runBTask = "";
    let runASawRow331 = false;
    let runBSawRow331 = false;
    let runBPrematureMarked = -1;
    let runBPrematureNext: string | null | undefined = null;
    let runALanded = 0;
    let runBLanded = 0;
    let runError: unknown = null;

    const drainTask = async (
      agent: Agent,
      mindId: string,
      initial: WorkbookGiven,
    ): Promise<number> => {
      let cur = initial;
      let totalMarked = 0;
      while ((cur.sentences ?? []).length > 0 && cur.task) {
        let nextOffset = cur.sheetsNext;
        while (nextOffset !== undefined) {
          const part = await callWorkbookTool(agent, "check_mind_yourself", {
            mindId,
            sheetsFrom: nextOffset,
          });
          expect(part.refused).toBe(false);
          nextOffset = part.given.sheetsNext;
        }
        const rep = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: cur.task,
          results: (cur.sentences ?? []).map((s) => ({
            n: s.n,
            verdict: /^\d/.test(s.text) ? "not found" : "nothing to check",
            ...(/^\d/.test(s.text) ? { explanation: "Drained." } : {}),
          })),
        });
        expect(rep.refused).toBe(false);
        totalMarked += rep.given.marked ?? 0;
        cur = rep.given;
      }
      return totalMarked;
    };

    const ownAi = runner(async (agent, request): Promise<RunEnd> => {
      const idx = nextRunIdx++;
      const mindId = mindIdOf(request);
      try {
        if (idx === 0) {
          // Run A: calling sheetsFrom before drawing any task is refused in plain words.
          const noTask = await callWorkbookTool(agent, "check_mind_yourself", {
            mindId,
            sheetsFrom: 0,
          });
          noTaskRefused = noTask.refused;

          const first = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
          expect(first.refused).toBe(false);
          runATask = first.given.task ?? "";
          expect(first.given.sheetsNext).toBeDefined();
          runADrew.resolve();

          await runBDrew.promise;
          let cursor = first.given.sheetsNext;
          const allA = [...(first.given.sheets ?? [])];
          while (cursor !== undefined) {
            const p = await callWorkbookTool(agent, "check_mind_yourself", {
              mindId,
              sheetsFrom: cursor,
            });
            expect(p.refused).toBe(false);
            allA.push(...(p.given.sheets ?? []));
            cursor = p.given.sheetsNext;
          }
          runASawRow331 = allA.join("\n").includes("PL figures are stated in £ thousands.");
          runAReadPart2.resolve();

          await probeDone.promise;
          const repA = await callWorkbookTool(agent, "report_check", {
            mindId,
            task: runATask,
            results: (first.given.sentences ?? []).map((s) => ({
              n: s.n,
              verdict: /^\d/.test(s.text) ? "not found" : "nothing to check",
              ...(/^\d/.test(s.text) ? { explanation: "Unit mismatch." } : {}),
            })),
          });
          expect(repA.refused).toBe(false);
          runALanded = repA.given.marked ?? 0;
          await drainTask(agent, mindId, repA.given);
          return { kind: "finished", reply: "" };
        }

        if (idx === 1) {
          await runADrew.promise;
          const first = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
          expect(first.refused).toBe(false);
          runBTask = first.given.task ?? "";
          expect(first.given.sheetsNext).toBeDefined();
          const b3 = (first.given.sentences ?? []).find((s) => s.cell === "PL!B3");
          if (!b3) throw new Error(`Run B missing PL!B3: ${JSON.stringify(first.given.sentences)}`);
          const passagesB = new Map((first.given.passages ?? []).map((p) => [p.ref, p.text]));
          let item3Cite: string | null = null;
          for (const ref of b3.passages ?? []) {
            item3Cite = citeOf(passagesB.get(ref) ?? "", "Item 3: £103.");
            if (item3Cite) break;
          }
          if (!item3Cite) throw new Error("Missing Item 3: £103. citation in Run B passages.");
          runBDrew.resolve();

          // Wait until Run A has ALREADY read part 2 (row 331), then immediately attempt report_check on Run B!
          await runAReadPart2.promise;
          const premature = await callWorkbookTool(agent, "report_check", {
            mindId,
            task: runBTask,
            results: [
              ...(first.given.sentences ?? []).map((s) =>
                s.n === b3.n
                  ? {
                      n: s.n,
                      verdict: "supported",
                      cites: [item3Cite],
                      explanation: "Matches 103.",
                    }
                  : { n: s.n, verdict: "nothing to check" },
              ),
            ],
          });
          runBPrematureMarked = premature.given.marked ?? -1;
          runBPrematureNext = premature.given.next;

          // Now Run B reads ITS OWN sheetsFrom parts (seeing row 331) and reports cleanly!
          let cursor = first.given.sheetsNext;
          const allB = [...(first.given.sheets ?? [])];
          while (cursor !== undefined) {
            const p = await callWorkbookTool(agent, "check_mind_yourself", {
              mindId,
              sheetsFrom: cursor,
            });
            expect(p.refused).toBe(false);
            allB.push(...(p.given.sheets ?? []));
            cursor = p.given.sheetsNext;
          }
          runBSawRow331 = allB.join("\n").includes("PL figures are stated in £ thousands.");

          const repB = await callWorkbookTool(agent, "report_check", {
            mindId,
            task: runBTask,
            results: (first.given.sentences ?? []).map((s) =>
              s.n === b3.n
                ? {
                    n: s.n,
                    verdict: "contradicted",
                    cites: [item3Cite],
                    explanation: "PL is in £ thousands (103k vs £103).",
                  }
                : { n: s.n, verdict: "nothing to check" },
            ),
          });
          expect(repB.refused).toBe(false);
          runBLanded = repB.given.marked ?? 0;
          probeDone.resolve();
          await drainTask(agent, mindId, repB.given);
          return { kind: "finished", reply: "" };
        }

        await probeDone.promise;
        const first = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
        await drainTask(agent, mindId, first.given);
        return { kind: "finished", reply: "" };
      } catch (err) {
        runError = err;
        runADrew.resolve();
        runBDrew.resolve();
        runAReadPart2.resolve();
        probeDone.resolve();
        throw err;
      }
    });

    const env = await setUpSharedWorkbook({
      ownAi: ownAi.adapter,
      book,
      docs: [{ name: "Library.md", body: "# Library\n\nItem 2: £102.\n\nItem 3: £103.\n" }],
    });
    try {
      await env.core.checkWithOwnAi(env.mindId);
      const end = (await env.ended())[0];
      if (runError) throw runError;
      expect(end).toMatchObject({ outcome: "landed", problem: null });
      expect(noTaskRefused).toBe(true);
      expect(runATask).toMatch(/\.1$/);
      expect(runBTask).toMatch(/\.2$/);
      expect(runASawRow331).toBe(true);
      expect(runBSawRow331).toBe(true);
      expect(runBPrematureMarked).toBe(0);
      expect(runBPrematureNext).toContain("sheetsFrom:");
      expect(runALanded).toBeGreaterThan(0);
      expect(runBLanded).toBeGreaterThan(0);
    } finally {
      await env.core.close();
    }
  });

  // protects=parallel shared runs with different sheetsNext offsets (e.g. 91 vs 92) both read their own parts and land marks cleanly (#3974); fails_when=differing per-run sheetsNext offsets fail or drop marks under shared sheet delivery
  it("lands marks for parallel shared runs that receive different sheetsNext offsets (#3974)", async () => {
    const book = new WorkbookBuilder();
    const pl = book
      .sheet("PL")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("A2", "AlphaLongMetric")
      .number("B2", 102)
      .text("A3", "BetaShort")
      .number("B3", 103);
    for (let r = 4; r <= 330; r++) {
      pl.text(`A${r}`, `Note ${r}: Commentary ${r} ${"d".repeat(100)}`);
    }

    let nextRunIdx = 0;
    const runADrew = Promise.withResolvers<void>();
    const bothDrew = Promise.withResolvers<void>();
    let runASheetsNext: number | undefined;
    let runBSheetsNext: number | undefined;

    const ownAi = runner(async (agent, request): Promise<RunEnd> => {
      const idx = nextRunIdx++;
      const mindId = mindIdOf(request);
      const seenPassages = new Map<string, string>();
      if (idx === 1) await runADrew.promise;
      if (idx >= 2) await bothDrew.promise;
      let cur = (await callWorkbookTool(agent, "check_mind_yourself", { mindId })).given;
      if (idx === 0) {
        runASheetsNext = cur.sheetsNext;
        runADrew.resolve();
        await bothDrew.promise;
      } else if (idx === 1) {
        runBSheetsNext = cur.sheetsNext;
        bothDrew.resolve();
      }
      while ((cur.sentences ?? []).length > 0 && cur.task) {
        let offset = cur.sheetsNext;
        while (offset !== undefined) {
          const part = await callWorkbookTool(agent, "check_mind_yourself", {
            mindId,
            sheetsFrom: offset,
          });
          expect(part.refused).toBe(false);
          offset = part.given.sheetsNext;
        }
        const passages = passagesFor(cur, seenPassages);
        const rep = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: cur.task,
          results: (cur.sentences ?? []).map((s) => judgeCell(s, passages)),
        });
        expect(rep.refused).toBe(false);
        cur = rep.given;
      }
      return { kind: "finished", reply: "" };
    });

    const env = await setUpSharedWorkbook({
      ownAi: ownAi.adapter,
      book,
      docs: [
        {
          name: "AlphaDoc.md",
          body: `# Alpha\n\nAlphaLongMetric is 102. ${"Context padding sentence for alpha. ".repeat(60)}\n`,
        },
        {
          name: "BetaDoc.md",
          body: "# Beta\n\nBetaShort is 103.\n",
        },
      ],
    });
    try {
      await env.core.checkWithOwnAi(env.mindId);
      expect((await env.ended())[0]).toMatchObject({ outcome: "landed", problem: null });
      expect(runASheetsNext).toBeDefined();
      expect(runBSheetsNext).toBeDefined();
      expect(runASheetsNext).not.toBe(runBSheetsNext);
      await env.client.settled();
      const spans = claimSpans(readMind(env.client), null);
      expect(spans.map((s) => s.sentence.text)).toEqual(["102", "103"]);
      expect(spans.every((s) => s.check.state === "supported")).toBe(true);
    } finally {
      await env.core.close();
    }
  });

  // protects=Task 2 in a shared check moving to another sheet whose Class 2 was omitted past Task 1's autoEnd must resend sheets and gate Task 2 until Task 2 reads that sheet's Class 2 (#3974); fails_when=drawShared omits sheets on Task 2 or copies Task 1's covered offsets onto Task 2
  it("resends sheets and gates Task 2 when Task 2 moves to a sheet whose Class 2 was omitted in Task 1 (#3974)", async () => {
    const book = new WorkbookBuilder();
    book
      .sheet("PL")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("A2", "Revenue")
      .number("B2", 100)
      .text("A3", "Costs")
      .number("B3", 40);
    const bs = book
      .sheet("BS")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("A2", "Cash")
      .number("B2", 200);
    for (let r = 3; r <= 202; r++) {
      bs.text(`A${r}`, `BS Note ${r}: ${"b".repeat(600)}`);
    }
    bs.text("A203", "BS figures are stated in £ thousands.");

    let nextRunIdx = 0;
    const task2Checked = Promise.withResolvers<void>();
    let task2HadSheets = false;
    let task2HadSheetsNext = false;
    let task2PrematureMarked = -1;
    let task2PrematureNext: string | null | undefined = null;
    let task2SawBsRow1203 = false;
    let task2Landed = 0;
    let runError: unknown = null;

    const drainAll = async (agent: Agent, mindId: string, start: WorkbookGiven) => {
      let cur = start;
      while ((cur.sentences ?? []).length > 0 && cur.task) {
        let offset = cur.sheetsNext;
        while (offset !== undefined) {
          const p = await callWorkbookTool(agent, "check_mind_yourself", {
            mindId,
            sheetsFrom: offset,
          });
          expect(p.refused).toBe(false);
          offset = p.given.sheetsNext;
        }
        const rep = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: cur.task,
          results: (cur.sentences ?? []).map((s) => ({
            n: s.n,
            verdict: /^\d/.test(s.text) ? "not found" : "nothing to check",
            ...(/^\d/.test(s.text) ? { explanation: "Drained." } : {}),
          })),
        });
        expect(rep.refused).toBe(false);
        cur = rep.given;
      }
    };

    const ownAi = runner(async (agent, request): Promise<RunEnd> => {
      const idx = nextRunIdx++;
      const mindId = mindIdOf(request);
      try {
        if (idx > 0) {
          await task2Checked.promise;
          const first = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
          await drainAll(agent, mindId, first.given);
          return { kind: "finished", reply: "" };
        }

        // Run 0 draws Task 1 (PL heading + PL!B2 + PL!B3 = exact FIRST_DRAW of 3; the row labels are
        // no items, #3506).
        const t1 = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
        expect((t1.given.sentences ?? []).map((s) => s.cell ?? s.text)).toEqual([
          "PL",
          "PL!B2",
          "PL!B3",
        ]);
        // Read ALL of Task 1's in-cap sheetsNext parts (stops at Task 1 autoEnd, omitting BS tail past 96 KB!).
        let t1Cursor = t1.given.sheetsNext;
        while (t1Cursor !== undefined) {
          const p = await callWorkbookTool(agent, "check_mind_yourself", {
            mindId,
            sheetsFrom: t1Cursor,
          });
          expect(p.refused).toBe(false);
          t1Cursor = p.given.sheetsNext;
        }
        // Land Task 1 -> report_check draws Task 2 on BS!
        const r1 = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: t1.given.task,
          results: (t1.given.sentences ?? []).map((s) => ({
            n: s.n,
            verdict: /^\d/.test(s.text) ? "not found" : "nothing to check",
            ...(/^\d/.test(s.text) ? { explanation: "Task 1." } : {}),
          })),
        });
        expect(r1.refused).toBe(false);
        expect(r1.given.task).toBeDefined();
        expect((r1.given.sentences ?? []).some((s) => s.cell?.startsWith("BS!"))).toBe(true);
        task2HadSheets = (r1.given.sheets ?? []).length > 0;
        task2HadSheetsNext = r1.given.sheetsNext !== undefined;

        // Immediately trying report_check on Task 2 MUST BE REFUSED because BS's omitted Class 2 wasn't read yet!
        const prem2 = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: r1.given.task,
          results: (r1.given.sentences ?? []).map((s) => ({
            n: s.n,
            verdict: /^\d/.test(s.text) ? "not found" : "nothing to check",
            ...(/^\d/.test(s.text) ? { explanation: "Premature Task 2." } : {}),
          })),
        });
        task2PrematureMarked = prem2.given.marked ?? -1;
        task2PrematureNext = prem2.given.next;

        // Read all of Task 2's sheetsFrom parts -> delivers BS row 1203!
        const allT2Sheets = [...(r1.given.sheets ?? [])];
        let t2Cursor = r1.given.sheetsNext;
        while (t2Cursor !== undefined) {
          const p = await callWorkbookTool(agent, "check_mind_yourself", {
            mindId,
            sheetsFrom: t2Cursor,
          });
          expect(p.refused).toBe(false);
          allT2Sheets.push(...(p.given.sheets ?? []));
          t2Cursor = p.given.sheetsNext;
        }
        task2SawBsRow1203 = allT2Sheets
          .join("\n")
          .includes("BS figures are stated in £ thousands.");

        // Now Task 2 lands cleanly!
        const r2 = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: r1.given.task,
          results: (r1.given.sentences ?? []).map((s) => ({
            n: s.n,
            verdict: /^\d/.test(s.text) ? "not found" : "nothing to check",
            ...(/^\d/.test(s.text) ? { explanation: "Task 2 landed." } : {}),
          })),
        });
        expect(r2.refused).toBe(false);
        task2Landed = r2.given.marked ?? 0;
        task2Checked.resolve();
        await drainAll(agent, mindId, r2.given);
        return { kind: "finished", reply: "" };
      } catch (err) {
        runError = err;
        task2Checked.resolve();
        throw err;
      }
    });

    const env = await setUpSharedWorkbook({
      ownAi: ownAi.adapter,
      book,
      docs: [{ name: "Ref.md", body: "# Ref\n\nRevenue is 100.\n\nCash is 200.\n" }],
    });
    try {
      await env.core.checkWithOwnAi(env.mindId);
      const end = (await env.ended())[0];
      if (runError) throw runError;
      expect(end).toMatchObject({ outcome: "landed", problem: null });
      expect(task2HadSheets).toBe(true);
      expect(task2HadSheetsNext).toBe(true);
      expect(task2PrematureMarked).toBe(0);
      expect(task2PrematureNext).toContain("sheetsFrom:");
      expect(task2SawBsRow1203).toBe(true);
      expect(task2Landed).toBeGreaterThan(0);
    } finally {
      await env.core.close();
    }
  });
});
