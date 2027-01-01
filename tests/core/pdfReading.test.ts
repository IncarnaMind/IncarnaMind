/** What a check reads of a PDF's pages, and what it names as not read (#4992). */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Core, Document } from "../../src/core";
import type { Language } from "../../src/core/language";
import { checkButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import type { NoteState } from "../../src/renderer/src/noteState";
import { evaluateCheck, parseCheckRoot } from "../../src/renderer/src/replyDoc";
import { translate } from "../../src/shared/i18n";
import { verificationOf } from "../../src/shared/verification";
import { checkedFilesCore, resultsIn } from "../helpers/checkedFiles";
import { createTempDataFolder } from "../helpers/core";
import { parseCsv } from "../helpers/csv";
import { writeSourceFile } from "../helpers/documents";
import { buildPdf, type PdfPage } from "../helpers/pdf";
import { PNG, paragraph, picture, wordFile } from "../helpers/word";

/** A report's page: its running title, its text from the top, its footnotes under a rule, and its number. */
const page = (
  number: number,
  title: string,
  lines: readonly string[],
  { notes = [], ...rest }: PdfPage & { notes?: readonly string[] } = {},
): PdfPage => ({
  ...rest,
  drawn: notes.length > 0 ? [{ rule: [72, 140, 220, 140], width: 0.5 }] : [],
  placed: [
    { text: title, x: 72, y: 760, size: 9 },
    ...lines.map((text, index) => ({ text, x: 72, y: 720 - index * 14, size: 11 })),
    ...notes.map((text, index) => ({ text, x: 72, y: 126 - index * 11, size: 8 })),
    { text: String(number), x: 300, y: 40, size: 9 },
  ],
});

const WORDS = {
  en: {
    title: "Harbour report 2025",
    contents: ["Contents", "Traffic ........ 2", "Money ........ 3", "Works ........ 4"],
    traffic: [
      "Traffic",
      "The ferry carried 412,000 passengers in 2025. Dredging took 42% of the",
      "annual capital spend, and the council paid the rest of the bill1 from its",
    ],
    note: "1 Spend is counted in the year in which it was paid.",
    money: ["reserves in March.", "Money", "The harbour earned 9,470 pounds from moorings."],
    works: ["Works", "Every freight van used the north ramp."],
    asked: [
      "Harbour report 2025",
      "Contents",
      "Traffic",
      "The ferry carried 412,000 passengers in 2025.",
      "Dredging took 42% of the annual capital spend, and the council paid the rest of the bill1 from its reserves in March.",
      "1 Spend is counted in the year in which it was paid.",
      "Money",
      "The harbour earned 9,470 pounds from moorings.",
      "Works",
      "Every freight van used the north ramp.",
    ],
    over: "Dredging took",
    onFirst:
      "Dredging took 42% of the annual capital spend, and the council paid the rest of the bill1 from its ",
    notRead: { page: "Not read: page 5", record: "page 5; 1 picture not looked at" },
  },
  "zh-CN": {
    title: "港口年度报告",
    contents: ["目录", "客运情况……2", "收入情况……3", "工程情况……4"],
    traffic: [
      "客运情况",
      "2025年渡轮共运送旅客41.2万人次。疏浚工程占全年资本支出的42%，其余部分由市政",
      "府在三月份从储备资金中支付，并且在年底之前向全体居民公布了这项工程的全部费用",
    ],
    note: "1 支出按付款所在年度计算。",
    money: ["和验收结果。", "收入情况", "港口的泊位收入为9470万元。"],
    works: ["工程情况", "所有货车都使用北侧坡道。"],
    asked: [
      "港口年度报告",
      "目录",
      "客运情况",
      "2025年渡轮共运送旅客41.2万人次。",
      "疏浚工程占全年资本支出的42%，其余部分由市政府在三月份从储备资金中支付，并且在年底之前向全体居民公布了这项工程的全部费用和验收结果。",
      "1 支出按付款所在年度计算。",
      "收入情况",
      "港口的泊位收入为9470万元。",
      "工程情况",
      "所有货车都使用北侧坡道。",
    ],
    over: "疏浚工程占",
    onFirst:
      "疏浚工程占全年资本支出的42%，其余部分由市政府在三月份从储备资金中支付，并且在年底之前向全体居民公布了这项工程的全部费用",
    notRead: { page: "未读取：第 5 页", record: "第 5 页; 1 张图片未查看" },
  },
} as const;

const reportOf = (language: Language) => {
  const { title, contents, traffic, note, money, works } = WORDS[language];
  return buildPdf([
    page(1, title, contents),
    page(2, title, traffic, { notes: [note] }),
    page(3, title, money),
    page(4, title, works, { image: true }),
    { image: true },
  ]);
};

/** A file's check as its card shows it. */
const viewOf = async (core: Core, { id }: Document, folderId: string) => {
  const checkDoc = await core.readCheckDoc({ kind: "file", documentId: id });
  if (!checkDoc) throw new Error("The file has no check.");
  const parsed = parseCheckRoot(checkDoc.state);
  return evaluateCheck(parsed, {
    headings: true,
    verification: verificationOf(parsed.doc),
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId,
  });
};

const shownOf = (state: NoteState | null, language: Language) => {
  if (!state) throw new Error("Nothing was checked.");
  const button = checkButtonOf(
    { state, running: null, asked: null, waiting: false, justChecked: false, wholeCheck: true },
    (key, params) => translate(language, key, params),
    language,
  );
  if (!button) throw new Error("No button.");
  return button;
};

describe.each(["en", "zh-CN"] as const)("a PDF's pages in its check, %s", (language) => {
  const words = WORDS[language];

  // protects=#4992: a sentence that runs over a page's end is asked whole and stands on its first page, above that page's footnote, while page numbers, a running title after its first page and contents lines aren't asked, headings are; fails_when=half a sentence is asked, a footnote or a running title gets into it, a page number is asked as a claim, or a heading isn't
  test("each sentence is asked whole, and nothing that is the page's own", async () => {
    const { core, files, checked, asked } = await checkedFilesCore(
      words.asked.join("\n\n"),
      () => "supported",
    );
    const { check } = await checked(await writeSourceFile(files, "Report.pdf", reportOf(language)));
    expect(asked.sentences).toEqual(words.asked);

    const made = verificationOf(check.doc);
    const whole = resultsIn(check).find(({ sentence }) => sentence.startsWith(words.over));
    const block = check.blocks.toArray().find((each) => String(each).includes(words.over));
    const id = block instanceof Y.XmlElement ? String(block.getAttribute("id")) : "";
    expect(whole).toBeDefined();
    expect(made?.pages[id]).toBe(2);
    const text = block instanceof Y.XmlElement ? String(block.get(0)).replace(/<[^>]*>/gu, "") : "";
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    await core.saveCheckRecord(check.targetId);
    const csv = readdirSync(out).find((name) => name.endsWith(".csv")) ?? "";
    const recorded = parseCsv(readFileSync(join(out, csv), "utf8")).map((row) => row[1]);
    expect(new Set(recorded.filter((each) => each?.startsWith(words.over)))).toEqual(
      new Set([words.asked.find((each) => each.startsWith(words.over))]),
    );
    expect(text.slice(0, made?.overPages?.[id])).toMatch(new RegExp(`${words.onFirst}$`, "u"));
  });

  // protects=#4992: a page with no text keeps the card and the button from saying all is supported and is named with its number, a large picture is named in other words and takes nothing away, and the record and the Note say the same; fails_when=the page goes unnamed, the card says all is supported beside it, or a picture alone takes that away
  test("a page without text is named, and a picture in other words", async () => {
    const { core, files, coast, checked } = await checkedFilesCore(
      words.asked.join("\n\n"),
      () => "supported",
    );
    await core.updateSettings({ user: { language } });
    const whole = await checked(await writeSourceFile(files, "Report.pdf", reportOf(language)));
    const { health, state } = await viewOf(core, whole.document, coast.id);
    expect(health.notFound).toEqual([]);
    expect(health.unreadPlaces?.map(({ kind, page }) => [kind, page])).toEqual([["page", 5]]);
    const shown = shownOf(state, language);
    expect(shown.tone).toBe("neutral");
    expect(shown.title).toContain(words.notRead.page);

    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const record = await core.saveCheckRecord(whole.check.targetId);
    if (record.status !== "saved") throw new Error(record.status);
    const csv = readdirSync(out).find((name) => name.endsWith(".csv")) ?? "";
    expect(parseCsv(readFileSync(join(out, csv), "utf8"))).toContainEqual([
      translate(language, "unreadPlaces.heading"),
      words.notRead.record,
    ]);

    const pictured = await checked(
      await writeSourceFile(
        files,
        "Pictured.pdf",
        buildPdf([page(1, words.title, words.works, { image: true })]),
      ),
    );
    expect(verificationOf(pictured.check.doc)?.unread).toEqual({
      pages: [],
      pictures: [{ page: 1, words: "" }],
      places: [],
    });
    const other = await viewOf(core, pictured.document, coast.id);
    expect(other.health.unreadPlaces).toEqual([]);
    expect(shownOf(other.state, language).tone).toBe("success");
  });
});

// The test's PDF reads "…" back as "⋯".
const packed = (text: string) => text.replace(/\s+/gu, "").replaceAll("⋯", "…");

const CONTENTS = {
  en: {
    figures: {
      two: ["Total revenue ........ 412", "Net income ........ 95"],
      four: [
        "Total revenue ........ 412",
        "Other income ........ 18",
        "Costs ........ 335",
        "Net income ........ 95",
      ],
      heads: ["Total revenue", "Costs", "Net income"],
      small: ["Staff ........ 3", "Ferries ........ 2", "Quays ........ 4"],
      smallHeads: ["Quays", "Staff", "Depots", "Ferries"],
    },
    list: [
      "Contents",
      "Traffic ........ 1",
      "Money in and out ........ 2",
      "Works ........ 3",
      "Staff ........ 4",
    ],
    heads: ["Traffic", "Income", "Works", "Staff"],
    front: ["Harbour report", "A word from the chair", "Who we are"],
    between: [
      "Contents",
      "Traffic ........ 1",
      "Vans ........ 64",
      "Works ........ 3",
      "Staff ........ 4",
    ],
    amount: "Vans ........ 64",
  },
  "zh-CN": {
    figures: {
      two: ["营业收入……412", "净利润……95"],
      four: ["营业收入……412", "其他收益……18", "营业成本……335", "净利润……95"],
      heads: ["营业收入", "营业成本", "净利润"],
      small: ["员工人数……3", "渡轮数量……2", "码头数量……4"],
      smallHeads: ["码头数量", "员工人数", "仓库数量", "渡轮数量"],
    },
    list: ["目录", "客运情况……1", "收入与支出……2", "工程情况……3", "员工情况……4"],
    heads: ["客运情况", "收入情况", "工程情况", "员工情况"],
    front: ["港口年度报告", "主席致辞", "关于我们"],
    between: ["目录", "客运情况……1", "货车数量……64", "工程情况……3", "员工情况……4"],
    amount: "货车数量……64",
  },
} as const;

describe.each(["en", "zh-CN"] as const)(
  "a line that ends in a number after dots, %s",
  (language) => {
    const { figures, list, heads, front, between, amount } = CONTENTS[language];
    const sheet = (lines: readonly string[], number?: number): PdfPage => ({
      placed: [
        ...lines.map((text, index) => ({ text, x: 72, y: 720 - index * 14, size: 11 })),
        ...(number === undefined ? [] : [{ text: String(number), x: 300, y: 40, size: 9 }]),
      ],
    });
    const askedOf = async (pages: readonly PdfPage[]) => {
      const { files, checked, asked } = await checkedFilesCore("Trips rose.", () => "supported");
      await checked(await writeSourceFile(files, "Report.pdf", buildPdf([...pages])));
      return packed(asked.sentences.join("\n"));
    };

    // protects=#4992: a figure after dots is asked, also where its label heads a later page; fails_when=a statement's line is taken for a contents entry and left out in silence
    test.each([
      [
        "two lines whose labels head the next pages",
        figures.two,
        figures.heads.filter((_, at) => at !== 1),
      ],
      ["a statement of four lines", figures.four, figures.heads],
      ["figures small enough to be pages", figures.small, figures.smallHeads],
    ])("a figure is asked: %s", async (_, lines, headings) => {
      const asked = await askedOf([sheet(lines), ...headings.map((heading) => sheet([heading]))]);
      for (const line of lines) expect(asked).toContain(packed(line));
    });

    // protects=#4992: a sentence that begins with a figure on its own line at a page's top is asked with it, and a page's own number isn't; fails_when=the figure is taken for a page number and left out in silence
    test("a figure on its own line at a page's top is asked with its sentence", async () => {
      const rest = language === "en" ? "vans used the north ramp." : "辆货车使用北侧坡道。";
      const asked = await askedOf([sheet(["412", rest], 1), sheet([rest], 2)]);
      expect(asked).toBe(packed(`412${rest}${rest}`));
    });

    // protects=#4992: a contents list isn't asked, by the numbers its pages print or by one shift where they print none, an entry worded otherwise than its heading included; fails_when=an entry is asked, or a figure among the entries isn't
    test.each([
      ["with printed page numbers", true],
      ["without them", false],
    ])("a contents list after a front matter isn't asked, %s", async (_, numbered) => {
      const pagesWith = (lines: readonly string[]) => [
        ...front.map((line) => sheet([line])),
        sheet(lines),
        ...heads.map((heading, index) => sheet([heading], numbered ? index + 1 : undefined)),
      ];
      const asked = await askedOf(pagesWith(list));
      expect(asked).toContain(packed(list[0]));
      for (const line of list.slice(1)) expect(asked).not.toContain(packed(line));

      const withFigure = await askedOf(pagesWith(between));
      expect(withFigure).toContain(packed(amount));
      expect(withFigure).not.toContain(packed(between[1]));
    });
  },
);

describe("the pictures no check reads", () => {
  // protects=#4992: a Word file's picture large enough to hold a chart is named by the words beside it, and a small one or one shown twice isn't; fails_when=a logo is named, or a chart isn't
  test("a Word file's large picture is named, a logo isn't", async () => {
    const { files, checked } = await checkedFilesCore("Trips rose.", () => "supported");
    const large = { size: [400, 220] as [number, number] };
    const { check } = await checked(
      await writeSourceFile(
        files,
        "Charts.docx",
        wordFile({
          body: [
            paragraph(picture("rIdLogo", "Logo")),
            paragraph("Trips rose."),
            paragraph(picture("rIdChart", "Chart", large)),
            paragraph("Tolls fell."),
            paragraph(picture("rIdBand", "Band", large)),
            paragraph(picture("rIdBand", "Band", large)),
          ].join(""),
          media: Object.fromEntries(
            ["Logo", "Chart", "Band"].map((name) => [
              `rId${name}`,
              { name: `media/${name}.png`, data: PNG },
            ]),
          ),
        }),
      ),
    );
    expect(verificationOf(check.doc)?.unread).toEqual({
      pages: [],
      pictures: [{ page: null, words: "Trips rose." }],
    });
  });
});
