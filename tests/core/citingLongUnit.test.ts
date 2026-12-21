/**
 * Citing a quote in a plain-text file kept as one very long Unit (#4595): the quote is matched near
 * its Passage, or the place already known, and the whole Unit is read a window at a time only when
 * it isn't there. What is counted is the text the matching is given, which fails on any runner
 * where the whole Unit is matched at once; the Citation is the one the whole Unit gives.
 */
import { describe, expect, it, vi } from "vitest";
import { createCiting } from "../../src/core/answers/citing";
import { lineUnits } from "../../src/core/documents/formats/text";
import { buildPassages, type PageText } from "../../src/core/documents/passages";

const work = vi.hoisted(() => ({
  total: 0,
  largest: 0,
  /** What `matchUnits` read afresh, kept for no next quote. */
  fresh: 0,
  /** Where each long read started: its first characters. */
  starts: [] as string[],
}));

vi.mock("../../src/shared/quoteMatch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/quoteMatch")>();
  const count = (text: string) => {
    work.total += text.length;
    work.largest = Math.max(work.largest, text.length);
    if (text.length >= 10_000) work.starts.push(text.slice(0, 60));
  };
  return {
    ...actual,
    findQuote: (...args: Parameters<typeof actual.findQuote>) => {
      count(args[0]);
      return actual.findQuote(...args);
    },
    matchUnits: (...args: Parameters<typeof actual.matchUnits>) => {
      count(args[0]);
      work.fresh += args[0].length;
      return actual.matchUnits(...args);
    },
    textUnits: (...args: Parameters<typeof actual.textUnits>) => {
      count(args[0]);
      return actual.textUnits(...args);
    },
  };
});

/** Most text matched for one Citation of a quote near its known place: a few windows, not the Unit. */
const MOST_NEAR = 200_000;
/** Most text matched at once while a quote is looked for in all of the Unit. */
const MOST_AT_ONCE = 120_000;
const LENGTH = 1_200_000;

const MARKER = "Shore power at Berth Nine reached 511 vessels, a record for the port.";

/** One line of numbered sentences, about `length` long, with `placed` written at their places. */
function oneLine(length: number, placed: readonly (readonly [number, string])[]): string {
  let text = "";
  for (let n = 0; text.length < length; n++) {
    text += `The harbour board met on day ${n} and agreed the berth fees for the coming year. `;
  }
  for (const [at, words] of placed) {
    text = `${text.slice(0, at)} ${words} ${text.slice(at)}`;
  }
  return text.trim();
}

/** Citing in `units`, as the Passage holding `holding`, or as one Passage of page 1 that is `own`. */
function citingOf(units: readonly PageText[], holding: string, own?: string) {
  const passage = own
    ? { text: own, pageFrom: 1, pageTo: 1 }
    : buildPassages(units).find((each) => each.text.includes(holding));
  if (!passage) throw new Error(`No Passage holds "${holding}"`);
  const citing = createCiting({
    search: async () => [],
    citationSource: (passageId) => ({
      passageId,
      documentId: "doc",
      documentName: "berths.txt",
      documentKind: "text",
      contentHash: "hash",
      pageFrom: passage.pageFrom,
      pageTo: passage.pageTo,
      text: passage.text,
      documentDeleted: false,
      notCited: false,
      citedBy: null,
      yourNoteAt: null,
    }),
    pageTexts: (_id, _hash, from, to) =>
      units.filter(
        (unit) =>
          (from === null || (unit.page ?? 0) >= from) && (to === null || (unit.page ?? 0) <= to),
      ),
  });
  citing.keepMatching("doc", "hash", { lostLigatures: false });
  return { citing, passage };
}

function measured<T>(run: () => T) {
  work.total = 0;
  work.largest = 0;
  work.fresh = 0;
  work.starts = [];
  const value = run();
  return { value, ...work };
}

const shown = (citation: ReturnType<ReturnType<typeof createCiting>["citeQuote"]>) =>
  citation && {
    check: citation.check,
    checkReason: citation.checkReason,
    pageFrom: citation.pageFrom,
    pageTo: citation.pageTo,
    location: citation.location,
    quote: citation.quote,
  };

const FOUND = {
  check: "found",
  checkReason: null,
  pageFrom: 1,
  pageTo: 1,
  location: { kind: "lines", from: 1, to: 1 },
};

describe("citing a quote in a one-line text kept as one Unit (#4595)", () => {
  // protects=a quote whose place is known, or that stands in its own Passage, is matched near it, not over the whole Unit (#4595); fails_when=the Citation matches all of a long Unit at once
  it("matches a quote near its Passage or its known place, not over the whole Unit", () => {
    const text = oneLine(LENGTH, [[Math.floor(LENGTH * 0.9), MARKER]]);
    const units = lineUnits(text);
    expect(units).toHaveLength(1);
    const { citing, passage } = citingOf(units, MARKER);
    const inUnit = text.indexOf(MARKER);
    const inPassage = passage.text.indexOf(MARKER);
    const at = { start: inUnit, end: inUnit + MARKER.length };
    const span = { start: inPassage, end: inPassage + MARKER.length };

    for (const [name, run] of [
      ["citeUnit", () => citing.citeUnit("p", MARKER, 1, at)],
      ["citeQuote", () => citing.citeQuote("p", MARKER)],
      ["citeQuote with its span", () => citing.citeQuote("p", MARKER, span)],
    ] as const) {
      const { value, total } = measured(run);
      expect(shown(value), name).toEqual({ ...FOUND, quote: MARKER });
      expect(total, name).toBeLessThanOrEqual(MOST_NEAR);
    }
  });

  // protects=a quote found nowhere near its Passage is looked for in all of the Unit a window at a time, so a long Unit never runs out of memory (#4595); fails_when=the whole Unit is matched at once
  it("looks for a quote not in its Passage in all of the Unit a window at a time", () => {
    const elsewhere = "Shore power at Berth Two reached 97 vessels in the first year.";
    const text = oneLine(LENGTH, [
      [Math.floor(LENGTH * 0.1), elsewhere],
      [Math.floor(LENGTH * 0.9), MARKER],
    ]);
    const { citing } = citingOf(lineUnits(text), MARKER);
    for (const [quote, expected] of [
      [elsewhere, { ...FOUND, quote: elsewhere }],
      [
        "Shore power at Berth Ten reached 512 vessels.",
        {
          ...FOUND,
          check: "not-found",
          checkReason: "quote-not-on-pages",
          quote: "Shore power at Berth Ten reached 512 vessels.",
        },
      ],
    ] as const) {
      const { value, largest } = measured(() => citing.citeQuote("p", quote));
      expect(shown(value), quote).toEqual(expected);
      expect(largest, quote).toBeLessThanOrEqual(MOST_AT_ONCE);
    }
  });

  // protects=a quote that stands in its Passage and again before or after it, or across the Passage's edge, cites as the whole Unit does (#4595); fails_when=the place near the Passage gives another answer than the whole Unit's
  it("cites a quote that also stands elsewhere in the Unit as the whole Unit does", () => {
    const at = Math.floor(LENGTH * 0.5);
    for (const second of [Math.floor(LENGTH * 0.1), Math.floor(LENGTH * 0.9)]) {
      const text = oneLine(LENGTH, [
        [at, MARKER],
        [second, MARKER],
      ]);
      const { citing, passage } = citingOf(lineUnits(text), MARKER);
      const inPassage = passage.text.indexOf(MARKER);
      expect(shown(citing.citeQuote("p", MARKER))).toEqual({ ...FOUND, quote: MARKER });
      expect(
        shown(citing.citeQuote("p", MARKER, { start: inPassage, end: inPassage + MARKER.length })),
      ).toEqual({ ...FOUND, quote: MARKER });
    }
    const text = oneLine(LENGTH, [[at, MARKER]]);
    const units = lineUnits(text);
    const { passage } = citingOf(units, MARKER);
    const start = text.indexOf(passage.text);
    const across = text.slice(start - 40, start + 40);
    const { citing } = citingOf(units, MARKER);
    expect(shown(citing.citeQuote("p", across))).toEqual({ ...FOUND, quote: across });
  });

  // protects=a Passage whose words stand more than once in its Unit, as a log's do, is not taken at its first place: the quote is looked for in all of the Unit from its start (#4595); fails_when=a repeated Passage's first place is looked near first
  it("looks in all of the Unit when the Passage's words stand there more than once", () => {
    const line = "INFO berth 9 shore power connected for vessel MSC Aurora. ";
    const text = (line.repeat(Math.ceil(LENGTH / line.length)) + MARKER).trim();
    const units = lineUnits(text);
    expect(units).toHaveLength(1);
    const { citing, passage } = citingOf(units, "INFO berth 9");
    expect(text.indexOf(passage.text)).not.toBe(text.lastIndexOf(passage.text));
    const { value, largest } = measured(() => citing.citeQuote("p", MARKER));
    expect(shown(value)).toEqual({ ...FOUND, quote: MARKER });
    expect(largest).toBeLessThanOrEqual(MOST_AT_ONCE);

    const logged = "The duty officer closed the harbour log for the night.";
    const twice = oneLine(LENGTH, [
      [Math.floor(LENGTH * 0.5), logged],
      [Math.floor(LENGTH * 0.7), logged],
      [Math.floor(LENGTH * 0.95), MARKER],
    ]);
    const repeated = citingOf(lineUnits(twice), logged, logged).citing;
    const read = measured(() => repeated.citeQuote("p", MARKER));
    expect(shown(read.value)).toEqual({ ...FOUND, quote: MARKER });
    expect(read.starts[0]).toBe(twice.slice(0, 60));
  });

  // protects=in a long Unit whose Location depends on where the quote is (lines), a quote standing twice cites its first place, as the whole Unit gives it (#4595); fails_when=the place near the Passage is cited over the first
  it("cites the first place in a long Unit of several lines", () => {
    const filler = "The harbour board agreed the berth fees for the coming year at its meeting.";
    const lines = Array.from({ length: 20_000 }, (_, n) => `${n + 1}: ${filler}`);
    lines[2] = MARKER;
    lines[15_000] = MARKER;
    const unit: PageText = {
      page: 1,
      kind: "lines",
      label: { from: 1, to: lines.length },
      text: lines.join("\n"),
      anchors: null,
    };
    const { citing, passage } = citingOf([unit], `15000: ${filler}\n${MARKER}`);
    const { value, largest } = measured(() => citing.citeQuote("p", MARKER));
    expect(shown(value)).toEqual({
      ...FOUND,
      location: { kind: "lines", from: 3, to: 3 },
      quote: MARKER,
    });
    expect(largest).toBeLessThanOrEqual(MOST_AT_ONCE);
    const inPassage = passage.text.indexOf(MARKER);
    expect(
      shown(citing.citeQuote("p", MARKER, { start: inPassage, end: inPassage + MARKER.length })),
    ).toEqual({ ...FOUND, location: { kind: "lines", from: 15_001, to: 15_001 }, quote: MARKER });
  });

  // protects=on a long scanned page a quote standing twice is checked at its first place, unsure words there included, as the whole Unit gives it (#4595); fails_when=the place near the Passage is checked instead
  it("checks a quote standing twice on a long scanned page at its first place", () => {
    const after = "Harbour log closed for the night.";
    const text = oneLine(LENGTH, [
      [Math.floor(LENGTH * 0.1), MARKER],
      [Math.floor(LENGTH * 0.9), `${after} ${MARKER}`],
    ]);
    const nine = text.indexOf("Nine");
    const unit: PageText = {
      page: 1,
      kind: "page",
      label: { scan: { reader: "test", unsure: [[nine, nine + 4]] } },
      text,
      anchors: null,
    };
    const own = text.slice(text.indexOf(after) - 300, text.indexOf(after) + 300);
    const { citing } = citingOf([unit], after, own);
    expect(shown(citing.citeQuote("p", MARKER))).toMatchObject({
      check: "cant-check",
      checkReason: "unsure-word",
      quote: MARKER,
    });
  });

  // protects=in long sheet rows a quote standing twice cites its first row, as the whole Unit gives it (#4595); fails_when=the row near the Passage is cited over the first
  it("cites the first row of a quote standing twice in long sheet rows", () => {
    const rows = Array.from(
      { length: 20_000 },
      (_, n) => `${n + 1}\tThe harbour board agreed the berth fees for the coming year.`,
    );
    rows[2] = `3\t${MARKER}`;
    rows[15_000] = `15001\t${MARKER}`;
    const unit: PageText = {
      page: 1,
      kind: "rows",
      label: { sheet: "Berths", from: 1, to: rows.length, rows: rows.map((_, n) => n + 1) },
      text: rows.join("\n"),
      anchors: null,
    };
    const { citing } = citingOf([unit], "", `${rows[14_999]}\n${rows[15_000]}`);
    expect(shown(citing.citeQuote("p", MARKER))).toEqual({
      ...FOUND,
      location: { kind: "rows", sheet: "Berths", from: 3, to: 3, columns: { from: 1, to: 1 } },
      quote: MARKER,
    });
  });

  // protects=a Unit whose reading is kept is searched whole, so the next quote reads that reading again rather than the Unit afresh (#4595); fails_when=a quote not in a Unit of 190,000 characters reads every window of it on every call
  it("looks for a quote in a Unit of 190,000 characters in the reading kept from the one before", () => {
    const text = oneLine(190_000, [[95_000, MARKER]]);
    const { citing } = citingOf(lineUnits(text), MARKER);
    const missing = "Shore power at Berth Ten reached 512 vessels.";
    citing.citeQuote("p", missing);
    const { value, fresh } = measured(() => citing.citeQuote("p", missing));
    expect(shown(value)).toEqual({
      ...FOUND,
      check: "not-found",
      checkReason: "quote-not-on-pages",
      quote: missing,
    });
    expect(fresh).toBeLessThan(1_000);
  });
});
