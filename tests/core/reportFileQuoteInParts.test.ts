/**
 * A file quote resolved ahead of `report_check`'s verdicts reads its Document a part at a time and
 * searches it a window at a time, giving other work a turn between windows (#4392). The version
 * it read is the one searched to the end: a newer version, the Document deleted or the Check
 * stopped during a turn ends the search at once, never with a verdict from part of the text.
 */
import { describe, expect, it } from "vitest";
import { createReportFileQuoteResolver } from "../../src/core/agents/reportFileQuoteResolver";
import type { Citation } from "../../src/core/api";
import type { UnitsInPages } from "../../src/core/documents/unitsInPages";
import { QUOTE_WINDOW } from "../../src/shared/quoteWindows";

const QUOTE = "the quarterly ledger closed with a surplus of 4,120 crowns";
const PAGES = 6;

/** Pages of sentences found nowhere else, the quote on the last. */
const units = Array.from({ length: PAGES }, (_, index) => {
  const page = index + 1;
  let text = "";
  for (let line = 0; text.length < QUOTE_WINDOW * 0.8; line += 1) {
    text += `Line ${line} of page ${page} names the river and the mill. `;
  }
  return { page, text: page === PAGES ? `${text}In the end ${QUOTE}.` : text };
});
const passages = units.map(({ page, text }) => ({
  passageId: `p${page}`,
  pageFrom: page,
  pageTo: page,
  text,
}));

type During = { stop?: true; version?: string | null };

/** A resolver over one Document at version "v1", and what happens at its `turn`th turn. */
function resolverWith(at: { turn: number; happens: During } | null, read?: UnitsInPages) {
  const state: { version: string | null; stopped: boolean } = { version: "v1", stopped: false };
  const seen = { turns: 0, cited: [] as string[], pageTexts: 0 };
  const resolve = createReportFileQuoteResolver({
    lookupFile: () => ({
      kind: "document",
      documentId: "d1",
      name: "Ledger",
      contentHash: "v1",
      fullRelPath: "Ledger.txt",
    }),
    liveById: new Map([["d1", { name: "Ledger", contentHash: "v1" }]]),
    usableInScope: () => true,
    notCited: () => false,
    pageTexts: () => {
      seen.pageTexts += 1;
      return units;
    },
    passagesOf: () => passages,
    citeQuote: (passageId, quote): Citation | null => {
      seen.cited.push(passageId);
      const passage = passages.find((each) => each.passageId === passageId);
      if (!passage?.text.includes(quote)) return null;
      return {
        passageId,
        documentId: "d1",
        documentName: "Ledger",
        contentHash: "v1",
        pageFrom: passage.pageFrom,
        pageTo: passage.pageTo,
        location: null,
        quote,
        check: "found",
        checkReason: null,
      };
    },
    inParts: {
      readUnitsInPages: async () => read ?? { kind: "read", contentHash: "v1", units },
      versionNow: () => state.version,
    },
  });
  const pace = {
    yieldNow: async () => {
      seen.turns += 1;
      if (at && seen.turns === at.turn) {
        if (at.happens.stop) state.stopped = true;
        if (at.happens.version !== undefined) state.version = at.happens.version;
      }
    },
    stopped: () => state.stopped,
  };
  return { resolve, pace, seen };
}

const REF = { file: "Ledger.txt", quote: QUOTE };

describe("a file quote resolved in parts (#4392)", () => {
  // protects=a quote at the end of a long Document is found ahead, with a turn between its windows, and asking for it then reads nothing more (#4392); fails_when=the search runs whole without a turn or the asked quote reads the text again
  it("is found with turns between windows, and asking for it reads nothing again", async () => {
    const { resolve, pace, seen } = resolverWith(null);
    expect(await resolve.ahead(REF, pace)).toBeNull();
    expect(seen.turns).toBeGreaterThanOrEqual(PAGES * 0.8 - 1);
    expect(resolve(REF)).toMatchObject({ kind: "found", citation: { passageId: `p${PAGES}` } });
    expect(seen.pageTexts).toBe(0);
  });

  // protects=a newer version of the Document kept during a turn of the search ends it as changed, with no Citation made from the version read (#4392); fails_when=the search goes on in the old text and reports it found
  it("ends as changed when a newer version is kept during a turn", async () => {
    const { resolve, pace, seen } = resolverWith({ turn: 2, happens: { version: "v2" } });
    expect(await resolve.ahead(REF, pace)).toBeNull();
    expect(resolve(REF)).toEqual({ kind: "changed", document: "Ledger", documentId: "d1" });
    expect({ turns: seen.turns, cited: seen.cited }).toEqual({ turns: 2, cited: [] });
  });

  // protects=the Document deleted during a turn of the search ends it as removed (#4392); fails_when=a deleted Document's quote is reported found or changed
  it("ends as removed when the Document is deleted during a turn", async () => {
    const { resolve, pace, seen } = resolverWith({ turn: 2, happens: { version: null } });
    expect(await resolve.ahead(REF, pace)).toBeNull();
    expect(resolve(REF)).toEqual({ kind: "document-removed" });
    expect(seen.cited).toEqual([]);
  });

  // protects=a Check stopped during a turn ends the search at once with no outcome kept (#4392); fails_when=the search runs on after the stop, or keeps an outcome from part of the text
  it("ends at once, keeping nothing, when the Check is stopped during a turn", async () => {
    const { resolve, pace, seen } = resolverWith({ turn: 2, happens: { stop: true } });
    expect(await resolve.ahead(REF, pace)).toBe("stopped");
    expect({ turns: seen.turns, cited: seen.cited }).toEqual({ turns: 2, cited: [] });
  });

  // protects=a version that moved on while its text was read is never searched (#4392); fails_when=text of another version is searched as the version asked for
  it("ends as changed when the text read is of another version", async () => {
    for (const read of [
      { kind: "changed" },
      { kind: "read", contentHash: "v2", units },
    ] satisfies UnitsInPages[]) {
      const { resolve, pace, seen } = resolverWith(null, read);
      expect(await resolve.ahead(REF, pace)).toBeNull();
      expect(resolve(REF)).toEqual({ kind: "changed", document: "Ledger", documentId: "d1" });
      expect({ turns: seen.turns, cited: seen.cited }).toEqual({ turns: 0, cited: [] });
    }
  });
});
