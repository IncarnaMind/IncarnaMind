/**
 * Citation Locations (ADR-0011): a Citation names one Unit, or two
 * consecutive ones of one sheet or Document (a slide, a section, a block of
 * rows or lines), its quote is checked against their text, and its label
 * says where it points, narrowed to the rows or lines the quote covers.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { checkCitation } from "../../src/core/answers/citations";
import { extractUnits } from "../../src/core/documents/formats";
import { lineUnits } from "../../src/core/documents/formats/text";
import { webUnits } from "../../src/core/documents/formats/web";
import { snapshotOf } from "../../src/core/documents/web/snapshot";
import { citationSource } from "../../src/shared/citations";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import {
  citationLocation,
  englishLocation,
  englishPlace,
  locationOf,
  parseRequestedLocation,
  quoteInUnits,
  resolveRequested,
  unitLocation,
} from "../../src/shared/locations";
import type { TextUnit } from "../../src/shared/units";
import { docxOf } from "../helpers/office";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../fixtures/formats/${name}`, import.meta.url)));

const WORKBOOK = await extractUnits("xlsx", fixture("Regional Revenue.xlsx"));
const DECK = await extractUnits("pptx", fixture("Quarterly Research Update.pptx"));
const REVIEW = await extractUnits("docx", fixture("Coastal Flood Risk Review.docx"));
/** A Word file with comments, in English and Chinese (#76). */
const COMMENTED = await extractUnits(
  "docx",
  docxOf([
    { text: "Report", heading: 1 },
    { text: "The survey ran in spring." },
    { text: "Costs", heading: 1 },
    {
      text: "A contingency of 10 per cent is held.",
      comment: {
        text: "Finance has asked to lower the contingency to 8 per cent.",
        author: "Reviewer",
      },
    },
    { text: "运营数据", heading: 1 },
    {
      text: "食材采购统一由区农产品配送中心负责。",
      comment: { text: "配送中心的合同将于2026年12月到期，需提前续签。", author: "王丽华" },
    },
  ]),
);

const SKILLS = "主导过三个品牌的视觉升级，带领五人设计团队。";
const RESUME = await extractUnits(
  "docx",
  new Uint8Array(
    docxOf([
      { text: "示例员工" },
      { text: "" },
      { text: "资深视觉设计师" },
      { text: "7年设计经验，擅长品牌与界面设计。" },
      { text: SKILLS },
      { text: "Figma、Sketch 与 Photoshop。" },
    ]),
  ),
);
const LETTER = await extractUnits(
  "docx",
  new Uint8Array(
    docxOf([
      { text: "Dear team," },
      { text: "Terms", heading: 1 },
      { text: "Payment is due in 30 days." },
    ]),
  ),
);

const units = (all: readonly TextUnit[], from: number, to = from) =>
  all.filter((unit) => unit.page >= from && unit.page <= to);

/** The check, as the core runs it, of a quote in Units `from` to `to` of a Passage over all of them. */
function check(all: readonly TextUnit[], from: number, to: number, quote: string) {
  return checkCitation({
    quote,
    range: { pageFrom: from, pageTo: to },
    passage: { pageFrom: 1, pageTo: all.length },
    documentDeleted: false,
    pages: units(all, from, to),
  });
}

const FOUND = { check: "found", checkReason: null };
const NOT_FOUND = { check: "not-found", checkReason: "quote-not-on-pages" };

describe("The check of a quote in a spreadsheet's rows", () => {
  test("finds the cells' values in reading order, however their numbers are written", () => {
    expect(check(WORKBOOK, 1, 1, "West £350,200 £389,600")).toEqual(FOUND);
    expect(check(WORKBOOK, 1, 1, "West 350200 389600")).toEqual(FOUND);
    expect(check(WORKBOOK, 1, 1, "West 350,200.00 389 600")).toEqual(FOUND);
    expect(check(WORKBOOK, 1, 1, "Change on 2025 -4.2% 1.8%")).toEqual(FOUND);
  });

  test("doesn't find numbers that differ, a sign dropped, a cell skipped, or a paraphrase", () => {
    expect(check(WORKBOOK, 1, 1, "West £350,201 £389,600")).toEqual(NOT_FOUND);
    expect(check(WORKBOOK, 1, 1, "West £35,020 £389,600")).toEqual(NOT_FOUND);
    expect(check(WORKBOOK, 1, 1, "Change on 2025 4.2% 1.8%")).toEqual(NOT_FOUND);
    expect(check(WORKBOOK, 1, 1, "West £389,600")).toEqual(NOT_FOUND);
    expect(check(WORKBOOK, 1, 1, "The West earned £350,200 in Q1")).toEqual(NOT_FOUND);
  });

  test("doesn't find a quote in the wrong Unit, and two Units of different sheets break the rule", () => {
    const leeds = "Northern figures exclude the Leeds office, which reported late.";
    expect(check(WORKBOOK, 2, 2, leeds)).toEqual(FOUND);
    expect(check(WORKBOOK, 1, 1, leeds)).toEqual(NOT_FOUND);
    expect(check(WORKBOOK, 1, 2, leeds)).toEqual({
      check: "not-found",
      checkReason: "too-many-pages",
    });
  });

  test("is labelled with the rows the quote covers, not the whole block, the header left out", () => {
    const block = units(WORKBOOK, 1);
    const quote = "West £350,200 £389,600 £421,800 £466,100 £1,627,700 All regions";
    const location = locationOf(block, quoteInUnits(block, quote));

    expect(location).toEqual({
      kind: "rows",
      sheet: "Revenue",
      from: 7,
      to: 8,
      columns: { from: 0, to: 5 },
    });
    expect(englishLocation(location as never)).toBe("Revenue, rows 7–8");
    // Not found: the rows the record named, within the block, or else the whole block.
    expect(locationOf(block, null, { from: 4, to: 5 })).toMatchObject({ from: 4, to: 5 });
    expect(locationOf(block, null)).toMatchObject({ from: 1, to: 9 });
  });
});

describe("The check of a quote in a deck", () => {
  test("finds a quote from a slide's speaker notes on that slide", () => {
    expect(check(DECK, 3, 3, "Point at the red bar: that is the west.")).toEqual(FOUND);
    expect(check(DECK, 3, 3, "The western region grew fastest")).toEqual(FOUND);
  });

  test("finds a table row written with pipes, and a figure however its thousands are written (#76)", () => {
    expect(check(DECK, 4, 4, "Qualified | 42 | 1,260")).toEqual(FOUND);
    expect(check(DECK, 4, 4, "Qualified 42 1260")).toEqual(FOUND);
    expect(check(DECK, 4, 4, "| Proposal | 17 | 830 |")).toEqual(FOUND);
    expect(check(DECK, 4, 4, "Qualified | 42 | 1,620")).toEqual(NOT_FOUND);
    expect(check(DECK, 4, 4, "Qualified | 1,260")).toEqual(NOT_FOUND);
    expect(check(DECK, 3, 3, "Qualified | 42 | 1,260")).toEqual(NOT_FOUND);
  });

  test("doesn't find a quote on the wrong slide, or reworded", () => {
    expect(check(DECK, 4, 4, "The western region grew fastest")).toEqual(NOT_FOUND);
    expect(check(DECK, 3, 3, "The western region grew the fastest")).toEqual(NOT_FOUND);
    expect(check(DECK, 3, 4, "The western region grew fastest")).toEqual(FOUND);
    expect(check(DECK, 3, 5, "The western region grew fastest")).toEqual({
      check: "not-found",
      checkReason: "too-many-pages",
    });
  });
});

describe("The check of a quote in a Word file's sections", () => {
  const SENSITIVITY =
    "Raising the barrier crest by 40 centimetres halves the expected annual damage";

  test("finds it in its section, and is labelled with the heading it sits under", () => {
    expect(check(REVIEW, 5, 5, SENSITIVITY)).toEqual(FOUND);
    const both = units(REVIEW, 4, 5);
    expect(locationOf(both, quoteInUnits(both, SENSITIVITY))).toEqual({
      kind: "section",
      heading: "2.1 Sensitivity",
    });
  });

  test("doesn't find it in another section, or paraphrased", () => {
    expect(check(REVIEW, 4, 4, SENSITIVITY)).toEqual(NOT_FOUND);
    expect(check(REVIEW, 5, 5, "Raising the crest by 40 cm halves the damage")).toEqual(NOT_FOUND);
  });
});

describe("The check of a quote of a Word comment (#76)", () => {
  const FINANCE = "Finance has asked to lower the contingency to 8 per cent.";
  const CONTRACT = "配送中心的合同将于2026年12月到期，需提前续签。";
  const locationIn = (from: number, quote: string) => {
    const cited = units(COMMENTED, from);
    return locationOf(cited, quoteInUnits(cited, quote));
  };

  test("finds it in the section its mark is in, and names the section and the comment's author", () => {
    expect(check(COMMENTED, 2, 2, FINANCE)).toEqual(FOUND);
    expect(locationIn(2, FINANCE)).toEqual({
      kind: "section",
      heading: "Costs",
      comment: { author: "Reviewer" },
    });
    expect(englishLocation(locationIn(2, FINANCE) as never)).toBe("§ Costs, comment by Reviewer");
    expect(check(COMMENTED, 3, 3, CONTRACT)).toEqual(FOUND);
    expect(locationIn(3, CONTRACT)).toEqual({
      kind: "section",
      heading: "运营数据",
      comment: { author: "王丽华" },
    });
    // The section's own text is no comment.
    expect(locationIn(2, "A contingency of 10 per cent")).toEqual({
      kind: "section",
      heading: "Costs",
    });
  });

  test("doesn't find it in another section, reworded, or with a word left out", () => {
    expect(check(COMMENTED, 1, 1, FINANCE)).toEqual(NOT_FOUND);
    expect(check(COMMENTED, 2, 2, "Finance wants the contingency lowered to 8 per cent.")).toEqual(
      NOT_FOUND,
    );
    expect(check(COMMENTED, 3, 3, "配送中心的合同将于2026年12月到期。")).toEqual(NOT_FOUND);
    expect(check(COMMENTED, 2, 2, CONTRACT)).toEqual(NOT_FOUND);
  });

  test("a model's Location for it, with the comment's words, names its section", () => {
    const resolve = (text: string) =>
      resolveRequested(parseRequestedLocation(text) as never, COMMENTED);
    expect(parseRequestedLocation("§ Costs, comment by Reviewer")).toEqual({
      kind: "section",
      heading: "Costs",
    });
    expect(resolve("§ Costs, comment by Reviewer")).toEqual({ from: 2, to: 2 });
    expect(resolve("§ Costs (comment by Reviewer)")).toEqual({ from: 2, to: 2 });
    expect(resolve("§ Costs, comment")).toEqual({ from: 2, to: 2 });
    expect(resolve("§ 运营数据，王丽华 的批注")).toEqual({ from: 3, to: 3 });
  });
});

describe("The check of a quote in a web page's sections (#261)", () => {
  const ARTICLE = webUnits(
    snapshotOf(
      readFileSync(new URL("../fixtures/web/article.html", import.meta.url), "utf8"),
      "https://encyclopedia.example/wiki/Tea",
      "https://encyclopedia.example/wiki/Tea",
    ).xhtml,
  );
  const locationIn = (from: number, quote: string) => {
    const cited = units(ARTICLE, from);
    return locationOf(cited, quoteInUnits(cited, quote));
  };

  test("finds it in its section, and names the section and the paragraphs it covers", () => {
    const quote = "In the early 17th century, a ship of the Dutch East India Company";
    expect(check(ARTICLE, 2, 2, quote)).toEqual(FOUND);
    expect(locationIn(2, quote)).toEqual({
      kind: "section",
      heading: "History",
      paragraphs: { from: 2, to: 2 },
    });
    const across =
      "brought the first green tea leaves to Amsterdam from China. Tea bushes are pruned";
    expect(englishLocation(locationIn(2, across) as never)).toBe("§ History, ¶\u00a02–3");
    expect(locationIn(1, "After plain water, tea is the most widely consumed drink")).toEqual({
      kind: "section",
      heading: null,
      start: true,
      paragraphs: { from: 1, to: 1 },
    });
    // The heading itself is no paragraph.
    expect(locationIn(2, "History")).toEqual({ kind: "section", heading: "History" });
  });

  test("doesn't find it in another section, or reworded", () => {
    expect(check(ARTICLE, 1, 1, "Tea was first introduced to Portuguese priests")).toEqual(
      NOT_FOUND,
    );
    expect(check(ARTICLE, 2, 2, "Tea was first brought to Portuguese priests")).toEqual(NOT_FOUND);
  });

  test("a model's Location with a paragraph names its section", () => {
    expect(parseRequestedLocation("§ History, ¶ 3")).toEqual({
      kind: "section",
      heading: "History",
    });
    expect(parseRequestedLocation("§ 唐代的茶，第 2 段")).toEqual({
      kind: "section",
      heading: "唐代的茶",
    });
    expect(resolveRequested(parseRequestedLocation("§ History, ¶¶ 2–3") as never, ARTICLE)).toEqual(
      { from: 2, to: 2 },
    );
  });
});

describe("A Word file with and without headings (#1601)", () => {
  const locationIn = (all: readonly TextUnit[], quote: string) => {
    const cited = units(all, 1);
    return locationOf(cited, quoteInUnits(cited, quote));
  };
  const t = (language: "en" | "zh-CN") => (key: MessageKey, params?: MessageParams) =>
    translate(language, key, params);
  const cited = (name: string, all: readonly TextUnit[], quote: string) => ({
    documentName: name,
    location: locationIn(all, quote),
  });

  test("a file with no headings numbers its paragraphs, the empty ones not counted", () => {
    expect(RESUME).toHaveLength(1);
    expect(RESUME[0]?.label).toEqual({ path: [] });
    expect(locationIn(RESUME, SKILLS)).toEqual({
      kind: "section",
      heading: null,
      paragraphs: { from: 4, to: 4 },
    });
    expect(locationIn(RESUME, "资深视觉设计师 7年设计经验，擅长品牌与界面设计。")).toEqual({
      kind: "section",
      heading: null,
      paragraphs: { from: 2, to: 3 },
    });
  });

  test("is cited by its name and paragraph, in English and Chinese, and by its name alone when no paragraph is known", () => {
    const name = "示例简历-设计师 2";
    const where = cited(name, RESUME, SKILLS);
    expect(citationSource(where, t("en")).text).toBe(`${name}, ¶\u00a04`);
    expect(citationSource(where, t("zh-CN")).text).toBe(`${name}，第 4 段`);
    const notFound = cited(name, RESUME.slice(0, 1), "Not in the file at all.");
    expect(citationLocation({ ...notFound, pageFrom: 1, pageTo: 1 })).toBeNull();
    expect(citationSource(notFound, t("zh-CN")).text).toBe(name);
    expect(citationSource(notFound, t("en")).text).toBe(name);
  });

  test("is marked in the prompt only by where it is, never as '§ Start'", () => {
    expect(englishPlace(unitLocation(RESUME[0] as TextUnit))).toBeNull();
    expect(englishPlace(locationIn(RESUME, SKILLS))).toBe("¶\u00a04");
  });

  test("a file with headings is cited from before its first as '§ Start'", () => {
    expect(LETTER.map((unit) => unit.label)).toEqual([
      { path: [], beforeHeading: true },
      { path: ["Terms"] },
    ]);
    const intro = units(LETTER, 1);
    expect(locationOf(intro, quoteInUnits(intro, "Dear team,"))).toEqual({
      kind: "section",
      heading: null,
      start: true,
    });
    expect(englishPlace(unitLocation(LETTER[0] as TextUnit))).toBe("§ Start");
    const terms = units(LETTER, 2);
    expect(locationOf(terms, quoteInUnits(terms, "Payment is due in 30 days."))).toEqual({
      kind: "section",
      heading: "Terms",
    });
  });
});

describe("Lines of a text file", () => {
  test("are labelled with the lines the quote covers", () => {
    const text = Array.from({ length: 140 }, (_, index) => `Entry ${index + 1}: calm.`).join("\n");
    const block = lineUnits(text).filter((unit) => unit.page === 3);
    const ranges = quoteInUnits(block, "Entry 120: calm. Entry 121: calm.");

    expect(locationOf(block, ranges)).toEqual({ kind: "lines", from: 120, to: 121 });
    expect(englishLocation({ kind: "lines", from: 120, to: 134 })).toBe("lines 120–134");
  });
});

describe("A Location as the model writes it", () => {
  test.each(["Dana", "李明", "Dana Kim-Smith", "Dana K.", "发言人 2", "Speaker ?"])(
    "reads a Transcript cue label with speaker %s without losing its time constraint",
    (speaker) => {
      for (const label of [`0:11 ${speaker}`, `[0:11 ${speaker}]`]) {
        expect(parseRequestedLocation(label)).toEqual({
          kind: "time",
          from: 11_000,
          to: 11_000,
          speaker,
        });
      }
    },
  );

  test("keeps Transcript ranges separate from speaker labels and refuses malformed times", () => {
    expect(parseRequestedLocation("[0:07–0:10 Dana]")).toEqual({
      kind: "time",
      from: 7000,
      to: 10_000,
      speaker: "Dana",
    });
    expect(parseRequestedLocation("0:07–0:10")).toEqual({
      kind: "time",
      from: 7000,
      to: 10_000,
    });
    // A name the User gave a Speaker (#138), as its mark carries it: a digit or a bracket first.
    for (const speaker of ["3M rep", "(Client) Dana", "Dana CFO", "王总（客户）"]) {
      expect(parseRequestedLocation(`[0:07 ${speaker}]`)).toEqual({
        kind: "time",
        from: 7000,
        to: 7000,
        speaker,
      });
    }
    for (const label of [
      "Dana",
      "李明",
      "0:99 Dana",
      "0:07–0:99 Dana",
      "0:07–later",
      "0:07 0:10 Dana",
      "0:07\nDana",
    ]) {
      expect(parseRequestedLocation(label)).toBeNull();
    }
  });

  test("is read from its label, its plural, a cell range, or the old page form", () => {
    expect(parseRequestedLocation("p. 4")).toEqual({ kind: "page", from: 4, to: 4 });
    expect(parseRequestedLocation("pp. 4–5")).toEqual({ kind: "page", from: 4, to: 5 });
    expect(parseRequestedLocation("[slide 4]")).toEqual({ kind: "slide", from: 4, to: 4 });
    expect(parseRequestedLocation("slides 3-4")).toEqual({ kind: "slide", from: 3, to: 4 });
    expect(parseRequestedLocation("slide 3 (notes)")).toEqual({ kind: "slide", from: 3, to: 3 });
    expect(parseRequestedLocation("Revenue, rows 12–14")).toEqual({
      kind: "rows",
      sheet: "Revenue",
      from: 12,
      to: 14,
    });
    expect(parseRequestedLocation("rows 2 to 3")).toEqual({
      kind: "rows",
      sheet: null,
      from: 2,
      to: 3,
    });
    expect(parseRequestedLocation("Revenue!A7:F8")).toEqual({
      kind: "rows",
      sheet: "Revenue",
      from: 7,
      to: 8,
    });
    expect(parseRequestedLocation("0:11 Dana, rows 2–3")).toEqual({
      kind: "rows",
      sheet: "0:11 Dana",
      from: 2,
      to: 3,
    });
    expect(parseRequestedLocation("0:11 李明!A2:F3")).toEqual({
      kind: "rows",
      sheet: "0:11 李明",
      from: 2,
      to: 3,
    });
    expect(parseRequestedLocation("§ 2.1 Sensitivity")).toEqual({
      kind: "section",
      heading: "2.1 Sensitivity",
    });
    expect(parseRequestedLocation("lines 120–134")).toEqual({ kind: "lines", from: 120, to: 134 });
    expect(parseRequestedLocation("somewhere")).toBeNull();
  });

  test("names the Units it covers among a Passage's, or none", () => {
    const resolve = (text: string, all: readonly TextUnit[]) =>
      resolveRequested(parseRequestedLocation(text) as never, all);

    expect(resolve("Revenue, rows 7–8", WORKBOOK)).toEqual({ from: 1, to: 1 });
    expect(resolve("Notes, rows 2–3", WORKBOOK)).toEqual({ from: 2, to: 2 });
    expect(resolve("Notes, rows 20–30", WORKBOOK)).toBeNull();
    expect(resolve("§ 2.1 Sensitivity", REVIEW)).toEqual({ from: 5, to: 5 });
    expect(resolve("§ 2.1", REVIEW)).toEqual({ from: 5, to: 5 });
    expect(resolve("§ Results › 2.1 Sensitivity", REVIEW)).toBeNull();
    expect(resolve("§ 2 Results 2.1 Sensitivity", REVIEW)).toEqual({ from: 5, to: 5 });
    expect(resolve("§ Notes", REVIEW)).toEqual({ from: 8, to: 8 });
    // A deck's "page 4" is its slide 4; pages mean nothing in a sheet.
    expect(resolve("p. 4", DECK)).toEqual({ from: 4, to: 4 });
    expect(resolve("p. 4", WORKBOOK)).toBeNull();
  });
});
