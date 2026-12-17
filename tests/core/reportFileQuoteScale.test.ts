/**
 * Quotes of one large Document checked as `report_check` checks them ahead (#4392): its text read a
 * part at a time and each quote looked for a window at a time, with a turn between. No stretch
 * holds the main thread for 50 ms, three runs judged by their median, and a 30 MB Document is
 * checked without holding its whole text's match units. Both ways find the same quotes. Their
 * totals, the two ways taking turns, are printed for the pull request's table, never compared:
 * two timings on a shared runner differ by more than either way's cost.
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { joinedTextOf } from "../../src/core/agents/reportFileQuoteMatch";
import { createReportFileQuoteResolver } from "../../src/core/agents/reportFileQuoteResolver";
import { findQuote, lostLigatures } from "../../src/shared/quoteMatch";
import { buildSyntheticLibrary } from "../helpers/conversationFilesScale";
import { libraryOf } from "../helpers/documentText";

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;

const MB = 1024 * 1024;
const RUNS = 3;

const memory = () => {
  const now = process.memoryUsage();
  return now.heapUsed + now.external;
};
const ms = (value: number) => Math.round(value * 10) / 10;
const mb = (bytes: number) => Math.round(bytes / 1024 / 102.4) / 10;
const median = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** Lines `buildSyntheticLibrary` writes in Document `doc`, a tenth, half and nine tenths in, and one it never writes. */
function quotesOf(doc: number, text: string): string[] {
  const zh = doc % 2 === 1;
  const lines = (text.match(/\n/g)?.length ?? 0) + 1;
  const line = (at: number) =>
    zh
      ? `第${at}行：第${at % 97}区的季度指标在复核后上升了百分之${at % 17}`
      : `line ${at}: the quarterly metric for region ${at % 97} rose by ${at % 17} percent after the review`;
  return [
    line(Math.floor(lines / 10)),
    line(Math.floor(lines / 2)),
    line(Math.floor((lines * 9) / 10)),
    line(lines * 10),
  ];
}

it("checks quotes of a 1, 3 and 30 MB Document in short stretches, finding what a whole read finds", {
  timeout: 1_200_000,
}, async () => {
  const sizes = [MB, 3 * MB, 30 * MB];
  const library = await libraryOf(async (core, sourceDir, dataDir) => {
    const built = await buildSyntheticLibrary(core, dataDir, sourceDir, 3, 1, sizes);
    return [...built.documentIds];
  });
  try {
    const { documents } = library;
    for (const [doc, id] of library.ids.entries()) {
      const contentHash = documents.versionNow(id);
      if (!contentHash) throw new Error(`Document ${doc} has no version`);
      const text = joinedTextOf(documents.readUnits(id).units, () => []).joinedText;
      const quotes = quotesOf(doc, text);
      const textChars = text.length;
      const large = sizes[doc] === 30 * MB;

      /** As before: the text read whole, then each quote looked for in all of it. */
      const whole = () => {
        const started = performance.now();
        const joined = joinedTextOf(documents.readUnits(id).units, () => []);
        const options = {
          numbers: joined.numbers,
          lostLigatures: lostLigatures(joined.joinedText),
        };
        const found = quotes.map((quote) => findQuote(joined.joinedText, quote, options) !== null);
        return { ms: performance.now() - started, found };
      };

      /** As `report_check` does now: each quote resolved ahead, read and searched in parts. */
      const inParts = async () => {
        const resolve = createReportFileQuoteResolver({
          lookupFile: () => ({
            kind: "document",
            documentId: id,
            name: `Report ${doc}`,
            contentHash,
            fullRelPath: `Report ${doc}.md`,
          }),
          liveById: new Map([[id, { contentHash }]]),
          usableInScope: () => true,
          notCited: () => false,
          pageTexts: () => {
            throw new Error("The text is read in parts ahead");
          },
          passagesOf: () => [{ passageId: "all", pageFrom: null, pageTo: null, text: "" }],
          citeQuote: (passageId, quote) => ({
            passageId,
            documentId: id,
            documentName: `Report ${doc}`,
            contentHash,
            pageFrom: null,
            pageTo: null,
            location: null,
            quote,
            check: "found",
            checkReason: null,
          }),
          inParts: {
            readUnitsInPages: documents.readUnitsInPages,
            versionNow: documents.versionNow,
          },
        });
        collect();
        const base = memory();
        let peak = 0;
        let longest = 0;
        let turns = 0;
        let last = performance.now();
        const pace = {
          yieldNow: async () => {
            longest = Math.max(longest, performance.now() - last);
            turns += 1;
            if (large && turns % 100 === 0) {
              collect();
              peak = Math.max(peak, memory() - base);
            }
            await nextTurn();
            last = performance.now();
          },
        };
        const started = performance.now();
        for (const quote of quotes) {
          expect(await resolve.ahead({ file: `Report ${doc}.md`, quote }, pace)).toBeNull();
        }
        const total = performance.now() - started;
        longest = Math.max(longest, performance.now() - last);
        const found = quotes.map(
          (quote) => resolve({ file: `Report ${doc}.md`, quote }).kind === "found",
        );
        return { ms: total, longest, turns, peak, found };
      };

      const longest: number[] = [];
      for (let run = 0; run < RUNS; run += 1) {
        const before = !large && run % 2 === 0 ? whole() : null;
        const paged = await inParts();
        const after = large || before ? null : whole();
        const asBefore = before ?? after;
        expect(paged.found).toEqual([true, true, true, false]);
        if (asBefore) {
          expect(asBefore.found).toEqual(paged.found);
        }
        longest.push(paged.longest);
        console.log(
          `[report-file-quote-scale] ${JSON.stringify({
            platform: process.platform,
            textMb: mb(Buffer.byteLength(text, "utf8")),
            quotes: quotes.length,
            run,
            wholeMs: asBefore ? ms(asBefore.ms) : null,
            pagedMs: ms(paged.ms),
            pagedLongestMs: ms(paged.longest),
            turns: paged.turns,
            ...(large && { pagedPeakMb: mb(paged.peak), textChars }),
          })}`,
        );
        if (large) {
          // The text and the Units it is joined from, kept until every quote is found, and a window's units.
          expect(paged.peak).toBeLessThanOrEqual(6 * textChars + 64 * MB);
        }
        collect();
      }
      // One run on a shared runner can stall for reasons of its own: the median of three is judged.
      expect(median(longest)).toBeLessThan(50);
    }
  } finally {
    library.close();
  }
});
