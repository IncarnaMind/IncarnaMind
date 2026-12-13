/**
 * Workbook typed-cell check page sizing and row integrity (#4232):
 * - A page takes cells until the next would exceed the program's result bound or the cap,
 *   whichever comes first.
 * - A page never splits a row's cells across two pages when the row fits in one.
 * - Sheet framing lines are sent once per page at top level, never per cell.
 * - Non-workbook Notes keep FIRST_DRAW = 3 and NEXT_DRAW = 10 unchanged.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { fitWorkbookCheckPassages } from "../../src/core/agents/fitWorkbookPassages";
import { ANTIGRAVITY_RESULT_BYTES, RESULT_BYTES } from "../../src/core/agents/resultBound";
import {
  alignWorkbookRowBoundary,
  WORKBOOK_CELL_PAGE_CAP,
  workbookRowKeyOf,
} from "../../src/core/agents/workbookPageSize";
import {
  resolveWorkbookRowPassages,
  stripCiteMarkers,
  workbookPassagesCoverCell,
} from "../../src/core/agents/workbookRowPassages";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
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

describe("workbook typed-cell page sizing (#4232)", () => {
  it("default cap stays 10 and row boundary helper never splits rows that fit", () => {
    expect(WORKBOOK_CELL_PAGE_CAP).toBe(10);
    expect(workbookRowKeyOf("Schedule!B3")).toBe("Schedule!3");
    expect(workbookRowKeyOf("'Q3 Sheet'!AA12")).toBe("'Q3 Sheet'!12");
    expect(workbookRowKeyOf(undefined)).toBeNull();

    // 4 columns per row: cap 10 trims back to 8 (2 full rows), never splitting row 4.
    const fourCol = Array.from({ length: 20 }, (_, i) => {
      const row = Math.floor(i / 4) + 2;
      const col = ["B", "C", "D", "E"][i % 4];
      return { cell: `Schedule!${col}${row}` };
    });
    expect(alignWorkbookRowBoundary(fourCol, 10, true)).toBe(8);
    expect(alignWorkbookRowBoundary(fourCol, 10, false)).toBe(8);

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

    // Cap 25 on 4-column rows -> max 24 typed cells per page (6 whole rows), <= 32,000 B, zero split rows.
    expect(pages.length).toBeGreaterThan(0);
    expect(Math.max(...pages.map((p) => p.cells.length))).toBeLessThanOrEqual(24);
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

  it("runs one search per workbook row, falls back per cell only when uncovered, and deduplicates Passages once per page with window widening", async () => {
    const longText = `${"Terminal T001 revenue was 14.4 million, cargo 197. ".padEnd(1300, "x")}\nTerminal T002 revenue was 18.2 million, cargo 240.`;
    const crewText = "Terminal T001 headcount report: assigned crew totaled 72.";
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
            {
              passageId: "p-crew",
              documentId: "doc-crew",
              rank: 1,
              text: crewText,
            },
          ];
        }
        return [
          {
            passageId: "p-ledger",
            documentId: "doc-ledger",
            rank: 1,
            text: longText,
          },
        ];
      },
      windowFor(passage, terms) {
        if (passage.passageId === "p-crew") {
          return { start: 0, end: crewText.length };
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
            const full = passage.passageId === "p-crew" ? crewText : longText;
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

    // Two row searches (T001, T002) + exactly one per-cell fallback (Crew cell D2, uncovered by p-ledger).
    expect(queries).toHaveLength(3);
    expect(queries[2]).toContain("Crew");
    const firstSentence = sentences[0];
    const crewSentence = sentences[2];
    if (!firstSentence || !crewSentence) throw new Error("Missing test sentences");
    expect(
      workbookPassagesCoverCell(firstSentence, [
        {
          passageId: "p-ledger",
          documentId: "doc-ledger",
          document: "L",
          location: null,
          text: longText.slice(0, 1200),
        },
      ]),
    ).toBe(true);
    expect(
      workbookPassagesCoverCell(crewSentence, [
        {
          passageId: "p-ledger",
          documentId: "doc-ledger",
          document: "L",
          location: null,
          text: longText.slice(0, 1200),
        },
      ]),
    ).toBe(false);

    const packed = fitWorkbookCheckPassages(
      resolved,
      (s, p) => ({ sentences: s, passages: p }),
      new Map(),
      () => true,
      () => true,
    );
    // p-ledger appears ONCE on the page, widened to include BOTH T001 and T002; p-crew appears ONCE for D2.
    expect(packed.passages.map((p) => p.passageId)).toEqual(["p-ledger", "p-crew"]);
    expect(packed.passages[0]?.text).toContain("Terminal T001");
    expect(packed.passages[0]?.text).toContain("Terminal T002");
    expect(packed.sentences[0]?.passages).toEqual(["P1"]);
    expect(packed.sentences[1]?.passages).toEqual(["P1"]);
    expect(packed.sentences[2]?.passages).toEqual(["P2", "P1"]);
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
      passages?: { ref: string; passageId?: string; text: string }[];
    }
    const draws: ColDraw[] = [];
    const { adapter: ownAi } = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      let draw = (await called(agent, "check_mind_yourself", { mindId })).given as ColDraw;
      let guard = 0;
      while (draw.task && draw.sentences && draw.sentences.length > 0 && guard < 120) {
        guard += 1;
        draws.push(JSON.parse(JSON.stringify(draw)) as ColDraw);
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
    for (const draw of draws) {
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
      const byRef = new Map((draw.passages ?? []).map((p) => [p.ref, p.text]));
      for (const s of draw.sentences ?? []) {
        if (!s.cell) continue;
        const row = s.row ?? "";
        const fig = s.text;
        const escapedFig = fig.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const figRe = new RegExp(`(?<![\\d.,])${escapedFig}(?!\\d)`);
        const held = (s.passages ?? []).some((ref) => {
          const text = stripCiteMarkers(byRef.get(ref) ?? "");
          if (!row) return false;
          return text
            .split(/\r?\n/)
            .some((line) => line.includes(row) && figRe.test(line.slice(line.indexOf(row))));
        });
        cellHeld.set(s.cell, Boolean(cellHeld.get(s.cell)) || held);
      }
    }
    assertNoSplitRows(pages);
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
});
