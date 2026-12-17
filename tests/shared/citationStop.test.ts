import { describe, expect, test } from "vitest";
import { CITATION_NODE, type CitationCheck, type CitationLocation } from "../../src/core/api";
import type { NodeJSON } from "../../src/shared/blockJson";
import {
  citationBackstep,
  citationsBeforeTheStop,
  citedAttributesCover,
  placeCitationsInBlocks,
} from "../../src/shared/citationStop";
import { comparableSentence, INLINE_NODE, sentenceSpans } from "../../src/shared/sentences";

const cite = (id: string): NodeJSON => ({ type: CITATION_NODE, attrs: { id } });
const text = (words: string, marks?: NodeJSON["marks"]): NodeJSON => ({
  type: "text",
  text: words,
  ...(marks && { marks }),
});

/** A Block's content as one line: each Citation as [id]. */
const read = (content: readonly NodeJSON[]) =>
  content
    .map((node) => (node.type === "text" ? node.text : `[${String(node.attrs?.id)}]`))
    .join("");

const place = (...content: NodeJSON[]) => read(citationsBeforeTheStop(content).content);

describe("how far back from the end of a sentence a Citation goes", () => {
  // protects=a new Citation of a sentence goes before its closing punctuation, after the Citations there, and before a Citation already after the stop rather than after it, in English and Chinese; fails_when=it goes after the stop, or after the Citation that stands after it.
  test.each([
    ["Revenue rose.", 1],
    ["Revenue rose. ", 2],
    [`Revenue rose ${INLINE_NODE}${INLINE_NODE}.`, 1],
    [`Revenue rose.${INLINE_NODE}${INLINE_NODE}`, 3],
    [`Revenue rose. ${INLINE_NODE}${INLINE_NODE}`, 4],
    [`He said “Revenue rose.”${INLINE_NODE}`, 3],
    ["Revenue rose", 0],
    ["收入增长了。", 1],
    [`收入增长了${INLINE_NODE}。`, 1],
    [`收入增长了。${INLINE_NODE}${INLINE_NODE}`, 3],
    [`收入增长了！ ${INLINE_NODE}`, 3],
  ] as const)("%j goes back %i", (words, back) => {
    expect(citationBackstep(words)).toBe(back);
  });

  // protects=an inline node that ends a sentence with no stop, or follows a colon, is the sentence's own word and a Citation goes after it; fails_when=a Citation goes before a figure or a footnote that ends a sentence.
  test.each([
    [`Revenue was ${INLINE_NODE}`, 0],
    [`Note: ${INLINE_NODE}`, 0],
    [`Revenue rose; ${INLINE_NODE}`, 0],
  ] as const)("%j goes back %i", (words, back) => {
    expect(citationBackstep(words)).toBe(back);
  });
});

describe("Citations after a sentence's stop", () => {
  // protects=a Citation an AI wrote after the stop stands before it, after those there, in English and Chinese, whatever spaces were around it; fails_when=it stays after the stop, or leaves a gap after it.
  test.each([
    [
      "with a space",
      [text("Revenue rose in May. "), cite("a"), text(" Costs fell.")],
      "Revenue rose in May[a]. Costs fell.",
    ],
    [
      "with none",
      [text("Revenue rose in May."), cite("a"), text(" Costs fell.")],
      "Revenue rose in May[a]. Costs fell.",
    ],
    [
      "after one before it",
      [text("Revenue rose in May "), cite("a"), text(". "), cite("b")],
      "Revenue rose in May [a][b].",
    ],
    [
      "two together",
      [text("Revenue rose in May. "), cite("a"), cite("b")],
      "Revenue rose in May[a][b].",
    ],
    [
      "two apart",
      [text("Revenue rose in May. "), cite("a"), text(" "), cite("b"), text(" Costs fell.")],
      "Revenue rose in May[a][b]. Costs fell.",
    ],
    [
      "in Chinese",
      [text("五月收入增长了。"), cite("a"), text("六月成本下降了。"), cite("b")],
      "五月收入增长了[a]。六月成本下降了[b]。",
    ],
    [
      "in Chinese, with spaces",
      [text("五月收入增长了。 "), cite("a"), cite("b")],
      "五月收入增长了[a][b]。",
    ],
    ["a question", [text("Did revenue rise? "), cite("a")], "Did revenue rise[a]?"],
    [
      "inside a quotation's end",
      [text("He said “revenue rose.” "), cite("a")],
      "He said “revenue rose[a].”",
    ],
  ] as const)("%s", (_name, content, written) => {
    expect(place(...content)).toBe(written);
  });

  // protects=a Citation inside the next sentence, the one that starts a paragraph, one across a line break, one after a colon, and one nothing says is new stay where they are; fails_when=a Citation that belongs to the next sentence, or one the User put there, is pulled back or moved.
  test.each([
    ["inside the next sentence", [text("Revenue rose. Then "), cite("a"), text(" costs fell.")]],
    ["at the start", [cite("a"), text(" Revenue rose.")]],
    ["across a line break", [text("Revenue rose."), { type: "hardBreak" }, cite("a")]],
    ["after a colon", [text("Note: "), cite("a")]],
    ["before the stop", [text("Revenue rose "), cite("a"), text(".")]],
    ["with no stop", [text("Revenue rose "), cite("a")]],
  ] as const)("%s", (_name, content) => {
    expect(citationsBeforeTheStop(content).content).toEqual(content);
  });

  // protects=only the Citations moves() names move, so one the Note already had after its stop stays; fails_when=a Citation that was in the Note is moved by a later write.
  test("a Citation `moves` doesn't name stays after the stop", () => {
    const content = [text("Revenue rose. "), cite("old"), text(" "), cite("new")];
    const { content: placed } = citationsBeforeTheStop(content, {
      moves: (node) => node.attrs?.id === "new",
    });
    expect(read(placed)).toBe("Revenue rose[new]. [old]");
  });

  // protects=a Citation that repeats one its sentence holds is dropped, and not one only the next sentence holds; fails_when=a Passage is cited twice in one sentence, or a repeat across sentences is dropped.
  test("a repeat is dropped", () => {
    const repeats = (a: NodeJSON, b: NodeJSON) => a.attrs?.id === b.attrs?.id;
    const same = citationsBeforeTheStop(
      [text("Revenue rose in May "), cite("a"), cite("b"), text(". "), cite("a"), cite("b")],
      { repeats },
    );
    expect(read(same.content)).toBe("Revenue rose in May [a][b].");
    expect(same.dropped.map((node) => node.attrs?.id)).toEqual(["a", "b"]);

    const next = citationsBeforeTheStop(
      [text("Revenue rose "), cite("a"), text(". Costs fell. "), cite("a")],
      { repeats },
    );
    expect(read(next.content)).toBe("Revenue rose [a]. Costs fell[a].");
    expect(next.dropped).toEqual([]);
  });

  // protects=a new Citation that repeats one the Note already had in its sentence is taken out wherever it stands, one after the stop that repeats any in its sentence too, and a Citation the agent wrote twice before the stop, or one the Note had, stays; fails_when=a Passage is cited twice in one sentence by an add, a Citation of the Note is removed, or the words around a removed one are left with a gap.
  test("a repeat of the sentence's own Citation goes, the Note's Citations never", () => {
    const repeats = (a: NodeJSON, b: NodeJSON) => a.attrs?.id === b.attrs?.id;
    const added = (id: string): NodeJSON => ({ type: CITATION_NODE, attrs: { id, added: true } });
    const moves = (node: NodeJSON) => node.attrs?.added === true;

    // A new Citation that repeats the Note's own, before it, after it or past the stop, goes.
    for (const content of [
      [text("Revenue rose "), added("a"), cite("a"), text(".")],
      [text("Revenue rose "), cite("a"), text(" and costs fell "), added("a"), text(".")],
      [text("Revenue rose "), cite("a"), text(". "), added("a")],
    ]) {
      const result = citationsBeforeTheStop(content, { repeats, moves });
      expect(result.dropped).toHaveLength(1);
      expect(result.content.filter((node) => node.type === CITATION_NODE)).toHaveLength(1);
    }
    expect(
      read(
        citationsBeforeTheStop(
          [text("Revenue rose "), cite("a"), text(" and costs fell "), added("a"), text(".")],
          { repeats, moves },
        ).content,
      ),
    ).toBe("Revenue rose [a] and costs fell.");

    // Past or before the stop, a repeat among new Citations goes (keeping the earlier one).
    const afterStop = citationsBeforeTheStop(
      [text("Revenue rose "), added("a"), text(". "), added("a")],
      { repeats, moves },
    );
    expect(read(afterStop.content)).toBe("Revenue rose [a].");
    const twice = [text("Revenue rose "), added("a"), added("a"), text(".")];
    const placedTwice = citationsBeforeTheStop(twice, { repeats, moves });
    expect(read(placedTwice.content)).toBe("Revenue rose [a].");
    expect(placedTwice.dropped).toHaveLength(1);

    // The Note's own Citations stand where they are, repeats or not.
    const own = [text("Revenue rose "), cite("a"), text(" and costs fell "), cite("a"), text(".")];
    expect(citationsBeforeTheStop(own, { repeats, moves }).content).toEqual(own);
  });

  // protects=the words around a moved Citation keep their marks, and a sentence of code is no sentence; fails_when=a mark is lost, or a stop inside code moves a Citation.
  test("marks are kept, code ends nothing", () => {
    const generated = [{ type: "generated" }];
    const { content } = citationsBeforeTheStop([
      text("Revenue rose", generated),
      text(". ", generated),
      cite("a"),
    ]);
    expect(content).toEqual([text("Revenue rose", generated), cite("a"), text(".", generated)]);

    const code = [text("x = 1.", [{ type: "code" }]), text(" "), cite("a")];
    expect(citationsBeforeTheStop(code).content).toEqual(code);
  });

  // protects=closing quotes and brackets after chips after a stop still let the chips move before the stop while keeping the closing marks in place; fails_when=a closing parenthesis or quotation mark after a Citation prevents moving it before the stop or leaves stray spaces.
  test("closing quotes and brackets after chips after the stop", () => {
    expect(place(text("(Revenue rose. "), cite("a"), text(")"))).toBe("(Revenue rose[a].)");
    expect(place(text("(Revenue rose. "), cite("a"), text(" "), cite("b"), text(" )"))).toBe(
      "(Revenue rose[a][b].)",
    );
    expect(place(text("He said “Revenue rose. "), cite("a"), text("”"))).toBe(
      "He said “Revenue rose[a].”",
    );
    expect(place(text("「收入增长了。"), cite("a"), text("」"))).toBe("「收入增长了[a]。」");
    expect(place(text("（收入增长了。"), cite("a"), text(" "), cite("b"), text("）"))).toBe(
      "（收入增长了[a][b]。）",
    );
    expect(place(text("(Revenue rose "), cite("a"), text(".)"))).toBe("(Revenue rose [a].)");
    expect(place(text("Revenue rose (see Note "), cite("a"), text(")."))).toBe(
      "Revenue rose (see Note [a]).",
    );
    expect(citationBackstep(`(Revenue rose. ${INLINE_NODE})`)).toBe(4);
    expect(citationBackstep(`He said “Revenue rose. ${INLINE_NODE}”`)).toBe(4);
  });

  // protects=two distinct quotes from the same Document and page are never merged/dropped, while a Citation strictly covered by another in the sentence (same Document, same/wider place, same/wider quote, matching check state or pending covered by settled, never dropping warning states or extra unsure/verdict/verdictDocuments) drops before or after the stop; fails_when=same-page distinct quotes are deleted, partial overlap drops a quote, a warning-state or unsure/verdict-carrying Citation is dropped, or a narrower quote drops a wider one.
  test("strict coverage deduplication respects distinct quotes, wider quotes, and check state", () => {
    const attr = (
      overrides: Partial<{
        documentId: string;
        contentHash: string | null;
        pageFrom: number | null;
        pageTo: number | null;
        location: CitationLocation | null;
        quote: string;
        check: CitationCheck;
        unsure: string[];
        verdict: string | null;
        verdictDocuments: string[];
      }> = {},
    ): NodeJSON => ({
      type: CITATION_NODE,
      attrs: {
        documentId: "doc-1",
        contentHash: "hash-1",
        pageFrom: 3,
        pageTo: 3,
        quote: "Revenue rose in May",
        check: "found",
        ...overrides,
      },
    });

    // Two distinct quotes from the same Document and page: both kept (same footnote number).
    const q1 = attr({ quote: "Revenue rose 12% in Q1" });
    const q2 = attr({ quote: "Costs fell 5% in Q2" });
    expect(citedAttributesCover(q1.attrs, q2.attrs)).toBe(false);
    expect(citedAttributesCover(q2.attrs, q1.attrs)).toBe(false);
    const samePage = placeCitationsInBlocks([
      { type: "paragraph", content: [text("Results improved "), q1, text(". "), q2] },
    ]);
    expect(samePage.dropped).toHaveLength(0);
    expect(
      samePage.blocks[0]?.content
        ?.filter((n) => n.type === CITATION_NODE)
        .map((n) => n.attrs?.quote),
    ).toEqual(["Revenue rose 12% in Q1", "Costs fell 5% in Q2"]);

    // Partially overlapping quotes where neither strictly contains the other: both kept.
    const left = attr({ quote: "Revenue rose in Q1 due to ferries" });
    const right = attr({ quote: "in Q1 due to ferries and freight vans" });
    expect(citedAttributesCover(left.attrs, right.attrs)).toBe(false);
    expect(citedAttributesCover(right.attrs, left.attrs)).toBe(false);
    const partial = placeCitationsInBlocks([
      { type: "paragraph", content: [text("Volume grew "), left, text(" "), right, text(".")] },
    ]);
    expect(partial.dropped).toHaveLength(0);

    // Narrower quote before wider quote (even when wider starts after the stop): keep wider!
    const narrow = attr({ quote: "Revenue rose" });
    const wide = attr({ quote: "Revenue rose in May after the new ramp opened" });
    expect(citedAttributesCover(wide.attrs, narrow.attrs)).toBe(true);
    expect(citedAttributesCover(narrow.attrs, wide.attrs)).toBe(false);
    const keepWider = placeCitationsInBlocks([
      { type: "paragraph", content: [text("Growth accelerated "), narrow, text(". "), wide] },
    ]);
    expect(keepWider.dropped).toHaveLength(1);
    expect(
      keepWider.blocks[0]?.content
        ?.filter((n) => n.type === CITATION_NODE)
        .map((n) => n.attrs?.quote),
    ).toEqual(["Revenue rose in May after the new ramp opened"]);

    // Identical quotes before the stop: keep earlier, drop later.
    const dup1 = attr({ quote: "Revenue rose in May." });
    const dup2 = attr({ quote: "Revenue rose in May" });
    const beforeStopDup = placeCitationsInBlocks([
      { type: "paragraph", content: [text("Growth "), dup1, text(" "), dup2, text(".")] },
    ]);
    expect(beforeStopDup.dropped).toHaveLength(1);
    expect(
      beforeStopDup.blocks[0]?.content
        ?.filter((n) => n.type === CITATION_NODE)
        .map((n) => n.attrs?.quote),
    ).toEqual(["Revenue rose in May."]);

    // Check state: pending (checking / not-checked) never drops settled (found); warning states
    // (not-found, unsupported, contradicted, cant-check) are NEVER dropped by any cover.
    const foundNarrow = attr({ quote: "Revenue rose", check: "found" });
    const notFoundWide = attr({ quote: "Revenue rose in May", check: "not-found" });
    const checkingWide = attr({ quote: "Revenue rose in May", check: "checking" });
    expect(citedAttributesCover(notFoundWide.attrs, foundNarrow.attrs)).toBe(false);
    expect(citedAttributesCover(checkingWide.attrs, foundNarrow.attrs)).toBe(false);
    const keepBoth = placeCitationsInBlocks([
      {
        type: "paragraph",
        content: [text("Growth "), foundNarrow, text(". "), notFoundWide],
      },
    ]);
    expect(keepBoth.dropped).toHaveLength(0);

    // [a found "x"][b contradicted "x"] keeps b (and a), in both orders.
    const foundX = attr({ quote: "x", check: "found" });
    const contradictedX = attr({ quote: "x", check: "contradicted" });
    expect(citedAttributesCover(foundX.attrs, contradictedX.attrs)).toBe(false);
    expect(citedAttributesCover(contradictedX.attrs, foundX.attrs)).toBe(false);
    for (const pair of [
      [foundX, contradictedX],
      [contradictedX, foundX],
    ] as const) {
      const placed = placeCitationsInBlocks([
        { type: "paragraph", content: [text("Claim "), pair[0], text(" "), pair[1], text(".")] },
      ]);
      expect(placed.dropped).toHaveLength(0);
      expect(
        placed.blocks[0]?.content
          ?.filter((n) => n.type === CITATION_NODE)
          .map((n) => n.attrs?.check),
      ).toEqual(pair.map((n) => n.attrs?.check));
    }

    // [a found "x y z"][b not-found "y"] keeps b (and a), in both orders, and same for
    // unsupported and cant-check.
    const foundWide = attr({ quote: "x y z", check: "found" });
    for (const warningState of [
      "not-found",
      "unsupported",
      "contradicted",
      "cant-check",
    ] as const) {
      const warnNarrow = attr({ quote: "y", check: warningState });
      expect(citedAttributesCover(foundWide.attrs, warnNarrow.attrs)).toBe(false);
      const placed = placeCitationsInBlocks([
        {
          type: "paragraph",
          content: [text("Claim "), foundWide, text(". "), warnNarrow],
        },
      ]);
      expect(placed.dropped).toHaveLength(0);
      expect(
        placed.blocks[0]?.content
          ?.filter((n) => n.type === CITATION_NODE)
          .map((n) => n.attrs?.check),
      ).toEqual(["found", warningState]);
    }

    // Both found, but b carries unsure words, verdict, or verdictDocuments the cover does not:
    // b is never dropped.
    const foundPlain = attr({ quote: "x", check: "found" });
    const foundUnsure = attr({ quote: "x", check: "found", unsure: ["ten"] });
    expect(citedAttributesCover(foundPlain.attrs, foundUnsure.attrs)).toBe(false);
    const keepUnsure = placeCitationsInBlocks([
      {
        type: "paragraph",
        content: [text("Claim "), foundPlain, text(" "), foundUnsure, text(".")],
      },
    ]);
    expect(
      keepUnsure.blocks[0]?.content
        ?.filter((n) => n.type === CITATION_NODE)
        .map((n) => n.attrs?.unsure),
    ).toEqual([["ten"]]);

    const foundVerdict = attr({ quote: "x", check: "found", verdict: "The plan says 8%." });
    expect(citedAttributesCover(foundPlain.attrs, foundVerdict.attrs)).toBe(false);
    const foundVerdictDocs1 = attr({
      quote: "x",
      check: "found",
      verdict: "Supported.",
      verdictDocuments: ["doc-1"],
    });
    const foundVerdictDocs2 = attr({
      quote: "x",
      check: "found",
      verdict: "Supported.",
      verdictDocuments: ["doc-1", "doc-2"],
    });
    expect(citedAttributesCover(foundVerdictDocs1.attrs, foundVerdictDocs2.attrs)).toBe(false);
    expect(citedAttributesCover(foundVerdictDocs2.attrs, foundVerdictDocs1.attrs)).toBe(true);

    // Pending repeat (checking or not-checked) covered by a settled Citation drops in both orders.
    for (const pendingState of ["checking", "not-checked"] as const) {
      const pending = attr({ quote: "Revenue rose", check: pendingState });
      const settled = attr({ quote: "Revenue rose", check: "found" });
      expect(citedAttributesCover(settled.attrs, pending.attrs)).toBe(true);
      expect(citedAttributesCover(pending.attrs, settled.attrs)).toBe(false);
      for (const pair of [
        [pending, settled],
        [settled, pending],
      ] as const) {
        const dropPending = placeCitationsInBlocks([
          { type: "paragraph", content: [text("Growth "), pair[0], text(". "), pair[1]] },
        ]);
        expect(dropPending.dropped).toHaveLength(1);
        expect(
          dropPending.blocks[0]?.content
            ?.filter((n) => n.type === CITATION_NODE)
            .map((n) => n.attrs?.check),
        ).toEqual(["found"]);
      }
    }

    // Pass 1 (Note's own Citation covering a non-own Citation) uses the exact same rule:
    // own found keeps non-own warning/unsure, own checking keeps non-own found, own found drops
    // non-own found or pending.
    const ownFound = attr({ quote: "Revenue rose", check: "found" });
    const ownChecking = attr({ quote: "Revenue rose", check: "checking" });
    const nonOwnContradicted = attr({ quote: "Revenue rose", check: "contradicted" });
    const nonOwnUnsure = attr({ quote: "Revenue rose", check: "found", unsure: ["ten"] });
    const nonOwnPending = attr({ quote: "Revenue rose", check: "not-checked" });
    const nonOwnFound = attr({ quote: "Revenue rose", check: "found" });
    const pass1Warn = placeCitationsInBlocks(
      [
        {
          type: "paragraph",
          content: [
            text("Growth "),
            ownFound,
            text(". "),
            nonOwnContradicted,
            text(" "),
            nonOwnUnsure,
          ],
        },
      ],
      { own: (node) => node === ownFound },
    );
    expect(pass1Warn.dropped).toHaveLength(0);
    const pass1PendingOwn = placeCitationsInBlocks(
      [{ type: "paragraph", content: [text("Growth "), ownChecking, text(". "), nonOwnFound] }],
      { own: (node) => node === ownChecking },
    );
    expect(pass1PendingOwn.dropped).toHaveLength(0);
    const pass1DropsPending = placeCitationsInBlocks(
      [{ type: "paragraph", content: [text("Growth "), ownFound, text(". "), nonOwnPending] }],
      { own: (node) => node === ownFound },
    );
    expect(pass1DropsPending.dropped).toHaveLength(1);

    // Word boundary protection (Latin) and CJK substring coverage.
    expect(
      citedAttributesCover(attr({ quote: "category growth" }).attrs, attr({ quote: "cat" }).attrs),
    ).toBe(false);
    expect(
      citedAttributesCover(
        attr({ quote: "五月收入增长了，六月成本下降了" }).attrs,
        attr({ quote: "五月收入增长了" }).attrs,
      ),
    ).toBe(true);

    // Wider page range covers narrower on same version; a byte-for-byte copy (matching
    // contentHash) covers the same quote, while a different contentHash or unversioned over
    // versioned does not cover.
    expect(
      citedAttributesCover(
        attr({ pageFrom: 3, pageTo: 4 }).attrs,
        attr({ pageFrom: 3, pageTo: 3 }).attrs,
      ),
    ).toBe(true);
    expect(
      citedAttributesCover(
        attr({ pageFrom: 3, pageTo: 3 }).attrs,
        attr({ pageFrom: 3, pageTo: 4 }).attrs,
      ),
    ).toBe(false);
    expect(
      citedAttributesCover(
        attr({ contentHash: "hash-2" }).attrs,
        attr({ contentHash: "hash-1" }).attrs,
      ),
    ).toBe(false);
    expect(
      citedAttributesCover(
        attr({ documentId: "doc-2", contentHash: "hash-1" }).attrs,
        attr({ documentId: "doc-1", contentHash: "hash-1" }).attrs,
      ),
    ).toBe(true);
    expect(
      citedAttributesCover(
        attr({ documentId: "doc-2", contentHash: "hash-2" }).attrs,
        attr({ documentId: "doc-1", contentHash: "hash-1" }).attrs,
      ),
    ).toBe(false);
    expect(
      citedAttributesCover(
        attr({ contentHash: null }).attrs,
        attr({ contentHash: "hash-1" }).attrs,
      ),
    ).toBe(false);
    // A legacy pre-Location (whole-Document) Citation covers a specific paragraph Location in the
    // same file, while the narrower paragraph Location does not drop the whole-Document one.
    expect(
      citedAttributesCover(
        attr({ pageFrom: null, pageTo: null, location: null }).attrs,
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "section", heading: null, paragraphs: { from: 1, to: 1 } },
        }).attrs,
      ),
    ).toBe(true);
    expect(
      citedAttributesCover(
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "section", heading: null, paragraphs: { from: 1, to: 1 } },
        }).attrs,
        attr({ pageFrom: null, pageTo: null, location: null }).attrs,
      ),
    ).toBe(false);

    // Distinct non-page Locations (e.g. transcript timestamps, speakers, sections, sheets) never
    // drop each other, while exact or wider matching Locations still cover narrower ones.
    expect(
      citedAttributesCover(
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "time", from: 10_000, to: 12_000 },
        }).attrs,
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "time", from: 40_000, to: 42_000 },
        }).attrs,
      ),
    ).toBe(false);
    expect(
      citedAttributesCover(
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "time", from: 10_000, to: 15_000, speaker: "Alex" },
        }).attrs,
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "time", from: 11_000, to: 12_000, speaker: "Alex" },
        }).attrs,
      ),
    ).toBe(true);
    expect(
      citedAttributesCover(
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "time", from: 10_000, to: 12_000, speaker: "Alex" },
        }).attrs,
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "time", from: 10_000, to: 12_000, speaker: "Sam" },
        }).attrs,
      ),
    ).toBe(false);
    expect(
      citedAttributesCover(
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "rows", sheet: "Revenue", from: 10, to: 12 },
        }).attrs,
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "rows", sheet: "Costs", from: 10, to: 12 },
        }).attrs,
      ),
    ).toBe(false);
    expect(
      citedAttributesCover(
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "section", heading: "Overview" },
        }).attrs,
        attr({
          pageFrom: null,
          pageTo: null,
          location: { kind: "section", heading: "Risks" },
        }).attrs,
      ),
    ).toBe(false);
  });

  test("closes horizontal space before curly closing quotes and never drops across a hard break", () => {
    const a: NodeJSON = {
      type: CITATION_NODE,
      attrs: {
        documentId: "doc-1",
        contentHash: "hash-1",
        pageFrom: 1,
        pageTo: 1,
        quote: "Exact quote",
        check: "found",
      },
    };
    const show = (content: readonly NodeJSON[]) =>
      content
        .map((node) =>
          node.type === "text"
            ? node.text
            : node.type === "hardBreak"
              ? "\n"
              : `[${String(node.attrs?.documentId)}]`,
        )
        .join("");
    const quoted = placeCitationsInBlocks([
      {
        type: "paragraph",
        content: [text("He wrote “yes "), a, text(" ”."), text(" 她说「对 "), a, text(" 」。")],
      },
    ]).blocks[0]?.content;
    expect(show(quoted ?? [])).toBe("He wrote “yes [doc-1]”. 她说「对 [doc-1]」。");

    const broken = placeCitationsInBlocks([
      {
        type: "paragraph",
        content: [
          text("First line "),
          a,
          text("."),
          { type: "hardBreak" },
          a,
          text(" Second line."),
        ],
      },
    ]);
    expect(broken.dropped).toHaveLength(0);
    expect(show(broken.blocks[0]?.content ?? [])).toBe("First line [doc-1].\n[doc-1] Second line.");
  });

  // protects=tidying a Block preserves the Check's exact per-sentence Citation set (same sentences, every before-Citation present or strictly covered in that exact sentence) while placing every Citation before its stop with no stray gaps; fails_when=a Citation drifts into another sentence or a sentence loses an uncovered Citation.
  test("Check per-sentence Citation set is unchanged before and after tidying across cases", () => {
    const mk = (quote: string, page = 1, doc = "doc-1"): NodeJSON => ({
      type: CITATION_NODE,
      attrs: {
        documentId: doc,
        contentHash: `${doc}-v1`,
        pageFrom: page,
        pageTo: page,
        quote,
        check: "found",
      },
    });
    const identityOf = (node: NodeJSON) =>
      JSON.stringify([
        node.attrs?.documentId ?? null,
        node.attrs?.contentHash ?? null,
        node.attrs?.pageFrom ?? null,
        node.attrs?.pageTo ?? null,
        node.attrs?.location ?? null,
        node.attrs?.quote ?? null,
      ]);
    const sentencesWithCitations = (content: readonly NodeJSON[]) => {
      const nodes: (NodeJSON | null)[] = [];
      let str = "";
      for (const node of content) {
        if (node.type === "text") {
          for (const ch of node.text ?? "") {
            nodes.push(null);
            str += ch;
          }
        } else {
          nodes.push(node);
          str += node.type === "hardBreak" ? "\n" : INLINE_NODE;
        }
      }
      return sentenceSpans(str).map((span) => ({
        sentence: comparableSentence(str.slice(span.from, span.to)),
        citations: nodes
          .slice(span.from, span.to)
          .filter((n): n is NodeJSON => n !== null && n.type === CITATION_NODE),
      }));
    };

    const a = mk("Freight vans delayed boarding");
    const b = mk("Ramp opens in 2029", 2);
    const c = mk("Same page second quote", 1);
    const wideA = mk("Freight vans delayed boarding on the 07:40 crossing");
    const cases: readonly { name: string; content: NodeJSON[] }[] = [
      {
        name: "after stop with repeat",
        content: [text("Loading took longer "), a, text(" "), b, text(". "), a, text(" "), c],
      },
      {
        name: "two sentences with after-stop chips",
        content: [text("Value was $10.  "), a, text(" Costs fell.   "), b, text(" "), c],
      },
      {
        name: "closing parenthesis and quotes after chips",
        content: [text("(Loading took longer. "), a, text(") He said “done. "), b, text("”")],
      },
      {
        name: "wider quote after stop replaces narrower before stop",
        content: [text("Loading took longer "), a, text(". "), wideA],
      },
      {
        name: "Chinese two sentences with spaces and repeats",
        content: [text("装船耗时较长。 "), a, text(" "), a, text("成本下降。 "), b],
      },
    ];

    for (const each of cases) {
      const before = sentencesWithCitations(each.content);
      const tidied = placeCitationsInBlocks([{ type: "paragraph", content: each.content }])
        .blocks[0]?.content;
      expect(tidied, each.name).toBeDefined();
      const after = sentencesWithCitations(tidied ?? []);
      expect(after, each.name).toHaveLength(before.length);
      for (let i = 0; i < before.length; i++) {
        // Sentence text stays intact (modulo closing paren/quote moving back onto the sentence it
        // closes and spaces before punctuation collapsed when a Citation moved or dropped).
        const stripOuter = (s: string) =>
          s
            .replace(/^[)）"”’]+|[)）"”’]+$/gu, "")
            .replace(/\s+([.!?。！？…])/gu, "$1")
            .trim();
        expect(stripOuter(after[i]?.sentence ?? ""), `${each.name} sentence ${i} text`).toBe(
          stripOuter(before[i]?.sentence ?? ""),
        );
        const prevCites = before[i]?.citations ?? [];
        const nextCites = after[i]?.citations ?? [];
        // Every Citation before tidying is either still in that exact sentence or strictly covered by one in it.
        for (const prev of prevCites) {
          expect(
            nextCites.some((next) => citedAttributesCover(next.attrs, prev.attrs)),
            `${each.name} sentence ${i}`,
          ).toBe(true);
        }
        // Every Citation after tidying came from that exact sentence before tidying by full identity.
        for (const next of nextCites) {
          expect(
            prevCites.some((prev) => identityOf(prev) === identityOf(next)),
            `${each.name} sentence ${i}`,
          ).toBe(true);
        }
      }
    }
  });

  test("moves after-stop Citations before a sentence starting with a digit, parenthesized number, or percentage while leaving abbreviations alone", () => {
    const a: NodeJSON = {
      type: CITATION_NODE,
      attrs: {
        documentId: "doc-a",
        contentHash: "hash-a",
        pageFrom: 1,
        pageTo: 1,
        quote: "Bays lack insulated air-locks.",
        check: "found",
      },
    };
    const b: NodeJSON = {
      type: CITATION_NODE,
      attrs: {
        documentId: "doc-b",
        contentHash: "hash-b",
        pageFrom: 2,
        pageTo: 2,
        quote: "Totals reached 2.185 million.",
        check: "found",
      },
    };
    const show = (nodes: readonly NodeJSON[]) =>
      nodes
        .map((node) => (node.type === "text" ? node.text : `[${String(node.attrs?.documentId)}]`))
        .join("");

    expect(
      show(
        placeCitationsInBlocks([
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Bays lack insulated air-locks. " },
              a,
              { type: "text", text: " 46 legacy probes failed." },
            ],
          },
        ]).blocks[0]?.content ?? [],
      ),
    ).toBe("Bays lack insulated air-locks[doc-a]. 46 legacy probes failed.");

    expect(
      show(
        placeCitationsInBlocks([
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Totals reached 2.185 million. " },
              a,
              { type: "text", text: " " },
              b,
              { type: "text", text: " 62 analogue probes failed." },
            ],
          },
        ]).blocks[0]?.content ?? [],
      ),
    ).toBe("Totals reached 2.185 million[doc-a][doc-b]. 62 analogue probes failed.");

    expect(
      show(
        placeCitationsInBlocks([
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Buffer zone held. " },
              a,
              { type: "text", text: " (14) batches waited. " },
              b,
              { type: "text", text: " 94.8% capacity hit." },
            ],
          },
        ]).blocks[0]?.content ?? [],
      ),
    ).toBe("Buffer zone held[doc-a]. (14) batches waited[doc-b]. 94.8% capacity hit.");

    // Abbreviations and bare list numbers never falsely move Citations before their dot.
    expect(
      show(
        placeCitationsInBlocks([
          {
            type: "paragraph",
            content: [
              { type: "text", text: "See p. " },
              a,
              { type: "text", text: " 46 for details." },
            ],
          },
        ]).blocks[0]?.content ?? [],
      ),
    ).toBe("See p. [doc-a] 46 for details.");
    expect(
      show(
        placeCitationsInBlocks([
          {
            type: "paragraph",
            content: [{ type: "text", text: "1. " }, a, { type: "text", text: " First item." }],
          },
        ]).blocks[0]?.content ?? [],
      ),
    ).toBe("1. [doc-a] First item.");
  });

  test("dedupes repeated same Citations in one sentence (stacked and multi-clause) while leaving clause commas untouched", () => {
    const cite = (quote: string): NodeJSON => ({
      type: CITATION_NODE,
      attrs: {
        documentId: "doc-1",
        contentHash: "hash-1",
        pageFrom: 1,
        pageTo: 1,
        quote,
        check: "found",
      },
    });
    const show = (nodes: readonly NodeJSON[]) =>
      nodes
        .map((node) => (node.type === "text" ? node.text : `[${String(node.attrs?.quote)}]`))
        .join("");

    // 32 stacked identical Citations in one sentence collapse to 1.
    const stacked: NodeJSON[] = [{ type: "text", text: "Loading took longer " }];
    for (let i = 0; i < 32; i++) {
      if (i > 0) stacked.push({ type: "text", text: " " });
      stacked.push(cite("q"));
    }
    stacked.push({ type: "text", text: "." });
    const stackedOut = placeCitationsInBlocks([{ type: "paragraph", content: stacked }]);
    expect(show(stackedOut.blocks[0]?.content ?? [])).toBe("Loading took longer [q].");
    expect(stackedOut.dropped).toHaveLength(31);

    // Multi-clause repeat in one sentence keeps the first and keeps the prose comma intact.
    const multiClause = placeCitationsInBlocks([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Recovery took two hours " },
          cite("q"),
          { type: "text", text: ", and leads audited paper logs " },
          cite("q"),
          { type: "text", text: "." },
        ],
      },
    ]);
    expect(show(multiClause.blocks[0]?.content ?? [])).toBe(
      "Recovery took two hours [q], and leads audited paper logs.",
    );

    // Dropping a covered Citation after a clause comma leaves the clause's own comma untouched.
    const clauseComma = placeCitationsInBlocks([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "The harbour reopened " },
          cite("q"),
          { type: "text", text: ", " },
          cite("q"),
          { type: "text", text: " but the east quay stayed shut." },
        ],
      },
    ]);
    expect(show(clauseComma.blocks[0]?.content ?? [])).toBe(
      "The harbour reopened [q], but the east quay stayed shut.",
    );
  });

  test("removes spaces between 5 joined same-page distinct-quote Citations and before punctuation, and collapses double spaces before a chip", () => {
    const quotes = ["q1", "q2", "q3", "q4", "q5"];
    const chips: NodeJSON[] = quotes.map((quote) => ({
      type: CITATION_NODE,
      attrs: {
        documentId: "doc-1",
        contentHash: "hash-1",
        pageFrom: 1,
        pageTo: 1,
        quote,
        check: "found",
      },
    }));
    const show = (nodes: readonly NodeJSON[]) =>
      nodes
        .map((node) => (node.type === "text" ? node.text : `[${String(node.attrs?.quote)}]`))
        .join("");

    const beforeStop = placeCitationsInBlocks([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Emergency charges  " },
          chips[0] as NodeJSON,
          { type: "text", text: " " },
          chips[1] as NodeJSON,
          { type: "text", text: " " },
          chips[2] as NodeJSON,
          { type: "text", text: " " },
          chips[3] as NodeJSON,
          { type: "text", text: " " },
          chips[4] as NodeJSON,
          { type: "text", text: " ." },
        ],
      },
    ]);
    expect(beforeStop.dropped).toHaveLength(0);
    expect(show(beforeStop.blocks[0]?.content ?? [])).toBe(
      "Emergency charges [q1][q2][q3][q4][q5].",
    );

    const beforeComma = placeCitationsInBlocks([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "First 26 weeks " },
          chips[0] as NodeJSON,
          { type: "text", text: " " },
          chips[1] as NodeJSON,
          { type: "text", text: " " },
          chips[2] as NodeJSON,
          { type: "text", text: " , plus monthly review." },
        ],
      },
    ]);
    expect(show(beforeComma.blocks[0]?.content ?? [])).toBe(
      "First 26 weeks [q1][q2][q3], plus monthly review.",
    );
  });
});

describe("comma-separated repeated Citations (#4112)", () => {
  const source = (id: string, quote: string, documentId = "one"): NodeJSON => ({
    type: CITATION_NODE,
    attrs: {
      id,
      documentId,
      contentHash: documentId,
      pageFrom: 1,
      pageTo: 1,
      quote,
      check: "found",
    },
  });
  const placed = (content: NodeJSON[]) =>
    read(placeCitationsInBlocks([{ type: "paragraph", content }]).blocks[0]?.content ?? []);
  const narrow1 = () => source("narrow1", "alpha");
  const narrow2 = () => source("narrow2", "beta");
  const wide = () => source("wide", "alpha beta");

  test("keeps the clause comma when its covered Citation goes", () => {
    expect(
      placed([
        text("The harbour reopened "),
        narrow1(),
        text(", "),
        narrow1(),
        text(" but the east quay stayed shut."),
      ]),
    ).toBe("The harbour reopened [narrow1], but the east quay stayed shut.");
  });

  test("keeps a clause comma before a parenthesized clause", () => {
    expect(
      placed([
        text("The harbour reopened "),
        wide(),
        text(", "),
        narrow1(),
        text(" (except the east quay)."),
      ]),
    ).toBe("The harbour reopened [wide], (except the east quay).");
    expect(
      placed([
        text("The harbour reopened "),
        wide(),
        text(", "),
        narrow1(),
        text(" — but not the east quay."),
      ]),
    ).toBe("The harbour reopened [wide], — but not the east quay.");
  });

  test("keeps the clause comma when an entire later Citation run is covered", () => {
    expect(
      placed([
        text("The report "),
        wide(),
        text(" says losses "),
        narrow1(),
        text(", "),
        narrow2(),
        text(" but risks remain."),
      ]),
    ).toBe("The report [wide] says losses, but risks remain.");
  });

  test.each([
    [", ", "."],
    ["，", "。"],
    ["、", "。"],
  ])("removes leading separators in %s", (separator, stop) => {
    expect(
      placed([narrow1(), text(separator), narrow2(), text(separator), wide(), text(stop)]),
    ).toBe(`[wide]${stop}`);
  });

  test.each([", ", "，", "、"])(
    "retains only the separators between surviving Citations in %s",
    (separator) => {
      expect(
        placed([narrow1(), text(separator), wide(), text(separator), narrow2(), text(".")]),
      ).toBe("[wide].");
      expect(
        placed([wide(), text(separator), narrow1(), text(separator), narrow2(), text(".")]),
      ).toBe("[wide].");
      const a = source("a", "alpha");
      const b = source("b", "gamma", "two");
      expect(
        placed([a, text(separator), source("duplicate", "alpha"), text(separator), b, text(".")]),
      ).toBe(`[a]${separator}[b].`);
    },
  );

  test("randomised Citation runs preserve commas in surrounding prose", () => {
    let seed = 921;
    const next = (max: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % max;
    };
    const separators = [", ", "，", "、"];
    const prefixes = [
      "The harbour, east of town, reopened ",
      "Beyond, near the gate, it opened ",
      "港口，东侧，重新开放",
    ];
    const suffixes = [", and the quay, west of it, stayed shut.", "，随后，东码头仍关闭。", "."];
    for (let round = 0; round < 120; round++) {
      const separator = separators[next(separators.length)] ?? ", ";
      const prefix = prefixes[next(prefixes.length)] ?? "";
      const suffix = suffixes[next(suffixes.length)] ?? ".";
      const count = 2 + next(5);
      const broadAt = next(count);
      const content: NodeJSON[] = [text(prefix)];
      for (let i = 0; i < count; i++) {
        if (i > 0) content.push(text(separator));
        content.push(i === broadAt ? wide() : i % 2 ? narrow1() : narrow2());
      }
      content.push(text(suffix));
      expect(placed(content)).toBe(`${prefix}[wide]${suffix}`);

      const mixed: NodeJSON[] = [text(prefix)];
      for (let i = 0; i < count; i++) {
        if (i > 0) mixed.push(text(separator));
        const choice = next(4);
        mixed.push(
          choice === 0
            ? narrow1()
            : choice === 1
              ? wide()
              : choice === 2
                ? source("other-narrow", "gamma", "two")
                : source("other-wide", "gamma delta", "two"),
        );
      }
      mixed.push(text(suffix));
      const result =
        placeCitationsInBlocks([{ type: "paragraph", content: mixed }]).blocks[0]?.content ?? [];
      const prose = result
        .map((node, index) => {
          if (node.type !== "text") return "";
          const left = result[index - 1];
          const right = result[index + 1];
          return left?.type === CITATION_NODE &&
            right?.type === CITATION_NODE &&
            /^[^\S\r\n]*[,，、][^\S\r\n]*$/u.test(node.text ?? "")
            ? ""
            : (node.text ?? "");
        })
        .join("");
      expect(prose).toBe(prefix + suffix);
    }
  });
});
