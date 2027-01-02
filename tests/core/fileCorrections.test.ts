/** "Copy corrections" (#4992): what the card of a checked file puts on the clipboard. */
import { describe, expect, test } from "vitest";
import type { Document } from "../../src/core";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { docxOf } from "../helpers/office";
import { buildPdf } from "../helpers/pdf";
import { plainDeck } from "../helpers/pptx";
import { note, noteMark, run, table, wordFile } from "../helpers/word";

const WORDS = {
  en: {
    wrong: "The ferry carried 421,000 passengers in 2025.",
    change: { replace: "421,000", with: "412,000" },
    missing: "Every freight van used the north ramp.",
    broken: [
      "Every freight van that crossed the river in the winter used the",
      "north ramp, and the council paid for its repairs.",
    ],
    whole:
      "1. Page 1\nNow: Every freight van that crossed the river in the winter used the north ramp, and the council paid for its repairs.\nNot found in the Documents checked",
    right: "The harbour has 42 moorings.",
    facts: "The ferry carried 412,000 passengers in 2025. The harbour has 42 moorings.",
    heading: "Traffic",
    head: ["Station", "Passengers"],
    row: "North pier",
    total: "Total",
    corrections: ([first, second]: readonly (string | null)[], last?: string) =>
      [
        "Corrections: Report",
        `1. ${first ? `${first}\n` : ""}Now: The ferry carried 421,000 passengers in 2025.\nWrite: The ferry carried 412,000 passengers in 2025.\nSource: Harbour facts, ¶ 1`,
        `2. ${second}\nNow: Every freight van used the north ramp.\nNot found in the Documents checked`,
        ...(last ? [last] : []),
      ].join("\n\n"),
    places: { pdf: ["Page 1", "Page 2"], deck: ["Slide 1", "Slide 2"] },
    under: "Under “Traffic”",
    cells: [
      "Sheet “Plan”, cell B2\nNow: North pier — Passengers: 421000\nNot found in the Documents checked",
      "Sheet “Plan”, cell B3\nTotal · Passengers: saved 423,000, worked out 421,000",
    ],
    tableRow: [
      "1. Now: North pier — 421; 7\nNot found in the Documents checked",
      "1 not checked yet",
    ],
    notRead: "Not read: page 3",
    kept: "Corrections: Report\n\n1. Now: The ferry carried 421,000 passengers in 2025.\nContradicted\nSource: Kept inside its Folder",
  },
  "zh-CN": {
    wrong: "2025年渡轮共运送旅客42.1万人次。",
    change: { replace: "42.1万", with: "41.2万" },
    missing: "所有货车都使用北侧坡道。",
    broken: ["所有货车在整个冬季都使用北侧坡道，市政府在三月份", "支付了坡道的全部维修费用。"],
    whole:
      "1. 第 1 页\n原文：所有货车在整个冬季都使用北侧坡道，市政府在三月份支付了坡道的全部维修费用。\n未在核对的文档中找到",
    right: "港口共有42个泊位。",
    facts: "2025年渡轮共运送旅客41.2万人次。港口共有42个泊位。",
    heading: "客运情况",
    head: ["站点", "旅客"],
    row: "北码头",
    total: "合计",
    corrections: ([first, second]: readonly (string | null)[], last?: string) =>
      [
        "更正：Report",
        `1. ${first ? `${first}\n` : ""}原文：2025年渡轮共运送旅客42.1万人次。\n改为：2025年渡轮共运送旅客41.2万人次。\n来源：Harbour facts，第 1 段`,
        `2. ${second}\n原文：所有货车都使用北侧坡道。\n未在核对的文档中找到`,
        ...(last ? [last] : []),
      ].join("\n\n"),
    places: { pdf: ["第 1 页", "第 2 页"], deck: ["第 1 张幻灯片", "第 2 张幻灯片"] },
    under: "“客运情况”部分",
    cells: [
      "工作表“Plan”，B2 单元格\n原文：北码头 — 旅客: 421000\n未在核对的文档中找到",
      "工作表“Plan”，B3 单元格\n合计 · 旅客：保存的是 423,000，重新计算为 421,000",
    ],
    tableRow: ["1. 原文：北码头 — 421; 7\n未在核对的文档中找到", "1 句未核对"],
    notRead: "未读取：第 3 页",
    kept: "更正：Report\n\n1. 原文：2025年渡轮共运送旅客42.1万人次。\n与文档矛盾\n来源：仅在所在文件夹内使用",
  },
} as const;

describe.each(["en", "zh-CN"] as const)("a checked file's corrections, %s", (language) => {
  const words = WORDS[language];
  const setup = async () => {
    const files = await checkedFilesCore(words.facts, (text) =>
      text.includes(words.change.replace)
        ? { verdict: "contradicted", change: words.change }
        : text.startsWith(words.total)
          ? "unread"
          : text === words.right || text === words.heading
            ? "supported"
            : "not found",
    );
    await files.core.updateSettings({ user: { language } });
    return files;
  };
  const targetOf = async (
    { core }: Awaited<ReturnType<typeof setup>>,
    { id }: Document,
  ): Promise<string> => {
    const check = await core.readCheckDoc({ kind: "file", documentId: id });
    if (!check) throw new Error("The file has no check.");
    return check.targetId;
  };

  const correctionsOf = async (name: string, data: Uint8Array) => {
    const files = await setup();
    const { document } = await files.checked(await writeSourceFile(files.files, name, data));
    return (await files.core.fileCorrections(await targetOf(files, document))).text;
  };

  // protects=#4992: whoever holds a PDF's source gets each line that needs a look with its page, the whole corrected sentence or what is wrong, its source and what wasn't read; fails_when=a line, its page or its source is missing, a supported line is listed, or a page without text is passed over in silence
  test("a PDF's lines stand with their pages, and the page that wasn't read is named", async () => {
    const lines = (each: readonly string[]) =>
      language === "en" ? { lines: [...each] } : { chineseLines: [...each] };
    const text = await correctionsOf(
      "Report.pdf",
      buildPdf([lines([words.wrong, words.right]), lines([words.missing]), { image: true }]),
    );
    const [first, second] = words.places.pdf;
    expect(text).toBe(words.corrections([first, second], words.notRead));
  });

  // protects=a PDF that names its own pages is quoted by those names, as a Citation to it is (#5040); fails_when=the corrections give the page's place in the file
  test("a page is named as the PDF prints it", async () => {
    const lines = (each: string) =>
      language === "en" ? { lines: [each] } : { chineseLines: [each] };
    const text = await correctionsOf(
      "Report.pdf",
      buildPdf([lines(words.wrong), lines(words.missing)], {
        pageLabels: [
          { page: 1, style: "r" },
          { page: 2, style: "D", start: 1 },
        ],
      }),
    );
    const named = language === "en" ? ["Page i", "Page 1"] : ["第 i 页", "第 1 页"];
    expect(text).toBe(words.corrections(named));
  });

  // protects=a page without text is named as the PDF prints it, and by its place in the file where the PDF names none (#5040); fails_when=the line gives a printed page's place in the file, or a page of that name is another
  test("a page that wasn't read is named as the PDF prints it", async () => {
    const line = language === "en" ? { lines: [words.missing] } : { chineseLines: [words.missing] };
    const text = await correctionsOf(
      "Report.pdf",
      buildPdf([{ image: true }, line, { image: true }], {
        pageLabels: [
          { page: 1, style: "r" },
          { page: 2, style: "D", start: 1 },
        ],
      }),
    );
    expect(text).toContain(language === "en" ? "Not read: pages i and 2" : "未读取：第 i 和 2 页");
  });

  // protects=#4992: a sentence that runs over a page's end is copied whole, with the page it begins on; fails_when=half of it is copied, or the next page is named
  test("a sentence over two pages stands whole, with its first page", async () => {
    const pages = words.broken.map((line) =>
      language === "en" ? { lines: [line] } : { chineseLines: [line] },
    );
    const text = await correctionsOf("Report.pdf", buildPdf(pages));
    expect(text.split("\n\n").slice(1)).toEqual([words.whole]);
  });

  // protects=#4992: a deck's lines are found by their slide and a Word file's by the heading above; fails_when=a slide or a heading is missing or another's
  test("a deck's lines stand with their slides, a Word file's with the heading above", async () => {
    const deck = plainDeck([{ lines: [words.wrong, words.right] }, { lines: [words.missing] }]);
    expect(await correctionsOf("Report.pptx", deck)).toBe(words.corrections(words.places.deck));
    const word = docxOf([
      { text: words.wrong },
      { text: words.heading, heading: 1 },
      { text: words.right },
      { text: words.missing },
    ]);
    expect(await correctionsOf("Report.docx", word)).toBe(words.corrections([null, words.under]));
  });

  // protects=#4992: a Word table's row is one line, read as the card reads it, and only a row the check never reached is said not to be checked; fails_when=a checked row's other cells count as not checked, or a footnote's number leaves a mark in the words
  test("a Word file's table row stands once, and a row still waiting is counted once", async () => {
    const file = wordFile({
      footnotes: note("footnote", 2, [words.right]),
      body: table([
        [words.row, `${run("421")}${noteMark("footnote", 2)}`, "7"],
        [words.total, "530", "9"],
      ]),
    });
    const text = await correctionsOf("Report.docx", file);
    expect(text.split("\n\n").slice(1)).toEqual(words.tableRow);
  });

  // protects=#4992: a workbook's figures and formulas are listed together by cell, a figure with its row and column; fails_when=a formula's result is missing or a cell is named without its sheet
  test("a workbook's figures and formulas stand with their cells", async () => {
    const book = new WorkbookBuilder();
    book
      .sheet("Plan")
      .text("A1", words.head[0])
      .text("B1", words.head[1])
      .text("C1", words.heading)
      .text("D1", words.heading)
      .text("E1", words.heading)
      .text("A2", words.row)
      .number("B2", 421000)
      .text("C2", words.right)
      .text("D2", words.right)
      .text("E2", words.right)
      .text("A3", words.total)
      .formula("B3", "SUM(B2:B2)", 423000);
    const text = await correctionsOf("Report.xlsx", book.xlsx());
    for (const entry of words.cells) expect(text).toContain(entry);
  });

  // protects=#4992 #4050: words copied out of the app never carry what a Folder keeps inside; fails_when=the source's name, its words or the change taken from it is in the text
  test("a source kept inside its Folder gives neither its name, its words nor the change", async () => {
    const files = await setup();
    const { document } = await files.checked(
      await writeSourceFile(files.files, "Report.docx", docxOf([{ text: words.wrong }])),
    );
    const { core } = files;
    const source = (await core.listDocuments()).find(({ name }) =>
      name.startsWith("Harbour facts"),
    );
    if (!source) throw new Error("The source is gone.");
    const folder = await core.createLibraryGroup({ name: "Private", description: "" });
    await core.updateLibraryGroup(folder.id, {
      name: folder.name,
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(source.id, folder.id);
    expect(await core.fileCorrections(await targetOf(files, document))).toEqual({
      text: words.kept,
    });
  });
});
