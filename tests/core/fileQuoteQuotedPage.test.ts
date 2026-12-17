/**
 * A phrase a Passage holds on two of its pages, quoted from a Document's file: cited on the page
 * the quote names, and with the Passage's pages when it names none (#4392).
 */
import { describe, expect, it } from "vitest";
import { resolveReportFileQuote } from "../../src/core/agents/reportFileQuote";
import type { Citation } from "../../src/core/api";

const PHRASE = "The ferry runs twice a day.";
const PAGE_1 = `Summer timetable. ${PHRASE} Tickets are sold on board.`;
const PAGE_2 = `Winter timetable. ${PHRASE} Tickets are sold at the pier.`;

const citation = (passageId: string, quote: string, from: number, to: number): Citation => ({
  documentId: "doc-ferry",
  documentName: "Ferry.pdf",
  passageId,
  contentHash: "h-ferry",
  quote,
  pageFrom: from,
  pageTo: to,
  location: null,
  check: "found",
  checkReason: null,
});

function resolve(quote: string, [first, second] = [PAGE_1, PAGE_2]) {
  const units: { page: number; at: { start: number; end: number } }[] = [];
  const outcome = resolveReportFileQuote(
    { file: "library/Harbour/Ferry.txt", quote },
    {
      lookupFile: () => ({
        kind: "document",
        documentId: "doc-ferry",
        name: "Ferry.pdf",
        contentHash: "h-ferry",
        fullRelPath: "library/Harbour/Ferry.txt",
      }),
      liveById: new Map([["doc-ferry", { name: "Ferry.pdf", contentHash: "h-ferry" }]]),
      usableInScope: () => true,
      notCited: () => false,
      pageTexts: () => [
        { page: 1, kind: "page", text: first, label: null, anchors: null },
        { page: 2, kind: "page", text: second, label: null, anchors: null },
      ],
      passagesOf: () => [
        { passageId: "p-both", text: `${first}\n${second}`, pageFrom: 1, pageTo: 2 },
      ],
      // As the Passage's own check does: a phrase it holds on two pages can't say which one.
      citeQuote: (passageId, given) => citation(passageId, given, 1, 2),
      citeUnit: (passageId, given, page, at) => {
        units.push({ page, at });
        return citation(passageId, given, page, page);
      },
    },
  );
  const cited = outcome.kind === "found" ? outcome.citation : null;
  return { pages: cited && [cited.pageFrom, cited.pageTo], units };
}

describe("a phrase on two pages of one Passage (#4392)", () => {
  // protects=a quote that names its page, with the file's page line or a page mark, is cited on that page and at its place there; fails_when=the page line makes the quote unfound, or it is cited on the Passage's pages or on the first page holding the phrase
  it.each([
    ["the file's page line", `[Page 2]\n${PHRASE}`],
    ["a page mark", `${PHRASE} [p. 2]`],
  ])("cites the page the quote names by %s", (_, quote) => {
    const { pages, units } = resolve(quote);
    expect(pages).toEqual([2, 2]);
    const start = PAGE_2.indexOf(PHRASE);
    expect(units).toEqual([{ page: 2, at: { start, end: start + PHRASE.length } }]);
  });

  // protects=a quote that names no page is cited with the Passage's pages: the quote alone can't say which of the two places was meant, and no page is guessed; fails_when=the first page holding the phrase is cited as if the quote said so
  it("keeps the Passage's pages when the quote names none", () => {
    expect(resolve(PHRASE)).toEqual({ pages: [1, 2], units: [] });
  });

  // protects=a page named where the phrase isn't is no reason to refuse the quote: it is cited as one naming none; fails_when=the quote is refused, or cited on a page that doesn't hold it
  it("keeps the Passage's pages when the named page doesn't hold the phrase", () => {
    expect(resolve(`[Page 3]\n${PHRASE}`)).toEqual({ pages: [1, 2], units: [] });
  });

  // protects=words in brackets that are the Document's own text, like a page line, are quoted as they stand; fails_when=they are taken for the page the quote names and the sentence is not found
  it("finds a sentence whose own words hold a page line", () => {
    const literal = "Enter [Page 2] as the exact identifier.";
    expect(resolve(literal, [`Setup. ${literal}`, "Unrelated text."]).pages).toEqual([1, 2]);
  });

  // protects=a quote found word for word, brackets and all, is that sentence even where the words without the brackets stand on another page; fails_when=the bracketed words are read as a page and the shorter sentence on page 2 is cited
  it("prefers the sentence that holds the bracketed words to the one without them", () => {
    const literal = "Enter [Page 2] as the exact identifier.";
    const [first, second] = [`Setup. ${literal}`, "Then: Enter as the exact identifier."];
    expect(resolve(literal, [first, second])).toEqual({ pages: [1, 2], units: [] });
  });

  // protects=a page line copied on its own line before a sentence names the page, and "[Page 9]" with other words on its line stays the Document's words, in the sentence or at its start; fails_when=those words are taken out too, so the sentence is not found, or a page holding the sentence without them is cited
  it.each([
    ["Enter [Page 9] as the exact identifier.", "holds the sentence", [2, 2]],
    ["Enter [Page 9] as the exact identifier.", "holds it without the bracketed words", null],
    ["[Page 9] is the exact identifier.", "holds the sentence", [2, 2]],
    ["[Page 9] is the exact identifier.", "holds it without the bracketed words", null],
  ])("reads only a whole page line in “%s” when the named page %s", (sentence, holds, pages) => {
    const second = holds === "holds the sentence" ? sentence : sentence.replace("[Page 9] ", "");
    const quote = `[Page 2]\n${sentence}`;
    expect(resolve(quote, ["Unrelated text.", `Setup. ${second}`]).pages).toEqual(pages);
  });
});
