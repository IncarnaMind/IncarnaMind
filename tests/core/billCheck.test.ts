/**
 * The figures of a bill that others beside or above them work out (#5150), as the User's own AI is
 * given them and as they show after it: in a Word file, a workbook, the AI's own app and a Note.
 */
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { lineSumsReader } from "../../src/core/answers/checks/tableTotals";
import {
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
} from "../../src/core/api";
import type { Language } from "../../src/core/language";
import type { Verification } from "../../src/shared/verification";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore } from "../helpers/checkedFiles";
import {
  checkTotals,
  type Drawn,
  type LeftOut,
  lineOf,
  none,
  type Rows,
  retype,
  sales,
  shownOn,
  switchCell,
  type Told,
} from "../helpers/checkedTables";
import { writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { paragraph, table, wordFile } from "../helpers/word";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const bill = (
  language: Language,
  wrong: Partial<Record<"line" | "vat" | "total", string>> = {},
): Rows => {
  const en = language === "en";
  return [
    en ? ["Item", "Quantity", "Unit price", "Amount"] : ["名称", "数量", "单价", "金额"],
    [en ? "Shelf" : "墙架", "24", "38.50", "924.00"],
    [en ? "Locker" : "储物柜", "30", "58.00", wrong.line ?? "1,740.00"],
    [en ? "Chair" : "椅子", "90", "19.80", "1,782.00"],
    [en ? "Subtotal" : "小计", "", "", "4,446.00"],
    [en ? "VAT at 20%" : "增值税 20%", "", "", wrong.vat ?? "889.20"],
    [en ? "Total including VAT" : "价税合计", "", "", wrong.total ?? "5,335.20"],
  ];
};
const WORDS = {
  en: {
    after: "Total in words: five thousand three hundred and thirty-five pounds and twenty pence.",
    total: "Total including VAT",
    adds: "Adds up",
    not: "Needs a look · Doesn’t add up",
    line: "30 × 58.00 is 1,740.00; this says 1,728.00",
    right: "The rows above add to 5,335.20",
    words: "The words and the figures both say 5,335.20",
  },
  "zh-CN": {
    after: "金额大写：人民币伍仟叁佰叁拾伍元贰角整。",
    total: "价税合计",
    adds: "计算无误",
    not: "需要留意：计算有误",
    line: "30 × 58.00 等于 1,740.00，这里写的是 1,728.00",
    right: "上面各行相加为 5,335.20",
    words: "大写与小写一致，都是 5,335.20",
  },
} as const;

/** What an AI says that takes every figure to be meant as what it comes to. */
const meant = ({ sums = [], workings = [] }: Drawn): Told => ({
  doesntAddUp: [...sums, ...workings.filter((each) => !each.agrees)].map(({ id }) => id),
  worksOut: workings.filter((each) => each.agrees).map(({ id }) => id),
});
const NOT_FOUND = { headed: true, verdict: "not found" };

describe.each(["file", "own-app", "note", "workbook"] as const)("a bill checked by %s", (route) => {
  test.each(["en", "zh-CN"] as const)(
    "a right one needs no source for what it comes to (%s)",
    async (language) => {
      const words = WORDS[language];
      const plain =
        route === "workbook"
          ? bill(language).map((row) => row.map((each) => each.replaceAll(",", "")))
          : bill(language);
      const [vat, total] = route === "workbook" ? ["889.2", "5335.2"] : ["889.20", "5,335.20"];
      const at = await checkTotals(route, language, plain, meant, {
        ...NOT_FOUND,
        after: [words.after],
      });
      expect(at.lines.flatMap((line) => line.sums ?? [])).toEqual([]);
      expect(at.rules).toContain("worksOut");
      expect(lineOf(at, vat)?.workings).toEqual([
        {
          id: 1,
          figure: vat,
          working: expect.stringContaining("20% × 4"),
          comesTo: vat,
          agrees: true,
        },
      ]);
      const shown = await shownOn(at, language, total, words.total);
      expect(shown).toMatchObject({
        shown: { state: "works-out" },
        verdict: "unsupported",
        onWrongRow: false,
      });
      if (route === "workbook") return at.core.close();
      expect(shown.lines).toEqual([words.right]);
      expect(await shownOn(at, language, words.after.slice(0, 12))).toMatchObject({
        shown: { state: "works-out" },
        lines: [words.words],
      });
      await at.core.close();
    },
    60_000,
  );

  test.each(["en", "zh-CN"] as const)(
    "a line total that isn't quantity times price says so, and what rests on it too (%s)",
    async (language) => {
      const words = WORDS[language];
      const rows = bill(language, { line: "1,728.00" });
      const at = await checkTotals(route, language, rows, meant, NOT_FOUND);
      const label = language === "en" ? "Locker" : "储物柜";
      const wrong = await shownOn(at, language, route === "workbook" ? "1728" : "1,728.00", label);
      expect(wrong).toMatchObject({ head: words.not, onWrongRow: false });
      if (route !== "workbook") expect(wrong.lines).toEqual([words.line]);
      await at.core.close();
    },
    60_000,
  );
});

// protects=a figure whose working the AI confirmed reads "Adds up" when the AI calls it supported and quotes nothing for it (#5150); fails_when=it reads "Not checked", or a line that says more than its figures reads "Adds up"
// protects=a workbook's subtotal is worked out from its lines where the quotation's own lines stand above their headings (#5150); fails_when=the empty cells beside "Date: 22 December 2026" count as parts that can't be read, and a right subtotal reads "Not in the Documents"
test.each(["en", "zh-CN"] as const)(
  "a workbook that starts as a letter has its subtotal worked out (%s)",
  async (language) => {
    const en = language === "en";
    const [head = [], ...rest] = bill(language).map((row) =>
      row.map((each) => each.replaceAll(",", "").replace(/\.00$/u, "")),
    );
    const rows = [
      [en ? "Quotation" : "报价单"],
      [en ? "Prepared for Northgate School" : "客户：北门小学"],
      en
        ? ["Date: 22 December 2026", "", "No.", "4711"]
        : ["日期：2026年12月22日", "", "编号", "4711"],
      [],
      [en ? "No." : "序号", ...head],
      ...rest.map((row, at) => [at < 3 ? String(at + 1) : "", ...row]),
    ];
    const at = await checkTotals("workbook", language, rows, meant, NOT_FOUND);
    const subtotal = at.lines.find(({ text }) => text === "4446");
    expect(subtotal?.sums).toBeUndefined();
    expect(subtotal?.workings).toEqual([
      {
        id: 1,
        figure: "4446",
        working: en
          ? "the sum of the 3 rows above it, Shelf to Chair"
          : "the sum of the 3 rows above it, 墙架 to 椅子",
        comesTo: "4,446",
        agrees: true,
      },
    ]);
    expect(await shownOn(at, language, "4446", en ? "Subtotal" : "小计")).toMatchObject({
      shown: { state: "works-out" },
      onWrongRow: false,
    });
    await at.core.close();
  },
  60_000,
);

describe.each(["file", "note", "workbook"] as const)("supported without a quote by %s", (route) => {
  test.each(["en", "zh-CN"] as const)(
    "a figure that needs nothing else adds up, a row left without a quote doesn't (%s)",
    async (language) => {
      const words = WORDS[language];
      const at = await checkTotals(route, language, bill(language), meant, {
        verdict: "supported",
        quotes: false,
        headed: true,
      });
      const isBook = route === "workbook";
      const total = await shownOn(at, language, isBook ? "5335.2" : "5,335.20", words.total);
      expect(total).toMatchObject({ shown: { state: "works-out" }, head: words.adds });
      const shelf = language === "en" ? "Shelf" : "墙架";
      const line = await shownOn(at, language, isBook ? "924" : "924.00", shelf);
      expect(line.shown.state).toBe(route === "file" ? "not-checked" : "works-out");
      const price = await shownOn(at, language, isBook ? "38.5" : "38.50", shelf);
      expect(price.shown.state).toBe("not-checked");
      await at.core.close();
    },
    60_000,
  );
});

// protects=a total in words that says otherwise than the figures reads "Doesn't add up" whatever verdict came with it (#5150); fails_when=it reads "Not checked" or "not found"
describe.each(["file", "note", "workbook"] as const)("a wrong total in words by %s", (route) => {
  test.each([
    ["en", "Total in words: four thousand pounds."],
    ["zh-CN", "金额大写：人民币肆仟元整。"],
  ] as const)(
    "doesn't add up (%s)",
    async (language, said) => {
      const rows = bill(language);
      for (const verdict of ["contradicted", "supported", "not found"]) {
        const at = await checkTotals(
          route,
          language,
          route === "workbook" ? [...rows, [said]] : rows,
          meant,
          { headed: true, verdict, quotes: false, after: route === "workbook" ? [] : [said] },
        );
        expect((await shownOn(at, language, said)).head, verdict).toBe(WORDS[language].not);
        await at.core.close();
      }
    },
    90_000,
  );
});

// protects=a number called contradicted on a quote that gives it, and a total that adds up called not found with nothing said of its working, are each asked again once (#5150); fails_when=they land unasked, are asked twice, or the second answer isn't what stands
describe.each([
  ["taken back", { verdict: "supported" }, "supported", "works-out"],
  ["kept", { verdict: "contradicted" }, "contradicted", "unsupported"],
] as const)("a result its own figures speak against, %s", (_, { verdict }, price, total) => {
  test.each(["en", "zh-CN"] as const)(
    "is asked again once (%s)",
    async (language) => {
      const isTotal = (line: Drawn) => line.text === "400";
      const at = await checkTotals("workbook", language, sales(language, "400"), none, {
        verdict: (line) => (isTotal(line) ? "not found" : "contradicted"),
        again: (line) =>
          isTotal(line)
            ? verdict === "supported"
              ? { verdict: "nothing to check", worksOut: [1] }
              : { verdict: "not found" }
            : { verdict },
      });
      const told = at.reports.join("\n");
      expect(told.match(/its quote states 150 too/g)).toHaveLength(1);
      expect(told.match(/400 is what the item’s own `workings` 1 comes to/g)).toHaveLength(1);
      expect(told).not.toContain("its quote states 250");
      expect((await shownOn(at, language, "150")).shown.state).toBe(price);
      expect((await shownOn(at, language, "250")).shown.state).toBe("contradicted");
      expect((await shownOn(at, language, "400")).shown.state).toBe(total);
      await at.core.close();
    },
    60_000,
  );
});

const QUOTATION: Rows = [
  ["名称", "数量", "单位", "单价（元）", "金额（元）"],
  ["橡木墙架", "24", "个", "385.00", "9,240.00"],
  ["叠放椅", "90", "把", "198.00", "17,820.00"],
  ["运输", "2", "趟", "850.00", "1,700.00"],
  ["安装", "4", "天", "3,200.00", "12,800.00"],
  ["小计", "", "", "", "41,560.00"],
  ["优惠 5%", "", "", "", "-2,078.00"],
  ["不含税合计", "", "", "", "39,482.00"],
  ["增值税 13%", "", "", "", "5,132.66"],
  ["价税合计", "", "", "", "44,614.66"],
];
const CONTRACT = `# 北门小学框架合同

第二条 单笔订单不含税金额超过30000元的，给予5%的优惠。

第三条 货物及随附的运输、安装的增值税税率为13%，设计服务的增值税税率为6%，均按优惠后的金额计算。
`;

// protects=a right quotation whose contract gives one rate for goods, transport and fitting has nothing to look at, and its AI is given that clause and the working after the discount (#5150); fails_when=the clause isn't given, the tax is worked out before the discount, or a figure needs a look
test("a quotation with transport and fitting at the contract's 13% has nothing to look at", async () => {
  const at = await checkTotals("file", "zh-CN", QUOTATION, meant, {
    headed: true,
    source: { name: "北门小学框架合同.md", text: CONTRACT },
  });
  expect(at.pages.join("\n")).toContain("货物及随附的运输、安装的增值税税率为13%");
  expect(lineOf(at, "5,132.66")?.workings).toMatchObject([{ comesTo: "5,132.66", agrees: true }]);
  expect(lineOf(at, "5,132.66")?.workings?.[0]?.working).toContain("39,482.00");
  for (const [name = "", , , , amount = ""] of QUOTATION.slice(1))
    expect((await shownOn(at, "zh-CN", amount, name)).head, name).not.toMatch(/需要留意/);
  expect(await shownOn(at, "zh-CN", "44,614.66", "价税合计")).toMatchObject({ onWrongRow: false });
  await at.core.close();
}, 60_000);

const invoice = (language: Language, total: string): Rows => [
  language === "en" ? ["Item", "Hours", "Rate", "Amount"] : ["名称", "小时", "单价", "金额"],
  [language === "en" ? "Design" : "设计", "12", "85.00", total],
];

describe.each(["file", "workbook"] as const)("an invoice of one line in a %s", (route) => {
  test.each(["en", "zh-CN"] as const)(
    "is worked out where it comes out (%s)",
    async (language) => {
      const total = route === "workbook" ? "1020" : "1,020.00";
      const at = await checkTotals(route, language, invoice(language, total), meant, NOT_FOUND);
      const row = language === "en" ? "Design" : "设计";
      expect(lineOf(at, total)?.workings).toMatchObject([{ figure: total, agrees: true }]);
      if (route === "workbook")
        expect((await shownOn(at, language, total, row)).shown).toEqual({ state: "works-out" });
      await at.core.close();
    },
    60_000,
  );

  test("isn't said to be wrong by one line alone, and the AI has the row's other figures", async () => {
    const at = await checkTotals(route, "en", invoice("en", "1120"), meant, NOT_FOUND);
    const line = lineOf(at, "1120");
    expect(line).not.toHaveProperty("workings");
    expect(line).not.toHaveProperty("sums");
    if (route === "workbook") expect(line?.rowText).toContain("Hours: 12 | Rate: 85");
    await at.core.close();
  }, 60_000);
});

test("a line total whose formula works out is asked with its working, and not its quantity's", async () => {
  const rows = bill("en").map((row, at) =>
    row.map((text, column) =>
      at > 0 && at < 4 && column === 3 ? `${text} =B${at + 1}*C${at + 1}` : text,
    ),
  );
  const at = await checkTotals("workbook", "en", rows, meant, NOT_FOUND);
  expect(lineOf(at, "1740")?.workings).toMatchObject([{ working: "30 × 58", agrees: true }]);
  expect(lineOf(at, "38.5")).not.toHaveProperty("workings");
  expect((await shownOn(at, "en", "1740", "Locker")).shown).toEqual({ state: "works-out" });
  await at.core.close();
}, 60_000);

/** A bill whose line total is wrong, and everything under it added up from that. */
const FOLLOWED: Rows = [
  ["Item", "Quantity", "Unit price", "Amount"],
  ["Shelf", "24", "38.50", "924.00"],
  ["Locker", "30", "58.00", "1,728.00"],
  ["Chair", "90", "19.80", "1,782.00"],
  ["Subtotal", "", "", "4,434.00"],
  ["VAT at 20%", "", "", "886.80"],
  ["Total including VAT", "", "", "5,320.80"],
];
const FOLLOWED_WORDS =
  "Total in words: five thousand three hundred and twenty pounds and eighty pence.";

test.each(["file", "note"] as const)(
  "a total resting on a row marked wrong says so on its card (%s)",
  async (route) => {
    const at = await checkTotals(route, "en", FOLLOWED, meant, {
      ...NOT_FOUND,
      after: [FOLLOWED_WORDS],
    });
    expect(await shownOn(at, "en", "1,728.00", "Locker")).toMatchObject({
      head: WORDS.en.not,
      onWrongRow: false,
    });
    for (const [figure, row] of [
      ["4,434.00", "Subtotal"],
      ["5,320.80", "Total including VAT"],
      ["Total in words", ""],
    ] as const)
      expect(await shownOn(at, "en", figure, row), figure).toMatchObject({
        shown: { state: "works-out" },
        onWrongRow: true,
      });
    await at.core.close();
  },
  60_000,
);

// protects=a page with a bill and a sentence that names a paper and quotes it with words left out is given the rule for each (#5150, #5143); fails_when=one rule pushes the other off the page
test("a page with worked-out figures and a quoted paper has the rules for both", async () => {
  const { core, files, checked, asked } = await checkedFilesCore(
    "Use fell by 14%. It rose again.",
    () => "not found",
  );
  const said = "Sato and Whitfield (2020) write that “use fell … again”.";
  await checked(
    await writeSourceFile(
      files,
      "Quotation.docx",
      wordFile({ body: [paragraph(said), table(bill("en"))].join("") }),
    ),
  );
  expect(asked.sentences).toContain(said);
  for (const rule of ["`workings`", "Words in quotation marks joined by", "says which paper"])
    expect(asked.how[0]).toContain(rule);
  await core.close();
}, 60_000);

describe("a bill corrected in the Note", () => {
  const right = () =>
    checkTotals("note", "en", bill("en"), meant, { ...NOT_FOUND, after: [WORDS.en.after] });
  const RESTING = ["1,740.00", "4,446.00", "889.20", "5,335.20", "Total in words"];

  test("a changed price asks for a new check of all that rests on it, and changed back of none", async () => {
    const at = await right();
    retype(at.client, "58.00", "64.00");
    for (const figure of RESTING)
      expect((await shownOn(at, "en", figure)).shown, figure).toEqual({
        state: "needs-recheck",
        why: "context",
      });
    expect((await shownOn(at, "en", "924.00")).shown).toEqual({ state: "works-out" });

    retype(at.client, "64.00", "58.00");
    for (const figure of RESTING)
      expect((await shownOn(at, "en", figure)).shown, figure).toEqual({ state: "works-out" });
    await at.core.close();
  }, 60_000);

  test("a total that didn't add up settles once the line under it is right", async () => {
    const at = await checkTotals("note", "en", bill("en", { line: "1,728.00" }), meant, NOT_FOUND);
    expect(await shownOn(at, "en", "4,446.00")).toMatchObject({
      head: WORDS.en.not,
      lines: ["The rows above add to 4,434.00; the total says 4,446.00"],
    });
    retype(at.client, "1,728.00", "1,740.00");
    expect(await shownOn(at, "en", "4,446.00")).toMatchObject({
      shown: { state: "works-out" },
      lines: ["The rows above add to 4,446.00"],
      onWrongRow: false,
    });
    await at.core.close();
  }, 60_000);

  test("a figure whose working its AI left unsaid asks for nothing when that changes", async () => {
    const at = await checkTotals("note", "en", bill("en"), () => [], {
      ...NOT_FOUND,
      verdict: "supported",
    });
    retype(at.client, "58.00", "64.00");
    expect((await shownOn(at, "en", "5,335.20")).shown).toEqual({ state: "supported" });
    await at.core.close();
  }, 60_000);
});

// protects=ADR-0022: nothing of a table the User left out of an AI's reading, or that holds a cell they left out, reaches it through a figure worked out from it (#5150); fails_when=the total is given beside the amount in words, or the cell's words are given with another row's total
test.each(["en", "zh-CN"] as const)(
  "a left-out table or cell gives an AI nothing (%s)",
  async (language) => {
    const { after } = WORDS[language];
    const rows = bill(language, { line: "1,728.00" });
    const label = language === "en" ? "Locker" : "储物柜";
    const given = async (leftOut?: LeftOut) => {
      const at = await checkTotals("note", language, rows, none, {
        ...NOT_FOUND,
        after: [after],
        leftOut,
      });
      await at.core.close();
      return at;
    };
    const words = (lines: Drawn[]) => lines.find(({ text }) => text === after);
    const all = await given();
    expect(words(all.lines)?.workings).toMatchObject([{ comesTo: "5,335.20" }]);
    expect(all.pages.join()).toContain(label);

    const besideTable = await given("table");
    expect(besideTable.lines.map(({ text }) => text)).toContain(after);
    expect(JSON.stringify(besideTable.lines)).not.toMatch(/workings|sums/);
    expect(besideTable.pages.join()).not.toContain("5,335.20");

    const besideCell = await given({ cell: label });
    expect(besideCell.lines.map(({ text }) => text)).toContain("4,446.00");
    expect(JSON.stringify(besideCell.lines)).not.toMatch(/workings|sums/);
    expect(besideCell.pages.join()).not.toContain(label);
  },
  90_000,
);

test("a cell left out later leaves the results standing, and is given again once let in", async () => {
  const at = await checkTotals("note", "en", bill("en"), meant, NOT_FOUND);
  const asked = async () => {
    const lines: Drawn[] = [];
    await at.check((line) => {
      lines.push(line);
      return meant(line);
    });
    return lines;
  };
  switchCell(at.client, "Locker", true);
  expect((await shownOn(at, "en", "5,335.20")).shown).toEqual({ state: "works-out" });
  retype(at.client, "58.00", "64.00");
  const without = await asked();
  expect(without.map(({ text }) => text)).toContain("5,335.20");
  expect(JSON.stringify(without)).not.toMatch(/Locker|workings|sums/);

  switchCell(at.client, "Locker", false);
  retype(at.client, "64.00", "58.00");
  retype(at.client, "924.00", "925.00");
  expect((await asked()).find(({ text }) => text === "925.00")?.workings).toHaveLength(1);
  await at.core.close();
}, 90_000);

test("a Note made from a checked file keeps its results", async () => {
  const at = await checkTotals("file", "en", bill("en"), meant, {
    ...NOT_FOUND,
    after: [WORDS.en.after],
  });
  const { core, documentId = "", folderId } = at;
  const made = await core.editFileAsNote({ kind: "file", documentId });
  if (made.kind !== "opened") throw new Error("The file wasn't opened as a Note.");
  const client = await connectToMind(core, made.mind.id);
  const note = { core, mindId: made.mind.id, folderId, client };
  const RESTING = ["Subtotal", "Total including VAT", "Total in words"];
  for (const row of RESTING)
    expect(await shownOn(note, "en", row, row), row).toMatchObject({
      shown: { state: "works-out" },
    });
  retype(client, "58.00", "64.00");
  for (const row of RESTING)
    expect((await shownOn(note, "en", row, row)).shown, row).toEqual({
      state: "needs-recheck",
      why: "context",
    });
  await core.close();
}, 60_000);

// protects=ADR-0022: a table with a left-out cell gives no beside values alongside a total, just as it gives no gaps or workings; fails_when=lineSumsReader returns beside on a table holding a left-out cell
test("a table with a left-out cell gives no beside values alongside a total", () => {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const cell = (name: "tableHeader" | "tableCell", id: string, text: string, leftOut = false) => {
    const para = new Y.XmlElement("paragraph");
    para.setAttribute("id", id);
    if (leftOut) para.setAttribute(INCLUDE_IN_CONTEXT_ATTRIBUTE, false as unknown as string);
    const run = new Y.XmlText();
    run.insert(0, text);
    para.insert(0, [run]);
    const wrap = new Y.XmlElement(name);
    wrap.insert(0, [para]);
    return { wrap, para };
  };
  const header = new Y.XmlElement("tableRow");
  header.insert(0, [
    cell("tableHeader", "h1", "Item").wrap,
    cell("tableHeader", "h2", "Hours").wrap,
    cell("tableHeader", "h3", "Rate").wrap,
    cell("tableHeader", "h4", "Amount").wrap,
  ]);
  const item = cell("tableCell", "c1", "Widget");
  const hours = cell("tableCell", "c2", "12");
  const rate = cell("tableCell", "c3", "85");
  const amount = cell("tableCell", "c4", "1120");
  const body = new Y.XmlElement("tableRow");
  body.insert(0, [item.wrap, hours.wrap, rate.wrap, amount.wrap]);
  const tbl = new Y.XmlElement("table");
  tbl.setAttribute("id", "t1");
  tbl.insert(0, [header, body]);
  blocks.insert(0, [tbl]);

  const verification: Verification = {
    documentId: "doc-1",
    documentName: "Invoice.xlsx",
    pages: { h1: 1, h2: 1, h3: 1, h4: 1, c1: 1, c2: 1, c3: 1, c4: 1 },
    claims: null,
    comments: false,
    workbook: {
      sheet: "Report",
      range: null,
      formulaBlocks: [],
      typedBlocks: ["c2", "c3", "c4"],
      cells: { c1: "Report!A2", c2: "Report!B2", c3: "Report!C2", c4: "Report!D2" },
      checked: 0,
      unsaved: 0,
      unchecked: 0,
      differs: [],
    },
  };
  doc.getMap(MIND_SETTINGS_FIELD).set("verification", verification);

  const line = { element: amount.para, blockId: "c4", text: "1120", from: 0, to: 4, occurrence: 0 };
  expect(lineSumsReader(verification)(line)?.beside).toBe("Hours: 12 | Rate: 85");

  rate.para.setAttribute(INCLUDE_IN_CONTEXT_ATTRIBUTE, false as unknown as string);
  expect(lineSumsReader(verification)(line)?.beside).toBeUndefined();
});
