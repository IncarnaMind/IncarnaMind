/**
 * A Note's checks are read once and again only where a change reaches them (#3943): a key typed
 * elsewhere leaves a sentence's reading as it was, moved with its text, and every reading shows
 * what reading the Note afresh shows.
 */
import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { describe, expect, onTestFinished, test } from "vitest";
import {
  CITATION_NODE,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  type FigureCheckAttributes,
} from "../../src/core/api";
import {
  ClaimChecks,
  type ClaimContext,
  claimChecksToken,
  claimNow,
  claimsOf,
  markKeyOf,
  readsTheSame,
  type ShownClaim,
  setClaimContext,
  shownClaims,
} from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { readFigures } from "../../src/shared/figures";
import type { WorkbookCheck } from "../../src/shared/verification";

const schema = getSchema(noteExtensions());

const CONTEXT: ClaimContext = {
  footing: "not-yet-known",
  versions: null,
  folderId: null,
  scope: null,
};

const FIRST = "Revenue rose 12% in the third quarter.";
const SECOND = "Nine of the ten pilots kept the weekly order.";

const cited = (documentId: string, quote: string): CitationAttributes => ({
  passageId: null,
  documentId,
  documentName: documentId,
  contentHash: `${documentId}-v1`,
  pageFrom: 2,
  pageTo: 2,
  location: null,
  quote,
  check: "found",
  checkReason: null,
});

const check = (id: string, sentence: string, documentId: string): ClaimCheckAttributes => ({
  id,
  request: "r1",
  action: "check-against-documents",
  state: "supported",
  reason: null,
  detail: null,
  providerId: null,
  modelId: null,
  text: sentence,
  evidence: cited(documentId, sentence),
  says: null,
  unsupported: null,
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [{ documentId, contentHash: `${documentId}-v1` }],
  excluded: [],
  checkedAt: "2026-10-12T09:00:00.000Z",
});

/** A Block of one checked sentence and its Citation. */
const checkedBlock = (id: string, sentence: string, documentId: string): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [
    {
      type: "text",
      text: sentence,
      marks: [{ type: CLAIM_CHECK_MARK, attrs: check(`check-${id}`, sentence, documentId) }],
    },
    { type: CITATION_NODE, attrs: cited(documentId, sentence) },
  ],
});

const NOTE: JSONContent = {
  type: "doc",
  content: [
    checkedBlock("a", FIRST, "results"),
    { type: "paragraph", attrs: { id: "b" }, content: [{ type: "text", text: "Notes" }] },
    checkedBlock("c", SECOND, "interviews"),
  ],
};

const read = (doc: ProseMirrorNode, context = CONTEXT) => claimsOf(doc, context).claims;
/** The same Note read from nothing: every mark and Citation a new object, nothing read before. */
const afresh = (doc: ProseMirrorNode, context = CONTEXT) =>
  read(schema.nodeFromJSON(doc.toJSON()), context);
const byId = (claims: readonly ShownClaim[], id: string) =>
  claims.find((each) => each.check.id === id);
/** Where in the document the Block with `id` starts its text. */
const startOf = (doc: ProseMirrorNode, id: string) => {
  let found = -1;
  doc.forEach((node, pos) => {
    if (node.attrs.id === id) found = pos + 1;
  });
  return found;
};

describe("a Note's checks as a change reaches them", () => {
  // protects=a key typed in another Block leaves each check's reading as it was, moved with its sentence, and what it shows is what reading the Note afresh shows (#3943); fails_when=every check is worked out again at each key, or a kept reading stays where the sentence was; no_claim=how a verdict is worked out.
  test("typing elsewhere keeps each reading, moved with its sentence", () => {
    let state = EditorState.create({ doc: schema.nodeFromJSON(NOTE) });
    const before = read(state.doc);
    state = state.apply(state.tr.insertText("Pilot ", startOf(state.doc, "b")));
    const after = read(state.doc);

    expect(after).toEqual(afresh(state.doc));
    for (const id of ["check-a", "check-c"]) {
      const was = byId(before, id);
      const now = byId(after, id);
      expect(now?.shown).toBe(was?.shown);
      expect(now && was && readsTheSame(was, now)).toBe(true);
    }
    expect(byId(after, "check-a")?.sentence.from).toBe(byId(before, "check-a")?.sentence.from);
    expect(byId(after, "check-c")?.sentence.from).toBe(
      (byId(before, "check-c")?.sentence.from ?? 0) + "Pilot ".length,
    );
  });

  // protects=a check is read again once its own words or Citations change, and shows what a fresh reading shows (#3943); fails_when=a sentence typed in, or a Citation of it changed, keeps the reading of the words before; no_claim=which verdict a changed sentence gets.
  test("a sentence typed in, or a Citation of it changed, is read again", () => {
    let state = EditorState.create({ doc: schema.nodeFromJSON(NOTE) });
    const before = read(state.doc);
    state = state.apply(
      state.tr.insertText("almost ", startOf(state.doc, "a") + "Revenue rose ".length),
    );
    const typed = read(state.doc);
    expect(typed).toEqual(afresh(state.doc));
    expect(byId(typed, "check-a")?.sentence.text).toContain("rose almost 12%");
    expect(readsTheSame(byId(before, "check-a") ?? null, byId(typed, "check-a") ?? null)).toBe(
      false,
    );
    expect(byId(typed, "check-c")?.shown).toBe(byId(before, "check-c")?.shown);

    let citationAt = -1;
    state.doc.descendants((node, pos) => {
      if (node.type.name === CITATION_NODE && node.attrs.documentId === "interviews")
        citationAt = pos;
    });
    state = state.apply(
      state.tr.setNodeMarkup(citationAt, undefined, {
        ...state.doc.nodeAt(citationAt)?.attrs,
        check: "not-found",
      }),
    );
    const recited = read(state.doc);
    expect(recited).toEqual(afresh(state.doc));
    expect(byId(recited, "check-c")?.citations).not.toBe(byId(typed, "check-c")?.citations);
    expect(byId(recited, "check-a")?.shown).toBe(byId(typed, "check-a")?.shown);
  });

  // protects=a check reads again when what it is compared with changes, and keeps its reading when only another check's judging changes (#3943); fails_when=a new Document version leaves a stale reading, or another check's result reads every check again; no_claim=what a version change shows.
  test("a new version of a Document reads the checks again; another check's judging doesn't", () => {
    const doc = schema.nodeFromJSON(NOTE);
    const before = read(doc);
    const judged = read(doc, {
      ...CONTEXT,
      judgedNow: new Map([["another-check", { framing: "model" }]]),
    });
    expect(byId(judged, "check-a")?.shown).toBe(byId(before, "check-a")?.shown);

    const versions = { ...CONTEXT, versions: new Map([["results", "results-v2"]]) };
    const versioned = read(doc, versions);
    expect(versioned).toEqual(afresh(doc, versions));
    expect(byId(versioned, "check-a")?.shown).not.toBe(byId(before, "check-a")?.shown);
  });
});

describe("a mark finds its check where its sentence is now", () => {
  const stateWith = () => {
    const editor = new Editor({
      element: null,
      extensions: [...noteExtensions(), ClaimChecks],
      content: NOTE,
    });
    onTestFinished(() => editor.destroy());
    return EditorState.create({
      doc: schema.nodeFromJSON(NOTE),
      plugins: editor.extensionManager.plugins,
    });
  };

  // protects=a mark drawn before an edit that only moved its sentence finds the check where it is now and reads the same, so it isn't drawn again (#3943); fails_when=the mark acts on the old place, or is drawn again for every key; no_claim=a check two sentences share, which stays as given.
  test("after typing before it, at its new place, reading the same", () => {
    let state = stateWith();
    const drawn = byId(shownClaims(state), "check-c");
    if (!drawn) throw new Error("No check in the second sentence.");
    state = state.apply(state.tr.insertText("Pilot ", startOf(state.doc, "b")));

    const now = claimNow(state, "check-c");
    expect(now).toBe(byId(shownClaims(state), "check-c"));
    expect(now?.sentence.from).toBe(drawn.sentence.from + "Pilot ".length);
    expect(readsTheSame(drawn, now)).toBe(true);
  });

  // protects=a mark whose sentence is gone has no live claim, so an open card never reads stale positions from an older document (#5175); fails_when=claimNow falls back to the stale drawn claim
  test("returns null once its sentence is gone", () => {
    let state = stateWith();
    const drawn = byId(shownClaims(state), "check-c");
    if (!drawn) throw new Error("No check in the second sentence.");
    const c = startOf(state.doc, "c");
    state = state.apply(state.tr.delete(c - 1, c - 1 + (state.doc.nodeAt(c - 1)?.nodeSize ?? 0)));
    expect(byId(shownClaims(state), "check-c")).toBeUndefined();
    expect(claimNow(state, "check-c")).toBeNull();
  });

  // protects=the two halves of a checked sentence split with Enter keep marks of their own, and each, after a key typed in another Block, finds its own half where it is now (#3943); fails_when=both marks take one key, or the second half's mark finds the first half or stays where it was drawn; no_claim=what an edited half reads.
  test("each half of a sentence split with Enter, after typing in another Block", () => {
    const editor = new Editor({
      element: null,
      extensions: [...noteExtensions(), ClaimChecks],
      content: NOTE,
    });
    onTestFinished(() => editor.destroy());
    let state = EditorState.create({
      doc: editor.state.doc,
      plugins: editor.extensionManager.plugins,
    });
    const split = startOf(state.doc, "c") + "Nine of the ten".length;
    state = state.applyTransaction(state.tr.split(split)).state;
    const halves = shownClaims(state).filter((claim) => claim.check.id === "check-c");
    expect(halves.map((claim) => claim.sentence.text)).toEqual([
      "Nine of the ten",
      "pilots kept the weekly order.",
    ]);
    const keys = halves.map((half) => markKeyOf(state, half));
    expect(keys[0]).toBe("check-c");
    expect(new Set(keys).size).toBe(2);

    const drawn = halves[1];
    if (!drawn || !keys[1]) throw new Error("No second half.");
    state = state.apply(state.tr.insertText("Pilot ", startOf(state.doc, "b")));
    const now = claimNow(state, keys[1]);
    if (!now) throw new Error("Second half disappeared.");
    expect(now.sentence.text).toBe("pilots kept the weekly order.");
    expect(now.sentence.from).toBe(drawn.sentence.from + "Pilot ".length);
    expect(markKeyOf(state, now)).toBe(keys[1]);
    expect(claimNow(state, "check-c")?.sentence.text).toBe("Nine of the ten");
  });
});

describe("a Note's checks of figures as a change reaches them", () => {
  const ROSE = "Revenue rose to 12 million.";
  const KEPT = "Nine of the 10 pilots kept the order.";
  /** The check of a sentence of one figure, as its words framed the figure when it was checked. */
  const figureCheck = (id: string, sentence: string, value: string): ClaimCheckAttributes => {
    const reading = readFigures(value, { language: "en" })[0];
    if (!reading) throw new Error("No figure in the fixture.");
    const at = sentence.indexOf(value);
    const figure: FigureCheckAttributes = {
      ...check(`${id}-figure`, sentence, "results"),
      id: `figure-${id}`,
      locator: {
        kind: "text",
        from: { blockId: id, offset: at },
        to: { blockId: id, offset: at + value.length },
      },
      reading,
      calculated: null,
      context: sentence,
      sourceInput: null,
      roundedFrom: null,
      difference: null,
      footing: [],
    };
    return { ...check(`check-${id}`, sentence, "results"), figures: [figure], remainder: null };
  };
  const block = (id: string, sentence: string, value: string): JSONContent => ({
    type: "paragraph",
    attrs: { id },
    content: [
      {
        type: "text",
        text: sentence,
        marks: [{ type: CLAIM_CHECK_MARK, attrs: figureCheck(id, sentence, value) }],
      },
    ],
  });
  const FIGURES: JSONContent = {
    type: "doc",
    content: [
      block("a", ROSE, "12"),
      { type: "paragraph", attrs: { id: "b" }, content: [{ type: "text", text: "Notes" }] },
      block("c", KEPT, "10"),
    ],
  };
  /** The figures' contexts as the figure schedule gives them, each figure's own words by default. */
  const contexts = (changed: Record<string, string> = {}) => ({
    ...CONTEXT,
    figureContexts: new Map([["figure-a", ROSE], ["figure-c", KEPT], ...Object.entries(changed)]),
  });
  /** An editor's view of the Note with its checks, as the Note's window gives it the context. */
  const viewOf = () => {
    const editor = new Editor({
      element: null,
      extensions: [...noteExtensions(), ClaimChecks],
      content: FIGURES,
    });
    onTestFinished(() => editor.destroy());
    const view = {
      state: EditorState.create({
        doc: schema.nodeFromJSON(FIGURES),
        plugins: editor.extensionManager.plugins,
      }),
      dispatch: (tr: Transaction) => {
        view.state = view.state.apply(tr);
      },
    };
    return view;
  };

  // protects=new contexts for one sentence's figures, as each key in it brings, read only that sentence's check again, and every reading shows what reading the Note afresh shows (#3943); fails_when=every check of figures in the Note is read again at each key; no_claim=what a changed context shows.
  test("new contexts for one sentence's figures read only that sentence again", () => {
    const doc = schema.nodeFromJSON(FIGURES);
    const before = read(doc, contexts());
    expect(byId(before, "check-a")?.shown).toEqual({ state: "supported" });
    const typed = contexts({ "figure-a": `${ROSE} Up` });
    const after = read(doc, typed);
    expect(after).toEqual(afresh(doc, typed));
    expect(byId(after, "check-c")?.shown).toBe(byId(before, "check-c")?.shown);
    expect(byId(after, "check-a")?.shown).toEqual({ state: "needs-recheck", why: "edited" });
  });

  // protects=a figure whose context changed while its sentence's words didn't keeps Needs re-check while the User types in another Block, until the figures' next contexts are read (#3943); fails_when=an edit anywhere shows it as it was checked; no_claim=how the context is worked out.
  test("a figure whose context changed stays Needs re-check while the User types elsewhere", () => {
    const view = viewOf();
    setClaimContext(view, contexts({ "figure-c": "Nine of the ten pilots kept the order." }));
    expect(byId(shownClaims(view.state), "check-c")?.shown).toEqual({
      state: "needs-recheck",
      why: "edited",
    });
    view.dispatch(view.state.tr.insertText("Pilot ", startOf(view.state.doc, "b")));
    expect(byId(shownClaims(view.state), "check-c")?.shown).toEqual({
      state: "needs-recheck",
      why: "edited",
    });
  });

  // protects=a figure of the sentence typed in reads as edited at the key itself, before the figures' next contexts are read (#3943); fails_when=it keeps its verdict until then; no_claim=a context changed outside its sentence.
  test("a figure of the sentence typed in reads as edited at once", () => {
    const view = viewOf();
    setClaimContext(view, contexts());
    expect(byId(shownClaims(view.state), "check-a")?.shown).toEqual({ state: "supported" });
    view.dispatch(
      view.state.tr.insertText("almost ", startOf(view.state.doc, "a") + "Revenue rose to ".length),
    );
    expect(byId(shownClaims(view.state), "check-a")?.shown).toEqual({
      state: "needs-recheck",
      why: "edited",
    });
    expect(byId(shownClaims(view.state), "check-c")?.shown).toEqual({ state: "supported" });
  });

  // protects=incremental applyChangedBlocks matches fresh claimsOf, preserves claimChecksToken across position-only edits, invalidates it when a check's verdict changes, and skips redundant setClaimContext dispatches for equal-content version/judged maps (#3943); fails_when=position shifts invalidate checksToken, verdict changes keep stale checksToken, or equal-content maps trigger a full stateOf; no_claim=DOM painting.
  test("incremental updates preserve checksToken on position-only edits and ignore equal-content context maps", () => {
    const view = viewOf();
    const initialVersions = new Map([["results", "results-v1"]]);
    const ctx = { ...contexts(), versions: initialVersions, judgedNow: new Map() };
    setClaimContext(view, ctx);

    const stateAfterCtx = view.state;
    // Equal-content new Map instances must be a no-op (same EditorState reference).
    setClaimContext(view, {
      ...ctx,
      versions: new Map([["results", "results-v1"]]),
      judgedNow: null,
    });
    expect(view.state).toBe(stateAfterCtx);

    // Position-only edit in untouched paragraph b shifts check-c without changing checksToken.
    const tokenBefore = claimChecksToken(view.state);
    view.dispatch(view.state.tr.insertText("More notes. ", startOf(view.state.doc, "b")));
    expect(claimChecksToken(view.state)).toBe(tokenBefore);
    expect(shownClaims(view.state)).toEqual(afresh(view.state.doc, ctx));

    // Editing inside checked sentence a flips it to needs-recheck and changes checksToken.
    view.dispatch(
      view.state.tr.insertText("nearly ", startOf(view.state.doc, "a") + "Revenue rose to ".length),
    );
    expect(claimChecksToken(view.state)).not.toBe(tokenBefore);
    expect(shownClaims(view.state)).toEqual(afresh(view.state.doc, ctx));
  });

  // protects=a whole-document replace step (as remote Yjs check updates dispatch) keeps washes on unchanged blocks (#3943); fails_when=prev.decorations.map drops inline washes outside the changed block; no_claim=DOM painting.
  test("whole-document replacement preserves washes on unchanged blocks", () => {
    const view = viewOf();
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "a" },
          content: [
            {
              type: "text",
              text: "Unchanged contradicted sentence.",
              marks: [
                {
                  type: CLAIM_CHECK_MARK,
                  attrs: {
                    id: "check-a",
                    request: "r1",
                    action: "check-against-documents",
                    state: "contradicted",
                    text: "Unchanged contradicted sentence.",
                    evidence: null,
                    says: null,
                    unsupported: null,
                    calculation: null,
                    reason: null,
                    detail: null,
                    providerId: null,
                    modelId: null,
                    citedCaseUnchecked: false,
                    citedCaseFound: false,
                    scope: { folderId: null, widened: false },
                    versions: [],
                    excluded: [],
                    checkedAt: "2026-12-01T00:00:00.000Z",
                  },
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "b" },
          content: [{ type: "text", text: "Second paragraph." }],
        },
      ],
    });
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content));
    const claimPlugin = view.state.plugins.find((p) =>
      String((p as unknown as { key?: string }).key ?? "").startsWith("claimChecks$"),
    );
    const washes = () =>
      (
        claimPlugin?.props.decorations?.call(claimPlugin, view.state) as
          | { find: () => unknown[] }
          | undefined
      )?.find() ?? [];
    expect(washes().length).toBeGreaterThan(0);

    // Dispatch a whole-document replace changing only paragraph b (as y-tiptap does for remote checks).
    const updated = schema.nodeFromJSON({
      type: "doc",
      content: [
        doc.child(0).toJSON(),
        {
          type: "paragraph",
          attrs: { id: "b" },
          content: [{ type: "text", text: "Second paragraph updated." }],
        },
      ],
    });
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, updated.content));
    expect(washes().length).toBeGreaterThan(0);
  });
});

describe("a workbook row's label as an edit elsewhere in its row reaches it", () => {
  const cell = (type: string, id: string, text: string, marks?: JSONContent["marks"]) => ({
    type,
    content: [
      {
        type: "paragraph",
        attrs: { id },
        content: text === "" ? [] : [{ type: "text", text, ...(marks && { marks }) }],
      },
    ],
  });
  const BUDGET: JSONContent = {
    type: "doc",
    content: [
      {
        type: "table",
        attrs: { id: "t" },
        content: [
          {
            type: "tableRow",
            content: [cell("tableHeader", "h1", "Item"), cell("tableHeader", "h2", "2026")],
          },
          {
            type: "tableRow",
            content: [
              cell("tableCell", "a2", "Rent", [
                { type: CLAIM_CHECK_MARK, attrs: check("label", "Rent", "budget") },
              ]),
              cell("tableCell", "b2", "14000"),
            ],
          },
        ],
      },
    ],
  };
  const workbook: WorkbookCheck = {
    sheet: "Budget",
    range: null,
    formulaBlocks: [],
    typedBlocks: ["b2"],
    cells: { a2: "Budget!A2", b2: "Budget!B2" },
    checked: 0,
    unchecked: 0,
    differs: [],
  };
  /** Where the cell paragraph with `id` starts its text. */
  const cellStartOf = (doc: ProseMirrorNode, id: string) => {
    let found = -1;
    doc.descendants((node, pos) => {
      if (node.attrs.id === id) found = pos + 1;
      return found < 0;
    });
    return found;
  };

  // protects=a mark an earlier check left on a row label is read again when an edit elsewhere in its row changes whether the cell labels it, as the Note read afresh reads it (#3506); fails_when=a label's old mark stays hidden once its row has no figure to label, or stays shown once the figure is typed back, until the label's own cell changes; no_claim=how a label is told from an item.
  test("taking the row's figure away makes a label's old mark a check again, and typing it back takes it away", () => {
    const editor = new Editor({
      element: null,
      extensions: [...noteExtensions(), ClaimChecks],
      content: BUDGET,
    });
    onTestFinished(() => editor.destroy());
    const view = {
      state: EditorState.create({
        doc: schema.nodeFromJSON(BUDGET),
        plugins: editor.extensionManager.plugins,
      }),
      dispatch: (tr: Transaction) => {
        view.state = view.state.apply(tr);
      },
    };
    const context = { ...CONTEXT, workbook };
    setClaimContext(view, context);
    const shown = () => shownClaims(view.state).map((each) => each.check.id);
    expect(shown()).toEqual([]);

    const figure = cellStartOf(view.state.doc, "b2");
    view.dispatch(view.state.tr.insertText(" ", figure, figure + "14000".length));
    expect(shown()).toEqual(["label"]);
    expect(shownClaims(view.state)).toEqual(afresh(view.state.doc, context));

    view.dispatch(view.state.tr.insertText("14000", figure, figure + 1));
    expect(shown()).toEqual([]);
    expect(shownClaims(view.state)).toEqual(afresh(view.state.doc, context));
  });
});
