/**
 * A footnote's sentence as the window checks it (#4978): its text isn't on the page, so its check
 * stands at the footnote's number, while its words, its figures and its fixes are its own.
 */
import { stubEditorDom } from "../helpers/editorDom";

const asked = vi.hoisted(() => ({ checks: [] as unknown[] }));
vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => {},
    recordAiUse: () => Promise.resolve([]),
    saveCheckpoint: () => Promise.resolve(undefined),
    recordUsage: () => Promise.resolve(),
    checkSentences: (input: unknown) => {
      asked.checks.push(input);
      return Promise.resolve({ kind: "checked", sentences: 1, checked: 1, smallModel: false });
    },
  },
  files: {},
}));
vi.mock("../../src/renderer/src/editWithAi", () => ({
  resolveProposalsIn: vi.fn(),
  requestEdit: vi.fn(),
  useEdits: { getState: () => ({ pending: {} }) },
}));
vi.mock("../../src/renderer/src/modelInUse", () => ({ modelInUseOf: vi.fn() }));

import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { EditorState } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import { everySentence, markedSentences } from "../../src/core/answers/checks/sentences";
import {
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  FOOTNOTE_NODE,
  MIND_CONTENT_FIELD,
} from "../../src/core/api";
import { applyCorrection } from "../../src/renderer/src/correctionFixes";
import { offersCut } from "../../src/renderer/src/cutPart";
import { citationInsertionPoint } from "../../src/renderer/src/editor/citationInsertion";
import {
  ClaimChecks,
  setClaimInline,
  setClaimRooms,
  shownClaims,
} from "../../src/renderer/src/editor/claimChecks";
import { resolveEarlySentence } from "../../src/renderer/src/editor/earlySentencePlace";
import { selectionForEdit } from "../../src/renderer/src/editor/editSelection";
import { footnoteTextExtensions } from "../../src/renderer/src/editor/FootnoteText";
import { writeSentenceCheck } from "../../src/renderer/src/editor/figurePlaces";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { placeInlineMarks } from "../../src/renderer/src/editor/marginMarks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { offersFixSentence } from "../../src/renderer/src/fixSentence";
import { askVerdictOf, cutSentence } from "../../src/renderer/src/unsupportedFixes";
import { checkWithParts } from "../../src/shared/claimParts";
import { checkForFootnote } from "../../src/shared/footnoteChecks";
import { INLINE_NODE } from "../../src/shared/sentences";

stubEditorDom();

const SOURCE = "Harbour office (2026), p. 4.";
const EN = {
  before: "The ferry carried 412,000 passengers in 2025.",
  after: " The pier opens in May.",
  first: "Only 36.8% were residents.",
  second: " School trips are left out.",
};
const ZH = {
  before: "2025年渡轮共运送旅客41.2万人次。",
  after: "码头五月开放。",
  first: "其中仅36.8%为居民。",
  second: "学校团体未计入。",
};
type Words = typeof EN;

function check(
  id: string,
  text: string,
  state: ClaimCheckAttributes["state"] = "contradicted",
): ClaimCheckAttributes {
  const basis: ClaimCheckAttributes = {
    id,
    request: `request-${id}`,
    action: "check-against-documents",
    state,
    reason: null,
    detail: null,
    providerId: null,
    modelId: null,
    text,
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-12-01T00:00:00.000Z",
  };
  if (state !== "contradicted") return basis;
  const evidence = {
    passageId: "p1",
    documentId: "report",
    documentName: "Report",
    contentHash: "h",
    pageFrom: 1,
    pageTo: 1,
    location: null,
    quote: "38.6%",
    check: "found" as const,
    checkReason: null,
  };
  return checkWithParts(basis, [
    {
      span: { start: 0, end: text.length },
      kind: "fact",
      verdict: "contradicted",
      evidence: [evidence],
      decidingEvidence: 0,
      says: "The Document says 38.6%.",
      unsupported: null,
      calculation: null,
      reason: null,
      detail: null,
      versions: [],
      excluded: [],
      citedCaseUnchecked: false,
      citedCaseFound: false,
      correction: { from: "36.8%", choices: [{ wording: "38.6%", evidence }] },
    },
  ]);
}

const said = (text: string, attrs?: ClaimCheckAttributes): JSONContent => ({
  type: "text",
  text,
  ...(attrs && { marks: [{ type: CLAIM_CHECK_MARK, attrs }] }),
});
/** A footnote's sentence with a check of its own. */
const noted = (text: string, attrs: ClaimCheckAttributes) => said(text, checkForFootnote(attrs));
const footnote = (id: string, ...content: JSONContent[]): JSONContent => ({
  type: FOOTNOTE_NODE,
  attrs: { id },
  content,
});

function editorWith(content: JSONContent[]) {
  const blocks: JSONContent[] = [
    { type: "paragraph", attrs: { id: "body" }, content },
    { type: "paragraph", attrs: { id: "end" }, content: [said("Thanks!")] },
  ];
  const seed = new Editor({
    element: null,
    extensions: noteExtensions(),
    content: { type: "doc", content: blocks },
  });
  const doc = new Y.Doc();
  prosemirrorToYXmlFragment(seed.state.doc, doc.getXmlFragment(MIND_CONTENT_FIELD));
  seed.destroy();
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      ClaimChecks,
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
    ],
  });
  onTestFinished(() => {
    editor.destroy();
    doc.destroy();
  });
  return { editor, doc, fragment: doc.getXmlFragment(MIND_CONTENT_FIELD) };
}

const reported = ({ before, after, first, second }: Words) =>
  editorWith([
    said(before, check("body", before + INLINE_NODE)),
    footnote("one", noted(first, check("note", first)), said(second)),
    said(after),
  ]);

const claim = (editor: Editor, id: string) => {
  const found = shownClaims(editor.state).find((each) => each.check.id === id);
  if (!found) throw new Error(`No shown claim ${id}.`);
  return found;
};
const noteOf = (editor: Editor) => {
  let found = { pos: -1, text: "" };
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === FOOTNOTE_NODE) found = { pos, text: node.textContent };
  });
  return found;
};
const bodyOf = (editor: Editor) => {
  let text = "";
  editor.state.doc.firstChild?.forEach((child) => {
    text += child.isText ? child.text : "";
  });
  return text;
};

beforeEach(() => {
  asked.checks.length = 0;
});

describe.each([
  { language: "en", words: EN },
  { language: "zh-CN", words: ZH },
])("a footnote's sentence, $language", ({ words }) => {
  // protects=a check of a footnote's sentence is placed at the footnote's number and keeps its own words, after the sentence the number stands in (#4978); fails_when=its mark stands nowhere, on the body's sentence or out of reading order
  test("shows its check at the footnote's number", () => {
    const { editor } = reported(words);
    const { pos, text } = noteOf(editor);
    const claims = shownClaims(editor.state);
    expect(claims.map((each) => [each.check.id, each.sentence.text])).toEqual([
      ["body", expect.stringContaining(words.before)],
      ["note", words.first],
    ]);
    expect(claim(editor, "body").footnote).toBeUndefined();
    expect(claim(editor, "note").footnote).toEqual({ from: pos, to: pos + text.length + 2 });
  });

  // protects=the card counts a footnote's unchecked sentence as one to check, in the order a check asks for them, and never a footnote that only names its source (#4978); fails_when=the window and the check count other sentences
  test("is counted as the check asks it", () => {
    const { editor, fragment } = editorWith([
      said(words.before),
      footnote("one", said(words.first), said(words.second)),
      said(words.after),
      footnote("two", said(SOURCE)),
    ]);
    const health = noteHealth(editor.state.doc, {
      claims: [],
      citationCheck: (attributes) => attributes.check,
      skipped: new Set(),
      unexamined: new Set(),
    });
    const places = everySentence(fragment).map(({ blockId, text }) => [blockId, text.trim()]);
    expect(places.map(([id]) => id)).toEqual(["body", "body", "one", "one", "end"]);
    // The model decides whether "Thanks!" states anything.
    expect(health.toCheck).toHaveLength(places.length);
    expect(health.toCheck).toEqual([...health.toCheck].sort((a, b) => a - b));
  });

  // protects=Change to… on a footnote's sentence changes the footnote's words and asks for its check there, and the body's sentence keeps its own (#4978); fails_when=the fix changes the page's words, or the wrong sentence is checked again
  test("is corrected in the footnote", async () => {
    const { editor, doc } = reported(words);
    expect(applyCorrection(editor, "mind", doc, claim(editor, "note"))).toBe(true);
    expect(noteOf(editor).text).toBe(words.first.replace("36.8%", "38.6%") + words.second);
    expect(bodyOf(editor)).toBe(words.before + words.after);
    expect(claim(editor, "body").shown.state).toBe("contradicted");
    await vi.waitFor(() =>
      expect(asked.checks).toEqual([
        expect.objectContaining({ from: { blockId: "one", offset: 0 } }),
      ]),
    );
  });

  // protects=a check written on a sentence with a footnote in it leaves the footnote's own check as it is (#4978); fails_when=the body's result replaces the footnote's
  test("keeps its check when the body's is written again", () => {
    const { editor } = reported(words);
    const body = claim(editor, "body");
    const { tr } = editor.state;
    writeSentenceCheck(tr, body.sentence, check("again", words.before, "supported"));
    editor.view.dispatch(tr);
    expect(shownClaims(editor.state).map(({ check: { id, state } }) => [id, state])).toEqual([
      ["again", "supported"],
      ["note", "contradicted"],
    ]);
  });

  // protects=a result an earlier version wrote on the footnotes in a sentence says nothing of what they say, with that sentence as it was or edited since (#4978); fails_when=the footnote shows the body's result as its own
  test("shows no result made for the sentence around it", () => {
    const { editor, fragment } = editorWith([
      said(words.before),
      footnote("one", said(words.first), said(words.second)),
      said(words.after),
    ]);
    const type = editor.schema.marks[CLAIM_CHECK_MARK];
    if (!type) throw new Error("No check mark.");
    const { pos, text } = noteOf(editor);
    const written = editor.state.tr;
    written.doc.nodesBetween(1, pos + text.length + 1, (node, at) => {
      if (node.isText)
        written.addMark(at, at + node.nodeSize, type.create(check("body", words.before)));
    });
    editor.view.dispatch(written);
    const states = () => ({
      window: shownClaims(editor.state).map(({ check: { id }, footnote: at }) => [id, at]),
      core: markedSentences(fragment).map(({ check: { id }, element }) => [id, element.nodeName]),
      toCheck: noteHealth(editor.state.doc, {
        claims: shownClaims(editor.state),
        citationCheck: (attributes) => attributes.check,
        skipped: new Set(),
        unexamined: new Set(),
      }).toCheck.filter((at) => at > pos && at < pos + text.length + 2),
    });
    expect(states()).toEqual({
      window: [["body", undefined]],
      core: [["body", "paragraph"]],
      toCheck: [pos + 1, expect.any(Number)],
    });
    editor.view.dispatch(editor.state.tr.removeMark(1, pos, type));
    expect(states()).toEqual({
      window: [],
      core: [],
      toCheck: [pos + 1, expect.any(Number)],
    });
  });

  // protects=cutting a footnote's only sentence takes the footnote and nothing of the page (#4978); fails_when=its paragraph goes with it
  test("is cut without the paragraph it is in", () => {
    const { editor } = editorWith([
      said(words.before),
      footnote("one", noted(words.first, check("note", words.first))),
    ]);
    cutSentence(editor, claim(editor, "note"));
    expect(noteOf(editor).pos).toBe(-1);
    expect(bodyOf(editor)).toBe(words.before);
  });
});

// protects=a fix that an AI writes isn't offered in a footnote, which it can't change (#4978); fails_when=a button on the card does nothing
test("offers no fix a footnote can't take", () => {
  const { editor } = reported(EN);
  expect(offersFixSentence(editor, claim(editor, "body"))).toBe(true);
  expect(offersFixSentence(editor, claim(editor, "note"))).toBe(false);
  expect(offersCut(editor, claim(editor, "note"))).toBe(false);
  expect(askVerdictOf(editor, claim(editor, "body"))).not.toBeNull();
  expect(askVerdictOf(editor, claim(editor, "note"))).toBeNull();
});

// protects=the marks and their room follow the footnotes' text as it is edited, as a Note opened afresh shows them (#4978); fails_when=a mark's room stays on old words after an edit
test("the marks follow an edit of the page and of the footnote", () => {
  const { editor } = reported(EN);
  const rooms = new Map([
    ["body", 19],
    ["note", 24],
  ]);
  setClaimInline(editor.view, true);
  setClaimRooms(editor.view, rooms);
  const decorations = (state: EditorState) => {
    const plugin = state.plugins.find((each) =>
      (each as unknown as { key: string }).key.startsWith("claimChecks$"),
    );
    const set = plugin?.props.decorations?.call(plugin, state) as DecorationSet;
    return set
      .find()
      .map((each) => [
        each.from,
        each.to,
        (each as unknown as { type: { attrs: unknown } }).type.attrs,
      ]);
  };
  const afresh = () => {
    let state = EditorState.create({ doc: editor.state.doc, plugins: editor.state.plugins });
    const view = {
      get state() {
        return state;
      },
      dispatch(tr: typeof state.tr) {
        state = state.apply(tr);
      },
    };
    setClaimInline(view as never, true);
    setClaimRooms(view as never, rooms);
    return decorations(state);
  };
  const { pos, text } = noteOf(editor);
  const room = decorations(editor.state).filter(([from]) => from === pos);
  expect(room).toContainEqual([
    pos,
    pos + text.length + 2,
    { class: "claim-inline-room", style: "padding-right: 51px" },
  ]);
  expect(decorations(editor.state)).toEqual(afresh());
  editor.view.dispatch(editor.state.tr.insertText("Well: ", 1));
  expect(decorations(editor.state)).toEqual(afresh());
  editor.view.dispatch(editor.state.tr.insertText("So ", noteOf(editor).pos + 1));
  expect(decorations(editor.state)).toEqual(afresh());
  editor.view.dispatch(editor.state.tr.insertText("Now ", editor.state.doc.content.size - 1));
  expect(decorations(editor.state)).toEqual(afresh());
});

// protects=two marks that end at one footnote's number stand side by side, and a mark that isn't drawn takes no place (#4978); fails_when=one mark covers the other
test("marks at one number stand side by side", () => {
  const at = { top: 10, left: 40, width: 20, silent: false };
  const [first, second, silent, third] = placeInlineMarks([at, at, { ...at, silent: true }, at]);
  expect(first).toEqual({ top: 10, left: 40 });
  expect(second?.left).toBeGreaterThanOrEqual(60);
  expect(silent?.left).toBe(third?.left);
});

test("its words are placed by the footnote's own id", () => {
  const { editor } = reported(EN);
  const { pos } = noteOf(editor);
  const { sentence } = claim(editor, "note");
  expect(selectionForEdit(editor.state, sentence)).toMatchObject({
    from: { blockId: "one", offset: 0 },
    to: { blockId: "one", offset: EN.first.length },
    text: EN.first,
  });
  expect(
    resolveEarlySentence(editor.state.doc, {
      from: { blockId: "one", offset: 0 },
      to: { blockId: "one", offset: EN.first.length },
      text: EN.first,
      occurrence: 0,
    }),
  ).toMatchObject({ from: sentence.from, to: sentence.to, footnote: pos });
});

// protects=words from a footnote on into the page are no one place's, so no edit takes them (#4978); fails_when=the footnote's words alone are taken for all of them
test("a selection that leaves the footnote is none to edit", () => {
  const { editor } = reported(EN);
  const { pos, text } = noteOf(editor);
  expect(selectionForEdit(editor.state, { from: pos + 1, to: pos + text.length + 4 })).toBeNull();
});

test("a Citation of the sentence goes before its stop, not after the footnote's number", () => {
  const { editor } = reported(EN);
  const { sentence } = claim(editor, "body");
  expect(citationInsertionPoint(editor.state.doc, sentence.from, sentence.to)).toBe(
    EN.before.length,
  );
});

test("the footnote's own editor holds its check", () => {
  const { editor } = reported(EN);
  const node = editor.state.doc.nodeAt(noteOf(editor).pos);
  const opened = new Editor({
    element: null,
    extensions: footnoteTextExtensions(
      null,
      { onLeave: () => {}, mind: editor },
      { mind: editor, footnoteId: "one", mindId: "mind" },
    ),
  });
  onTestFinished(() => opened.destroy());
  const held = opened.schema.nodeFromJSON({
    type: "doc",
    content: node?.content.toJSON(),
  });
  expect(held.textContent).toBe(EN.first + EN.second);
});
