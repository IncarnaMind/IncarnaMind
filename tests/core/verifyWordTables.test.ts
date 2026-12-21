/**
 * Totals and heading rows in Word tables checked through Verify (#2994):
 * - A Word table's heading row is recognised (preferring Word's own `w:tblHeader` / `w:tblLook`,
 *   otherwise inferring from its figure columns), so totals below it foot against the cells above.
 * - Short total rows ("Total — 400", "合计 400", two-cell or merged single-cell) are checked as
 *   claims and footed, while non-total labels containing the word ("Total Energy plc 400") are not.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { fakeClaims } from "../../src/main/fakeChat/claims";
import {
  checkGenerate,
  checkReply,
  listedSentences,
  type Plan,
  sentenceOf,
} from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { appResult, checkFile } from "../helpers/fileChecks";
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

describe("Word table headings and totals in Verify (#2994)", () => {
  test("English: infers the heading row without w:tblHeader, foots a wrong total, and checks the short total row", async () => {
    const bytes = wordFile({
      body: [
        paragraph("Regional summary", { style: "Heading1" }),
        table([
          ["Item", "Amount"],
          ["North", "150"],
          ["South", "200"],
          ["Total", "400"],
        ]),
      ].join(""),
    });

    const { result, schedule, sorted, checked } = await verifyDocx(bytes);
    expect(result).toMatchObject({ kind: "checked" });
    expect(sorted).not.toContain("Item — Amount");
    expect(sorted).toEqual(
      expect.arrayContaining(["North — Amount: 150", "South — Amount: 200", "Total — Amount: 400"]),
    );
    expect(checked).toContain("Total — Amount: 400");
    const total = schedule.rows.find((row) => row.reading.chars === "400");
    expect(total?.place.table).toMatchObject({ rowLabel: "Total", columnLabel: "Amount" });
    expect(total?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: -50, agrees: false },
    ]);
    expect(total?.shown).toEqual({ state: "unsupported" });
    expect(total?.reason).toBe("doesnt-add-up");
  });

  test("Chinese: infers the heading row without w:tblHeader, foots a wrong total, and checks 合计", async () => {
    const bytes = wordFile({
      body: [
        paragraph("区域汇总", { style: "Heading1" }),
        table([
          ["项目", "金额"],
          ["华北", "150"],
          ["华南", "200"],
          ["合计", "400"],
        ]),
      ].join(""),
    });

    const { result, schedule, sorted, checked } = await verifyDocx(bytes, {
      name: "区域汇总.docx",
      language: "zh-CN",
    });
    expect(result).toMatchObject({ kind: "checked" });
    expect(sorted).not.toContain("项目 — 金额");
    expect(sorted).toEqual(
      expect.arrayContaining(["华北 — 金额: 150", "华南 — 金额: 200", "合计 — 金额: 400"]),
    );
    expect(checked).toContain("合计 — 金额: 400");
    const total = schedule.rows.find((row) => row.reading.chars === "400");
    expect(total?.place.table).toMatchObject({ rowLabel: "合计", columnLabel: "金额" });
    expect(total?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: -50, agrees: false },
    ]);
    expect(total?.shown).toEqual({ state: "unsupported" });
    expect(total?.reason).toBe("doesnt-add-up");
  });

  test.each([
    ["Total", "total"],
    ["Subtotal", "subtotal"],
    ["Grand total", "grand-total"],
    ["Net total", "total"],
    ["合计", "total"],
    ["总计", "grand-total"],
    ["小计", "subtotal"],
  ] as const)("foots a total row labelled %s", async (label, role) => {
    const zh = /[\p{Script=Han}]/u.test(label);
    const bytes = wordFile({
      body: table([
        [zh ? "项目" : "Item", zh ? "金额" : "Amount"],
        [zh ? "华北" : "North", "150"],
        [zh ? "华南" : "South", "200"],
        [label, "400"],
      ]),
    });

    const { schedule, checked } = await verifyDocx(bytes, { language: zh ? "zh-CN" : "en" });
    expect(checked).toContain(`${label} — ${zh ? "金额" : "Amount"}: 400`);
    const total = schedule.rows.find((row) => row.reading.chars === "400");
    expect(total?.footing).toMatchObject([
      { axis: "row", role, sum: 350, difference: -50, agrees: false },
    ]);
  });

  test("subtotals in the middle and grand total at the end (English and Chinese)", async () => {
    const enBytes = wordFile({
      body: table([
        ["Region", "Amount"],
        ["North", "150"],
        ["South", "200"],
        ["Subtotal", "350"],
        ["East", "100"],
        ["West", "50"],
        ["Subtotal", "160"],
        ["Grand total", "600"],
      ]),
    });
    const en = await verifyDocx(enBytes);
    expect(en.schedule.rows.find((r) => r.reading.chars === "350")?.footing).toMatchObject([
      { role: "subtotal", sum: 350, difference: 0, agrees: true },
    ]);
    expect(en.schedule.rows.find((r) => r.reading.chars === "160")?.footing).toMatchObject([
      { role: "subtotal", sum: 150, difference: -10, agrees: false },
    ]);
    expect(en.schedule.rows.find((r) => r.reading.chars === "600")?.footing).toMatchObject([
      { role: "grand-total", sum: 510, difference: -90, agrees: false },
    ]);

    const zhBytes = wordFile({
      body: table([
        ["区域", "金额"],
        ["华北", "150"],
        ["华南", "200"],
        ["小计", "350"],
        ["华东", "100"],
        ["华西", "50"],
        ["小计", "150"],
        ["总计", "550"],
      ]),
    });
    const zh = await verifyDocx(zhBytes, { language: "zh-CN" });
    expect(zh.schedule.rows.find((r) => r.reading.chars === "550")?.footing).toMatchObject([
      { role: "grand-total", sum: 500, difference: -50, agrees: false },
    ]);
  });

  test("merged cells: merged label, merged figure, single-cell merged total, and vertically merged first column", async () => {
    const mergedLabel = wordFile({
      body: rawTable(
        [
          { cells: ["Region", "Site", "Amount"] },
          { cells: ["North", "HQ", "150"] },
          { cells: ["South", "Annex", "200"] },
          { cells: [spanCell("Total", 2), "400"] },
        ],
        { grid: 3 },
      ),
    });
    const r1 = await verifyDocx(mergedLabel);
    expect(r1.sorted).toContain("Total — Amount: 400");
    expect(r1.checked).toContain("Total — Amount: 400");
    expect(r1.schedule.rows.find((r) => r.reading.chars === "400")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: -50, agrees: false },
    ]);

    const mergedFigure = wordFile({
      body: rawTable(
        [
          { cells: ["Item", "Notes", "Amount"] },
          { cells: ["North", "ok", "150"] },
          { cells: ["South", "ok", "200"] },
          { cells: ["Total", spanCell("400", 2)] },
        ],
        { grid: 3 },
      ),
    });
    const r2 = await verifyDocx(mergedFigure);
    expect(r2.schedule.rows.find((r) => r.reading.chars === "400")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: -50, agrees: false },
    ]);

    const singleCellEn = wordFile({
      body: rawTable(
        [
          { cells: ["Item", "Amount"] },
          { cells: ["North", "150"] },
          { cells: ["South", "200"] },
          { cells: [spanCell("Total — 400", 2)] },
        ],
        { grid: 2 },
      ),
    });
    const r3 = await verifyDocx(singleCellEn);
    expect(r3.sorted).toContain("Total — 400");
    expect(r3.checked).toContain("Total — 400");
    expect(r3.schedule.rows.find((r) => r.reading.chars === "400")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: -50, agrees: false },
    ]);

    const singleCellZh = wordFile({
      body: rawTable(
        [
          { cells: ["项目", "金额"] },
          { cells: ["华北", "150"] },
          { cells: ["华南", "200"] },
          { cells: [spanCell("合计 400", 2)] },
        ],
        { grid: 2 },
      ),
    });
    const r4 = await verifyDocx(singleCellZh, { language: "zh-CN" });
    expect(r4.sorted).toContain("合计 400");
    expect(r4.checked).toContain("合计 400");
    expect(r4.schedule.rows.find((r) => r.reading.chars === "400")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: -50, agrees: false },
    ]);

    const verticalMergedFirst = wordFile({
      body: rawTable(
        [
          { cells: ["Group", "Item", "Amount"] },
          { cells: [vMergeCell("Ops", true), "North", "150"] },
          { cells: [vMergeCell("", false), "South", "200"] },
          { cells: [vMergeCell("", false), "Subtotal", "400"] },
        ],
        { grid: 3 },
      ),
    });
    const r5 = await verifyDocx(verticalMergedFirst);
    expect(r5.schedule.rows.find((r) => r.reading.chars === "400")?.footing).toMatchObject([
      { axis: "row", role: "subtotal", sum: 350, difference: -50, agrees: false },
    ]);
  });

  test("figures across several columns foot each column independently", async () => {
    const bytes = wordFile({
      body: table([
        ["Region", "Q1", "Q2"],
        ["North", "100", "50"],
        ["South", "200", "75"],
        ["Total", "350", "125"],
      ]),
    });
    const { schedule } = await verifyDocx(bytes);
    expect(schedule.rows.find((r) => r.reading.chars === "350")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 300, difference: -50, agrees: false },
    ]);
    expect(schedule.rows.find((r) => r.reading.chars === "125")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 125, difference: 0, agrees: true },
    ]);
  });

  test("table with no heading row foots cleanly and checks short Total / 合计 rows", async () => {
    const enBytes = wordFile({
      body: table([
        ["North", "150"],
        ["South", "200"],
        ["Total", "400"],
      ]),
    });
    const en = await verifyDocx(enBytes);
    expect(en.sorted).toEqual(["North — 150", "South — 200", "Total — 400"]);
    expect(en.checked).toContain("Total — 400");
    expect(en.schedule.rows.find((r) => r.reading.chars === "400")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: -50, agrees: false },
    ]);

    const zhBytes = wordFile({
      body: table([
        ["华北", "150"],
        ["华南", "200"],
        ["合计", "400"],
      ]),
    });
    const zh = await verifyDocx(zhBytes, { language: "zh-CN" });
    expect(zh.sorted).toEqual(["华北 — 150", "华南 — 200", "合计 — 400"]);
    expect(zh.checked).toContain("合计 — 400");
    expect(zh.schedule.rows.find((r) => r.reading.chars === "400")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: -50, agrees: false },
    ]);
  });

  test("repeating heading row (w:tblHeader and literal repeated row) and explicit w:tblLook firstRow=0", async () => {
    const withTblHeader = wordFile({
      body: rawTable([
        { header: true, cells: ["Item", "Amount"] },
        { cells: ["North", "150"] },
        { cells: ["South", "200"] },
        { cells: ["Total", "400"] },
      ]),
    });
    const explicit = await verifyDocx(withTblHeader);
    expect(explicit.sorted).not.toContain("Item — Amount");
    expect(explicit.schedule.rows.find((r) => r.reading.chars === "400")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: -50, agrees: false },
    ]);

    const repeatedMidTable = wordFile({
      body: table([
        ["Item", "Amount"],
        ["North", "150"],
        ["Item", "Amount"],
        ["South", "200"],
        ["Total", "400"],
      ]),
    });
    const repeated = await verifyDocx(repeatedMidTable);
    expect(repeated.sorted.filter((line) => line.includes("Item"))).toEqual([]);
    expect(repeated.schedule.rows.find((r) => r.reading.chars === "400")?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 350, difference: -50, agrees: false },
    ]);

    const firstRowOff = wordFile({
      body: rawTable(
        [
          { cells: ["Item", "Amount"] },
          { cells: ["North", "150"] },
          { cells: ["South", "200"] },
          { cells: ["Total", "400"] },
        ],
        { tblLook: '<w:tblLook w:val="0480" w:firstRow="0"/>' },
      ),
    });
    const off = await verifyDocx(firstRowOff);
    expect(off.sorted).toContain("Item — Amount");
  });

  test("non-total guard: Total Energy plc 400 is never treated as a total", async () => {
    const twoCell = wordFile({
      body: table([
        ["Company", "Amount"],
        ["Alpha Ltd", "150"],
        ["Total Energy plc", "400"],
        ["Total", "600"],
      ]),
    });
    const r1 = await verifyDocx(twoCell);
    const company = r1.schedule.rows.find((r) => r.reading.chars === "400");
    expect(company?.footing).toEqual([]);
    const total = r1.schedule.rows.find((r) => r.reading.chars === "600");
    expect(total?.footing).toMatchObject([
      { axis: "row", role: "total", sum: 550, difference: -50, agrees: false },
    ]);

    const merged = wordFile({
      body: rawTable(
        [
          { cells: ["Company", "Amount"] },
          { cells: ["Alpha Ltd", "150"] },
          { cells: ["Beta Ltd", "200"] },
          { cells: [spanCell("Total Energy plc 400", 2)] },
        ],
        { grid: 2 },
      ),
    });
    const r2 = await verifyDocx(merged);
    expect(r2.sorted).not.toContain("Total Energy plc 400");
    expect(r2.schedule.rows.find((r) => r.reading.chars === "400")?.footing).toEqual([]);
  });

  test("real Word fixture without w:tblHeader foots its totals cleanly and drops the heading row from claims", async () => {
    const bytes = await readFile(
      "tests/fixtures/organize-fresh/files/f08-Willow St - status wk6.docx",
    );
    const { schedule, sorted } = await verifyDocx(bytes, {
      name: "f08-Willow St - status wk6.docx",
    });
    expect(sorted).not.toContain("Item — Approved; Spent to date; Forecast at completion");
    expect(sorted).toContain(
      "Total — Approved: $69,500; Spent to date: $44,600; Forecast at completion: $70,500",
    );
    const totals = schedule.rows.filter((r) => r.place.table?.rowLabel === "Total");
    expect(totals.map((r) => [r.reading.chars, r.footing[0]?.agrees])).toEqual([
      ["$69,500", true],
      ["$44,600", true],
      ["$70,500", true],
    ]);
  });
});
