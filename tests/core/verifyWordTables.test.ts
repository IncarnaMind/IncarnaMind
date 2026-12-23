/**
 * Word table totals in Verify (#2994):
 * - No heading row is inferred on Word import: only Word's own `w:tblHeader` marks headings.
 * - Whatever this change foots that baseline did not may only confirm (`agrees: true`);
 *   mismatches stay silent (never "Doesn't add up").
 * - Deductions (exact whole-label names such as "Discount", "Discount given", "Credit note",
 *   "Refund", "Rebate", "Returns and allowances", 折扣, 优惠, 退款, or labels starting with "Less:",
 *   "Less " + such a word, 减： or 减去) are tried subtracted before flagging "Doesn't add up"; if that
 *   doesn't agree, main's flag stays. Ordinary category labels ("Allowances", "Credit", "Credits",
 *   "Returns", "Discount stores", "Credit sales", "Less than 5 years", 折扣店) stay ordinary rows,
 *   and User-marked totals keep their result.
 * - Row 0 of an unmarked table is left out only when its cell in that column holds no figure.
 * - A total label in a later column applies only when column 0 is vertically merged from above.
 * - Merged-cell total claims ("Total — 400", "合计 400") and grid-accurate column headings after
 *   horizontal merges stay checked.
 */
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  type FigureOccurrence,
  figuresInMind,
} from "../../src/core/answers/checks/figureOccurrences";
import { markSentence } from "../../src/core/answers/checks/sentences";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { footTableAxis } from "../../src/core/figureScheduleFooting";
import { headersAbove } from "../../src/core/figureScheduleLookups";
import { fakeClaims } from "../../src/main/fakeChat/claims";
import type { SourceGrid } from "../../src/shared/charts";
import { emptyFigureFinding } from "../../src/shared/figureChecks";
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
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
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
      targetId: start.targetId,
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
    expect(plainDiscountMismatch.schedule.rows.find((r) => r.reading.chars === "450")?.reason).toBe(
      "doesnt-add-up",
    );

    // Net total with Discount mismatch stays silent (confirm-only label).
    const netDiscountMismatch = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["A", "600"] },
          { cells: ["Discount", "100"] },
          { cells: ["Net total", "450"] },
        ]),
      }),
    );
    expect(noDisagreements(netDiscountMismatch.schedule)).toEqual([]);
  });

  test("round-2 blockers 1–3: wrong totals with ordinary category labels, Less/deduction mismatches, and User-marked totals stay flagged (Word, Note check record, and .xlsx)", async () => {
    // 1. Word tables with ordinary labels ("Credit sales", "Discount stores", "折扣店") and deduction mismatches stay flagged.
    const wordCases = [
      {
        rows: [
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["Cash sales", "200"] },
          { cells: ["Credit sales", "100"] },
          { cells: ["Total", "350"] },
        ],
        stated: "350",
        expectedSum: 300,
      },
      {
        rows: [
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["Gross", "1000"] },
          { cells: ["Less discount", "100"] },
          { cells: ["Total", "950"] },
        ],
        stated: "950",
        expectedSum: 900,
      },
      {
        rows: [
          { header: true, cells: ["项目", "金额"] },
          { cells: ["毛额", "1000"] },
          { cells: ["减：折扣", "100"] },
          { cells: ["合计", "950"] },
        ],
        stated: "950",
        expectedSum: 900,
        language: "zh-CN" as const,
      },
      {
        rows: [
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["Department stores", "500"] },
          { cells: ["Discount stores", "100"] },
          { cells: ["Total", "400"] },
        ],
        stated: "400",
        expectedSum: 600,
      },
      {
        rows: [
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["Cash sales", "500"] },
          { cells: ["Credit sales", "100"] },
          { cells: ["Total", "400"] },
        ],
        stated: "400",
        expectedSum: 600,
      },
      {
        rows: [
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["Gross", "1000"] },
          { cells: ["Less discount", "100"] },
          { cells: ["Total", "1100"] },
        ],
        stated: "1100",
        expectedSum: 900,
      },
      {
        rows: [
          { header: true, cells: ["项目", "金额"] },
          { cells: ["毛额", "1000"] },
          { cells: ["减：折扣", "100"] },
          { cells: ["合计", "1100"] },
        ],
        stated: "1100",
        expectedSum: 900,
        language: "zh-CN" as const,
      },
      {
        rows: [
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["Basic pay", "3000"] },
          { cells: ["Allowances", "200"] },
          { cells: ["Total", "2800"] },
        ],
        stated: "2800",
        expectedSum: 3200,
      },
      {
        rows: [
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["Cash", "500"] },
          { cells: ["Card", "300"] },
          { cells: ["Credit", "100"] },
          { cells: ["Total", "700"] },
        ],
        stated: "700",
        expectedSum: 900,
      },
      {
        rows: [
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["Interest", "500"] },
          { cells: ["Returns", "100"] },
          { cells: ["Total", "400"] },
        ],
        stated: "400",
        expectedSum: 600,
      },
      {
        rows: [
          { header: true, cells: ["项目", "金额"] },
          { cells: ["百货店", "500"] },
          { cells: ["折扣店", "100"] },
          { cells: ["合计", "400"] },
        ],
        stated: "400",
        expectedSum: 600,
        language: "zh-CN" as const,
      },
    ];
    for (const tc of wordCases) {
      const res = await verifyDocx(wordFile({ body: rawTable(tc.rows) }), {
        ...(tc.language && { language: tc.language }),
      });
      const row = res.schedule.rows.find((r) => r.reading.chars === tc.stated);
      expect(row?.reason).toBe("doesnt-add-up");
      expect(row?.footing).toMatchObject([
        { axis: "row", role: "total", sum: tc.expectedSum, agrees: false },
      ]);
    }

    // 2. Saved check record in a Note with a supported check on a wrong total says "Not found", not "Supported".
    const noteCases = [
      {
        title: "Credit sales note",
        rows: [
          ["Item", "Amount"],
          ["Cash sales", "200"],
          ["Credit sales", "100"],
          ["Total", "350"],
        ],
        totalText: "350",
      },
      {
        title: "Less discount note",
        rows: [
          ["Item", "Amount"],
          ["Gross", "1000"],
          ["Less discount", "100"],
          ["Total", "950"],
        ],
        totalText: "950",
      },
      {
        title: "Discount stores note",
        rows: [
          ["Item", "Amount"],
          ["Department stores", "500"],
          ["Discount stores", "100"],
          ["Total", "400"],
        ],
        totalText: "400",
      },
    ];
    for (const nc of noteCases) {
      const dataDir = await createTempDataFolder();
      const outDir = await createTempDataFolder();
      const srcDir = await createTempDataFolder();
      const core = startCore(dataDir);
      try {
        await core.setOutputLocation(outDir);
        const [evDoc] = await addAndProcess(core, [
          await writeSourceFile(srcDir, "Evidence.txt", `Total is ${nc.totalText}.`),
        ]);
        if (!evDoc) throw new Error("Evidence document was not added.");
        const mind = await core.createMind({ title: nc.title });
        const client = await connectToMind(core, mind.id);
        const totalBlockId = randomUUID();
        writeMind(client, [
          {
            type: "table",
            attrs: { id: randomUUID() },
            content: nc.rows.map((cells, r) => ({
              type: "tableRow",
              content: cells.map((cell, c) => ({
                type: r === 0 ? "tableHeader" : "tableCell",
                content: [
                  {
                    type: "paragraph",
                    attrs: {
                      id: r === nc.rows.length - 1 && c === 1 ? totalBlockId : randomUUID(),
                    },
                    content: [{ type: "text", text: cell }],
                  },
                ],
              })),
            })),
          },
        ]);
        await client.settled();
        const blocks = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
        const totalOcc = figuresInMind(blocks).find(
          (o) => o.locator.kind === "text" && o.locator.from.blockId === totalBlockId,
        );
        if (!totalOcc) throw new Error(`Missing total occurrence for ${nc.totalText}`);
        const tbl = blocks.get(0);
        if (!(tbl instanceof Y.XmlElement)) throw new Error("Missing table");
        const lastRow = tbl.get(nc.rows.length - 1);
        const totalCell = lastRow instanceof Y.XmlElement ? lastRow.get(1) : null;
        const totalPara = totalCell instanceof Y.XmlElement ? totalCell.get(0) : null;
        if (!(totalPara instanceof Y.XmlElement)) throw new Error("Missing total paragraph");
        const parent = {
          id: randomUUID(),
          request: "request-1",
          action: "check-against-documents" as const,
          state: "supported" as const,
          reason: null,
          detail: null,
          providerId: "ollama",
          modelId: "local-model",
          text: nc.totalText,
          evidence: null,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: null, widened: true },
          versions: [{ documentId: evDoc.id, contentHash: evDoc.contentHash }],
          excluded: [],
          checkedAt: new Date().toISOString(),
        };
        client.doc.transact(() => {
          markSentence(totalPara, 0, nc.totalText.length, {
            ...parent,
            figures: [{ ...parent, ...emptyFigureFinding(totalOcc) }],
            remainder: null,
          });
        });
        await client.settled();
        const schedule = await core.getFigureSchedule(mind.id);
        expect(schedule.rows.find((r) => r.reading.chars === nc.totalText)?.reason).toBe(
          "doesnt-add-up",
        );
        const saved = await core.saveCheckRecord(mind.id);
        expect(saved.status).toBe("saved");
        if (saved.status !== "saved") throw new Error(`Record not saved: ${saved.status}`);
        const csvName = saved.file.name.replace(/\.pdf$/, ".csv");
        const csv = await readFile(join(outDir, csvName), "utf8");
        const line = `${nc.rows.at(-1)?.[0]} — ${nc.rows[0]?.[1]}: ${nc.totalText}`;
        expect(csv).toContain(`Sentence,${line},Not found,`);
        expect(csv).not.toContain(`Sentence,${line},Supported,`);
      } finally {
        await core.close();
      }
    }

    // 3. Checking an .xlsx workbook with Cash sales 200 / Credit sales 100 / Total 350 flags 350 as doesnt-add-up.
    const book = new WorkbookBuilder();
    book
      .sheet("Sales")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("A2", "Cash sales")
      .number("B2", 200)
      .text("A3", "Credit sales")
      .number("B3", 100)
      .text("A4", "Total")
      .number("B4", 350);
    const xlsxDir = await createTempDataFolder();
    const xlsxDataDir = await createTempDataFolder();
    const xlsxModel = scriptedModel((call) => checkReply(call, {}), {
      generate: (call) => {
        if (call.question === "find-claims") {
          const reply = fakeClaims(call.options);
          if (reply !== null) return { text: reply };
        }
        return checkGenerate({})(call);
      },
    });
    const xlsxCore = startCore(xlsxDataDir, {
      createChatModel: scriptedModels(xlsxModel).createChatModel,
    });
    try {
      await xlsxCore.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await addAndProcess(xlsxCore, [await writeSourceFile(xlsxDir, "Evidence.txt", EVIDENCE)]);
      const xlsxPath = join(xlsxDir, "Sales.xlsx");
      await writeFile(xlsxPath, book.xlsx());
      const [doc] = await addAndProcess(xlsxCore, [xlsxPath]);
      if (!doc) throw new Error("Workbook was not added.");
      const { start, client } = await checkFile(xlsxCore, doc.id);
      if (!client || start.kind === "refused") {
        throw new Error(`Workbook check did not start: ${JSON.stringify(start)}`);
      }
      await client.settled();
      const schedule = await xlsxCore.getFigureSchedule(start.targetId);
      const totalRow = schedule.rows.find((r) => r.reading.chars === "350");
      expect(totalRow?.reason).toBe("doesnt-add-up");
      expect(totalRow?.footing).toMatchObject([
        { axis: "row", role: "total", sum: 300, agrees: false },
      ]);
    } finally {
      await xlsxCore.close();
    }

    // 4. User-marked total in a Note keeps its result whatever the labels say.
    const userDir = await createTempDataFolder();
    const userCore = startCore(userDir);
    try {
      const mind = await userCore.createMind({ title: "User Marked" });
      const client = await connectToMind(userCore, mind.id);
      writeMind(client, [
        {
          type: "table",
          attrs: { id: randomUUID() },
          content: [
            ["Item", "Amount"],
            ["Cash sales", "200"],
            ["Credit sales", "100"],
            ["Income", "350"],
          ].map((cells, r) => ({
            type: "tableRow",
            ...(r === 3 && { attrs: { figureRowRole: "total" } }),
            content: cells.map((cell) => ({
              type: r === 0 ? "tableHeader" : "tableCell",
              content: [
                {
                  type: "paragraph",
                  attrs: { id: randomUUID() },
                  content: [{ type: "text", text: cell }],
                },
              ],
            })),
          })),
        },
        {
          type: "table",
          attrs: { id: randomUUID() },
          content: [
            ["Item", "Amount"],
            ["Gross", "1000"],
            ["Discount", "100"],
            ["Income", "900"],
          ].map((cells, r) => ({
            type: "tableRow",
            ...(r === 3 && { attrs: { figureRowRole: "total" } }),
            content: cells.map((cell) => ({
              type: r === 0 ? "tableHeader" : "tableCell",
              content: [
                {
                  type: "paragraph",
                  attrs: { id: randomUUID() },
                  content: [{ type: "text", text: cell }],
                },
              ],
            })),
          })),
        },
      ]);
      await client.settled();
      const afterSchedule = await userCore.getFigureSchedule(mind.id);
      const markedCredit = afterSchedule.rows.find((r) => r.reading.chars === "350");
      expect(markedCredit?.footing).toMatchObject([
        { axis: "row", role: "total", sum: 300, difference: -50, agrees: false },
      ]);
      const markedDiscount = afterSchedule.rows.find((r) => r.reading.chars === "900");
      expect(markedDiscount?.footing).toMatchObject([
        { axis: "row", role: "total", sum: 1100, difference: 200, agrees: false },
      ]);
    } finally {
      await userCore.close();
    }
  });

  test("round-2 blocker 4 & minor: row 0 is skipped only when its cell holds no figure and never in a marked table", async () => {
    // Rent 2000 (year-like figure in row 0): must NOT skip row 0 to confirm 400.
    const rentYear = await verifyDocx(
      wordFile({
        body: table([
          ["Rent", "2000"],
          ["Rates", "300"],
          ["Cleaning", "100"],
          ["Total", "400"],
        ]),
      }),
    );
    const rentTotal = rentYear.schedule.rows.find((r) => r.reading.chars === "400");
    expect(rentTotal?.footing.some((f) => f.agrees === true)).toBe(false);
    expect(rentTotal?.footing[0]?.agrees).toBeNull();
    expect(rentTotal?.footing[0]?.inability).toBe("missing-figure");

    // Unmarked tables with numeric row 0 and extended total labels ("Total:", "Net total", "合计：") must NOT confirm.
    for (const totalLabel of ["Total:", "Net total", "合计："] as const) {
      const res = await verifyDocx(
        wordFile({
          body: table([
            ["North", "150"],
            ["South", "200"],
            ["East", "50"],
            [totalLabel, "250"],
          ]),
        }),
        totalLabel === "合计：" ? { language: "zh-CN" } : {},
      );
      const row = res.schedule.rows.find((r) => r.reading.chars === "250");
      expect(
        row?.footing.some((f) => f.agrees === true),
        `label ${totalLabel}`,
      ).toBe(false);
    }

    // First row with range "150-160" or different currency "$1,200" above £ rows: must NOT skip row 0.
    const rangeFirst = await verifyDocx(
      wordFile({
        body: table([
          ["North", "150-160"],
          ["South", "200"],
          ["East", "50"],
          ["Total", "250"],
        ]),
      }),
    );
    expect(
      rangeFirst.schedule.rows
        .find((r) => r.reading.chars === "250")
        ?.footing.some((f) => f.agrees === true),
    ).toBe(false);

    const usdAboveGbp = await verifyDocx(
      wordFile({
        body: table([
          ["Setup", "$1,200"],
          ["Rates", "£300"],
          ["Cleaning", "£100"],
          ["Total:", "£400"],
        ]),
      }),
    );
    expect(
      usdAboveGbp.schedule.rows
        .find((r) => r.reading.chars === "£400")
        ?.footing.some((f) => f.agrees === true),
    ).toBe(false);

    // First row with a separate four-digit number beside words/symbols ("about 2000", "c. 2000", "约2000", "2000 pa", "2000*", "(2000)", "2000 + VAT"): must NOT skip row 0.
    for (const amount of [
      "about 2000",
      "c. 2000",
      "约2000",
      "2000 pa",
      "2000*",
      "(2000)",
      "2000 + VAT",
    ]) {
      const approxYearFirst = await verifyDocx(
        wordFile({
          body: table([
            ["Rent", amount],
            ["Rates", "300"],
            ["Cleaning", "100"],
            ["Total", "400"],
          ]),
        }),
      );
      expect(
        approxYearFirst.schedule.rows
          .find((r) => r.reading.chars === "400")
          ?.footing.some((f) => f.agrees === true),
        `row 0 "${amount}"`,
      ).toBe(false);
    }

    // Minor: in a marked table (w:tblHeader present), row 0 as an unmarked data row is NEVER skipped.
    const markedNotRow0 = await verifyDocx(
      wordFile({
        body: rawTable([
          { cells: ["Note row", "text only"] },
          { header: true, cells: ["Item", "Amount"] },
          { cells: ["North", "150"] },
          { cells: ["South", "200"] },
          { cells: ["Total", "350"] },
        ]),
      }),
    );
    expect(
      markedNotRow0.schedule.rows
        .find((r) => r.reading.chars === "350")
        ?.footing.some((f) => f.agrees === true),
    ).toBe(false);

    // Minor fault guards: first-row column headings pass, blank unmerged first cell, merged total over two figure columns, and file-scoped schedule lookup.
    const colHeadings = await verifyDocx(
      wordFile({
        body: table([
          ["Item", "Q1", "Q2", "Total"],
          ["North", "100", "50", "150"],
        ]),
      }),
    );
    expect(colHeadings.targetId.startsWith("file:")).toBe(true);
    expect(colHeadings.schedule.rows.find((r) => r.reading.chars === "150")?.footing).toMatchObject(
      [{ axis: "column", role: "total", sum: 150, agrees: true }],
    );

    const blankUnmergedCol0 = await verifyDocx(
      wordFile({
        body: table([
          ["Group", "Item", "Amount"],
          ["Ops", "North", "100"],
          ["Ops", "South", "100"],
          ["", "Total", "200"],
        ]),
      }),
    );
    expect(
      blankUnmergedCol0.schedule.rows
        .find((r) => r.reading.chars === "200")
        ?.footing.some((f) => f.agrees === true),
    ).toBe(false);

    const mergedTwoFigureCols = await verifyDocx(
      wordFile({
        body: rawTable([
          { header: true, cells: ["Item", "Q1", "Q2"] },
          { cells: ["North", "100", "50"] },
          { cells: ["South", "50", "50"] },
          {
            cells: ["Summary", spanCell("Total 150", 2)],
          },
        ]),
      }),
    );
    expect(
      mergedTwoFigureCols.schedule.rows
        .find((r) => r.reading.chars === "150")
        ?.footing.some((f) => f.agrees === true),
    ).toBe(false);
  });

  test("round-1 inputs: blank-corner | Q1 | Q2 table, £ invoice, and adding a row to an imported supplier table before exporting", async () => {
    // 1. Blank corner | | Q1 | Q2 | without w:tblHeader confirms column totals.
    const blankCorner = await verifyDocx(
      wordFile({
        body: table([
          ["", "Q1", "Q2"],
          ["North", "150", "200"],
          ["South", "50", "100"],
          ["Total", "200", "300"],
        ]),
      }),
    );
    expect(noDisagreements(blankCorner.schedule)).toEqual([]);
    expect(
      blankCorner.schedule.rows.find(
        (r) => r.reading.chars === "200" && r.place.table?.rowLabel === "Total",
      )?.footing,
    ).toMatchObject([{ axis: "row", role: "total", sum: 200, agrees: true }]);
    expect(
      blankCorner.schedule.rows.find(
        (r) => r.reading.chars === "300" && r.place.table?.rowLabel === "Total",
      )?.footing,
    ).toMatchObject([{ axis: "row", role: "total", sum: 300, agrees: true }]);

    // 2. £ invoice table without w:tblHeader stays silent.
    const gbpInvoice = await verifyDocx(
      wordFile({
        body: table([
          ["Description", "Qty", "Unit price", "Total"],
          ["Desk", "2", "£50.00", "£100.00"],
          ["Chair", "4", "£25.00", "£100.00"],
        ]),
      }),
    );
    expect(noDisagreements(gbpInvoice.schedule)).toEqual([]);

    // 3. Adding a row to an imported supplier table and exporting writes no w:tblHeader.
    const supplierBytes = wordFile({
      body: table([
        ["Supplier", "Acme Ltd"],
        ["Contract value", "£50,000"],
        ["Deposit", "£5,000"],
      ]),
    });
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const folder = await createTempDataFolder();
      const docPath = join(folder, "SupplierAddRow.docx");
      await writeFile(docPath, supplierBytes);
      const imported = await core.importWordFile({ path: docPath, origin: "own" });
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
      client.doc.transact(() => {
        const blocks = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
        const tbl = blocks.get(0);
        if (!(tbl instanceof Y.XmlElement)) throw new Error("Expected table element");
        const row = new Y.XmlElement("tableRow");
        tbl.insert(tbl.length, [row]);
        for (const text of ["Term (months)", "24"]) {
          const cell = new Y.XmlElement("tableCell");
          row.insert(row.length, [cell]);
          const p = new Y.XmlElement("paragraph");
          cell.insert(0, [p]);
          p.setAttribute("id", randomUUID());
          const t = new Y.XmlText();
          p.insert(0, [t]);
          t.insert(0, text);
        }
      });
      await client.settled();
      const exported = await core.exportMind(imported.mind.id, { format: "docx" });
      const xml = unzip(exported.data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(xml).not.toContain("<w:tblHeader");
      expect(xml).toContain("Term (months)");
    } finally {
      await core.close();
    }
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

    // Wrong totals (with ordinary labels, deduction labels, and Less labels) that baseline flags
    // MUST stay flagged (agrees === false), so throwing away flags turns this property test red.
    const wrongLabels = [
      "Rent",
      "Allowances",
      "Credit",
      "Credits",
      "Returns",
      "Credit sales",
      "Discount stores",
      "Credit cards",
      "Rebate income",
      "折扣店",
      "优惠券收入",
      "Discount",
      "Credit note",
      "Refund",
      "Rebate",
      "Less discount",
      "减：折扣",
      "折扣",
    ];
    let checkedWrongTables = 0;
    for (const secondLabel of wrongLabels) {
      const statedList =
        secondLabel === "Less discount" || secondLabel === "减：折扣"
          ? ["950", "850", "1250", "1100"]
          : ["950", "850", "1250"];
      for (const stated of statedList) {
        const rows = [
          { header: true, cells: [{ text: "Item" }, { text: "Amount" }] },
          { cells: [{ text: "Gross" }, { text: "1000" }] },
          { cells: [{ text: secondLabel }, { text: "100" }] },
          { cells: [{ text: "Total" }, { text: stated }] },
        ];
        const { grid, occurrences } = makeGrid(rows);
        const spans = grid.map((r) => r.map(() => undefined));
        const labelAbove = headersAbove(grid);
        const base = baselineFoot("t1", grid, occurrences, "row", 1);
        const next = footTableAxis({
          tableId: "t1",
          grid,
          spans,
          occurrences,
          axis: "row",
          fixed: 1,
          labelAbove,
          readingOf: (o) => o.reading,
          roleOf: () => undefined,
        });
        expect(
          base.some((f) => f.agrees === false),
          `Expected baseline flag on ${secondLabel} / ${stated}`,
        ).toBe(true);
        expect(
          next.some((f) => f.agrees === false),
          `Lost flag on ${secondLabel} / ${stated}`,
        ).toBe(true);
        checkedWrongTables += 1;
      }
    }
    expect(checkedTables).toBeGreaterThanOrEqual(250);
    expect(checkedWrongTables).toBe(wrongLabels.length * 3 + 2);
  });
});
