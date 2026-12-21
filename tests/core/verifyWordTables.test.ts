/**
 * Word table totals in Verify (#2994):
 * - No heading row is inferred on Word import: only Word's own `w:tblHeader` marks headings.
 * - Whatever this change foots that baseline did not may only confirm (`agrees: true`);
 *   mismatches stay silent (never "Doesn't add up").
 * - Deductions (`less`, `discount`, `deduction`, `rebate`, `credit`, `refund`, `减`, `折扣`, `扣除`,
 *   `优惠`) are tried as subtractions before flagging "Doesn't add up", staying silent if neither
 *   reading agrees.
 * - A total label in a later column applies only when column 0 is vertically merged from above.
 * - Merged-cell total claims ("Total — 400", "合计 400") and grid-accurate column headings after
 *   horizontal merges stay checked.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { FigureOccurrence } from "../../src/core/answers/checks/figureOccurrences";
import { footTableAxis } from "../../src/core/figureScheduleFooting";
import { headersAbove } from "../../src/core/figureScheduleLookups";
import { fakeClaims } from "../../src/main/fakeChat/claims";
import type { SourceGrid } from "../../src/shared/charts";
import { type FootingEntry, figureFooting, labelRole } from "../../src/shared/figureFooting";
import { readFigures } from "../../src/shared/figures";
import { wordFileOf, wordImportProgressOf } from "../../src/shared/wordFiles";
import {
  checkGenerate,
  checkReply,
  listedSentences,
  type Plan,
  sentenceOf,
} from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { appResult, checkFile } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { paragraph, table, wordFile } from "../helpers/word";

function rawTable(
  rows: readonly { header?: boolean; cells: readonly string[] }[],
  options: { grid?: number; tblLook?: string } = {},
): string {
  const columns = options.grid ?? Math.max(...rows.map((r) => r.cells.length));
  const cell = (inner: string) =>
    inner.startsWith("<w:tcPr") || inner.startsWith("<w:p")
      ? `<w:tc>${inner}${inner.includes("<w:p") ? "" : "<w:p/>"}</w:tc>`
      : `<w:tc>${paragraph(inner)}</w:tc>`;
  const look = options.tblLook ?? "";
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/>${look}</w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(columns)}</w:tblGrid>${rows
    .map(
      (row) =>
        `<w:tr>${row.header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${row.cells.map(cell).join("")}</w:tr>`,
    )
    .join("")}</w:tbl>`;
}

const spanCell = (text: string, colspan: number) =>
  `<w:tcPr><w:gridSpan w:val="${colspan}"/></w:tcPr>${paragraph(text)}`;

const vMergeCell = (text: string, restart: boolean) =>
  `<w:tcPr><w:vMerge${restart ? ' w:val="restart"' : ""}/></w:tcPr>${paragraph(text)}`;

const EVIDENCE = [
  "Regional figures: North is 150, South is 200, East is 100, West is 50.",
  "区域数据：华北 150，华南 200，华东 100，华西 50。",
].join("\n");

async function verifyDocx(
  bytes: Buffer,
  options: { name?: string; language?: "en" | "zh-CN"; plans?: Record<string, Plan> } = {},
) {
  const sorted: string[] = [];
  const checkedClaims = new Set<string>();
  const plans = options.plans ?? {};
  const fallbackGenerate = checkGenerate(plans);
  const model = scriptedModel(
    (call) => {
      const sentence = sentenceOf(call);
      if (sentence) checkedClaims.add(sentence);
      return checkReply(call, plans);
    },
    {
      generate: (call) => {
        if (call.question === "find-claims") {
          for (const each of listedSentences(call.prompt)) sorted.push(each.text);
          const reply = fakeClaims(call.options);
          if (reply !== null) return { text: reply };
        }
        return fallbackGenerate(call);
      },
    },
  );
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, {
    createChatModel: scriptedModels(model).createChatModel,
  });
  try {
    await core.updateSettings({ user: { language: options.language ?? "en" } });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const dir = await createTempDataFolder();
    await addAndProcess(core, [await writeSourceFile(dir, "Evidence.txt", EVIDENCE)]);
    const docxPath = join(dir, options.name ?? "Report.docx");
    await writeFile(docxPath, bytes);
    const [doc] = await addAndProcess(core, [docxPath]);
    if (!doc) throw new Error("Word document was not added.");
    const { start, client } = await checkFile(core, doc.id);
    if (!client || start.kind === "refused") {
      throw new Error(`File check did not start: ${JSON.stringify(start)}`);
    }
    await client.settled();
    const schedule = await core.getFigureSchedule(start.targetId);
    return {
      result: appResult(start),
      schedule,
      sorted,
      checked: [...checkedClaims],
    };
  } finally {
    await core.close();
  }
}

const noDisagreements = (schedule: Awaited<ReturnType<typeof verifyDocx>>["schedule"]) =>
  schedule.rows.filter(
    (row) => row.reason === "doesnt-add-up" || row.footing.some((axis) => axis.agrees === false),
  );

describe("Word tables in Verify: confirm-only footing and no inferred headings (#2994)", () => {
  test("unmarked heading tables keep row 1 as tableCell, confirm agreeing totals, and stay silent on mismatches (English and Chinese)", async () => {
    // English agreeing total without w:tblHeader -> confirms (agrees: true).
    const enRight = wordFile({
      body: table([
        ["Item", "Amount"],
        ["North", "150"],
        ["South", "200"],
        ["Total", "350"],
      ]),
    });
    const rEnRight = await verifyDocx(enRight);
    expect(rEnRight.result).toMatchObject({ kind: "checked" });
    expect(rEnRight.checked).toContain("Total — 350");
    expect(rEnRight.schedule.rows.find((r) => r.reading.chars === "350")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: 0, agrees: true },
    ]);

    // English mismatching total without w:tblHeader -> stays silent (no doesnt-add-up).
    const enWrong = wordFile({
      body: table([
        ["Item", "Amount"],
        ["North", "150"],
        ["South", "200"],
        ["Total", "400"],
      ]),
    });
    const rEnWrong = await verifyDocx(enWrong);
    expect(noDisagreements(rEnWrong.schedule)).toEqual([]);

    // Chinese agreeing total without w:tblHeader -> confirms.
    const zhRight = wordFile({
      body: table([
        ["项目", "金额"],
        ["华北", "150"],
        ["华南", "200"],
        ["合计", "350"],
      ]),
    });
    const rZhRight = await verifyDocx(zhRight, { name: "区域汇总.docx", language: "zh-CN" });
    expect(rZhRight.checked).toContain("合计 — 350");
    expect(rZhRight.schedule.rows.find((r) => r.reading.chars === "350")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: 0, agrees: true },
    ]);

    // Marked w:tblHeader still flags a genuine mismatch as doesnt-add-up.
    const markedWrong = wordFile({
      body: rawTable([
        { header: true, cells: ["Item", "Amount"] },
        { cells: ["North", "150"] },
        { cells: ["South", "200"] },
        { cells: ["Total", "400"] },
      ]),
    });
    const rMarked = await verifyDocx(markedWrong);
    expect(rMarked.sorted).not.toContain("Item — Amount");
    const total = rMarked.schedule.rows.find((r) => r.reading.chars === "400");
    expect(total?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: -50, agrees: false },
    ]);
    expect(total?.reason).toBe("doesnt-add-up");
  });

  test("blocker 1: Net total, Total:, and deductions confirm when right and stay silent when not", async () => {
    // Gross 1000, Deductions 100, Net total 900 -> adds up.
    const netDeductions = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["Gross", "1000"] },
          { cells: ["Deductions", "100"] },
          { cells: ["Net total", "900"] },
        ]),
      }),
    );
    expect(noDisagreements(netDeductions.schedule)).toEqual([]);
    expect(
      netDeductions.schedule.rows.find((r) => r.reading.chars === "900")?.footing,
    ).toMatchObject([{ axis: "row", role: "total", sum: 900, difference: 0, agrees: true }]);

    // Gross 1000, Tax 100, Net total 900 -> silent (Tax is not a deduction, Net total is confirm-only).
    const netTax = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["Gross", "1000"] },
          { cells: ["Tax", "100"] },
          { cells: ["Net total", "900"] },
        ]),
      }),
    );
    expect(noDisagreements(netTax.schedule)).toEqual([]);

    // After a Total: Gross 1000, Total 1000, Discount 100, Net total 900 -> silent (never 100 vs 900).
    const afterTotal = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["Gross", "1000"] },
          { cells: ["Total", "1000"] },
          { cells: ["Discount", "100"] },
          { cells: ["Net total", "900"] },
        ]),
      }),
    );
    expect(noDisagreements(afterTotal.schedule)).toEqual([]);

    // Column-wise Net total: Region | Gross | Discount | Net total (100 | 10 | 90) -> adds up.
    const colNet = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Region", "Gross", "Discount", "Net total"] },
          { cells: ["North", "100", "10", "90"] },
        ]),
      }),
    );
    expect(noDisagreements(colNet.schedule)).toEqual([]);
    expect(colNet.schedule.rows.find((r) => r.reading.chars === "90")?.footing).toMatchObject([
      { axis: "column", role: "total", sum: 90, difference: 0, agrees: true },
    ]);

    // Total: with Discount -> adds up; Total: with Tax -> silent; plain Total with Discount -> adds up; plain Total with Discount mismatch -> silent.
    const colonDiscount = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["A", "600"] },
          { cells: ["Discount", "100"] },
          { cells: ["Total:", "500"] },
        ]),
      }),
    );
    expect(noDisagreements(colonDiscount.schedule)).toEqual([]);
    expect(
      colonDiscount.schedule.rows.find((r) => r.reading.chars === "500")?.footing,
    ).toMatchObject([{ axis: "row", role: "total", sum: 500, difference: 0, agrees: true }]);

    const colonTax = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["A", "600"] },
          { cells: ["Tax", "100"] },
          { cells: ["Total:", "500"] },
        ]),
      }),
    );
    expect(noDisagreements(colonTax.schedule)).toEqual([]);

    const plainDiscount = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["A", "600"] },
          { cells: ["Discount", "100"] },
          { cells: ["Total", "500"] },
        ]),
      }),
    );
    expect(noDisagreements(plainDiscount.schedule)).toEqual([]);
    expect(
      plainDiscount.schedule.rows.find((r) => r.reading.chars === "500")?.footing,
    ).toMatchObject([{ axis: "row", role: "total", sum: 500, difference: 0, agrees: true }]);

    const plainDiscountMismatch = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["A", "600"] },
          { cells: ["Discount", "100"] },
          { cells: ["Total", "450"] },
        ]),
      }),
    );
    expect(noDisagreements(plainDiscountMismatch.schedule)).toEqual([]);
  });

  test("blocker 2: unmarked Qty x Unit price x Total tables stay silent in English and Chinese", async () => {
    const enInvoice = await verifyDocx(
      wordFile({
        body: table([
          ["Description", "Qty", "Unit price", "Total"],
          ["Desk", "2", "50.00", "100.00"],
          ["Chair", "4", "25.00", "100.00"],
        ]),
      }),
    );
    expect(noDisagreements(enInvoice.schedule)).toEqual([]);

    const zhInvoice = await verifyDocx(
      wordFile({
        body: table([
          ["名称", "数量", "单价", "合计"],
          ["办公桌", "2", "50.00", "100.00"],
          ["办公椅", "4", "25.00", "100.00"],
        ]),
      }),
      { language: "zh-CN" },
    );
    expect(noDisagreements(zhInvoice.schedule)).toEqual([]);
  });

  test("blocker 3: Total in a later column only counts when column 0 is vertically merged from above", async () => {
    const groupedUnmerged = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Measure", "Sex", "Count"] },
          { cells: ["Population", "Total", "500"] },
          { cells: ["", "Male", "200"] },
          { cells: ["", "Female", "300"] },
          { cells: ["Employed", "Total", "400"] },
          { cells: ["", "Male", "180"] },
          { cells: ["", "Female", "220"] },
        ]),
      }),
    );
    expect(noDisagreements(groupedUnmerged.schedule)).toEqual([]);

    const plainValueTotal = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Loss", "Cover", "Amount"] },
          { cells: ["Fire", "Partial", "100"] },
          { cells: ["Flood", "Total", "300"] },
        ]),
      }),
    );
    expect(noDisagreements(plainValueTotal.schedule)).toEqual([]);

    // Vertically merged col 0: confirms when matching, silent when mismatching.
    const vMergeRight = await verifyDocx(
      wordFile({
        body: rawTable(
          [
            { header: true, cells: ["Group", "Item", "Amount"] },
            { cells: [vMergeCell("Ops", true), "North", "150"] },
            { cells: [vMergeCell("", false), "South", "200"] },
            { cells: [vMergeCell("", false), "Subtotal", "350"] },
          ],
          { grid: 3 },
        ),
      }),
    );
    expect(vMergeRight.schedule.rows.find((r) => r.reading.chars === "350")?.footing).toMatchObject(
      [{ axis: "row", role: "subtotal", sum: 350, difference: 0, agrees: true }],
    );

    const vMergeWrong = await verifyDocx(
      wordFile({
        body: rawTable(
          [
            { header: true, cells: ["Group", "Item", "Amount"] },
            { cells: [vMergeCell("Ops", true), "North", "150"] },
            { cells: [vMergeCell("", false), "South", "200"] },
            { cells: [vMergeCell("", false), "Subtotal", "400"] },
          ],
          { grid: 3 },
        ),
      }),
    );
    expect(noDisagreements(vMergeWrong.schedule)).toEqual([]);
  });

  test("blocker 4 & blocker 6: first row of real data is never turned into a heading and round-trips without w:tblHeader", async () => {
    const supplierBytes = wordFile({
      body: table([
        ["Supplier", "Acme Ltd"],
        ["Contract value", "£50,000"],
        ["Deposit", "£5,000"],
        ["Term (months)", "24"],
      ]),
    });
    const supplier = await verifyDocx(supplierBytes);
    expect(supplier.sorted).toContain("Supplier — Acme Ltd");
    expect(supplier.sorted).toContain("Contract value — £50,000");
    expect(supplier.sorted).not.toContain("Contract value — Acme Ltd: £50,000");
    expect(noDisagreements(supplier.schedule)).toEqual([]);

    const rent2000 = await verifyDocx(
      wordFile({
        body: table([
          ["Rent", "2000"],
          ["Rates", "300"],
          ["Cleaning", "100"],
          ["Total", "2400"],
        ]),
      }),
    );
    expect(noDisagreements(rent2000.schedule)).toEqual([]);

    const rentMillions = await verifyDocx(
      wordFile({
        body: table([
          ["Rent", "$1.2 million"],
          ["Rates", "$0.3m"],
          ["Other", "$0.1m"],
          ["Total", "$1.6m"],
        ]),
      }),
    );
    expect(noDisagreements(rentMillions.schedule)).toEqual([]);
    expect(
      rentMillions.schedule.rows.find((r) => r.reading.chars === "$1.6m")?.footing,
    ).toMatchObject([{ axis: "row", role: "total", agrees: true }]);

    const zhApprox = await verifyDocx(
      wordFile({
        body: table([
          ["房租", "约1200元"],
          ["物业", "300元"],
          ["合计", "1500元"],
        ]),
      }),
      { language: "zh-CN" },
    );
    expect(noDisagreements(zhApprox.schedule)).toEqual([]);

    // Round-trip through core's public import/export API: unmarked Note table keeps no w:tblHeader.
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const folder = await createTempDataFolder();
      const firstPath = join(folder, "Supplier.docx");
      await writeFile(firstPath, supplierBytes);
      const imported = await core.importWordFile({ path: firstPath, origin: "own" });
      if (!imported.ok) throw new Error(`Import refused: ${imported.refusal}`);
      const client = await connectToMind(core, imported.mind.id);
      await new Promise<void>((resolve) => {
        const done = () => {
          if (wordFileOf(client.doc) && wordImportProgressOf(client.doc) === null) {
            client.doc.off("update", done);
            resolve();
          }
        };
        client.doc.on("update", done);
        done();
      });
      const firstRowCell = readMind(client).child(0).child(0).child(0);
      expect(firstRowCell.type.name).toBe("tableCell");

      const exported = await core.exportMind(imported.mind.id, { format: "docx" });
      const xml = unzip(exported.data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(xml).not.toContain("<w:tblHeader");

      const rtPath = join(folder, "Supplier-roundtrip.docx");
      await writeFile(rtPath, exported.data);
      const reimported = await core.importWordFile({ path: rtPath, origin: "own" });
      if (!reimported.ok) throw new Error(`Round-trip import refused: ${reimported.refusal}`);
      const rtClient = await connectToMind(core, reimported.mind.id);
      await new Promise<void>((resolve) => {
        const done = () => {
          if (wordFileOf(rtClient.doc) && wordImportProgressOf(rtClient.doc) === null) {
            rtClient.doc.off("update", done);
            resolve();
          }
        };
        rtClient.doc.on("update", done);
        done();
      });
      expect(readMind(rtClient).child(0).child(0).child(0).type.name).toBe("tableCell");
    } finally {
      await core.close();
    }
  });

  test("merged-cell claims, column heading after colspan, and confirm-only single merged cell", async () => {
    // Merged label with marked header -> right column name ("Amount: 350", not "Site: 350").
    const mergedLabel = await verifyDocx(
      wordFile({
        body: rawTable(
          [
            { header: true, cells: ["Region", "Site", "Amount"] },
            { cells: ["North", "HQ", "150"] },
            { cells: ["South", "Annex", "200"] },
            { cells: [spanCell("Total", 2), "350"] },
          ],
          { grid: 3 },
        ),
      }),
    );
    expect(mergedLabel.sorted).toContain("Total — Amount: 350");
    expect(mergedLabel.checked).toContain("Total — Amount: 350");
    expect(mergedLabel.schedule.rows.find((r) => r.reading.chars === "350")?.footing).toMatchObject(
      [{ axis: "row", role: "total", sum: 350, difference: 0, agrees: true }],
    );

    // Single merged cell agreeing ("Total — 350" and "合计 350") -> checked as claim AND confirms.
    const singleEn = await verifyDocx(
      wordFile({
        body: rawTable(
          [
            { header: true, cells: ["Item", "Amount"] },
            { cells: ["North", "150"] },
            { cells: ["South", "200"] },
            { cells: [spanCell("Total — 350", 2)] },
          ],
          { grid: 2 },
        ),
      }),
    );
    expect(singleEn.sorted).toContain("Total — 350");
    expect(singleEn.checked).toContain("Total — 350");
    expect(singleEn.schedule.rows.find((r) => r.reading.chars === "350")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: 0, agrees: true },
    ]);

    const singleZh = await verifyDocx(
      wordFile({
        body: rawTable(
          [
            { header: true, cells: ["项目", "金额"] },
            { cells: ["华北", "150"] },
            { cells: ["华南", "200"] },
            { cells: [spanCell("合计 350", 2)] },
          ],
          { grid: 2 },
        ),
      }),
      { language: "zh-CN" },
    );
    expect(singleZh.sorted).toContain("合计 350");
    expect(singleZh.checked).toContain("合计 350");
    expect(singleZh.schedule.rows.find((r) => r.reading.chars === "350")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: 0, agrees: true },
    ]);

    // Review's smaller regression: single merged cell "Total 120" under Qty 3 and 4 -> silent!
    const singleMismatch = await verifyDocx(
      wordFile({
        body: rawTable(
          [
            { header: true, cells: ["Item", "Qty", "Note"] },
            { cells: ["Pen", "3", "ok"] },
            { cells: ["Pad", "4", "ok"] },
            { cells: [spanCell("Total 120", 3)] },
          ],
          { grid: 3 },
        ),
      }),
    );
    expect(noDisagreements(singleMismatch.schedule)).toEqual([]);

    // Non-total guard: "Total Energy plc 400" is never treated as a total or merged claim.
    const guard = await verifyDocx(
      wordFile({
        body: rawTable(
          [
            { header: true, cells: ["Company", "Amount"] },
            { cells: ["Alpha Ltd", "150"] },
            { cells: ["Beta Ltd", "200"] },
            { cells: [spanCell("Total Energy plc 400", 2)] },
          ],
          { grid: 2 },
        ),
      }),
    );
    expect(guard.sorted).not.toContain("Total Energy plc 400");
    expect(guard.schedule.rows.find((r) => r.reading.chars === "400")?.footing).toEqual([]);
  });

  test("real Word fixture without w:tblHeader keeps row 1 as tableCell and confirms its totals", async () => {
    const bytes = await readFile(
      "tests/fixtures/organize-fresh/files/f08-Willow St - status wk6.docx",
    );
    const { schedule } = await verifyDocx(bytes, {
      name: "f08-Willow St - status wk6.docx",
    });
    expect(noDisagreements(schedule)).toEqual([]);
    const totals = schedule.rows.filter((r) => r.place.table?.rowLabel === "Total");
    expect(totals.map((r) => [r.reading.chars, r.footing[0]?.agrees])).toEqual([
      ["$69,500", true],
      ["$44,600", true],
      ["$70,500", true],
    ]);
  });

  test("property: across generated valid tables, footTableAxis never emits agrees=false where baseline gave none", () => {
    const baselineFoot = (
      tableId: string,
      grid: SourceGrid,
      occurrences: Parameters<typeof footTableAxis>[0]["occurrences"],
      axis: "row" | "column",
      fixed: number,
    ) => {
      const labelAbove = headersAbove(grid);
      const width = grid[0]?.length ?? 0;
      const count = axis === "row" ? grid.length : width;
      const entries: FootingEntry[] = [];
      for (let pos = 0; pos < count; pos++) {
        const r = axis === "row" ? pos : fixed;
        const c = axis === "row" ? fixed : pos;
        const slot = grid[r]?.[c];
        if (!slot || slot.header || slot.continued) continue;
        const vals = occurrences.filter(
          (o) => o.table?.blockId === tableId && o.table.row === r && o.table.column === c,
        );
        if (axis === "column" && c === 0 && vals.length === 0) continue;
        const occ = vals.length === 1 ? vals[0] : undefined;
        const label = axis === "row" ? (grid[r]?.[0]?.text ?? "") : labelAbove(r, c);
        entries.push({
          id: occ?.id ?? JSON.stringify(["cell", tableId, r, c]),
          label: !occ && slot.text.trim() === "" && label.trim() === "" ? "" : label || slot.text,
          figure: occ ? occ.reading : null,
          role: labelRole(label) === "detail" ? undefined : labelRole(label),
        });
      }
      return figureFooting(entries);
    };

    const makeGrid = (
      rows: readonly {
        header?: boolean;
        cells: readonly { text: string; continued?: boolean }[];
      }[],
    ) => {
      const grid: SourceGrid = rows.map((row) =>
        row.cells.map((c) => ({
          text: c.text,
          header: row.header === true,
          continued: c.continued === true,
          citation: null,
        })),
      );
      const occurrences: FigureOccurrence[] = [];
      let nextId = 0;
      rows.forEach((row, r) => {
        row.cells.forEach((c, col) => {
          if (row.header || c.continued) return;
          const figs = readFigures(c.text);
          if (figs.length !== 1 || !figs[0]) return;
          occurrences.push({
            id: `f-${nextId++}`,
            reading: figs[0],
            locator: {
              kind: "text",
              from: { blockId: `b-${r}-${col}`, offset: 0 },
              to: { blockId: `b-${r}-${col}`, offset: c.text.length },
            },
            calculated: null,
            sentence: null,
            context: c.text,
            table: {
              blockId: "t1",
              row: r,
              column: col,
              rowLabel: row.cells[0]?.text ?? "",
              columnLabel: "",
              header: false,
              value: col > 0,
            },
          });
        });
      });
      return { grid, occurrences };
    };

    const totalLabels = [
      "Total",
      "Total:",
      "Net total",
      "Subtotal",
      "Sub-total",
      "Grand total",
      "合计",
      "合计：",
      "小计",
      "总计",
    ];
    const deductLabels = [
      "Discount",
      "Deductions",
      "Rebate",
      "Credit",
      "Refund",
      "Tax",
      "Less: fee",
      "折扣",
      "扣除",
      "优惠",
    ];
    const headerModes = [true, false];
    let checkedTables = 0;

    for (const markedHeader of headerModes) {
      for (const totalLabel of totalLabels) {
        for (const secondLabel of ["Rent", ...deductLabels]) {
          const isSub = secondLabel !== "Rent";
          const totalVal = isSub ? "900" : "1100";
          const rows = [
            { header: markedHeader, cells: [{ text: "Item" }, { text: "Amount" }] },
            { cells: [{ text: "Gross" }, { text: "1000" }] },
            { cells: [{ text: secondLabel }, { text: "100" }] },
            { cells: [{ text: totalLabel }, { text: totalVal }] },
          ];
          const { grid, occurrences } = makeGrid(rows);
          const spans = grid.map((r) => r.map(() => undefined));
          const labelAbove = headersAbove(grid);
          for (let col = 0; col < 2; col++) {
            const base = baselineFoot("t1", grid, occurrences, "row", col);
            const next = footTableAxis({
              tableId: "t1",
              grid,
              spans,
              occurrences,
              axis: "row",
              fixed: col,
              labelAbove,
              readingOf: (o) => o.reading,
              roleOf: () => undefined,
            });
            for (const fact of next) {
              if (fact.agrees === false) {
                const baseFact = base.find((b) => b.id === fact.id);
                expect(
                  baseFact?.agrees,
                  `New false alarm on header=${markedHeader}, second=${secondLabel}, total=${totalLabel}`,
                ).toBe(false);
              }
            }
          }
          checkedTables += 1;
        }
      }
    }

    // Also sweep column-wise tables (Qty x Price x Total, Gross/Discount/Net total, lateral "Total" values).
    for (const markedHeader of headerModes) {
      for (const totalCol of ["Total", "Net total", "Total:", "合计"]) {
        for (const kind of ["invoice", "deduction", "tax", "lateral"] as const) {
          const rows =
            kind === "invoice"
              ? [
                  {
                    header: markedHeader,
                    cells: [
                      { text: "Item" },
                      { text: "Qty" },
                      { text: "Price" },
                      { text: totalCol },
                    ],
                  },
                  { cells: [{ text: "Desk" }, { text: "2" }, { text: "50" }, { text: "100" }] },
                  { cells: [{ text: "Chair" }, { text: "4" }, { text: "25" }, { text: "100" }] },
                ]
              : kind === "deduction"
                ? [
                    {
                      header: markedHeader,
                      cells: [
                        { text: "Region" },
                        { text: "Gross" },
                        { text: "Discount" },
                        { text: totalCol },
                      ],
                    },
                    { cells: [{ text: "North" }, { text: "100" }, { text: "10" }, { text: "90" }] },
                  ]
                : kind === "tax"
                  ? [
                      {
                        header: markedHeader,
                        cells: [
                          { text: "Region" },
                          { text: "Gross" },
                          { text: "Tax" },
                          { text: totalCol },
                        ],
                      },
                      {
                        cells: [{ text: "North" }, { text: "100" }, { text: "10" }, { text: "90" }],
                      },
                    ]
                  : [
                      {
                        header: markedHeader,
                        cells: [{ text: "Measure" }, { text: "Sex" }, { text: "Count" }],
                      },
                      { cells: [{ text: "Population" }, { text: totalCol }, { text: "500" }] },
                      { cells: [{ text: "" }, { text: "Male" }, { text: "200" }] },
                      { cells: [{ text: "Employed" }, { text: totalCol }, { text: "400" }] },
                    ];
          const { grid, occurrences } = makeGrid(rows);
          const spans = grid.map((r) => r.map(() => undefined));
          const labelAbove = headersAbove(grid);
          const width = grid[0]?.length ?? 0;
          for (const axis of ["row", "column"] as const) {
            const limit = axis === "row" ? width : grid.length;
            for (let fixed = 0; fixed < limit; fixed++) {
              const base = baselineFoot("t1", grid, occurrences, axis, fixed);
              const next = footTableAxis({
                tableId: "t1",
                grid,
                spans,
                occurrences,
                axis,
                fixed,
                labelAbove,
                readingOf: (o) => o.reading,
                roleOf: () => undefined,
              });
              for (const fact of next) {
                if (fact.agrees === false) {
                  const baseFact = base.find((b) => b.id === fact.id);
                  expect(
                    baseFact?.agrees,
                    `New false alarm on kind=${kind}, header=${markedHeader}, col=${totalCol}, axis=${axis}`,
                  ).toBe(false);
                }
              }
            }
          }
          checkedTables += 1;
        }
      }
    }
    expect(checkedTables).toBeGreaterThanOrEqual(250);
  });
});
