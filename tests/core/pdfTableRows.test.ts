/** A Chinese PDF's table keeps a line for each row, and its running text stays joined. */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { storedTurned } from "../helpers/givenPrint";
import { buildPdf, type PdfPage, widthOf } from "../helpers/pdf";

type Placed = NonNullable<PdfPage["placed"]>[number];

const SIZE = 10;
const width = (text: string) =>
  [...text].reduce(
    (all, char) => all + (/[\p{Script=Han}，。、：（）]/u.test(char) ? SIZE : widthOf(char, SIZE)),
    0,
  );

/** Rows of cells, each column's cells starting at its place, or ending there when it is negative. */
const rows = (cells: readonly string[][], columns: readonly number[], top = 700, step = 24) =>
  cells.flatMap((row, down) =>
    row.flatMap((text, index): Placed[] => {
      const at = columns[index] ?? 0;
      return text === ""
        ? []
        : [{ text, x: at < 0 ? -at - width(text) : at, y: top - down * step, size: SIZE }];
    }),
  );
const lines = (texts: readonly string[], x: number, top: number): Placed[] =>
  texts.map((text, down) => ({ text, x, y: top - down * 16, size: SIZE }));

async function read(placed: readonly Placed[]): Promise<string[]> {
  const core = startCore(await createTempDataFolder());
  const path = await writeSourceFile(
    await createTempDataFolder(),
    "审计摘要.pdf",
    buildPdf([{ placed }]),
  );
  const [document] = await addAndProcess(core, [path]);
  if (!document) throw new Error("The file wasn't added.");
  const { pages } = await core.readDocumentText(document.id);
  await core.close();
  return pages.flatMap((page) => page.text.split("\n"));
}

const CUSTOMERS = [
  ["客户", "2024年", "2025年", "回款天数"],
  ["鲜邻便利", "9,800", "12,600", "45"],
  ["万悦超市", "8,700", "8,200", "75"],
  ["木棉咖啡", "3,100", "5,400", "30"],
];
const STATES = [
  ["事项", "负责人", "状态"],
  ["更换烤炉", "陈志强", "已完成"],
  ["补办许可", "林晓梅", "进行中"],
  ["培训班组", "赵国栋", "未开始"],
];
const joined = (cells: readonly string[][]) => cells.map((row) => row.join(" "));

describe("a Chinese PDF's page", { timeout: 30_000 }, () => {
  // protects=a page stored on its side and shown upright, as printers and scanners store a wide one, keeps its rows and its tables (#5198); fails_when=its rows run together, or a figure loses its column's heading
  test("a table on a page stored on its side reads as on an upright one", async () => {
    const pdf = Buffer.from(buildPdf([{ placed: rows(CUSTOMERS, [78, -270, -370, -470]) }]));
    const folder = await createTempDataFolder();
    const core = startCore(await createTempDataFolder());
    const [upright, turned] = await addAndProcess(core, [
      await writeSourceFile(folder, "客户.pdf", pdf),
      await writeSourceFile(folder, "客户（横排）.pdf", storedTurned(pdf)),
    ]);
    if (!upright || !turned) throw new Error("The files weren't added.");
    const [page] = (await core.readDocumentText(upright.id)).pages;
    expect(page?.text).toBe(joined(CUSTOMERS).join("\n"));
    expect(page?.label?.tables).toHaveLength(1);
    expect((await core.readDocumentText(turned.id)).pages).toEqual([page]);
    await core.close();
  });

  // protects=each row of a printed Chinese table is a line of its own, so a figure is never read beside the next row's name; fails_when=the rows are joined as wrapped text, as "回款天数鲜邻便利 9,800 12,600 45万悦超市"; no_claim=a table whose cells wrap, or one drawn column by column
  test.each([
    ["cells set at the left", CUSTOMERS, [78, 216, 316, 416], 24],
    ["figures set at the right", CUSTOMERS, [78, -270, -370, -470], 24],
    ["rows set as close as text", CUSTOMERS, [78, -270, -370, -470], 14],
    ["a last column of short words", STATES, [78, 216, 316], 24],
    ["columns one character apart", STATES, [78, 128, 168], 24],
  ])("a table with %s keeps a line for each row", async (_, cells, columns, step) => {
    const intro = "前五大客户的销售收入（万元）和平均回款天数见下表";
    const after = "以上数字待正式审计报告确认。";
    expect(
      await read([
        ...lines([intro], 72, 724),
        ...rows(cells, columns, 700, step),
        ...lines([after], 72, 700 - cells.length * step - 6),
      ]),
    ).toEqual([intro, ...joined(cells), after]);
  });

  test("a table that ends the page keeps its last row", async () => {
    expect(await read(rows(CUSTOMERS, [78, 216, 316, 416]))).toEqual(joined(CUSTOMERS));
  });

  test("a PDF read before this keeps its rows after an update", async () => {
    const dataDir = await createTempDataFolder();
    const placed = rows(CUSTOMERS, [78, 216, 316, 416]);
    const path = await writeSourceFile(
      await createTempDataFolder(),
      "审计摘要.pdf",
      buildPdf([{ placed }]),
    );
    const first = startCore(dataDir);
    const [document] = await addAndProcess(first, [path]);
    if (!document) throw new Error("The file wasn't added.");
    await first.close();

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    const before = joined(CUSTOMERS).join("");
    db.run("UPDATE documents SET processing_version = 41 WHERE id = ?", [document.id]);
    db.run("UPDATE document_pages SET text = ? WHERE document_id = ?", [before, document.id]);
    db.close();

    const second = startCore(dataDir);
    await waitForProcessing(second, [document.id]);
    const { pages } = await second.readDocumentText(document.id);
    expect(pages.map((page) => page.text)).toEqual([joined(CUSTOMERS).join("\n")]);
    await second.close();
  });

  test("a contents list keeps a line for each entry", async () => {
    const entries = [
      ["一、经营成果", "2"],
      ["二、应收账款", "5"],
      ["三、主要客户", "11"],
    ];
    expect(await read(rows(entries, [72, -500], 700, 18))).toEqual(joined(entries));
    const dotted = entries.map(([name, page]) => `${name}${".".repeat(20)}${page}`);
    expect(await read(lines(dotted, 72, 700))).toEqual(dotted);
  });

  // protects=text the page wrapped stays one line, in one column or two, whatever figures and Latin words are in it; fails_when=lines that end at one edge are taken for a table's rows
  test("running text that ends at one edge stays joined", async () => {
    const wrapped = [
      "二〇二五年公司营业收入为四亿八千六百万元，上年为四亿三千二百万元，净利润",
      "三千二百四十万元，上年为三千零二十万元，毛利率下降的主要原因是黄油采购价",
      "上涨，人工成本占收入的比例与上年持平，以上数字待正式审计报告确认，预计明",
      "年三月出具。",
    ];
    expect(await read(lines(wrapped, 72, 700))).toEqual([wrapped.join("")]);
    const mixed = [
      ["公司与", "Kestrel", "签订的合同在", "2025", "年到期，双方同意续签"],
      ["三年，由", "Alder", "负责运输，每月结算一次，逾期按", "3%", "计收"],
      ["违约金，并在", "2026", "年重新议价。"],
    ];
    const spaced = mixed.flatMap((parts, down) => {
      let x = 72;
      return parts.map((text): Placed => {
        const placed = { text, x, y: 700 - down * 16, size: SIZE };
        x += width(text) + 2.5;
        return placed;
      });
    });
    expect((await read(spaced)).length).toBe(1);
  });

  test("two columns of text are each joined", async () => {
    const left = [
      "屋顶绿化的单位面积成本最高，但顶层住户室内",
      "气温平均下降两度左右，行道树需要两个夏季才",
      "能形成树荫。",
    ];
    const right = [
      "喷雾降温设施可使周边五米内气温降低最多三度",
      "但每套每小时耗水约四十五升，居民希望在公交",
      "站设置。",
    ];
    expect(await read([...lines(left, 60, 700), ...lines(right, 320, 700)])).toEqual([
      left.join(""),
      right.join(""),
    ]);
  });

  test("a numbered list's last item stays whole where it wraps back to the margin", async () => {
    const items = [
      ["1.", "库存包装材料印有旧商标"],
      ["2.", "关联交易一笔，价格与市场价一致"],
      ["3.", "截至年末，公司没有对外担保，也没有未决的重大诉讼或仲裁事项，"],
    ];
    const text = await read([
      ...rows(items, [92, 112], 700, 16),
      ...lines(["但有一处厂房的产权证仍在办理之中，预计明年上半年取得。"], 72, 652),
    ]);
    expect(text).toHaveLength(3);
    expect(text[2]).toContain("事项，但有一处厂房");
  });
});
