/**
 * Workbook typed-cell check page sizing and row integrity (#4232):
 * - A page takes cells until the next would exceed the program's result bound or the cap,
 *   whichever comes first.
 * - A page never splits a row's cells across two pages when the row fits in one.
 * - Sheet framing lines are sent once per page at top level, never per cell.
 * - Non-workbook Notes keep FIRST_DRAW = 3 and NEXT_DRAW = 10 unchanged.
 */
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fitWorkbookCheckPassages } from "../../src/core/agents/fitWorkbookPassages";
import * as resultBound from "../../src/core/agents/resultBound";
import { ANTIGRAVITY_RESULT_BYTES, RESULT_BYTES } from "../../src/core/agents/resultBound";
import {
  alignWorkbookRowBoundary,
  MAX_WHOLE_WORKBOOK_ROW_CELLS,
  WORKBOOK_CELL_PAGE_CAP,
  WORKBOOK_EVIDENCE_OMITTED_NOTE,
  workbookRowKeyOf,
} from "../../src/core/agents/workbookPageSize";
import {
  resolveCheckTaskPassages,
  resolveWorkbookRowPassages,
  stripCiteMarkers,
  workbookPassagesCoverCell,
} from "../../src/core/agents/workbookRowPassages";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { columnLetters, WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { called, citeOf, mindIdOf, runner } from "../helpers/ownRunShared";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

interface PageSnapshot {
  bytes: number;
  cells: string[];
  hasSheets: boolean;
  sentenceCount: number;
}

/** Resolves each page Passage ref to the full texts already handed to this session (#4036). */
function resolveHeldPassages(
  passages: readonly { ref: string; passageId?: string; text?: string; held?: true }[] | undefined,
  seen: Map<string, string[]>,
): Map<string, string[]> {
  const byRef = new Map<string, string[]>();
  for (const p of passages ?? []) {
    if (p.text !== undefined) {
      if (p.passageId) {
        const list = seen.get(p.passageId) ?? [];
        list.push(p.text);
        seen.set(p.passageId, list);
      }
      byRef.set(p.ref, [p.text]);
    } else if (p.held && p.passageId) {
      byRef.set(p.ref, [...(seen.get(p.passageId) ?? [])]);
    }
  }
  return byRef;
}

function buildFourColumnWorkbook(rows: number): { xlsx: Uint8Array; ledger: string } {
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

function assertNoSplitRows(pages: readonly PageSnapshot[]): void {
  const seenRows = new Set<string>();
  for (const page of pages) {
    const rowsOnPage = new Set<string>();
    for (const cell of page.cells) {
      const row = workbookRowKeyOf(cell);
      if (row) rowsOnPage.add(row);
    }
    for (const row of rowsOnPage) {
      expect(seenRows.has(row), `Row ${row} was split across two pages`).toBe(false);
      seenRows.add(row);
    }
  }
}

/**
 * Allows a row to span two pages only when that row alone exceeded the result bound (never dropping
 * evidence Passages to squeeze a multi-section row onto one page, and never splitting a second row).
 */
function assertOnlyOversizeSingleRowSplits(pages: readonly PageSnapshot[]): void {
  const rowPages = new Map<string, number[]>();
  for (let i = 0; i < pages.length; i += 1) {
    const rowsOnPage = new Set<string>();
    for (const cell of pages[i]?.cells ?? []) {
      const row = workbookRowKeyOf(cell);
      if (row) rowsOnPage.add(row);
    }
    for (const row of rowsOnPage) {
      const list = rowPages.get(row) ?? [];
      list.push(i);
      rowPages.set(row, list);
    }
  }
  for (const [row, indices] of rowPages) {
    if (indices.length <= 1) continue;
    const firstPage = pages[indices[0] ?? 0];
    const rowsOnFirst = new Set(
      (firstPage?.cells ?? [])
        .map((c) => workbookRowKeyOf(c))
        .filter((r): r is string => r !== null),
    );
    expect(
      rowsOnFirst.size,
      `Row ${row} was split while sharing a page with ${rowsOnFirst.size - 1} other row(s)`,
    ).toBe(1);
  }
}

describe("workbook typed-cell page sizing (#4232)", () => {
  it("default cap stays 10 and row boundary helper never splits rows that fit", () => {
    expect(WORKBOOK_CELL_PAGE_CAP).toBe(10);
    expect(workbookRowKeyOf("Schedule!B3")).toBe("Schedule!3");
    expect(workbookRowKeyOf("'Q3 Sheet'!AA12")).toBe("'Q3 Sheet'!12");
    expect(workbookRowKeyOf(undefined)).toBeNull();

    // 4 columns per row: cap 10 is half-way through row 3 (2 of 4 cells), so draw alignment
    // rounds to the nearest whole row (12 = 3 full rows), while cap 9 trims back to 8 (1 of 4)
    // and byte-bound alignment (allowExtend=false) always trims back to 8.
    const fourCol = Array.from({ length: 20 }, (_, i) => {
      const row = Math.floor(i / 4) + 2;
      const col = ["B", "C", "D", "E"][i % 4];
      return { cell: `Schedule!${col}${row}` };
    });
    expect(alignWorkbookRowBoundary(fourCol, 10, true)).toBe(12);
    expect(alignWorkbookRowBoundary(fourCol, 9, true)).toBe(8);
    expect(alignWorkbookRowBoundary(fourCol, 10, false)).toBe(8);

    // 9 columns per row: cap 10 has only 1 of 9 cells of row 2, so draw alignment trims back to 9.
    const nineCol = Array.from({ length: 18 }, (_, i) => {
      const row = Math.floor(i / 9) + 2;
      const col = ["B", "C", "D", "E", "F", "G", "H", "I", "J"][i % 9];
      return { cell: `Schedule!${col}${row}` };
    });
    expect(alignWorkbookRowBoundary(nineCol, 10, true)).toBe(9);
    expect(alignWorkbookRowBoundary(nineCol, 3, true)).toBe(9);

    // First row wider than cap (5 cols, count 3): extends to 5 when extendFirstRow=true,
    // keeps 3 when extendFirstRow=false (row itself doesn't fit byte bound).
    const fiveCol = Array.from({ length: 10 }, (_, i) => {
      const row = Math.floor(i / 5) + 2;
      const col = ["B", "C", "D", "E", "F"][i % 5];
      return { cell: `Schedule!${col}${row}` };
    });
    expect(alignWorkbookRowBoundary(fiveCol, 3, true)).toBe(5);
    expect(alignWorkbookRowBoundary(fiveCol, 3, false)).toBe(3);

    // Non-cell Note sentences are untouched.
    const plainNote = Array.from({ length: 15 }, () => ({}));
    expect(alignWorkbookRowBoundary(plainNote, 10, true)).toBe(10);
  });

  it("sizes sealed workbook pages by cap and result bound without splitting rows, while Note draws stay 3 then 10", async () => {
    const pages: PageSnapshot[] = [];
    const { adapter: ownAi } = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      let draw = (await called(agent, "check_mind_yourself", { mindId })).given as {
        task?: string;
        sentences?: { n: number; text: string; cell?: string }[];
        passages?: { ref: string; text: string }[];
        sheets?: string[];
      };
      let guard = 0;
      while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 40) {
        guard += 1;
        pages.push({
          bytes: Buffer.byteLength(JSON.stringify(draw), "utf8"),
          cells: draw.sentences.flatMap((s) => (s.cell ? [s.cell] : [])),
          hasSheets: Array.isArray(draw.sheets) && draw.sheets.length > 0,
          sentenceCount: draw.sentences.length,
        });
        const allText = (draw.passages ?? []).map((p) => p.text).join("\n");
        const results = draw.sentences.map((s) => {
          if (!s.cell) return { n: s.n, verdict: "nothing to check" };
          const cite = citeOf(allText, s.text);
          return cite
            ? { n: s.n, verdict: "supported", cites: [cite] }
            : { n: s.n, verdict: "not found", cites: [] };
        });
        draw = (await called(agent, "report_check", { mindId, task: draw.task, results }))
          .given as typeof draw;
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi, workbookCellPageCap: 25 },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const { xlsx, ledger } = buildFourColumnWorkbook(25);
    const [ledgerPath, wbPath] = await Promise.all([
      writeSourceFile(sources, "Ledger.md", ledger),
      writeSourceFile(sources, "Schedule.xlsx", xlsx),
    ]);
    const [ledgerDoc, wbDoc] = await addAndProcess(core, [ledgerPath, wbPath]);
    if (!ledgerDoc || !wbDoc) throw new Error("Documents missing");
    const folder = await core.createLibraryGroup({ name: "Terminals", description: "" });
    await core.assignDocumentGroup(ledgerDoc.id, folder.id);
    await core.assignDocumentGroup(wbDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
    expect(started.kind).toBe("own-ai");
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]?.outcome).toBe("landed");

    // Cap 25 on 4-column rows -> max 25 typed cells per page (1 cover cell + 6 whole rows), <= 32,000 B, zero split rows.
    expect(pages.length).toBeGreaterThan(0);
    expect(Math.max(...pages.map((p) => p.cells.length))).toBeLessThanOrEqual(25);
    expect(Math.max(...pages.map((p) => p.cells.length))).toBeGreaterThan(10);
    expect(Math.max(...pages.map((p) => p.bytes))).toBeLessThanOrEqual(RESULT_BYTES);
    assertNoSplitRows(pages);
    expect(pages.some((p) => p.hasSheets)).toBe(true);

    // Note check still uses FIRST_DRAW = 3 and NEXT_DRAW = 10 even with workbookCellPageCap = 25.
    pages.length = 0;
    const mind = await core.createMind({ title: "Prose note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      Array.from({ length: 18 }, (_, i) => note(`Terminal T001 claim number ${i + 1} was 11.`)),
    );
    await client.settled();
    const noteStarted = await core.checkWithOwnAi(mind.id);
    expect(noteStarted.kind).toBe("started");
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(2);
    client.doc.destroy();
    expect(Math.max(...pages.map((p) => p.sentenceCount))).toBeLessThanOrEqual(10);
  }, 60_000);

  it("leaves direct/Antigravity workbook pages uncapped by workbookCellPageCap under default adapters, bounded by 10,000 B without splitting rows", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []), undefined, {
      modelSetUp: false,
    });
    const sources = await createSourceFolder();
    const { xlsx, ledger } = buildFourColumnWorkbook(25);
    const [ledgerPath, wbPath] = await Promise.all([
      writeSourceFile(sources, "Ledger.md", ledger),
      writeSourceFile(sources, "Schedule.xlsx", xlsx),
    ]);
    const [ledgerDoc, wbDoc] = await addAndProcess(core, [ledgerPath, wbPath]);
    if (!ledgerDoc || !wbDoc) throw new Error("Documents missing");
    const folder = await core.createLibraryGroup({ name: "Terminals", description: "" });
    await core.assignDocumentGroup(ledgerDoc.id, folder.id);
    await core.assignDocumentGroup(wbDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    const connected = await core.connectAgent({
      name: "Antigravity",
      client: "antigravity",
      folderIds: [folder.id],
      propose: true,
    });
    const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
    expect(started.kind).toBe("ask");
    if (started.kind !== "ask") throw new Error("Expected ask start for antigravity");
    await core.askAgent({
      pairingId: connected.pairing.id,
      mindId: started.targetId,
      ask: { kind: "check" },
    });

    const agent = await connectLegacyAgent(connected.launch);
    const pages: PageSnapshot[] = [];
    try {
      let draw = (await called(agent, "check_mind_yourself", { mindId: started.targetId }))
        .given as {
        task?: string;
        sentences?: { n: number; text: string; cell?: string }[];
        sheets?: string[];
        more?: string;
      };
      // Under Antigravity's 10,000 B bound, call 1+ may deliver the judging rules in parts first.
      for (let hops = 0; hops < 6; hops += 1) {
        if ((draw.sentences?.length ?? 0) > 0 || !draw.task || !draw.more) break;
        draw = (
          await called(agent, "check_mind_yourself", {
            mindId: started.targetId,
            task: draw.task,
          })
        ).given as typeof draw;
      }
      let guard = 0;
      while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 20) {
        guard += 1;
        pages.push({
          bytes: Buffer.byteLength(JSON.stringify(draw), "utf8"),
          cells: draw.sentences.flatMap((s) => (s.cell ? [s.cell] : [])),
          hasSheets: Array.isArray(draw.sheets) && draw.sheets.length > 0,
          sentenceCount: draw.sentences.length,
        });
        const results = draw.sentences.map((s) =>
          s.cell
            ? { n: s.n, verdict: "not found", cites: [] }
            : { n: s.n, verdict: "nothing to check" },
        );
        draw = (
          await called(agent, "report_check", {
            mindId: started.targetId,
            task: draw.task,
            results,
          })
        ).given as typeof draw;
        if (
          (!draw.sentences || draw.sentences.length === 0) &&
          typeof (draw as { next?: unknown }).next === "string" &&
          String((draw as { next?: unknown }).next).includes("check_mind_yourself")
        ) {
          draw = (await called(agent, "check_mind_yourself", { mindId: started.targetId }))
            .given as typeof draw;
        }
      }
    } finally {
      await agent.close();
    }

    expect(pages.length).toBe(2);
    expect(Math.max(...pages.map((p) => p.bytes))).toBeLessThanOrEqual(ANTIGRAVITY_RESULT_BYTES);
    expect(Math.max(...pages.map((p) => p.cells.length))).toBeGreaterThan(40);
    expect(Math.max(...pages.map((p) => p.cells.length))).toBeLessThan(100);
    assertNoSplitRows(pages);
  }, 60_000);

  it("runs per-cell searches, drops non-row noise, and deduplicates Passages once per page with window widening", async () => {
    const longText = `${"Terminal T001 revenue was 14.4 million, cargo 197. ".padEnd(1300, "x")}\nTerminal T002 revenue was 18.2 million, cargo 240.`;
    const crewText = "Terminal T001 headcount report: assigned crew totaled 72.";
    const noiseText = "Terminal T099 unrelated harbour maintenance memo.";
    const queries: string[] = [];
    const sentences = [
      { n: 1, text: "14.4", cell: "Schedule!B2", row: "Terminal T001", column: "Revenue" },
      { n: 2, text: "197", cell: "Schedule!C2", row: "Terminal T001", column: "Cargo" },
      { n: 3, text: "72", cell: "Schedule!D2", row: "Terminal T001", column: "Crew" },
      { n: 4, text: "18.2", cell: "Schedule!B3", row: "Terminal T002", column: "Revenue" },
      { n: 5, text: "240", cell: "Schedule!C3", row: "Terminal T002", column: "Cargo" },
    ];
    const resolved = await resolveWorkbookRowPassages(sentences, {
      scope: ["doc-ledger", "doc-crew"],
      frameById: new Map(),
      async search(query) {
        queries.push(query);
        if (query.includes("Crew")) {
          return [
            { passageId: "p-crew", documentId: "doc-crew", rank: 1, text: crewText },
            { passageId: "p-noise", documentId: "doc-ledger", rank: 2, text: noiseText },
          ];
        }
        return [
          { passageId: "p-ledger", documentId: "doc-ledger", rank: 1, text: longText },
          { passageId: "p-noise", documentId: "doc-ledger", rank: 2, text: noiseText },
        ];
      },
      windowFor(passage, terms) {
        if (passage.passageId === "p-crew") {
          return { start: 0, end: crewText.length };
        }
        if (passage.passageId === "p-noise") {
          return { start: 0, end: noiseText.length };
        }
        if (terms.includes("t002")) {
          return { start: longText.length - 1200, end: longText.length };
        }
        return { start: 0, end: 1200 };
      },
      refreshScope() {
        return {
          inScope: new Set(["doc-ledger", "doc-crew"]),
          formatWindow(passage, win) {
            const full =
              passage.passageId === "p-crew"
                ? crewText
                : passage.passageId === "p-noise"
                  ? noiseText
                  : longText;
            return {
              passageId: passage.passageId,
              documentId: passage.documentId,
              document: passage.documentId,
              location: null,
              text: full.slice(win.start, win.end),
            };
          },
          resolveCited: (items) => items.map((sentence) => ({ sentence, cited: [], cites: [] })),
        };
      },
    });

    expect(queries).toHaveLength(5);
    expect(queries[2]).toContain("Crew");

    const packed = fitWorkbookCheckPassages(
      resolved,
      (s, p) => ({ sentences: s, passages: p }),
      new Map(),
      () => true,
      () => true,
    );
    // p-noise (wrong row) is dropped; p-ledger appears ONCE, widened to include BOTH T001 and T002; p-crew appears ONCE for D2.
    expect(packed.passages.map((p) => p.passageId)).toEqual(["p-ledger", "p-crew"]);
    expect(packed.passages[0]?.text).toContain("Terminal T001");
    expect(packed.passages[0]?.text).toContain("Terminal T002");
    expect(packed.sentences[0]?.passages).toEqual(["P1"]);
    expect(packed.sentences[1]?.passages).toEqual(["P1"]);
    expect(packed.sentences[2]?.passages).toEqual(["P2"]);
    expect(packed.sentences[3]?.passages).toEqual(["P1"]);
    expect(packed.sentences[4]?.passages).toEqual(["P1"]);
  });

  it("strips cite markers and requires row label and figure in the same Passage window before skipping per-cell fallback", () => {
    const makePassage = (passageId: string, text: string) => ({
      passageId,
      documentId: "doc-ledger",
      document: "Ledger.md",
      location: null,
      text,
    });
    const crewCell = {
      n: 1,
      text: "5",
      cell: "Schedule!E2",
      row: "Terminal T001",
      column: "Crew",
    };

    // Figure "5" only appears inside a sentence cite marker [:1.5ab] or [cite:tok5].
    expect(stripCiteMarkers("[:1.5ab] Terminal T001: revenue was 29 [cite:tok5].")).toBe(
      " Terminal T001: revenue was 29 .",
    );
    expect(
      workbookPassagesCoverCell(crewCell, [
        makePassage("p1", "[:1.5ab] Terminal T001: berths in service numbered 4 at year end."),
      ]),
    ).toBe(false);
    expect(
      workbookPassagesCoverCell(crewCell, [
        makePassage("p1", "[cite:ref5] Terminal T001: berths in service numbered 4 at year end."),
      ]),
    ).toBe(false);

    // Row label and figure on different rows in the same Passage, or across different Passages, or column header alone.
    expect(
      workbookPassagesCoverCell(crewCell, [
        makePassage(
          "p1",
          "## Crew\nTerminal T001: berths in service numbered 4.\nTerminal T002: crew on payroll numbered 5.",
        ),
      ]),
    ).toBe(false);
    expect(
      workbookPassagesCoverCell(crewCell, [
        makePassage("p1", "Terminal T001: berths in service numbered 4."),
        makePassage("p2", "Terminal T009: crew on payroll numbered 5."),
      ]),
    ).toBe(false);

    // Covered only when the same Passage line holds both the row label and the standalone figure.
    expect(
      workbookPassagesCoverCell(crewCell, [
        makePassage("p1", "[:8.1lo] Terminal T001: crew on payroll numbered 5 people on average."),
      ]),
    ).toBe(true);
  });

  it("keeps every figure's truth Passage when metrics are split across four Ledger sections (40x4 colsections)", async () => {
    const rows = 40;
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
    const sections: string[][] = [[], [], [], []];
    for (let i = 1; i <= rows; i += 1) {
      const code = `T${String(i).padStart(3, "0")}`;
      const r = i + 1;
      const rev = 10 + i;
      const cargo = 200 + i * 5;
      const berths = 3 + (i % 6);
      const crew = 5 + ((i * 3) % 9);
      sheet
        .text(`A${r}`, `Terminal ${code}`)
        .number(`B${r}`, rev)
        .number(`C${r}`, cargo)
        .number(`D${r}`, berths)
        .number(`E${r}`, crew);
      sections[0]?.push(
        `Terminal ${code}: revenue was ${rev} USD million for the year under review.`,
      );
      sections[1]?.push(
        `Terminal ${code}: cargo handled was ${cargo} thousand metric tons in total.`,
      );
      sections[2]?.push(`Terminal ${code}: berths in service numbered ${berths} at year end.`);
      sections[3]?.push(`Terminal ${code}: crew on payroll numbered ${crew} people on average.`);
    }
    const ledgerLines = ["# Regional Terminal Ledger 2026", ""];
    ["Revenue", "Cargo", "Berths", "Crew"].forEach((heading, idx) => {
      ledgerLines.push(`## ${heading}`, "", ...(sections[idx] ?? []), "");
    });

    interface ColDraw {
      task?: string;
      sentences?: {
        n: number;
        text: string;
        cell?: string;
        row?: string;
        column?: string;
        passages?: string[];
      }[];
      passages?: { ref: string; passageId?: string; text?: string; held?: true }[];
    }
    const draws: { draw: ColDraw; byRef: Map<string, string[]> }[] = [];
    const { adapter: ownAi } = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const seen = new Map<string, string[]>();
      let draw = (await called(agent, "check_mind_yourself", { mindId })).given as ColDraw;
      let guard = 0;
      while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 120) {
        guard += 1;
        const snapshot = JSON.parse(JSON.stringify(draw)) as ColDraw;
        draws.push({ draw: snapshot, byRef: resolveHeldPassages(snapshot.passages, seen) });
        const results = draw.sentences.map((s) =>
          s.cell
            ? { n: s.n, verdict: "not found", cites: [] }
            : { n: s.n, verdict: "nothing to check" },
        );
        draw = (await called(agent, "report_check", { mindId, task: draw.task, results }))
          .given as ColDraw;
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const sources = await createSourceFolder();
    const [ledgerPath, wbPath] = await Promise.all([
      writeSourceFile(sources, "Ledger.md", `${ledgerLines.join("\n")}\n`),
      writeSourceFile(sources, "Schedule.xlsx", wb.xlsx()),
    ]);
    const [ledgerDoc, wbDoc] = await addAndProcess(core, [ledgerPath, wbPath]);
    if (!ledgerDoc || !wbDoc) throw new Error("Documents missing");
    const folder = await core.createLibraryGroup({ name: "Terminals", description: "" });
    await core.assignDocumentGroup(ledgerDoc.id, folder.id);
    await core.assignDocumentGroup(wbDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
    expect(started.kind).toBe("own-ai");
    await expect.poll(() => ends.length, { timeout: 60_000 }).toBe(1);
    expect(ends[0]?.outcome).toBe("landed");

    const cellHeld = new Map<string, boolean>();
    const pages: PageSnapshot[] = [];
    for (const { draw, byRef } of draws) {
      const bytes = Buffer.byteLength(JSON.stringify(draw), "utf8");
      expect(bytes).toBeLessThanOrEqual(RESULT_BYTES);
      const pids = (draw.passages ?? []).map((p) => p.passageId).filter(Boolean);
      expect(new Set(pids).size).toBe(pids.length);
      pages.push({
        bytes,
        cells: (draw.sentences ?? []).flatMap((s) => (s.cell ? [s.cell] : [])),
        hasSheets: false,
        sentenceCount: (draw.sentences ?? []).length,
      });
      for (const s of draw.sentences ?? []) {
        if (!s.cell) continue;
        const row = s.row ?? "";
        const fig = s.text;
        const escapedFig = fig.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const figRe = new RegExp(`(?<![\\d.,])${escapedFig}(?!\\d)`);
        const held = (s.passages ?? []).some((ref) =>
          (byRef.get(ref) ?? []).some((raw) => {
            const text = stripCiteMarkers(raw);
            if (!row) return false;
            return text
              .split(/\r?\n/)
              .some((line) => line.includes(row) && figRe.test(line.slice(line.indexOf(row))));
          }),
        );
        cellHeld.set(s.cell, Boolean(cellHeld.get(s.cell)) || held);
      }
    }
    assertOnlyOversizeSingleRowSplits(pages);
    const heldCount = [...cellHeld.values()].filter(Boolean).length;
    expect(cellHeld.size).toBe(161);
    expect(heldCount).toBeGreaterThanOrEqual(160);
  }, 90_000);

  it("keeps FIRST_DRAW = 3 on worker 1 only while workers 2-4 draw at the cap once cap > 10, and keeps default cap 10 unchanged", async () => {
    const runFirstDraws = async (cap: number): Promise<number[]> => {
      const firstDrawCellCounts: number[] = [];
      let releaseWorkers: (() => void) | null = null;
      const barrier = new Promise<void>((resolve) => {
        releaseWorkers = resolve;
      });
      let startedWorkers = 0;

      const { adapter: ownAi } = runner(async (agent, request) => {
        const mindId = mindIdOf(request);
        const firstDraw = (await called(agent, "check_mind_yourself", { mindId })).given as {
          task?: string;
          sentences?: { n: number; text: string; cell?: string }[];
          passages?: { ref: string; passageId?: string; text: string }[];
        };
        const cellCount = (firstDraw.sentences ?? []).filter((s) => s.cell).length;
        firstDrawCellCounts.push(cellCount);
        startedWorkers += 1;
        if (startedWorkers >= 2) releaseWorkers?.();
        await Promise.race([barrier, new Promise((r) => setTimeout(r, 1500))]);

        let draw = firstDraw;
        let guard = 0;
        while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 30) {
          guard += 1;
          const pids = (draw.passages ?? []).map((p) => p.passageId).filter(Boolean);
          expect(new Set(pids).size).toBe(pids.length);
          const results = draw.sentences.map((s) =>
            s.cell
              ? { n: s.n, verdict: "not found", cites: [] }
              : { n: s.n, verdict: "nothing to check" },
          );
          draw = (await called(agent, "report_check", { mindId, task: draw.task, results }))
            .given as typeof draw;
        }
        return { kind: "finished", reply: "" };
      });

      const { core } = await startAgentsCore(
        checkingModel({}, []),
        { ownAi, workbookCellPageCap: cap },
        { modelSetUp: false },
      );
      const sources = await createSourceFolder();
      // Keep workbook concise so sheet framing fits beside sentences (`beside.whole === true`) and
      // worker 2's draw-0 size reflects the cap directly.
      const wb = new WorkbookBuilder();
      const sheet = wb
        .sheet("Schedule")
        .text("A1", "Terminal")
        .text("B1", "Rev")
        .text("C1", "Vol")
        .text("D1", "Crew");
      const lines = ["# Ledger", ""];
      for (let i = 1; i <= 12; i += 1) {
        const r = i + 1;
        sheet
          .text(`A${r}`, `T${i}`)
          .number(`B${r}`, 10 + i)
          .number(`C${r}`, 100 + i)
          .number(`D${r}`, 50 + i);
        lines.push(`T${i}: Rev ${10 + i}, Vol ${100 + i}, Crew ${50 + i}.`);
      }
      const [ledgerPath, wbPath] = await Promise.all([
        writeSourceFile(sources, "Ledger.md", `${lines.join("\n")}\n`),
        writeSourceFile(sources, "Schedule.xlsx", wb.xlsx()),
      ]);
      const [ledgerDoc, wbDoc] = await addAndProcess(core, [ledgerPath, wbPath]);
      if (!ledgerDoc || !wbDoc) throw new Error("Documents missing");
      const folder = await core.createLibraryGroup({ name: "Terminals", description: "" });
      await core.assignDocumentGroup(ledgerDoc.id, folder.id);
      await core.assignDocumentGroup(wbDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });

      const ends: OwnAiCheckEnd[] = [];
      core.on("agents.ownCheck", (end) => ends.push(end));
      const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
      expect(started.kind).toBe("own-ai");
      await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
      expect(ends[0]?.outcome).toBe("landed");
      return firstDrawCellCounts;
    };

    const atDefault = await runFirstDraws(WORKBOOK_CELL_PAGE_CAP);
    expect(atDefault.length).toBeGreaterThanOrEqual(2);
    // At default cap 10, every worker keeps FIRST_DRAW = 3 (row-aligned to 3 cells = 1 row).
    expect(Math.max(...atDefault)).toBeLessThanOrEqual(3);

    const atRaised = await runFirstDraws(25);
    expect(atRaised.length).toBeGreaterThanOrEqual(2);
    // At cap 25 (> 10), worker 1 keeps FIRST_DRAW = 3 (1 row = 3 cells) while a parallel worker draws > 1 row.
    expect(Math.min(...atRaised)).toBeLessThanOrEqual(3);
    expect(Math.max(...atRaised)).toBeGreaterThan(10);
  }, 90_000);

  it("keeps both Documents' Passages when two Documents disagree on a workbook row", async () => {
    const rows = 10;
    const { xlsx, ledger } = buildFourColumnWorkbook(rows);
    const restatedLines = ["# Restated Terminal Figures 2026", ""];
    for (let i = 1; i <= rows; i += 1) {
      const code = `T${String(i).padStart(3, "0")}`;
      restatedLines.push(
        `Terminal ${code}: revenue was restated to ${1010 + i} USD million in the audited accounts.`,
      );
    }

    interface DisagreeDraw {
      task?: string;
      sentences?: { n: number; text: string; cell?: string; row?: string; passages?: string[] }[];
      passages?: {
        ref: string;
        passageId?: string;
        document?: string;
        text?: string;
        held?: true;
      }[];
    }
    const draws: { draw: DisagreeDraw; byRef: Map<string, string[]> }[] = [];
    const { adapter: ownAi } = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const seen = new Map<string, string[]>();
      let draw = (await called(agent, "check_mind_yourself", { mindId })).given as DisagreeDraw;
      let guard = 0;
      while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 40) {
        guard += 1;
        const snapshot = JSON.parse(JSON.stringify(draw)) as DisagreeDraw;
        draws.push({ draw: snapshot, byRef: resolveHeldPassages(snapshot.passages, seen) });
        const results = draw.sentences.map((s) =>
          s.cell
            ? { n: s.n, verdict: "not found", cites: [] }
            : { n: s.n, verdict: "nothing to check" },
        );
        draw = (await called(agent, "report_check", { mindId, task: draw.task, results }))
          .given as DisagreeDraw;
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const sources = await createSourceFolder();
    const [ledgerPath, restatedPath, wbPath] = await Promise.all([
      writeSourceFile(sources, "Ledger.md", ledger),
      writeSourceFile(sources, "Restated.md", `${restatedLines.join("\n")}\n`),
      writeSourceFile(sources, "Schedule.xlsx", xlsx),
    ]);
    const added = await addAndProcess(core, [ledgerPath, restatedPath, wbPath]);
    const wbDoc = added[2];
    if (!wbDoc) throw new Error("Documents missing");
    const folder = await core.createLibraryGroup({ name: "Terminals", description: "" });
    for (const doc of added) await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
    expect(started.kind).toBe("own-ai");
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]?.outcome).toBe("landed");

    let truthShown = 0;
    let restatedShown = 0;
    for (const { draw, byRef } of draws) {
      for (const s of draw.sentences ?? []) {
        if (!s.cell?.startsWith("Schedule!B")) continue;
        const row = s.row ?? "";
        const fig = s.text;
        const alt = String(1000 + Number(fig));
        const texts = (s.passages ?? []).flatMap((ref) =>
          (byRef.get(ref) ?? []).map((raw) => stripCiteMarkers(raw)),
        );
        const hasLine = (target: string) =>
          texts.some((t) =>
            t
              .split(/\r?\n/)
              .some(
                (ln) =>
                  ln.includes(row) &&
                  new RegExp(`(?<![\\d.,])${target}(?!\\d)`).test(ln.slice(ln.indexOf(row))),
              ),
          );
        if (hasLine(fig)) truthShown += 1;
        if (hasLine(alt)) restatedShown += 1;
      }
    }
    expect(truthShown).toBe(rows);
    expect(restatedShown).toBe(rows);
  }, 60_000);

  it("keeps same-Document Corrections Passages for every row in both per-metric and plain layouts", async () => {
    const runCorrectionLayout = async (layout: "per-metric" | "plain") => {
      const rows = 25;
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
      const sections: string[][] = [[], [], [], []];
      for (let i = 1; i <= rows; i += 1) {
        const code = `T${String(i).padStart(3, "0")}`;
        const r = i + 1;
        const rev = 10 + i;
        const cargo = 200 + i * 5;
        const berths = 3 + (i % 6);
        const crew = layout === "per-metric" ? 5 + ((i * 3) % 9) : 80 + i * 2;
        sheet
          .text(`A${r}`, `Terminal ${code}`)
          .number(`B${r}`, rev)
          .number(`C${r}`, cargo)
          .number(`D${r}`, berths)
          .number(`E${r}`, crew);
        if (layout === "per-metric") {
          sections[0]?.push(
            `Terminal ${code}: revenue was ${rev} USD million for the year under review.`,
          );
          sections[1]?.push(
            `Terminal ${code}: cargo handled was ${cargo} thousand metric tons in total.`,
          );
          sections[2]?.push(`Terminal ${code}: berths in service numbered ${berths} at year end.`);
          sections[3]?.push(
            `Terminal ${code}: crew on payroll numbered ${crew} people on average.`,
          );
        } else {
          lines.push(
            `Terminal ${code}: revenue was ${rev} USD million, cargo was ${cargo} thousand metric tons, berths ${berths}, crew ${crew}.`,
          );
        }
      }
      if (layout === "per-metric") {
        ["Revenue", "Cargo", "Berths", "Crew"].forEach((heading, idx) => {
          lines.push(`## ${heading}`, "", ...(sections[idx] ?? []), "");
        });
      }
      lines.push("## Corrections", "");
      for (let i = 1; i <= rows; i += 1) {
        const code = `T${String(i).padStart(3, "0")}`;
        const rev = 10 + i;
        lines.push(
          layout === "per-metric"
            ? `Terminal ${code}: revenue was ${rev} USD million as first reported, corrected to ${1000 + rev} USD million after audit.`
            : `Terminal ${code}: revenue was corrected to ${1000 + rev} USD million after audit.`,
        );
      }

      interface CorrDraw {
        task?: string;
        sentences?: { n: number; text: string; cell?: string; row?: string; passages?: string[] }[];
        passages?: { ref: string; passageId?: string; text?: string; held?: true }[];
      }
      const draws: { draw: CorrDraw; byRef: Map<string, string[]> }[] = [];
      const { adapter: ownAi } = runner(async (agent, request) => {
        const mindId = mindIdOf(request);
        const seen = new Map<string, string[]>();
        let draw = (await called(agent, "check_mind_yourself", { mindId })).given as CorrDraw;
        let guard = 0;
        while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 80) {
          guard += 1;
          const snapshot = JSON.parse(JSON.stringify(draw)) as CorrDraw;
          draws.push({ draw: snapshot, byRef: resolveHeldPassages(snapshot.passages, seen) });
          const results = draw.sentences.map((s) =>
            s.cell
              ? { n: s.n, verdict: "not found", cites: [] }
              : { n: s.n, verdict: "nothing to check" },
          );
          draw = (await called(agent, "report_check", { mindId, task: draw.task, results }))
            .given as CorrDraw;
        }
        return { kind: "finished", reply: "" };
      });

      const { core } = await startAgentsCore(
        checkingModel({}, []),
        { ownAi },
        { modelSetUp: false },
      );
      const sources = await createSourceFolder();
      const [ledgerPath, wbPath] = await Promise.all([
        writeSourceFile(sources, "Ledger.md", `${lines.join("\n")}\n`),
        writeSourceFile(sources, "Schedule.xlsx", wb.xlsx()),
      ]);
      const [ledgerDoc, wbDoc] = await addAndProcess(core, [ledgerPath, wbPath]);
      if (!ledgerDoc || !wbDoc) throw new Error("Documents missing");
      const folder = await core.createLibraryGroup({ name: "Terminals", description: "" });
      await core.assignDocumentGroup(ledgerDoc.id, folder.id);
      await core.assignDocumentGroup(wbDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });

      const ends: OwnAiCheckEnd[] = [];
      core.on("agents.ownCheck", (end) => ends.push(end));
      const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
      expect(started.kind).toBe("own-ai");
      await expect.poll(() => ends.length, { timeout: 60_000 }).toBe(1);
      expect(ends[0]?.outcome).toBe("landed");

      let truthShown = 0;
      let correctionShown = 0;
      for (const { draw, byRef } of draws) {
        expect(Buffer.byteLength(JSON.stringify(draw), "utf8")).toBeLessThanOrEqual(RESULT_BYTES);
        const pids = (draw.passages ?? []).map((p) => p.passageId).filter(Boolean);
        expect(new Set(pids).size).toBe(pids.length);
        for (const s of draw.sentences ?? []) {
          if (!s.cell?.startsWith("Schedule!B")) continue;
          const row = s.row ?? "";
          const fig = s.text;
          const corr = String(1000 + Number(fig));
          const texts = (s.passages ?? []).flatMap((ref) =>
            (byRef.get(ref) ?? []).map((raw) => stripCiteMarkers(raw)),
          );
          const hasLine = (target: string) =>
            texts.some((t) =>
              t
                .split(/\r?\n/)
                .some(
                  (ln) =>
                    ln.includes(row) &&
                    new RegExp(`(?<![\\d.,])${target}(?!\\d)`).test(ln.slice(ln.indexOf(row))),
                ),
            );
          if (hasLine(fig)) truthShown += 1;
          if (hasLine(corr)) correctionShown += 1;
        }
      }
      expect(truthShown, layout).toBe(rows);
      expect(correctionShown, layout).toBe(rows);
    };

    await runCorrectionLayout("per-metric");
    await runCorrectionLayout("plain");
  }, 90_000);

  it("leaves a Note-conversation Check of a workbook uncapped by workbookCellPageCap under default adapters", async () => {
    const sources = await createSourceFolder();
    const { xlsx, ledger } = buildFourColumnWorkbook(25);
    const [ledgerPath, wbPath] = await Promise.all([
      writeSourceFile(sources, "Ledger.md", ledger),
      writeSourceFile(sources, "Schedule.xlsx", xlsx),
    ]);

    const pages: PageSnapshot[] = [];
    let runnerFailure: string | null = null;
    const { adapter: baseOwnAi } = runner(async (agent) => {
      const handedRes = await called(agent, "hand_over_file", { path: wbPath });
      if (handedRes.refused) {
        runnerFailure = `hand_over_file refused: ${handedRes.text}`;
        return { kind: "finished", reply: runnerFailure };
      }
      const handed = handedRes.given as { mindId: string };
      const targetId = handed.mindId;
      let drawRes = await called(agent, "check_mind_yourself", { mindId: targetId });
      if (drawRes.refused) {
        runnerFailure = `check_mind_yourself refused: ${drawRes.text}`;
        return { kind: "finished", reply: runnerFailure };
      }
      let draw = drawRes.given as {
        task?: string;
        sentences?: { n: number; text: string; cell?: string }[];
        sheets?: string[];
        more?: string;
      };
      for (let hops = 0; hops < 6; hops += 1) {
        if ((draw.sentences?.length ?? 0) > 0 || !draw.task || !draw.more) break;
        drawRes = await called(agent, "check_mind_yourself", { mindId: targetId, task: draw.task });
        if (drawRes.refused) {
          runnerFailure = `check_mind_yourself(hop) refused: ${drawRes.text}`;
          return { kind: "finished", reply: runnerFailure };
        }
        draw = drawRes.given as typeof draw;
      }
      let guard = 0;
      while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 20) {
        guard += 1;
        pages.push({
          bytes: Buffer.byteLength(JSON.stringify(draw), "utf8"),
          cells: draw.sentences.flatMap((s) => (s.cell ? [s.cell] : [])),
          hasSheets: Array.isArray(draw.sheets) && draw.sheets.length > 0,
          sentenceCount: draw.sentences.length,
        });
        const results = draw.sentences.map((s) =>
          s.cell
            ? { n: s.n, verdict: "not found", cites: [] }
            : { n: s.n, verdict: "nothing to check" },
        );
        drawRes = await called(agent, "report_check", {
          mindId: targetId,
          task: draw.task,
          results,
        });
        if (drawRes.refused) {
          runnerFailure = `report_check refused: ${drawRes.text}`;
          return { kind: "finished", reply: runnerFailure };
        }
        draw = drawRes.given as typeof draw;
      }
      return { kind: "finished", reply: "Checked the workbook." };
    });

    const ownAi = { ...baseOwnAi, folder: async () => sources };
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi, canvasFiles: createCanvasFiles(join(sources, "canvases")) },
      { modelSetUp: false },
    );
    const [ledgerDoc] = await addAndProcess(core, [ledgerPath]);
    if (!ledgerDoc) throw new Error("Document missing");
    const folder = await core.createLibraryGroup({ name: "Terminals", description: "" });
    await core.assignDocumentGroup(ledgerDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    const connected = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const noteMind = await core.createMind({ title: "Workbook conversation", folderId: folder.id });

    const done: string[] = [];
    core.on("agents.noteTurn", (ev) => {
      if (ev.state !== "working") done.push(ev.state);
    });
    const asked = await core.askInNote({
      mindId: noteMind.id,
      words: "Check the workbook",
      pairingId: connected.pairing.id,
      conversationId: null,
    });
    expect(asked.kind).toBe("started");
    await expect.poll(() => done.length, { timeout: 30_000 }).toBe(1);
    expect(runnerFailure).toBeNull();
    expect(done[0]).toBe("landed");

    // Conversation path uses CONVERSATION_CHECK_PAGE_SENTENCES (90), NOT workbookCellPageCap (10):
    // fails immediately if access.ts's conversation branch caps workbook pages at 10.
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...pages.map((p) => p.cells.length))).toBeGreaterThan(40);
    expect(Math.max(...pages.map((p) => p.bytes))).toBeLessThanOrEqual(RESULT_BYTES);
    assertNoSplitRows(pages);
  }, 60_000);

  it("retries with sheets in parts instead of dropping a single cell's required Passage, and flags explicit omission if even the full bound cannot fit", async () => {
    const reqPassage = {
      passageId: "p-req",
      documentId: "d-req",
      document: "Ledger",
      location: "§ 1",
      text: `Terminal T001 revenue was 42 USD million. ${"x".repeat(400)}`,
    };
    const optPassage = {
      passageId: "p-opt",
      documentId: "d-opt",
      document: "Noise",
      location: "§ 2",
      text: `Unrelated filler ${"y".repeat(400)}`,
    };
    const cellSentence = { n: 1, text: "42", cell: "Schedule!B2", row: "Terminal T001" };

    // 1. Tight beside-sheets bound (allowDropRequired=false): trims optional Passage and fits.
    const trimmedOpt = fitWorkbookCheckPassages(
      [
        {
          sentence: cellSentence,
          passages: [reqPassage, optPassage],
          cites: [],
          required: new Set([reqPassage]),
        },
      ],
      (sentences, passages, _frames, omitted) => ({ sentences, passages, omitted }),
      new Map(),
      () => true,
      (value) => Buffer.byteLength(JSON.stringify(value), "utf8") <= 750,
      false,
    );
    expect(trimmedOpt.sentences).toHaveLength(1);
    expect(trimmedOpt.passages.map((p) => p.passageId)).toEqual(["p-req"]);
    expect(trimmedOpt.evidenceOmitted).toBeUndefined();

    // 2. Tight beside-sheets bound where required Passage does not fit: returns sentences: []
    // so access.ts retries with full bound and sheets in parts instead of silently dropping p-req.
    const askRetry = fitWorkbookCheckPassages(
      [
        {
          sentence: cellSentence,
          passages: [reqPassage],
          cites: [],
          required: new Set([reqPassage]),
        },
      ],
      (sentences, passages, _frames, omitted) => ({ sentences, passages, omitted }),
      new Map(),
      () => true,
      (value) => Buffer.byteLength(JSON.stringify(value), "utf8") <= 250,
      false,
    );
    expect(askRetry.sentences).toHaveLength(0);

    // 3. Full bound (allowDropRequired=true) still too tight for required Passage: marks
    // evidenceOmitted=true instead of returning an ordinary fitted cell.
    let sawOmittedFlag = false;
    const omittedFull = fitWorkbookCheckPassages(
      [
        {
          sentence: cellSentence,
          passages: [reqPassage],
          cites: [],
          required: new Set([reqPassage]),
        },
      ],
      (sentences, passages, _frames, omitted) => {
        if (omitted) sawOmittedFlag = true;
        return { sentences, passages, ...(omitted && { note: "omitted" }) };
      },
      new Map(),
      () => true,
      (value) => Buffer.byteLength(JSON.stringify(value), "utf8") <= 250,
      true,
    );
    expect(omittedFull.sentences).toHaveLength(1);
    expect(omittedFull.passages).toHaveLength(0);
    expect(omittedFull.evidenceOmitted).toBe(true);
    expect(sawOmittedFlag).toBe(true);

    // 4. Real-core end-to-end: a 1-cell draw beside large sentSheets (> half remaining bound, so
    // beside.within leaves ~7 KB) with 3 required Passages (~8.5 KB total, fitting full 32,000 B
    // bound with sheets in parts) retries the full bound and delivers all 3 Passages.
    const draws: {
      sentences?: { n: number; text: string; cell?: string; passages?: string[] }[];
      passages?: { ref: string; document?: string; text: string }[];
      sheetsNext?: number;
    }[] = [];
    const { adapter: ownAi } = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      let draw = (await called(agent, "check_mind_yourself", { mindId }))
        .given as (typeof draws)[0] & {
        task?: string;
      };
      let guard = 0;
      while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 12) {
        guard += 1;
        draws.push(draw);
        const results = draw.sentences.map((s) =>
          s.cell
            ? { n: s.n, verdict: "not found", cites: [] }
            : { n: s.n, verdict: "nothing to check" },
        );
        draw = (await called(agent, "report_check", { mindId, task: draw.task, results }))
          .given as typeof draw;
      }
      return { kind: "finished", reply: "Done." };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const sources = await createSourceFolder();
    const wb = new WorkbookBuilder();
    wb.sheet("Cover")
      .text("A1", "Northwind Terminal Review 2026")
      .text("A2", "All figures in USD millions unless stated.");
    wb.sheet("Schedule")
      .text("A1", "Terminal")
      .text("B1", "Revenue")
      .text("A2", "Terminal T001")
      .number("B2", 42);
    for (const name of ["Calc1", "Calc2"]) {
      const calc = wb.sheet(name).text("A1", "Line").text("B1", "Derived");
      for (let i = 2; i <= 55; i += 1) {
        calc.text(
          `A${i}`,
          `${name} line ${i}: derived allocation factor for regional terminal port schedule reporting`,
        );
        calc.formula(`B${i}`, `Schedule!B2*${i}`, 42 * i);
      }
    }
    const longDetail = (tag: string, fig: number) =>
      `# ${tag}\n\n` +
      Array.from(
        { length: 24 },
        (_, i) =>
          `Section ${i + 1}: Terminal T001 audited revenue was ${fig} USD million across coastal berth operations and quay throughput.`,
      ).join(" ") +
      "\n";
    const paths = await Promise.all([
      writeSourceFile(sources, "Source1.md", longDetail("Source 1", 42)),
      writeSourceFile(sources, "Source2.md", longDetail("Source 2", 42)),
      writeSourceFile(sources, "Source3.md", longDetail("Source 3", 55)),
      writeSourceFile(sources, "Schedule.xlsx", wb.xlsx()),
    ]);
    const docs = await addAndProcess(core, paths);
    const folder = await core.createLibraryGroup({ name: "OneCellInlineSheets", description: "" });
    for (const d of docs) await core.assignDocumentGroup(d.id, folder.id);
    const wbDoc = docs[3];
    if (!wbDoc) throw new Error("Missing workbook");
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (e) => ends.push(e));
    const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
    expect(started.kind).toBe("own-ai");
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]?.outcome).toBe("landed");

    const cellDraw = draws.find((d) => (d.sentences ?? []).some((s) => s.cell === "Schedule!B2"));
    expect(cellDraw).toBeDefined();
    const b2 = (cellDraw?.sentences ?? []).find((s) => s.cell === "Schedule!B2");
    const byRef = new Map((cellDraw?.passages ?? []).map((p) => [p.ref, p]));
    const docsShown = new Set((b2?.passages ?? []).map((ref) => byRef.get(ref)?.document));
    expect(docsShown.has("Source1")).toBe(true);
    expect(docsShown.has("Source2")).toBe(true);
    expect(docsShown.has("Source3")).toBe(true);
  }, 60_000);

  it("keeps a third Document's row-holding correction when two Passages from Doc A and one from Doc B fill the generic 3-Passage selector", async () => {
    const draws: {
      sentences?: { n: number; text: string; cell?: string; row?: string; passages?: string[] }[];
      passages?: { ref: string; document?: string; text: string }[];
    }[] = [];
    const { adapter: ownAi } = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      let draw = (await called(agent, "check_mind_yourself", { mindId }))
        .given as (typeof draws)[0] & {
        task?: string;
      };
      let guard = 0;
      while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 10) {
        guard += 1;
        draws.push(draw);
        const results = draw.sentences.map((s) =>
          s.cell
            ? { n: s.n, verdict: "not found", cites: [] }
            : { n: s.n, verdict: "nothing to check" },
        );
        draw = (await called(agent, "report_check", { mindId, task: draw.task, results }))
          .given as typeof draw;
      }
      return { kind: "finished", reply: "Done." };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const sources = await createSourceFolder();
    const wb = new WorkbookBuilder();
    wb.sheet("Schedule")
      .text("A1", "Terminal")
      .text("B1", "Revenue")
      .text("A2", "Terminal T001")
      .number("B2", 100);
    const pad = Array.from(
      { length: 120 },
      (_, i) =>
        `Unrelated filler paragraph ${i + 1} discussing harbour tides and buoy maintenance.`,
    ).join("\n\n");
    const docA = `# Primary Ledger\n\n## Summary\n\nTerminal T001 revenue was 100 USD million in the primary ledger.\n\n${pad}\n\n## Breakdown\n\nTerminal T001 revenue breakdown confirms 100 USD million.\n`;
    const docB = `# Secondary Report\n\nTerminal T001 revenue reported as 100 USD million in the secondary report.\n`;
    const docC = `# Audit Addendum\n\nAudit addendum note: Terminal T001 was restated to 125 USD million after review.\n`;
    const paths = await Promise.all([
      writeSourceFile(sources, "DocA.md", docA),
      writeSourceFile(sources, "DocB.md", docB),
      writeSourceFile(sources, "DocC_Correction.md", docC),
      writeSourceFile(sources, "Schedule.xlsx", wb.xlsx()),
    ]);
    const docs = await addAndProcess(core, paths);
    const folder = await core.createLibraryGroup({ name: "ThreeDocCorrection", description: "" });
    for (const d of docs) await core.assignDocumentGroup(d.id, folder.id);
    const wbDoc = docs[3];
    if (!wbDoc) throw new Error("Missing workbook");
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (e) => ends.push(e));
    const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
    expect(started.kind).toBe("own-ai");
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]?.outcome).toBe("landed");

    const cellDraw = draws.find((d) => (d.sentences ?? []).some((s) => s.cell === "Schedule!B2"));
    expect(cellDraw).toBeDefined();
    const b2 = (cellDraw?.sentences ?? []).find((s) => s.cell === "Schedule!B2");
    const byRef = new Map((cellDraw?.passages ?? []).map((p) => [p.ref, p]));
    const shown = (b2?.passages ?? []).map((ref) => byRef.get(ref)).filter(Boolean);
    expect(shown.some((p) => p?.document === "DocA")).toBe(true);
    expect(shown.some((p) => p?.document === "DocB")).toBe(true);
    expect(shown.some((p) => p?.document === "DocC_Correction" && p.text.includes("125"))).toBe(
      true,
    );
  }, 60_000);

  it("never exceeds the bound or silently drops required Passages across 5,000 random fitWorkbookCheckPassages cases and the minimal 2-cell case", () => {
    const jsonBytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");
    const build = (
      sentences: unknown[],
      passages: unknown[],
      _f: unknown[],
      omitted?: boolean,
    ) => ({
      task: "t",
      sentences,
      passages,
      how: omitted ? `rules\n${WORKBOOK_EVIDENCE_OMITTED_NOTE}` : "rules",
    });

    // Minimal repro: two cells, Passages A and B of 600 B each, cell 2 needs only A, bound 902.
    const makePass = (id: string, len: number) => ({
      passageId: id,
      documentId: `d${id}`,
      document: `Doc${id}`,
      location: `§ ${id}`,
      text: `Terminal T0 ${"x".repeat(len)}`,
    });
    const pA = makePass("A", 600);
    const pB = makePass("B", 600);
    const s1 = { n: 1, text: "42", cell: "S!B2", row: "Terminal T0" };
    const s2 = { n: 2, text: "55", cell: "S!C2", row: "Terminal T0" };
    const minBound = jsonBytes(
      build(
        [
          { ...s1, passages: ["P1"] },
          { ...s2, passages: ["P1"] },
        ],
        [{ ref: "P1", ...pA }],
        [],
        false,
      ),
    );
    const minRes = fitWorkbookCheckPassages(
      [
        { sentence: s1, passages: [pA, pB], cites: [], required: new Set([pA, pB]) },
        { sentence: s2, passages: [pA], cites: [], required: new Set([pA]) },
      ],
      build,
      new Map(),
      () => true,
      (v) => jsonBytes(v) <= minBound,
      true,
    );
    const minOut = build(minRes.sentences, minRes.passages, [], minRes.evidenceOmitted === true);
    expect(jsonBytes(minOut)).toBeLessThanOrEqual(minBound);
    expect(minRes.evidenceOmitted).toBe(true);

    // Property test over 5,000 deterministic seeded random cases.
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const ri = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    for (let t = 0; t < 5000; t += 1) {
      const ncells = ri(1, 7);
      const perRow = ri(1, 4);
      const pool = Array.from({ length: ri(2, 9) }, (_, i) => ({
        passageId: `p${i}`,
        documentId: `d${i % 4}`,
        document: `Doc${i % 4}`,
        location: `§ ${i}`,
        text: `Terminal T${i} ${"x".repeat(ri(100, 2600))}`,
      }));
      const found = Array.from({ length: ncells }, (_, c) => {
        const k = ri(1, Math.min(6, pool.length));
        const chosen = [...pool].sort(() => rnd() - 0.5).slice(0, k);
        const req = new Set(chosen.filter(() => rnd() < 0.7));
        const row = Math.floor(c / perRow);
        return {
          sentence: {
            n: c + 1,
            text: String(c),
            cell: `S!${String.fromCharCode(66 + (c % perRow))}${row + 2}`,
            row: `Terminal T${row}`,
          },
          passages: chosen,
          cites: [],
          required: req,
        };
      });
      const bound = ri(900, 14000);
      const allow = rnd() < 0.5;
      const res = fitWorkbookCheckPassages(
        found,
        build,
        new Map(),
        () => true,
        (v) => jsonBytes(v) <= bound,
        allow,
      );
      if (res.sentences.length === 0) continue;
      const out = build(res.sentences, res.passages, [], res.evidenceOmitted === true);
      expect(jsonBytes(out), `case ${t} exceeded bound ${bound}`).toBeLessThanOrEqual(bound);
      const ids = res.passages.map((p) => p.passageId);
      expect(new Set(ids).size, `case ${t} duplicate passageId`).toBe(ids.length);
      const have = new Set(ids);
      let lostFirst = false;
      let lostLater = false;
      res.sentences.forEach((s, i) => {
        const f = found[i];
        if (!f) return;
        for (const p of f.required) {
          if (!have.has(p.passageId)) {
            if (i === 0) lostFirst = true;
            else lostLater = true;
          } else if (
            s.passages &&
            !s.passages.some(
              (r) => res.passages.find((q) => q.ref === r)?.passageId === p.passageId,
            )
          ) {
            throw new Error(`case ${t} sentence ${i} missed ref for required ${p.passageId}`);
          }
        }
      });
      expect(lostLater, `case ${t} lost later cell required Passage`).toBe(false);
      if (res.evidenceOmitted) {
        expect(lostFirst, `case ${t} flagged evidenceOmitted without first-cell loss`).toBe(true);
        expect(allow, `case ${t} flagged evidenceOmitted with allowDropRequired=false`).toBe(true);
      } else {
        expect(lostFirst, `case ${t} silent loss on first cell`).toBe(false);
      }
    }
  });

  it("reaches full-bound sheets-in-parts retry on Thai labels with large inline sheets, emits the omission notice in how, and never exceeds the bound when the notice is added", async () => {
    const runThaiScenario = async (customBytes?: number, singleWorker = false) => {
      const spy =
        customBytes !== undefined
          ? vi
              .spyOn(resultBound, "resultBoundFor")
              .mockReturnValue({ bytes: customBytes, tokens: 100_000 })
          : null;
      try {
        type ThaiDraw = {
          task?: string;
          sentences?: { n: number; text: string; cell?: string; passages?: string[] }[];
          passages?: { ref: string; document?: string; text: string }[];
          sheets?: string[];
          sheetsNext?: number;
          more?: string;
          next?: string | null;
          how?: string;
        };
        const allDraws: ThaiDraw[] = [];
        let startedWorkers = 0;
        const { adapter: ownAi } = runner(async (agent, request) => {
          if (singleWorker && startedWorkers > 0) return { kind: "finished", reply: "" };
          startedWorkers += 1;
          const mindId = mindIdOf(request);
          let draw = (await called(agent, "check_mind_yourself", { mindId })).given as ThaiDraw;
          let guard = 0;
          while (draw.task && guard < 15) {
            guard += 1;
            allDraws.push(draw);
            if (!draw.sentences || draw.sentences.length === 0) {
              if (!draw.more) break;
              draw = (await called(agent, "check_mind_yourself", { mindId, task: draw.task }))
                .given as ThaiDraw;
              continue;
            }
            const results = draw.sentences.map((s) =>
              s.cell
                ? { n: s.n, verdict: "not found", cites: [] }
                : { n: s.n, verdict: "nothing to check" },
            );
            draw = (await called(agent, "report_check", { mindId, task: draw.task, results }))
              .given as ThaiDraw;
          }
          return { kind: "finished", reply: "Done." };
        });

        const { core, log } = await startAgentsCore(
          checkingModel({}, []),
          { ownAi },
          { modelSetUp: false },
        );
        const sources = await createSourceFolder();
        const label = (i: number) =>
          i === 3 ? "สถานี K003" : `ท่าเรือ T${String(i).padStart(3, "0")}`;
        const sent = (i: number, fig: number) =>
          i === 3
            ? `${label(i)} รายงานผลประกอบการประจำปี ${fig} ล้านบาท สำหรับคลังสินค้าและศูนย์กระจายสินค้าระหว่างประเทศ `
            : `${label(i)} มีรายได้ที่ตรวจสอบแล้ว ${fig} ล้านดอลลาร์สหรัฐ ครอบคลุมการดำเนินงานท่าเทียบเรือชายฝั่งและปริมาณการขนถ่ายสินค้า `;
        const mkDoc = (tag: string, target: number, fig: number) =>
          `# ${tag}\n\n${Array.from({ length: 120 }, () => sent(target, fig)).join("")}\n`;
        const wb = new WorkbookBuilder();
        // Single numeric column so Schedule!B2 is a 1-cell row: splitFirstWorkbookRow is false
        // and only allowDropRequired=false on pass 1 can trigger the full-bound retry.
        // Row 3 has its own four unseen Thai Passages (label(3)) so Draw 2 (!sentSheets) still
        // isolates fitWith's notice byte count even when earlier Passages are held (#4036), and
        // Row 4 (label(2)) has no omitted Passages so it carries no notice.
        wb.sheet("Schedule")
          .text("A1", "ท่าเรือ")
          .text("B1", "Revenue")
          .text("A2", label(1))
          .number("B2", 42)
          .text("A3", label(3))
          .number("B3", 79)
          .text("A4", label(2))
          .number("B4", 43);
        for (let c = 1; c <= 4; c += 1) {
          const calc = wb.sheet(`Calc${c}`).text("A1", "Line").text("B1", "Derived");
          for (let i = 2; i <= 120; i += 1) {
            calc.text(
              `A${i}`,
              `Calc${c} line ${i}: derived allocation factor for regional terminal port schedule reporting`,
            );
            calc.formula(`B${i}`, `Schedule!B2*${i}`, 42 * i);
          }
        }
        const paths = await Promise.all([
          writeSourceFile(sources, "Doc1.md", mkDoc("Doc 1", 1, 42)),
          writeSourceFile(sources, "Doc2.md", mkDoc("Doc 2", 1, 55)),
          writeSourceFile(sources, "Doc3.md", mkDoc("Doc 3", 1, 68)),
          writeSourceFile(sources, "Doc4.md", mkDoc("Doc 4", 1, 42)),
          writeSourceFile(sources, "Doc5.md", mkDoc("Doc 5", 3, 79)),
          writeSourceFile(sources, "Doc6.md", mkDoc("Doc 6", 3, 83)),
          writeSourceFile(sources, "Doc7.md", mkDoc("Doc 7", 3, 91)),
          writeSourceFile(sources, "Doc8.md", mkDoc("Doc 8", 3, 79)),
          writeSourceFile(sources, "Schedule.xlsx", wb.xlsx()),
        ]);
        const docs = await addAndProcess(core, paths);
        const folder = await core.createLibraryGroup({ name: "ThaiRetry", description: "" });
        for (const d of docs) await core.assignDocumentGroup(d.id, folder.id);
        const wbDoc = docs[8];
        if (!wbDoc) throw new Error("Missing workbook");
        await core.setAgentsEnabled(true);
        await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: true,
        });
        const ends: OwnAiCheckEnd[] = [];
        core.on("agents.ownCheck", (e) => ends.push(e));
        const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
        expect(started.kind).toBe("own-ai");
        await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
        expect(ends[0]?.outcome).toBe("landed");
        return {
          draws: allDraws,
          overBound: log.lines.filter((line) => line.includes("agents.resultOverBound")),
        };
      } finally {
        spy?.mockRestore();
      }
    };

    // 1. Default 32,000 B bound: beside.within (~6.8 KB) fits only 1-2 Thai Passages, so
    // allowDropRequired=false triggers retryFull with sheets in parts (never a rules-alone waits
    // draw) and delivers >= 3 Thai Passages for Schedule!B2 while noting the omitted 4th in how.
    const { draws, overBound } = await runThaiScenario();
    expect(overBound).toEqual([]);
    const rulesAloneDraws = draws.filter(
      (d) => (d.sentences ?? []).length === 0 && Boolean(d.more),
    );
    expect(rulesAloneDraws).toHaveLength(0);
    const b2Draw = draws.find((d) => (d.sentences ?? []).some((s) => s.cell === "Schedule!B2"));
    expect(b2Draw).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(b2Draw), "utf8")).toBeLessThanOrEqual(RESULT_BYTES);
    expect((b2Draw?.passages ?? []).length).toBeGreaterThanOrEqual(3);
    expect(b2Draw?.how).toContain(WORKBOOK_EVIDENCE_OMITTED_NOTE);

    // Row 4 (ท่าเรือ T002) has no omitted Passages and carries no omission notice.
    const b4Draw = draws.find((d) => (d.sentences ?? []).some((s) => s.cell === "Schedule!B4"));
    expect(b4Draw).toBeDefined();
    expect(b4Draw?.how ?? "").not.toContain(WORKBOOK_EVIDENCE_OMITTED_NOTE);

    // 2. Draw 2 (Schedule!B3, no sentSheets, single worker for deterministic byte size): bound of
    // 12,000 B fits 2 of 4 Thai Passages with evidenceOmitted=true; setting tightBound 40 B below
    // that exact size forces fitWith's build() to count the 116 B omission notice and drop to 1
    // Passage cleanly rather than overflowing into MCP's emergency string-cut fallback.
    const baseDraw2 = await runThaiScenario(12_000, true);
    expect(baseDraw2.overBound).toEqual([]);
    const b3Base = baseDraw2.draws.find((d) =>
      (d.sentences ?? []).some((s) => s.cell === "Schedule!B3"),
    );
    expect(b3Base).toBeDefined();
    expect(b3Base?.how).toContain(WORKBOOK_EVIDENCE_OMITTED_NOTE);
    const b3BaseBytes = Buffer.byteLength(JSON.stringify(b3Base), "utf8");
    const tightBound = b3BaseBytes - 40;
    const tight = await runThaiScenario(tightBound, true);
    expect(tight.overBound).toEqual([]);
    const tightB3 = tight.draws.find((d) =>
      (d.sentences ?? []).some((s) => s.cell === "Schedule!B3"),
    );
    expect(tightB3).toBeDefined();
    expect(tightB3?.more).toBeUndefined();
    expect((tightB3?.passages ?? []).length).toBeLessThan((b3Base?.passages ?? []).length);
    expect(Buffer.byteLength(JSON.stringify(tightB3), "utf8")).toBeLessThanOrEqual(tightBound);
    expect(tightB3?.how).toContain(WORKBOOK_EVIDENCE_OMITTED_NOTE);
  }, 90_000);

  it("retries with sheets in parts when inline sentSheets would otherwise split row 1 (splitFirstWorkbookRow)", async () => {
    const pages: PageSnapshot[] = [];
    const { adapter: ownAi } = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      let draw = (await called(agent, "check_mind_yourself", { mindId })).given as {
        task?: string;
        sentences?: { n: number; text: string; cell?: string }[];
        sheets?: string[];
      };
      let guard = 0;
      while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 15) {
        guard += 1;
        pages.push({
          bytes: Buffer.byteLength(JSON.stringify(draw), "utf8"),
          cells: draw.sentences.flatMap((s) => (s.cell ? [s.cell] : [])),
          hasSheets: Array.isArray(draw.sheets) && draw.sheets.length > 0,
          sentenceCount: draw.sentences.length,
        });
        const results = draw.sentences.map((s) =>
          s.cell
            ? { n: s.n, verdict: "not found", cites: [] }
            : { n: s.n, verdict: "nothing to check" },
        );
        draw = (await called(agent, "report_check", { mindId, task: draw.task, results }))
          .given as typeof draw;
      }
      return { kind: "finished", reply: "Done." };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const sources = await createSourceFolder();
    const wb = new WorkbookBuilder();
    wb.sheet("Schedule")
      .text("A1", "Terminal")
      .text("B1", "Revenue")
      .text("C1", "Cargo")
      .text("D1", "Berths")
      .text("E1", "Crew")
      .text("A2", "Terminal T001")
      .number("B2", 11)
      .number("C2", 205)
      .number("D2", 4)
      .number("E2", 82);
    for (let c = 1; c <= 4; c += 1) {
      const calc = wb.sheet(`Calc${c}`).text("A1", "Line").text("B1", "Derived");
      for (let i = 2; i <= 120; i += 1) {
        calc.text(
          `A${i}`,
          `Calc${c} line ${i}: derived allocation factor for regional terminal port schedule reporting`,
        );
        calc.formula(`B${i}`, `Schedule!B2*${i}`, 11 * i);
      }
    }
    // Four ~2.4 KB Thai-padded section Passages (~9.6 KB total): 2 fit beside.within (~6.8 KB),
    // all 4 overflow beside.within so only splitFirstWorkbookRow retries the full bound and keeps
    // row 2 whole.
    const thaiPad = "การดำเนินงานท่าเทียบเรือชายฝั่งและปริมาณการขนถ่ายสินค้า ".repeat(14);
    const pad = Array.from(
      { length: 45 },
      (_, i) => `Filler line ${i + 1}: harbour operations notes and seasonal tide schedules.`,
    ).join("\n\n");
    const ledger = [
      "# Ledger",
      "## Revenue",
      `Terminal T001 revenue was 11 USD million. ${thaiPad}`,
      pad,
      "## Cargo",
      `Terminal T001 cargo was 205 thousand metric tons. ${thaiPad}`,
      pad,
      "## Berths",
      `Terminal T001 berths numbered 4 active quays. ${thaiPad}`,
      pad,
      "## Crew",
      `Terminal T001 crew headcount was 82 staff. ${thaiPad}`,
    ].join("\n\n");
    const [ledgerPath, wbPath] = await Promise.all([
      writeSourceFile(sources, "Ledger.md", ledger),
      writeSourceFile(sources, "Schedule.xlsx", wb.xlsx()),
    ]);
    const [ledgerDoc, wbDoc] = await addAndProcess(core, [ledgerPath, wbPath]);
    if (!ledgerDoc || !wbDoc) throw new Error("Missing docs");
    const folder = await core.createLibraryGroup({ name: "SplitFirstRowRetry", description: "" });
    await core.assignDocumentGroup(ledgerDoc.id, folder.id);
    await core.assignDocumentGroup(wbDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (e) => ends.push(e));
    const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
    expect(started.kind).toBe("own-ai");
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]?.outcome).toBe("landed");

    // Without splitFirstWorkbookRow in retryFull, beside.within (~6.8 KB) fits only 2 of the 4
    // section Passages and splits Schedule!2 across two pages; with retryFull, row 2 stays whole.
    assertNoSplitRows(pages);
    expect(pages.some((p) => p.cells.length === 4)).toBe(true);
  }, 60_000);

  it("pins in-scope filtering, required marking of row and cited Passages, first-row optional trim, query dedupe, and window memoization", async () => {
    const mkCandidate = (id: string, docId: string, rank: number, text: string) => ({
      passageId: id,
      documentId: docId,
      rank,
      position: rank,
      text,
    });
    type Cand = ReturnType<typeof mkCandidate>;

    // 1. In-scope filter on third-Document rescue + required marking on row-holding & cited Passages
    // + query deduplication + single windowFor call per (sentence, passage).
    // Three candidates for docA (cA1, cA2, cA3) ensure secondPassageOf exercises showsMore -> windowOf.
    const cA1 = mkCandidate("pA1", "docA", 1, "Terminal T001 revenue was 42 USD million.");
    const cA2 = mkCandidate("pA2", "docA", 2, "Terminal T001 breakdown confirms 42 USD million.");
    const cA3 = mkCandidate("pA3", "docA", 3, "Terminal T001 footnote repeats 42 USD million.");
    const cB1 = mkCandidate("pB1", "docB", 4, "Terminal T001 secondary note 42 USD million.");
    const cPriv = mkCandidate("pPriv", "docPrivate", 5, "Terminal T001 secret 999 USD million.");
    const cC1 = mkCandidate("pC1", "docC", 6, "Terminal T001 restated to 55 USD million.");
    const citedPassage = {
      passageId: "pCited",
      documentId: "docCited",
      document: "CitedDoc",
      location: "§ 1",
      text: "Quoted note with no row label",
    };

    let searchCalls = 0;
    const windowCallsBySentenceAndId = new Map<string, number>();
    let currentLabel = "wb";
    const resolved = await resolveWorkbookRowPassages<Cand>(
      [
        { n: 1, text: "42", cell: "Schedule!B2", row: "Terminal T001" },
        { n: 2, text: "42", cell: "Schedule!C2", row: "Terminal T001" },
      ],
      {
        scope: ["docA", "docB", "docPrivate", "docC"],
        frameById: new Map(),
        search: async () => {
          searchCalls += 1;
          return [cA1, cA2, cA3, cB1, cPriv, cC1];
        },
        windowFor: (p) => {
          const key = `${currentLabel}:${p.passageId}`;
          windowCallsBySentenceAndId.set(key, (windowCallsBySentenceAndId.get(key) ?? 0) + 1);
          return { start: 0, end: p.text.length, location: "§ 1" };
        },
        refreshScope: () => ({
          inScope: new Set(["docA", "docB", "docC"]),
          formatWindow: (p, win) => ({
            passageId: p.passageId,
            documentId: p.documentId,
            document: p.documentId,
            location: "§ 1",
            text: p.text.slice(win.start, win.end),
          }),
          resolveCited: (sentences) =>
            sentences.map((s, idx) => ({
              sentence: s,
              cited: idx === 0 ? [citedPassage] : [],
              cites: [],
            })),
        }),
      },
    );

    // Identical query for cell 1 and cell 2 runs deps.search exactly once (query dedupe).
    expect(searchCalls).toBe(1);
    const first = resolved[0];
    expect(first).toBeDefined();
    // docPrivate left inScope between search and refreshScope -> must never be rescued.
    expect(first?.passages.some((p) => p.documentId === "docPrivate")).toBe(false);
    // docC is in-scope -> rescued past the generic 3-Passage selector.
    expect(first?.passages.some((p) => p.documentId === "docC")).toBe(true);
    // Both row-holding searched Passages AND cited Passages are marked required.
    expect(first?.required?.has(citedPassage)).toBe(true);
    const docCPassage = first?.passages.find((p) => p.documentId === "docC");
    expect(docCPassage && first?.required?.has(docCPassage)).toBe(true);
    // With 3 candidates in docA, secondPassageOf evaluates showsMore(cA1, cA2); memoization keeps
    // windowFor to at most 1 call per sentence (<= 2 total across 2 sentences; unmemoized is 4).
    expect(windowCallsBySentenceAndId.get("wb:pA2")).toBeLessThanOrEqual(2);

    // Window memoization on non-workbook prose path (resolveCheckTaskPassages): exactly 1 call per
    // candidate even when secondPassageOf calls windowOf(cA2) before formatting.
    currentLabel = "prose";
    const proseCalls = new Map<string, number>();
    await resolveCheckTaskPassages<Cand>([{ n: 1, text: "Terminal T001 revenue was 42." }], {
      scope: ["docA", "docB"],
      frameById: new Map(),
      search: async () => [cA1, cA2, cA3, cB1],
      windowFor: (p) => {
        proseCalls.set(p.passageId, (proseCalls.get(p.passageId) ?? 0) + 1);
        return { start: 0, end: p.text.length, location: "§ 1" };
      },
      refreshScope: () => ({
        inScope: new Set(["docA", "docB"]),
        formatWindow: (p, win) => ({
          passageId: p.passageId,
          documentId: p.documentId,
          document: p.documentId,
          location: "§ 1",
          text: p.text.slice(win.start, win.end),
        }),
        resolveCited: (sentences) => sentences.map((s) => ({ sentence: s, cited: [], cites: [] })),
      }),
    });
    expect(proseCalls.get("pA1")).toBe(1);
    expect(proseCalls.get("pA2")).toBe(1);
    expect(proseCalls.get("pB1")).toBe(1);

    // 2. First-row optional trim in fitWorkbookCheckPassages (sameFirstWorkbookRow):
    // Cell 1 fits WITH its optional Passage; adding Cell 2 (same row) exceeds the bound until
    // Cell 1's optional Passage is trimmed, keeping Row 1 whole instead of splitting it.
    const req1 = {
      passageId: "r1",
      documentId: "d1",
      document: "D1",
      location: "§ 1",
      text: `Terminal T1 ${"a".repeat(250)}`,
    };
    const opt1 = {
      passageId: "o1",
      documentId: "d2",
      document: "D2",
      location: "§ 2",
      text: `Noise ${"n".repeat(450)}`,
    };
    const rowS1 = { n: 1, text: "10", cell: "S!B2", row: "Terminal T1" };
    const rowS2 = { n: 2, text: "20", cell: "S!C2", row: "Terminal T1" };
    const jBytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");
    const firstWithOpt = jBytes({
      sentences: [{ ...rowS1, passages: ["P1", "P2"] }],
      passages: [
        { ref: "P1", ...req1 },
        { ref: "P2", ...opt1 },
      ],
    });
    const bothWithOpt = jBytes({
      sentences: [
        { ...rowS1, passages: ["P1", "P2"] },
        { ...rowS2, passages: ["P1"] },
      ],
      passages: [
        { ref: "P1", ...req1 },
        { ref: "P2", ...opt1 },
      ],
    });
    const trimBound = firstWithOpt + 10;
    expect(trimBound).toBeLessThan(bothWithOpt);
    const fitTrim = fitWorkbookCheckPassages(
      [
        { sentence: rowS1, passages: [req1, opt1], cites: [], required: new Set([req1]) },
        { sentence: rowS2, passages: [req1], cites: [], required: new Set([req1]) },
      ],
      (sentences, passages) => ({ sentences, passages }),
      new Map(),
      () => true,
      (v) => jBytes(v) <= trimBound,
      false,
    );
    expect(fitTrim.consumed).toBe(2);
    expect(fitTrim.passages.map((p) => p.passageId)).toEqual(["r1"]);
  });

  it("extends rows up to MAX_WHOLE_WORKBOOK_ROW_CELLS (30) whole, while 31- and 120-column tables split at the cap as on main", async () => {
    expect(MAX_WHOLE_WORKBOOK_ROW_CELLS).toBe(30);
    const mkRow = (width: number) =>
      Array.from({ length: width }, (_, k) => ({ cell: `Schedule!${columnLetters(k + 1)}2` }));
    expect(alignWorkbookRowBoundary(mkRow(30), 10, true)).toBe(30);
    expect(alignWorkbookRowBoundary(mkRow(31), 10, true)).toBe(10);

    const runWide = async (cols: number, rows: number) => {
      const pages: PageSnapshot[] = [];
      let startedWorkers = 0;
      const { adapter: ownAi } = runner(async (agent, request) => {
        if (startedWorkers > 0) return { kind: "finished", reply: "" };
        startedWorkers += 1;
        const mindId = mindIdOf(request);
        let draw = (await called(agent, "check_mind_yourself", { mindId })).given as {
          task?: string;
          sentences?: { n: number; text: string; cell?: string }[];
          sheets?: string[];
        };
        let guard = 0;
        while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 60) {
          guard += 1;
          pages.push({
            bytes: Buffer.byteLength(JSON.stringify(draw), "utf8"),
            cells: draw.sentences.flatMap((s) => (s.cell ? [s.cell] : [])),
            hasSheets: Array.isArray(draw.sheets) && draw.sheets.length > 0,
            sentenceCount: draw.sentences.length,
          });
          const results = draw.sentences.map((s) =>
            s.cell
              ? { n: s.n, verdict: "not found", cites: [] }
              : { n: s.n, verdict: "nothing to check" },
          );
          draw = (await called(agent, "report_check", { mindId, task: draw.task, results }))
            .given as typeof draw;
        }
        return { kind: "finished", reply: "Done." };
      });

      const { core } = await startAgentsCore(
        checkingModel({}, []),
        { ownAi },
        { modelSetUp: false },
      );
      const sources = await createSourceFolder();
      const wb = new WorkbookBuilder();
      const sheet = wb.sheet("Schedule").text("A1", "Terminal");
      for (let k = 0; k < cols; k += 1) sheet.text(`${columnLetters(k + 1)}1`, `M${k + 1}`);
      const ledgerLines: string[] = ["# Ledger", ""];
      for (let r = 0; r < rows; r += 1) {
        const label = `Terminal T${String(r + 1).padStart(3, "0")}`;
        sheet.text(`A${r + 2}`, label);
        const vals: string[] = [];
        for (let k = 0; k < cols; k += 1) {
          const val = 10 + r * 3 + k;
          sheet.number(`${columnLetters(k + 1)}${r + 2}`, val);
          vals.push(`M${k + 1} was ${val}`);
        }
        ledgerLines.push(`${label}: ${vals.join(", ")}.`);
      }
      const [ledgerPath, wbPath] = await Promise.all([
        writeSourceFile(sources, "Ledger.md", `${ledgerLines.join("\n")}\n`),
        writeSourceFile(sources, "Schedule.xlsx", wb.xlsx()),
      ]);
      const [ledgerDoc, wbDoc] = await addAndProcess(core, [ledgerPath, wbPath]);
      if (!ledgerDoc || !wbDoc) throw new Error("Missing docs");
      const folder = await core.createLibraryGroup({ name: `Wide${cols}`, description: "" });
      await core.assignDocumentGroup(ledgerDoc.id, folder.id);
      await core.assignDocumentGroup(wbDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const ends: OwnAiCheckEnd[] = [];
      core.on("agents.ownCheck", (e) => ends.push(e));
      const started = await core.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
      expect(started.kind).toBe("own-ai");
      await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
      expect(ends[0]?.outcome).toBe("landed");
      return pages;
    };

    // 30-column table: each data row stays whole on one page (30 cells a page, 0 split rows).
    const pages30 = await runWide(30, 3);
    assertNoSplitRows(pages30);
    expect(pages30.map((p) => p.cells.length)).toEqual([0, 30, 30, 30]);
    expect(Math.max(...pages30.map((p) => p.bytes))).toBeLessThanOrEqual(RESULT_BYTES);

    // 31-column table: wider than MAX_WHOLE_WORKBOOK_ROW_CELLS -> splits at main's cap (3, then 10s).
    const pages31 = await runWide(31, 2);
    expect(pages31.map((p) => p.sentenceCount)).toEqual([3, 10, 10, 10, 10, 10, 10]);
    expect(Math.max(...pages31.map((p) => p.cells.length))).toBe(10);

    // 120-column table: same page sizes as main (3 on first draw, then 10 per page; never 82 cells).
    const pages120 = await runWide(120, 2);
    expect(pages120.map((p) => p.sentenceCount)).toEqual([
      3,
      ...Array.from({ length: 23 }, () => 10),
      8,
    ]);
    expect(Math.max(...pages120.map((p) => p.cells.length))).toBe(10);
    expect(Math.max(...pages120.map((p) => p.bytes))).toBeLessThanOrEqual(RESULT_BYTES);
  }, 90_000);
});
