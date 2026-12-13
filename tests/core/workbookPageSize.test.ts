/**
 * Workbook typed-cell check page sizing and row integrity (#4232):
 * - A page takes cells until the next would exceed the program's result bound or the cap,
 *   whichever comes first.
 * - A page never splits a row's cells across two pages when the row fits in one.
 * - Sheet framing lines are sent once per page at top level, never per cell.
 * - Non-workbook Notes keep FIRST_DRAW = 3 and NEXT_DRAW = 10 unchanged.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { ANTIGRAVITY_RESULT_BYTES, RESULT_BYTES } from "../../src/core/agents/resultBound";
import {
  alignWorkbookRowBoundary,
  WORKBOOK_CELL_PAGE_CAP,
  workbookRowKeyOf,
} from "../../src/core/agents/workbookPageSize";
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

  it("caps direct/Antigravity workbook pages at 10,000 B without splitting rows even when cap is 100", async () => {
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { workbookCellPageCap: 100 },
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

    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...pages.map((p) => p.bytes))).toBeLessThanOrEqual(ANTIGRAVITY_RESULT_BYTES);
    expect(Math.max(...pages.map((p) => p.cells.length))).toBeGreaterThan(20);
    expect(Math.max(...pages.map((p) => p.cells.length))).toBeLessThan(100);
    assertNoSplitRows(pages);
  }, 60_000);
});
