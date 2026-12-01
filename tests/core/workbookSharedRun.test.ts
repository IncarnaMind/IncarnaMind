/**
 * A verified workbook checked on the User's own AI in parallel shared runs (#3920 × #3946):
 * protects the join invariants between per-cell workbook checks and multi-run shared draws.
 */

import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  type Core,
  MIND_SETTINGS_FIELD,
  type OwnAiCheckEnd,
  type OwnAiCheckProgress,
} from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { createJudgedOutside, newCheckShare } from "../../src/core/answers/checks/judgedOutside";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { readMindCheck } from "../../src/shared/mindCheck";
import { parseWorkbookSkipKey } from "../../src/shared/workbookTable";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import {
  checkGenerate,
  checkingModel,
  checkReply,
  listedSentences,
  type Plan,
} from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import {
  type Agent,
  called,
  citeOf,
  mindIdOf,
  type RunEnd,
  type RunRequest,
  runner,
} from "../helpers/ownRunShared";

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
  passages?: { ref: string; passageId: string; text: string }[];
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

/** Replaces the first matching text node inside the workbook's Y.Doc (including table headers and marked cells). */
function replaceCellText(client: MindClient, oldText: string, newText: string): void {
  const blocks = client.doc.getXmlFragment("blocks");
  const plainOf = (text: Y.XmlText): string =>
    (text.toDelta() as { insert?: unknown }[])
      .map((op) => (typeof op.insert === "string" ? op.insert : ""))
      .join("");
  const findText = (node: Y.XmlFragment | Y.XmlElement): Y.XmlText | null => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText && plainOf(child) === oldText) return child;
      if (child instanceof Y.XmlElement) {
        const hit = findText(child);
        if (hit) return hit;
      }
    }
    return null;
  };
  const textNode = findText(blocks);
  if (!textNode) throw new Error(`Cell text not found: ${oldText}`);
  client.doc.transact(() => {
    const delta = textNode.toDelta() as { attributes?: Record<string, unknown> }[];
    const attrs = delta[0]?.attributes;
    textNode.delete(0, textNode.length);
    textNode.insert(0, newText, attrs);
  });
}

async function setUpSharedWorkbook(options: {
  ownAi: OwnAiRunner;
  book: WorkbookBuilder;
  docs: { name: string; body: string }[];
  sheet?: string;
  allSheets?: boolean;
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
  const bookPath = await writeSourceFile(sources, "Model.xlsx", options.book.xlsx());
  const verified = await core.verifyDocument({
    path: bookPath,
    folderId: folder.id,
    ...(options.allSheets ? { allSheets: true } : { sheet: options.sheet }),
  });
  if (!verified.ok) throw new Error(`Workbook not verified: ${verified.reason}`);
  const mindId = verified.mind.id;
  const client = await connectToMind(core, mindId);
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

  // protects=Join #7: Draw 2+ in a shared workbook check resolves reported cells via numbers.indexOf(each.n) so own-sheet framing edits refuse stale Draw-2 reports even when every reported each.n > sentences.length and sentencesOf passes; fails_when=the pre-pass indexes sentences[each.n - 1], silently dropping out-of-range Draw-2 items and letting stale verdicts land
  it("refuses a stale Draw-2 workbook report when framing changes even though Draw-2 numbers exceed Draw-2 length", async () => {
    const book = new WorkbookBuilder();
    const sheet = book.sheet("Plan").text("A1", "Item").text("B1", "Amount");
    const docLines = ["# Report"];
    for (let i = 1; i <= 12; i++) {
      sheet.text(`A${i + 1}`, `Line ${i}`).number(`B${i + 1}`, 100 + i);
      docLines.push(`Line ${i} is ${100 + i}.`);
    }
    // Undrawn own-sheet framing row at Row 14 (item 14, its label no item, #3506): editing it keeps
    // Draw 2's sentences (items 4..13) identical in text & said (so sentencesOf passes) while
    // changing their basisHash!
    sheet.text("A14", "Note").text("B14", "Excludes one-off items");

    let editNote = async () => undefined;
    let draw2Numbers: number[] = [];
    let draw2Refused = false;
    let refreshedSheets: string[] | undefined;
    let runError: unknown = null;

    const run = runner(async (agent, request): Promise<RunEnd> => {
      try {
        const mindId = mindIdOf(request);
        const first = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
        const passages1 = new Map((first.given.passages ?? []).map((p) => [p.ref, p.text]));
        // Draw 1: sheet heading "Plan" (1), Plan!B2 (2), Plan!B3 (3).
        expect(first.given.sentences?.map((s) => s.n)).toEqual([1, 2, 3]);
        expect(first.given.sheets?.join("\n")).toContain("Excludes one-off items");

        // Report Draw 1 -> returns Draw 2 with 10 cells (n = 4..13, leaving Row 14 undrawn).
        const after1 = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: first.given.task,
          results: (first.given.sentences ?? []).map((s) => judgeCell(s, passages1)),
        });
        expect(after1.refused).toBe(false);
        // Unchanged workbook sheets are not resent on follow-up draw.
        expect(after1.given.sheets).toBeUndefined();
        draw2Numbers = (after1.given.sentences ?? []).map((s) => s.n);
        expect(draw2Numbers).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);

        // Edit undrawn own-sheet framing row Plan!B14 before Draw 2 reports ONLY n = 12 & 13
        // (both > sentences.length = 10, so buggy sentences[each.n - 1] would find undefined for both!).
        await editNote();

        const passages2 = new Map((after1.given.passages ?? []).map((p) => [p.ref, p.text]));
        const outOfRange = (after1.given.sentences ?? []).filter((s) => s.n >= 12);
        expect(outOfRange.map((s) => s.n)).toEqual([12, 13]);
        const stale = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: after1.given.task,
          results: outOfRange.map((s) => judgeCell(s, passages2)),
        });
        draw2Refused = stale.refused;

        // Re-draw fresh sentences with updated sheets and finish the check.
        let next = (await callWorkbookTool(agent, "check_mind_yourself", { mindId })).given;
        refreshedSheets = next.sheets;
        while ((next.sentences ?? []).length > 0 && next.task) {
          const map = new Map((next.passages ?? []).map((p) => [p.ref, p.text]));
          const rep = await callWorkbookTool(agent, "report_check", {
            mindId,
            task: next.task,
            results: (next.sentences ?? []).map((s) => judgeCell(s, map)),
          });
          expect(rep.refused).toBe(false);
          next = rep.given;
        }
        return { kind: "finished", reply: "" };
      } catch (err) {
        runError = err;
        throw err;
      }
    });

    const env = await setUpSharedWorkbook({
      ownAi: run.adapter,
      book,
      sheet: "Plan",
      docs: [{ name: "Report.md", body: docLines.join("\n\n") }],
    });
    try {
      editNote = async () => {
        replaceCellText(env.client, "Excludes one-off items", "Includes one-off items");
        await env.client.settled();
      };
      await env.core.checkWithOwnAi(env.mindId);
      const end = (await env.ended())[0];
      if (runError) throw runError;
      expect(end).toMatchObject({ outcome: "landed", problem: null });
      expect(draw2Numbers).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
      expect(draw2Refused).toBe(true);
      expect(refreshedSheets?.join("\n")).toContain("Includes one-off items");
    } finally {
      await env.core.close();
    }
  });

  // protects=Join #7 pre-pass non-held filter: a sentence no longer held by the reporting task is ignored in the workbook basis pre-pass so edits to another task's cell cannot poison this task's report; fails_when=the pre-pass checks basisHash for sentences held by another task and wrongly refuses the report as changed
  it("ignores non-held cells in the workbook pre-pass when another task holds them", async () => {
    const book = new WorkbookBuilder();
    book
      .sheet("Budget")
      .text("A1", "Item")
      .text("B1", "Budget FY26")
      .text("A2", "Costs")
      .number("B2", 102);
    book
      .sheet("Actual")
      .text("A1", "Item")
      .text("B1", "Actual FY26")
      .text("C1", "Year")
      .text("A2", "Revenue")
      .number("B2", 101)
      .number("C2", 2026);

    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(scriptedModel(() => ({ text: "" }))).createChatModel,
    });
    try {
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "Report.md",
          "# Report\n\nCosts is 102.\n\nRevenue is 101.\n",
        ),
      ]);
      if (!doc) throw new Error("Doc missing.");
      const folder = await core.createLibraryGroup({ name: "Finance", description: "Reports." });
      await core.assignDocumentGroup(doc.id, folder.id);
      const bookPath = await writeSourceFile(sources, "TwoSheets.xlsx", book.xlsx());
      const verified = await core.verifyDocument({
        path: bookPath,
        folderId: folder.id,
        allSheets: true,
      });
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      const client = await connectToMind(core, mindId);
      await client.settled();

      // Build a minimal JudgedOutside backed directly by the live Y.Doc to drive share.held precisely.
      const ydoc = client.doc;
      const blocks = ydoc.getXmlFragment("blocks");
      const settings = ydoc.getMap<unknown>(MIND_SETTINGS_FIELD);
      const judgedOutside = createJudgedOutside({
        content: {
          read: (_id, fn) => fn(blocks),
          edit: (_id, fn) => {
            const box: { value: ReturnType<typeof fn> }[] = [];
            ydoc.transact(() => {
              box.push({ value: fn(blocks) });
            });
            const [first] = box;
            if (!first) throw new Error("Transaction did not run.");
            return first.value;
          },
          readSettings: (_id, fn) => fn(settings),
          editSettings: (_id, fn) => {
            const box: { value: ReturnType<typeof fn> }[] = [];
            ydoc.transact(() => {
              box.push({ value: fn(settings) });
            });
            const [first] = box;
            if (!first) throw new Error("Transaction did not run.");
            return first.value;
          },
        },
        scopeOf: () => ({
          searchable: 1,
          reading: 0,
          empty: null,
          folderId: folder.id,
          check: {
            scope: { documentIds: [doc.id], excluded: new Map() },
            wanted: { folderIds: [folder.id], tagIds: [], documentIds: [] },
            marked: { kind: "folder", folderId: folder.id, widened: false },
          },
        }),
        documentVersions: () => new Map([[doc.id, doc.contentHash]]),
        searched: () => [doc.id],
        citedOutside: () => false,
        requireMind: () => undefined,
        withResult: (check, result) => ({
          ...check,
          state: result.verdict === "supported" ? "supported" : "unsupported",
        }),
        retainEvidence: () => undefined,
        now: () => new Date("2026-11-29T00:00:00Z"),
      });

      const reach = new Set([doc.id]);
      const share = newCheckShare();
      // Draws Budget heading + Budget!B2 + Actual heading + Actual!B2, leaving Actual!C2 undrawn (the
      // row labels are no items, #3506).
      const drawn = judgedOutside.task(mindId, reach, false, null, { share, most: 4 });
      expect(drawn.ok).toBe(true);
      if (!drawn.ok) throw new Error(drawn.reason);
      const budgetB2 = drawn.value.sentences.find((s) => s.cell === "Budget!B2");
      const actualB2 = drawn.value.sentences.find((s) => s.cell === "Actual!B2");
      if (!budgetB2 || !actualB2) {
        throw new Error(
          `Expected Budget!B2 and Actual!B2, got: ${JSON.stringify(drawn.value.sentences)}`,
        );
      }

      // Transfer Actual!B2 to another task in share.held, then edit undrawn row-qualifier Actual!C2 (2026 -> 2027):
      // all 4 drawn sentences keep their exact text & said (so sentencesOf passes), Actual!B2's row-level
      // basisHash changes while Budget!B2 (on another figure sheet) stays completely intact.
      for (const [line, holder] of share.held) {
        if (holder === drawn.value.task && line.includes("\u0000101\u0000")) {
          share.held.set(line, "other-task");
        }
      }
      replaceCellText(client, "2026", "2027");

      const cite = {
        passageId: "p1",
        documentId: doc.id,
        documentName: "Report.md",
        contentHash: doc.contentHash,
        pageFrom: null,
        pageTo: null,
        location: null,
        quote: "Costs is 102.",
        check: "found" as const,
        checkReason: null,
      };
      const landed = judgedOutside.land(
        mindId,
        reach,
        "Claude Code",
        drawn.value.task,
        [
          { n: budgetB2.n, verdict: "supported", evidence: [cite], explanation: "Matches." },
          {
            n: actualB2.n,
            verdict: "supported",
            evidence: [cite],
            explanation: "Stale other task.",
          },
        ],
        null,
        share,
      );
      expect(landed).toMatchObject({ ok: true, value: { marked: 1 } });
    } finally {
      await core.close();
    }
  });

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
      let { given } = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
      while ((given.sentences ?? []).length > 0 && given.task) {
        drawnCells.push((given.sentences ?? []).map((s) => s.cell ?? s.text));
        const passages = new Map((given.passages ?? []).map((p) => [p.ref, p.text]));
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
      sheet: "Plan",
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

  // protects=Join #9: toJudge passes resolvedBasis to pending so skipped "cell:" workbook cells are not counted as remaining and do not spawn extra parallel runs; fails_when=toJudge ignores resolvedBasis and spawns 2+ runs for an already-skipped 20-cell workbook
  it("excludes skipped workbook cells in toJudge so re-checking a small delta spawns only one run", async () => {
    const book = new WorkbookBuilder();
    const sheet = book.sheet("Grid").text("A1", "Item").text("B1", "Amount");
    const docLines = ["# Grid"];
    for (let i = 1; i <= 10; i++) {
      sheet.text(`A${i + 1}`, `Metric ${i}`).number(`B${i + 1}`, 100 + i);
      docLines.push(`Metric ${i} is ${100 + i}.`);
    }

    let phase: "first" | "second" = "first";
    const phase1Runs: RunRequest[] = [];
    const phase2Runs: RunRequest[] = [];
    const phase2Drawn: string[] = [];

    const run = runner(async (agent, request): Promise<RunEnd> => {
      if (phase === "first") phase1Runs.push(request);
      else phase2Runs.push(request);
      const mindId = mindIdOf(request);
      let { given } = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
      while ((given.sentences ?? []).length > 0 && given.task) {
        const passages = new Map((given.passages ?? []).map((p) => [p.ref, p.text]));
        if (phase === "second") {
          phase2Drawn.push(...(given.sentences ?? []).map((s) => s.cell ?? s.text));
        }
        const results = (given.sentences ?? []).map((s) => {
          // On phase 1, skip 18 cells (all labels + rows 3..11 values) and mark only B2 & B3 supported.
          if (phase === "first" && s.cell !== "Grid!B2" && s.cell !== "Grid!B3") {
            return { n: s.n, verdict: "nothing to check" };
          }
          return judgeCell(s, passages);
        });
        const rep = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: given.task,
          results,
        });
        expect(rep.refused).toBe(false);
        given = rep.given;
      }
      return { kind: "finished", reply: "" };
    });

    const env = await setUpSharedWorkbook({
      ownAi: run.adapter,
      book,
      sheet: "Grid",
      docs: [{ name: "Grid.md", body: docLines.join("\n\n") }],
    });
    try {
      // Phase 1: 20 unchecked cells -> ceil(20 / 15) = 2 parallel runs.
      await env.core.checkWithOwnAi(env.mindId);
      expect((await env.ended())[0]).toMatchObject({ outcome: "landed", problem: null });
      expect(phase1Runs).toHaveLength(2);

      // Edit ONLY Grid!B2 (101 -> 999): 18 cells are skipped ("cell:" keys), 1 cell is standing (Grid!B3),
      // and ONLY 1 cell (Grid!B2) is pending -> toJudge MUST return 1 and spawn ONLY 1 run!
      replaceCellText(env.client, "101", "999");
      await env.client.settled();
      phase = "second";
      env.ends.length = 0;

      await env.core.checkWithOwnAi(env.mindId);
      expect((await env.ended())[0]).toMatchObject({ outcome: "landed", problem: null });
      expect(phase2Runs).toHaveLength(1);
      // Editing Grid!B2 invalidates Grid!B2 and its row-sibling Grid!A2's skip basis, leaving all 18 other cells untouched.
      expect(phase2Drawn).toEqual(["Grid!A2", "Grid!B2"]);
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
      while ((given.sentences ?? []).length > 0 && given.task) {
        drawnAll.push(...(given.sentences ?? []));
        const passages = new Map((given.passages ?? []).map((p) => [p.ref, p.text]));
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
      allSheets: true,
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

  // protects=report_check follow-up draws resend live sheets when another sheet changed mid-check so a run never judges Draw 2 against stale sheet context; fails_when=report_check strips sheets from its outputSchema or drops updated sheets on follow-up draws
  it("resends updated sheets on report_check when another sheet changes between draws", async () => {
    const book = new WorkbookBuilder();
    book
      .sheet("Budget")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("A2", "Rent")
      .number("B2", 100)
      .text("A3", "Power")
      .number("B3", 200);
    book
      .sheet("Actual")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("A2", "Staff")
      .number("B2", 301);

    let editActual = async () => undefined;
    let draw2Sheets: string[] | undefined;

    const run = runner(async (agent, request): Promise<RunEnd> => {
      const mindId = mindIdOf(request);
      const first = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
      expect(first.given.sheets).toHaveLength(2);
      expect(first.given.sheets?.[1]).toContain("301");

      // Edit Actual!B2 (another figure sheet) while Budget cells are in Draw 1:
      // Budget cells' basisHash stays valid, so report_check lands Draw 1 and sends fresh sheets with Draw 2!
      await editActual();

      const passages1 = new Map((first.given.passages ?? []).map((p) => [p.ref, p.text]));
      const after1 = await callWorkbookTool(agent, "report_check", {
        mindId,
        task: first.given.task,
        results: (first.given.sentences ?? []).map((s) => judgeCell(s, passages1)),
      });
      expect(after1.refused).toBe(false);
      draw2Sheets = after1.given.sheets;

      let given = after1.given;
      while ((given.sentences ?? []).length > 0 && given.task) {
        const map = new Map((given.passages ?? []).map((p) => [p.ref, p.text]));
        const rep = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: given.task,
          results: (given.sentences ?? []).map((s) => judgeCell(s, map)),
        });
        expect(rep.refused).toBe(false);
        given = rep.given;
      }
      return { kind: "finished", reply: "" };
    });

    const env = await setUpSharedWorkbook({
      ownAi: run.adapter,
      book,
      allSheets: true,
      docs: [
        {
          name: "Facts.md",
          body: "# Facts\n\nRent is 100.\n\nPower is 200.\n\nStaff is 399.\n",
        },
      ],
    });
    try {
      editActual = async () => {
        replaceCellText(env.client, "301", "399");
        await env.client.settled();
      };
      await env.core.checkWithOwnAi(env.mindId);
      expect((await env.ended())[0]).toMatchObject({ outcome: "landed", problem: null });
      expect(draw2Sheets).toHaveLength(2);
      expect(draw2Sheets?.[1]).toContain("399");
      expect(draw2Sheets?.[1]).not.toContain("301");
    } finally {
      await env.core.close();
    }
  });

  // protects=verify.ts:569 isVerifiedBlock guard: verifyClaims only writes excluded verified cells into mindCheck.skipped and never skips unverified TipTap-inserted rows; fails_when=unverified TipTap rows are added to effectiveSkipped during in-app workbook checking
  it("never writes unverified TipTap-inserted rows into mindCheck.skipped during in-app verifyClaims", async () => {
    const book = new WorkbookBuilder();
    book
      .sheet("Plan")
      .text("A1", "Item")
      .text("B1", "2026")
      .text("A2", "Rent")
      .number("B2", 14000)
      .text("A3", "Salaries")
      .number("B3", 41500);

    const plans: Record<string, Plan> = {
      "Rent — 2026: 14000": { verdict: "supported" },
    };
    const answer = checkGenerate(plans);
    const model = scriptedModel((call: ModelCall) => checkReply(call, plans), {
      generate: (call) => {
        if (call.question === "find-claims") {
          // Classifier picks ONLY Rent (leaving verified Salaries excluded).
          return {
            text: JSON.stringify(
              Object.fromEntries(
                listedSentences(call.prompt).map(({ number, text }) => [
                  number,
                  text.includes("14000") ? "claim" : "no",
                ]),
              ),
            ),
          };
        }
        return answer(call);
      },
    });
    const core: Core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const sources = await createTempDataFolder();
      await addAndProcess(core, [
        await writeSourceFile(sources, "Costs.md", "# Costs\n\nRent is 14,000 a year.\n"),
      ]);
      const bookPath = await writeSourceFile(sources, "Plan.xlsx", book.xlsx());
      const verified = await core.verifyDocument({ path: bookPath, sheet: "Plan" });
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      const client = await connectToMind(core, mindId);
      await client.settled();

      // Append an unverified TipTap row whose cell paragraphs have fresh blockIds NOT in verification.workbook.
      const unverifiedLabelBlockId = "unverified-tip-tap-label";
      const unverifiedValueBlockId = "unverified-tip-tap-value";
      client.doc.transact(() => {
        const blocks = client.doc.getXmlFragment("blocks");
        const table = blocks
          .toArray()
          .find(
            (node): node is Y.XmlElement =>
              node instanceof Y.XmlElement && node.nodeName === "table",
          );
        if (!table) throw new Error("Workbook table missing.");
        const row = new Y.XmlElement("tableRow");
        const makeCell = (blockId: string, text: string) => {
          const cell = new Y.XmlElement("tableCell");
          const para = new Y.XmlElement("paragraph");
          para.setAttribute(BLOCK_ID_ATTRIBUTE, blockId);
          const yText = new Y.XmlText();
          yText.insert(0, text);
          para.insert(0, [yText]);
          cell.insert(0, [para]);
          return cell;
        };
        row.insert(0, [
          makeCell(unverifiedLabelBlockId, "Extra"),
          makeCell(unverifiedValueBlockId, "999"),
        ]);
        table.insert(table.length, [row]);
      });
      await client.settled();

      await core.verifyClaims({ mindId, requestId: "req-verify-guard" });
      await client.settled();

      const saved = readMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD));
      const skippedBlockIds = (saved?.skipped ?? [])
        .map((key) => parseWorkbookSkipKey(key)?.blockId)
        .filter((id): id is string => id !== undefined);
      expect(skippedBlockIds.length).toBeGreaterThan(0);
      expect(skippedBlockIds).not.toContain(unverifiedLabelBlockId);
      expect(skippedBlockIds).not.toContain(unverifiedValueBlockId);
    } finally {
      await core.close();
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
    for (let r = 2; r <= 1_201; r++) {
      notes.text(`A${r}`, `Note ${r - 1}: Disclosure ${r - 1} ${"n".repeat(80)}`);
    }
    notes.text("A1202", "Units: £ thousands");

    let task2Landed = 0;
    let task2SawOmittedSheets = false;
    const ownAi = runner(async (agent, request): Promise<RunEnd> => {
      const mindId = mindIdOf(request);
      const t1 = await callWorkbookTool(agent, "check_mind_yourself", { mindId });
      const t1Data = t1.given as WorkbookGiven & { sheetsNext?: number };
      let cur = t1Data.sheetsNext;
      while (cur !== undefined) {
        const p = await callWorkbookTool(agent, "check_mind_yourself", { mindId, sheetsFrom: cur });
        cur = (p.given as WorkbookGiven & { sheetsNext?: number }).sheetsNext;
      }
      const r1 = await callWorkbookTool(agent, "report_check", {
        mindId,
        task: t1Data.task,
        results: (t1Data.sentences ?? []).map((s) => ({
          n: s.n,
          verdict: "not found",
          explanation: "Task 1.",
        })),
      });
      const r1Data = r1.given as {
        marked: number;
        task?: string;
        sentences?: { n: number }[];
        sheets?: string[];
      };
      if (r1Data.task && r1Data.sentences && r1Data.sentences.length > 0) {
        if (r1Data.sheets === undefined) task2SawOmittedSheets = true;
        const r2 = await callWorkbookTool(agent, "report_check", {
          mindId,
          task: r1Data.task,
          results: r1Data.sentences.map((s) => ({
            n: s.n,
            verdict: "not found",
            explanation: "Task 2.",
          })),
        });
        task2Landed += (r2.given as { marked: number }).marked;
      }
      return { kind: "finished", reply: "" };
    });
    const env = await setUpSharedWorkbook({
      ownAi: ownAi.adapter,
      book,
      docs: [{ name: "Ref.md", body: "# Ref\n\nRevenue is 45000.\n" }],
      sheet: "PL",
    });
    try {
      await env.core.checkWithOwnAi(env.mindId);
      expect((await env.ended())[0]).toMatchObject({ outcome: "landed", problem: null });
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
      sheet: "PL",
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
        const passages = new Map((cur.passages ?? []).map((p) => [p.ref, p.text]));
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
      sheet: "PL",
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
      allSheets: true,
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
