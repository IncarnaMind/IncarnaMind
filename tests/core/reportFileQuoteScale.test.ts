/**
 * Quotes of one large Document checked as `report_check` checks them ahead (#4392): its text read a
 * part at a time and each quote looked for a window at a time, with a turn between. Between two
 * turns it reads no more than about two parts' text from the store, counts ligatures in no more than
 * one stretch and normalises no more than a few windows, and a 30 MB Document is checked without
 * holding its whole text's match units. Both ways find the same quotes. The work between two turns
 * is counted, as that is what keeps a stretch short on any runner; the longest stretch and both
 * ways' totals are printed for the pull request's table, never compared.
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { joinedTextOf } from "../../src/core/agents/reportFileQuoteMatch";
import { createReportFileQuoteResolver } from "../../src/core/agents/reportFileQuoteResolver";
import { findQuote, lostLigatures } from "../../src/shared/quoteMatch";
import { buildSyntheticLibrary } from "../helpers/conversationFilesScale";
import { libraryOf } from "../helpers/documentText";
import { countingReads, mostBetweenYields } from "../helpers/workBetweenYields";

// The characters each window normalises and each stretch of ligature counting reads, as the search
// calls them: the whole read calls neither through these exports.
const work = vi.hoisted(() => ({ normalised: 0, ligatures: 0 }));

vi.mock("../../src/shared/quoteMatch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/quoteMatch")>();
  return {
    ...actual,
    matchUnits: (...args: Parameters<typeof actual.matchUnits>) => {
      work.normalised += args[0].length;
      return actual.matchUnits(...args);
    },
    textUnits: (...args: Parameters<typeof actual.textUnits>) => {
      work.normalised += args[0].length;
      return actual.textUnits(...args);
    },
  };
});

vi.mock("../../src/shared/lostLigatures", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/lostLigatures")>();
  return {
    ...actual,
    ligatureCounts: (...args: Parameters<typeof actual.ligatureCounts>) => {
      const [text, from = 0, to = text.length] = args;
      work.ligatures += to - from;
      return actual.ligatureCounts(...args);
    },
  };
});

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;

const MB = 1024 * 1024;
const RUNS = 3;
/**
 * The most work between two turns, as numbers rather than the code's own sizes, so making a part
 * larger fails here: about two parts of the store's text, one stretch of ligature counting and a
 * few windows of normalising. Each is well under 50 ms on each system CI runs.
 */
const MOST_STORED = 2 * MB;
const MOST_LIGATURES = 1_000_001;
const MOST_NORMALISED = 120_000;

const memory = () => {
  const now = process.memoryUsage();
  return now.heapUsed + now.external;
};
const ms = (value: number) => Math.round(value * 10) / 10;
const mb = (bytes: number) => Math.round(bytes / 1024 / 102.4) / 10;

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
        const most = mostBetweenYields(["stored", "normalised", "ligatures"]);
        const mark = () => {
          most.now.normalised = work.normalised;
          most.now.ligatures = work.ligatures;
          most.mark();
          work.normalised = 0;
          work.ligatures = 0;
        };
        let last = performance.now();
        const pace = {
          yieldNow: async () => {
            longest = Math.max(longest, performance.now() - last);
            mark();
            turns += 1;
            if (large && turns % 100 === 0) {
              collect();
              peak = Math.max(peak, memory() - base);
            }
            await nextTurn();
            last = performance.now();
          },
        };
        work.normalised = 0;
        work.ligatures = 0;
        const started = performance.now();
        await countingReads(
          library.db,
          (characters) => {
            most.now.stored += characters;
          },
          async () => {
            for (const quote of quotes) {
              expect(await resolve.ahead({ file: `Report ${doc}.md`, quote }, pace)).toBeNull();
            }
          },
        );
        const total = performance.now() - started;
        longest = Math.max(longest, performance.now() - last);
        mark();
        const found = quotes.map(
          (quote) => resolve({ file: `Report ${doc}.md`, quote }).kind === "found",
        );
        return { ms: total, longest, turns, peak, found, most: most.most };
      };

      for (let run = 0; run < RUNS; run += 1) {
        const before = !large && run % 2 === 0 ? whole() : null;
        const paged = await inParts();
        const after = large || before ? null : whole();
        const asBefore = before ?? after;
        expect(paged.found).toEqual([true, true, true, false]);
        if (asBefore) {
          expect(asBefore.found).toEqual(paged.found);
        }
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
            mostPerTurn: paged.most,
            ...(large && { pagedPeakMb: mb(paged.peak), textChars }),
          })}`,
        );
        // A part's Units, and the first part's Units read once to learn they are more than one.
        expect(paged.most.stored).toBeLessThanOrEqual(MOST_STORED);
        // One stretch, and the character after it that an "f" at its end is followed by.
        expect(paged.most.ligatures).toBeLessThanOrEqual(MOST_LIGATURES);
        // A window, the last one with the short end folded in, read past its edges, and read again
        // wider where a match needs it.
        expect(paged.most.normalised).toBeGreaterThan(0);
        expect(paged.most.normalised).toBeLessThanOrEqual(MOST_NORMALISED);
        if (large) {
          // The text and the Units it is joined from, kept until every quote is found, and a window's units.
          expect(paged.peak).toBeLessThanOrEqual(6 * textChars + 64 * MB);
        }
        collect();
      }
    }
  } finally {
    library.close();
  }
});
