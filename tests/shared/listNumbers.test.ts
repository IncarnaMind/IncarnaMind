/**
 * The numbers Word draws before its paragraphs, in the text a file is read as (#5023): a quote is
 * found with them, without them or with some of them, never with another number, and they are no
 * figures.
 */
import { describe, expect, test } from "vitest";
import { quoteAsIn } from "../../src/core/answers/quoteAsIn";
import { shinglesOf } from "../../src/core/documents/textShingles";
import { comparePlainTextVersions } from "../../src/core/versions/textCompare";
import { readFigures } from "../../src/shared/figures";
import { withListNumber, withoutListNumbers } from "../../src/shared/listNumbers";
import { quoteAsDrawn } from "../../src/shared/numberedQuotes";
import {
  findQuote,
  findQuoteInPages,
  matchAt,
  matchUnits,
  type TextPiece,
} from "../../src/shared/quoteMatch";
import { quoteInText } from "../../src/shared/quoteWindows";
import { sectionMatches } from "../../src/shared/sectionNames";

const ENGLISH = [
  withListNumber("5.1", "The Customer shall pay each invoice within 30 days."),
  withListNumber("5.2", "The Supplier may charge interest at 4% a year."),
  withListNumber("(a)", "Interest runs from the due date."),
  "No other charge applies.",
].join("\n");
const CHINESE = [
  withListNumber("第五条", "付款方式"),
  withListNumber("（一）", "甲方应在验收后30日内支付合同总价的60%。"),
  withListNumber("（二）", "余款于质保期满后支付。"),
].join("\n");

const found = (text: string, quote: string) => {
  const ranges = findQuote(text, quote);
  return ranges?.map(({ start, end }) => text.slice(start, end)) ?? null;
};
const shown = (text: string) => text.replaceAll("\u205f", " ");

describe("a quote of numbered clauses", () => {
  test.each([
    ["with its number", "5.2 The Supplier may charge interest at 4% a year.", 0],
    ["without it", "The Supplier may charge interest at 4% a year.", 4],
  ])("is found %s", (_, quote, skipped) => {
    const at = ENGLISH.indexOf("5.2") + skipped;
    expect(findQuote(ENGLISH, quote)).toEqual([
      { start: at, end: ENGLISH.indexOf("a year.") + "a year.".length },
    ]);
  });

  test.each([
    [
      "every number",
      "5.1 The Customer shall pay each invoice within 30 days. 5.2 The Supplier may charge interest",
    ],
    [
      "none",
      "The Customer shall pay each invoice within 30 days. The Supplier may charge interest",
    ],
    [
      "only the first",
      "5.1 The Customer shall pay each invoice within 30 days.\nThe Supplier may charge interest",
    ],
    [
      "only the second",
      "shall pay each invoice within 30 days.\n\n5.2 The Supplier may charge interest",
    ],
  ])("across two clauses is found with %s", (_, quote) => {
    const words = found(ENGLISH, quote);
    expect(words).toHaveLength(1);
    expect(words?.[0]).toMatch(
      /invoice within 30 days\.\n5\.2\u205fThe Supplier may charge interest$/,
    );
  });

  test.each([
    "第五条 付款方式",
    "第五条付款方式",
    "付款方式",
    "（一）甲方应在验收后30日内支付合同总价的60%。",
    "甲方应在验收后30日内支付合同总价的60%。",
    "支付合同总价的60%。（二）余款于质保期满后支付。",
    "支付合同总价的60%。余款于质保期满后支付。",
  ])("in Chinese is found as “%s”", (quote) => {
    expect(found(CHINESE, quote)).toHaveLength(1);
  });

  test.each([
    [ENGLISH, "5.3 The Supplier may charge interest at 4% a year."],
    [ENGLISH, "within 30 days. 5.4 The Supplier may charge interest at 4% a year."],
    [ENGLISH, "The Supplier may charge interest at 5.2% a year."],
    [CHINESE, "第六条 付款方式"],
    [CHINESE, "支付合同总价的60%。（三）余款于质保期满后支付。"],
    [withListNumber("15.2", "Terms apply."), "5.2 Terms apply."],
    [withListNumber("5.2", "Terms apply."), "2 Terms apply."],
    [withListNumber("第十五条", "付款方式"), "五条 付款方式"],
  ])("with another number is not found: %#", (text, quote) => {
    expect(findQuote(text, quote)).toBeNull();
  });

  test("is found over two Units and in a long text's window, with and without the number", () => {
    const [one = "", ...rest] = ENGLISH.split("\n");
    const pages: TextPiece[][] = [[{ text: one }], [{ text: rest.join("\n") }]];
    const long = `${"Definitions apply throughout. ".repeat(6000)}\n${ENGLISH}`;
    for (const number of ["", "5.2 "]) {
      const quote = `within 30 days. ${number}The Supplier may charge interest`;
      expect(findQuoteInPages(pages, quote)).not.toBeNull();
      const ranges = quoteInText(long, quote, {});
      expect(ranges?.map(({ start, end }) => long.slice(start, end)).join()).toContain(
        "5.2\u205fThe Supplier",
      );
    }
  });

  test("that leaves words out between them holds each number as a number", () => {
    const quote = "5.1 The Customer shall pay each invoice … 5.2 The Supplier may charge interest";
    const units = [{ page: 1, text: ENGLISH, kind: "section" as const, label: null }];
    const stored = quoteAsIn(units, quote, {});
    expect(shown(stored)).toBe(quote);
    expect(readFigures(stored)).toEqual([]);
    expect(quoteAsDrawn(units, stored)).toBe(
      "The Customer shall pay each invoice … The Supplier may charge interest",
    );
  });

  // protects=a quote that isn't there is told at once however many clauses repeat its words; fails_when=each number passed over doubles the search
  test("that isn't there is refused without trying each way past the numbers again", () => {
    const text = Array.from({ length: 60 }, () => withListNumber("1", "1")).join("\n");
    let read = 0;
    const units = matchUnits(text);
    expect(
      matchAt(units, `${Array(60).fill("1 1").join(" ")}X`.toLowerCase(), 0, () => read++),
    ).toBe(-1);
    expect(read).toBeLessThan(1_000_000);
  });
});

describe("a clause's number", () => {
  test("is no figure of its sentence, in English or Chinese", () => {
    const values = (text: string) => readFigures(text).map((figure) => figure.value);
    expect(values(ENGLISH)).toEqual(values(withoutListNumbers(ENGLISH)));
    expect(values(CHINESE)).toEqual(values(withoutListNumbers(CHINESE)));
    expect(values(withListNumber("5.2", "8 vessels called in May."))).toEqual(
      values("8 vessels called in May."),
    );
  });

  test("is left out when a figure couldn't be told from it", () => {
    expect(withListNumber("1,234", "Vessels")).toBe("Vessels");
    expect(withListNumber("4%", "Vessels")).toBe("Vessels");
    expect(shown(withListNumber("第十二条", "违约责任"))).toBe("第十二条 违约责任");
  });
});

describe("a file read with its numbers", () => {
  const pagesOf = (text: string) => [{ page: 1, text, kind: "section" as const, label: null }];

  test("is compared by its words, with a version read without the numbers and with one read with them", () => {
    const before = withoutListNumbers(ENGLISH);
    expect(comparePlainTextVersions(pagesOf(before), pagesOf(ENGLISH)).changes).toBe(0);
    const later = ENGLISH.replace("4%", "5%");
    expect(comparePlainTextVersions(pagesOf(before), pagesOf(later)).changes).toBe(1);
    const renumbered = ENGLISH.replace("5.2\u205f", "5.3\u205f");
    expect(comparePlainTextVersions(pagesOf(ENGLISH), pagesOf(renumbered)).changes).toBe(0);
  });

  // protects=#5023: one clause added near the top of a contract whose clauses Word numbers is one change, whichever version holds the numbers; fails_when=the clauses after it, which only have another number, count as changed
  test.each([
    {
      number: (at: number) => `${at}.`,
      part: (at: number) => `${at}.1`,
      clauses: [
        ["Payment", "The Customer shall pay each invoice within 30 days."],
        ["Interest", "The Supplier may charge interest at 4% a year."],
        ["Term", "This agreement runs for three years."],
        ["Notices", "Notices are sent by post."],
        ["Law", "The law of Scotland applies."],
      ],
      added: ["Delivery", "Goods are delivered to the Customer's yard."],
    },
    {
      number: (at: number) => `第${"一二三四五六"[at - 1]}条`,
      part: () => "（一）",
      clauses: [
        ["付款方式", "甲方应在验收后30日内支付合同总价的60%。"],
        ["逾期利息", "逾期付款的，按年利率4%计收利息。"],
        ["合同期限", "本合同有效期为三年。"],
        ["通知", "通知以邮寄方式送达。"],
        ["适用法律", "本合同适用中华人民共和国法律。"],
      ],
      added: ["交货", "货物送至甲方仓库。"],
    },
  ])("has one change when one clause was added ($added)", ({ number, part, clauses, added }) => {
    const pages = (sections: readonly (readonly string[])[]) =>
      sections.map(([heading = "", text = ""], index) => ({
        page: index + 1,
        text: `${withListNumber(number(index + 1), heading)}\n${withListNumber(part(index + 1), text)}`,
        kind: "section" as const,
        label: null,
      }));
    const plain = (of: ReturnType<typeof pages>) =>
      of.map((page) => ({ ...page, text: withoutListNumbers(page.text) }));
    const before = pages(clauses);
    const after = pages([...clauses.slice(0, 1), added, ...clauses.slice(1)]);
    for (const earlier of [before, plain(before)]) {
      const { rows, changes } = comparePlainTextVersions(earlier, after);
      expect(changes).toBe(1);
      expect(rows.filter((row) => row.changed)).toMatchObject([
        { left: null, right: { parts: [{ change: "added", text: added.join("\n") }] } },
      ]);
    }
    expect(shinglesOf(before)).toEqual(shinglesOf(plain(before)));
  });

  test.each([
    [["5.2\u205fInterest"], ["5.2 Interest", "Interest", "5.2"], ["5", "5.3", "5.3 Interest"]],
    [
      ["第五条\u205f付款方式", "（一）\u205f首期款"],
      ["（一） 首期款", "首期款", "第五条 付款方式 › （一） 首期款", "付款方式 › 首期款"],
      ["付款方式", "（二） 首期款"],
    ],
  ])("has its section found by number, by name and by both", (path, names, others) => {
    const unit = { page: 1, text: "", kind: "section" as const, label: { path } };
    expect(names.filter((name) => !sectionMatches(unit, name))).toEqual([]);
    expect(others.filter((name) => sectionMatches(unit, name))).toEqual([]);
  });
});
