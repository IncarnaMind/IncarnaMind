/**
 * A Note's checks are read once and again only where a change reaches them (#3943): a key typed
 * elsewhere leaves a sentence's reading as it was, moved with its text, and every reading shows
 * what reading the Note afresh shows.
 */
import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { describe, expect, onTestFinished, test } from "vitest";
import {
  CITATION_NODE,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
} from "../../src/core/api";
import {
  ClaimChecks,
  type ClaimContext,
  claimNow,
  claimsOf,
  markKeyOf,
  readsTheSame,
  type ShownClaim,
  shownClaims,
} from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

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

    const now = claimNow(state, "check-c", drawn);
    expect(now).toBe(byId(shownClaims(state), "check-c"));
    expect(now.sentence.from).toBe(drawn.sentence.from + "Pilot ".length);
    expect(readsTheSame(drawn, now)).toBe(true);
  });

  // protects=a mark whose sentence is gone keeps the check it was drawn with rather than another's; fails_when=it finds another check or nothing; no_claim=when the mark itself goes.
  test("as it was drawn, once its sentence is gone", () => {
    let state = stateWith();
    const drawn = byId(shownClaims(state), "check-c");
    if (!drawn) throw new Error("No check in the second sentence.");
    const c = startOf(state.doc, "c");
    state = state.apply(state.tr.delete(c - 1, c - 1 + (state.doc.nodeAt(c - 1)?.nodeSize ?? 0)));
    expect(byId(shownClaims(state), "check-c")).toBeUndefined();
    expect(claimNow(state, "check-c", drawn)).toBe(drawn);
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
    const now = claimNow(state, keys[1], drawn);
    expect(now.sentence.text).toBe("pilots kept the weekly order.");
    expect(now.sentence.from).toBe(drawn.sentence.from + "Pilot ".length);
    expect(markKeyOf(state, now)).toBe(keys[1]);
    expect(claimNow(state, "check-c", drawn).sentence.text).toBe("Nine of the ten");
  });
});
