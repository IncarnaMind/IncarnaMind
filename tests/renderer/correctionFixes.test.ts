import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { prosemirrorToYXmlFragment, yUndoPluginKey } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CITATION_NODE,
  type Citation,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  type ClaimCheckPart,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  WORD_ATOM_NODE,
} from "../../src/core/api";
import type { Language } from "../../src/core/language";
import {
  applyCorrection,
  correctableCount,
  correctContradictions,
  correctionsFor,
} from "../../src/renderer/src/correctionFixes";
import { offersCut } from "../../src/renderer/src/cutPart";
import { CitationNumbers } from "../../src/renderer/src/editor/citationNumbers";
import { ClaimChecks, shownClaims } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { paragraphPlaces } from "../../src/renderer/src/editor/paragraphPlaces";
import { saidInLine } from "../../src/renderer/src/lineNames";
import { useNotices } from "../../src/renderer/src/notices";
import type { Translate } from "../../src/renderer/src/objects";
import { nextToRedo, useUndo } from "../../src/renderer/src/undo";
import { offersFixes, offersUseFigure } from "../../src/renderer/src/unsupportedFixes";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { checkWithParts } from "../../src/shared/claimParts";
import { translate } from "../../src/shared/i18n";
import { INLINE_NODE } from "../../src/shared/sentences";

/*
 * Change to… replaces the words at once, with no request for the edit, and the
 * sentence is then checked again like any edit (#2563): the request is the
 * sentence's own range, the old check stays until the model's verdict lands,
 * and Undo brings back the old words and their check.
 */

const { recordAiUse, saveCheckpoint } = vi.hoisted(() => ({
  recordAiUse: vi.fn(() => Promise.resolve([])),
  saveCheckpoint: vi.fn(() => Promise.resolve(undefined)),
}));
const asked = vi.hoisted(() => ({ checks: [] as unknown[] }));
vi.mock("../../src/renderer/src/core", () => ({
  core: {
    recordAiUse,
    saveCheckpoint,
    recordUsage: () => Promise.resolve(),
    checkSentences: (input: unknown) => {
      asked.checks.push(input);
      return Promise.resolve({ kind: "checked", sentences: 1, checked: 1, smallModel: false });
    },
  },
}));
vi.mock("../../src/renderer/src/editWithAi", () => ({
  resolveProposalsIn: vi.fn(),
  requestEdit: vi.fn(),
  useEdits: { getState: () => ({ pending: {} }) },
}));
vi.mock("../../src/renderer/src/modelInUse", () => ({ modelInUseOf: vi.fn() }));
vi.mock("../../src/renderer/src/i18n", () => ({
  languageNow: () => "en",
  translateNow: (key: string) => key,
}));

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.assign(globalThis, {
  window: dom.defaultView,
  document: dom,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

const evidence = (documentId = "report", quote = "The rate is 38.6%."): Citation => ({
  passageId: `passage-${documentId}`,
  documentId,
  documentName: documentId,
  contentHash: `hash-${documentId}`,
  pageFrom: 1,
  pageTo: 1,
  location: null,
  quote,
  check: "found",
  checkReason: null,
});

type Choices = { wording: string; evidence: CitationAttributes }[];

const basis = (id: string, text: string): ClaimCheckAttributes => ({
  id,
  request: `request-${id}`,
  action: "check-against-documents",
  state: "checking",
  reason: null,
  detail: null,
  providerId: "anthropic",
  modelId: "claude-haiku-5-5",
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
  checkedAt: "2026-01-01T00:00:00.000Z",
});

const part = (
  start: number,
  end: number,
  verdict: "supported" | "contradicted" | "unsupported",
  extra: Partial<ClaimCheckPart> = {},
): ClaimCheckPart => ({
  span: { start, end },
  kind: "fact",
  verdict,
  evidence: verdict === "unsupported" ? [] : [evidence()],
  decidingEvidence: verdict === "unsupported" ? null : 0,
  says: verdict === "contradicted" ? "The Document says 38.6%, not 36.8%." : null,
  unsupported: verdict === "unsupported" ? { reason: null, covered: null, uncovered: null } : null,
  calculation: null,
  reason: null,
  detail: null,
  versions: [],
  excluded: [],
  citedCaseUnchecked: false,
  citedCaseFound: false,
  ...extra,
});

const contradictedPart = (
  start: number,
  end: number,
  from = "36.8%",
  choices: Choices = [{ wording: "38.6%", evidence: evidence() }],
) =>
  part(start, end, "contradicted", {
    evidence: choices.map((choice) => choice.evidence),
    correction: { from, choices },
  });

/** A check of one part, as a check of the Note writes it. */
const check = (
  id: string,
  text: string,
  from = "36.8%",
  choices: Choices = [{ wording: "38.6%", evidence: evidence() }],
): ClaimCheckAttributes =>
  checkWithParts(basis(id, text), [contradictedPart(0, text.length, from, choices)]);

const marked = (text: string, attrs: ClaimCheckAttributes): JSONContent => ({
  type: "text",
  text,
  marks: [{ type: CLAIM_CHECK_MARK, attrs }],
});

const citation = (attrs: CitationAttributes): JSONContent => ({
  type: CITATION_NODE,
  attrs,
});

function editorWith(blocks: JSONContent[]): { editor: Editor; doc: Y.Doc } {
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
    content: { type: "doc", content: blocks },
    extensions: [
      ...noteExtensions(),
      ClaimChecks,
      CitationNumbers,
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  onTestFinished(() => {
    editor.destroy();
    doc.destroy();
  });
  return { editor, doc };
}

const claim = (editor: Editor, id: string) => {
  const found = shownClaims(editor.state).find((each) => each.check.id === id);
  if (!found) throw new Error(`No shown claim ${id}.`);
  return found;
};

const textOf = (editor: Editor) => {
  const blocks: string[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    blocks.push(paragraphPlaces(node, pos).text);
    return false;
  });
  return blocks.join("\n");
};

const citationsOf = (editor: Editor) => {
  const found: CitationAttributes[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === CITATION_NODE) found.push(node.attrs as CitationAttributes);
    return true;
  });
  return found;
};

const generatedText = (editor: Editor) => {
  const found: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isText && node.marks.some((mark) => mark.type.name === GENERATED_MARK)) {
      found.push(node.text ?? "");
    }
    return true;
  });
  return found;
};

beforeEach(() => {
  recordAiUse.mockClear();
  saveCheckpoint.mockClear();
  asked.checks.length = 0;
  useNotices.setState({ errors: [], confirmation: null });
});

const undoManager = (editor: Editor) => yUndoPluginKey.getState(editor.state)?.undoManager;

describe("Change to… replaces the words and checks the sentence again", () => {
  test("replaces only the old words, cites them before the stop, and asks for the sentence's check", async () => {
    const attrs = check("one", "The rate is 36.8%.");
    const { editor, doc } = editorWith([
      {
        type: "paragraph",
        attrs: { id: "block-one" },
        content: [marked("The rate is 36.8%.", attrs)],
      },
    ]);
    expect(claim(editor, "one").shown.state).toBe("contradicted");

    expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

    expect(saveCheckpoint).toHaveBeenCalledWith("mind", "accept");
    expect(textOf(editor)).toBe(`The rate is 38.6%${INLINE_NODE}.`);
    // The source's own words, put in by the User, aren't AI text.
    expect(generatedText(editor)).toEqual([]);
    expect(citationsOf(editor)).toEqual([expect.objectContaining({ documentId: "report" })]);
    await vi.waitFor(() =>
      expect(asked.checks).toEqual([
        expect.objectContaining({
          action: "check-against-documents",
          from: { blockId: "block-one", offset: 0 },
        }),
      ]),
    );
    // The old check stays until the model's verdict lands, and says its words changed.
    expect(claim(editor, "one").shown.state).toBe("needs-recheck");
    expect(recordAiUse).toHaveBeenCalledWith([
      expect.objectContaining({
        mindId: "mind",
        kind: "edit-with-ai-accepted",
        characters: 5,
        blockIds: ["block-one"],
      }),
    ]);

    undoManager(editor)?.undo();

    expect(textOf(editor)).toBe("The rate is 36.8%.");
    expect(claim(editor, "one").shown.state).toBe("contradicted");
    expect(claim(editor, "one").check.correction).toEqual(attrs.correction);
    expect(citationsOf(editor)).toEqual([]);
  });

  // protects=a correction in a sentence with a power is offered and written, also when the power is what it changes (#5040); fails_when=the sentence reads "102" where its check was asked 10², so the correction is dropped, or its new digits come out raised
  test.each([
    { from: "36.8%", to: "38.6%", now: "On 120 m2 it is 38.6%" },
    { from: "120 m²", to: "120 km", now: "On 120 km it is 36.8%" },
    { from: "²", to: "3", now: "On 120 m3 it is 36.8%" },
  ])("in a sentence with a raised digit, from $from to $to", ({ from, to, now }) => {
    const text = "On 120 m2 it is 36.8%.";
    const attrs = {
      ...check("one", text, from, [{ wording: to, evidence: evidence("report", to) }]),
      raised: "On 120 m² it is 36.8%.",
    };
    const { editor, doc } = editorWith([
      {
        type: "paragraph",
        attrs: { id: "block-one" },
        content: [
          marked("On 120 m", attrs),
          {
            type: "text",
            text: "2",
            marks: [{ type: CLAIM_CHECK_MARK, attrs }, { type: "superscript" }],
          },
          marked(" it is 36.8%.", attrs),
        ],
      },
    ]);
    expect(claim(editor, "one").shown.state).toBe("contradicted");

    expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

    expect(textOf(editor)).toBe(`${now}${INLINE_NODE}.`);
    const raised: string[] = [];
    editor.state.doc.descendants((node) => {
      if (node.marks.some((mark) => mark.type.name === "superscript")) raised.push(node.text ?? "");
    });
    expect(raised).toEqual(from === "36.8%" ? ["2"] : []);
    undoManager(editor)?.undo();
    expect(textOf(editor)).toBe(text);
  });

  test("changes the words in the contradicted part, not the same words in another part", async () => {
    const text = "Sales rose 36.8%, and the rate is 36.8%.";
    const choices = [{ wording: "40.25%", evidence: evidence("report", "The rate is 40.25%.") }];
    const attrs = checkWithParts(basis("one", text), [
      part(0, 16, "supported"),
      contradictedPart(22, 39, "36.8%", choices),
    ]);
    const { editor, doc } = editorWith([
      { type: "paragraph", attrs: { id: "block-one" }, content: [marked(text, attrs)] },
    ]);
    expect(claim(editor, "one").check.correction?.choices[0]?.wording).toBe("40.25%");

    expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

    expect(textOf(editor)).toBe(`Sales rose 36.8%, and the rate is 40.25%${INLINE_NODE}.`);
    await vi.waitFor(() => expect(asked.checks).toHaveLength(1));
  });

  test("puts a new Citation at the sentence's end, not between the corrected value and its context", () => {
    const attrs = check("one", "The rate is 36.8% in Q3.");
    const { editor, doc } = editorWith([
      { type: "paragraph", content: [marked("The rate is 36.8% in Q3.", attrs)] },
    ]);

    expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

    expect(textOf(editor)).toBe(`The rate is 38.6% in Q3${INLINE_NODE}.`);
  });

  test("keeps an existing Citation of the same Passage instead of adding a second", () => {
    const source = evidence();
    const attrs = check("one", "The rate is 36.8%.");
    const { editor, doc } = editorWith([
      {
        type: "paragraph",
        content: [marked("The rate is 36.8%", attrs), citation(source), marked(".", attrs)],
      },
    ]);

    expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

    expect(citationsOf(editor)).toEqual([expect.objectContaining(source)]);
    expect(textOf(editor)).toBe(`The rate is 38.6%${INLINE_NODE}.`);
  });

  // protects=Change to… cites the Document's wording before the stop, after the Citations the sentence has before it, and not after a Citation that stands after the stop, which stays; fails_when=the new Citation lands after the stop, or after the Citation after it, or the one after the stop moves.
  test.each([
    ["The rate is 36.8%.", "36.8%", "38.6%", ".", "The rate is "],
    ["比率是 36.8%。", "36.8%", "百分之三十八点六", "。", "比率是 "],
  ] as const)(
    "cites before the stop and after the Citations there, with one after the stop, in %s",
    (sentence, from, wording, stop, lead) => {
      const attrs = check("one", sentence, from, [
        { wording, evidence: evidence("report", `${wording}.`) },
      ]);
      const { editor, doc } = editorWith([
        {
          type: "paragraph",
          content: [
            marked(`${lead}${from}`, attrs),
            citation(evidence("before", "A quote the sentence cites before its stop.")),
            marked(stop, attrs),
            citation(evidence("after", "A quote an AI put after the stop.")),
          ],
        },
      ]);

      expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

      expect(textOf(editor)).toBe(
        `${lead}${wording}${INLINE_NODE}${INLINE_NODE}${stop}${INLINE_NODE}`,
      );
      expect(citationsOf(editor).map((each) => each.documentId)).toEqual([
        "before",
        "report",
        "after",
      ]);
    },
  );

  test("finds the old words past an inline footnote without moving or deleting it", () => {
    const text = `See ${INLINE_NODE} the rate is 36.8%.`;
    const attrs = check("one", text);
    const { editor, doc } = editorWith([
      {
        type: "paragraph",
        content: [
          marked("See ", attrs),
          {
            type: FOOTNOTE_NODE,
            attrs: { id: "note" },
            content: [{ type: "text", text: "A footnote" }],
          },
          marked(" the rate is 36.8%.", attrs),
        ],
      },
    ]);

    expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

    expect(textOf(editor)).toBe(`See ${INLINE_NODE} the rate is 38.6%${INLINE_NODE}.`);
    expect(editor.state.doc.firstChild?.child(1).type.name).toBe(FOOTNOTE_NODE);
  });

  // protects=a wrong figure in a Word control or another program's field is never typed over: no Change to… and no Use {figure} is offered on it, while one beside it still is (#4978); fails_when=either fix takes the control out of the User's Word file
  test("offers no fix over the value of a Word control", () => {
    const text = "The rate is 36.8% of sales of 40%.";
    const control = {
      type: WORD_ATOM_NODE,
      attrs: {
        kind: "control",
        label: "36.8%",
        text: "",
        source: "w:sdt#0",
        hash: "h",
        info: null,
      },
    };
    const shownWith = (attrs: ClaimCheckAttributes) => {
      const { editor } = editorWith([
        {
          type: "paragraph",
          content: [marked("The rate is ", attrs), control, marked(" of sales of 40%.", attrs)],
        },
      ]);
      expect(claim(editor, "one").sentence.text).toBe(text);
      return { editor, shown: claim(editor, "one") };
    };
    const over = shownWith(check("one", text));
    expect(correctionsFor(over.editor, over.shown)).toEqual([]);
    const beside = shownWith(check("one", text, "40%"));
    expect(correctionsFor(beside.editor, beside.shown)).toHaveLength(1);

    const figured = (stated: string): ClaimCheckAttributes =>
      checkWithParts(basis("one", text), [
        part(0, text.length, "contradicted", {
          calculation: {
            agrees: false,
            stated,
            figure: {
              label: "Rate",
              formula: "n1",
              inputs: [
                {
                  name: "n1",
                  label: "Rate",
                  citation: evidence(),
                  number: {
                    chars: "38.6%",
                    at: 12,
                    value: 0.386,
                    scale: 1,
                    scaleWord: null,
                    unit: { kind: "percent" },
                    decimals: 1,
                    approximate: false,
                    reading: null,
                  },
                  cell: null,
                  unitStatement: null,
                },
              ],
              value: 0.386,
              unit: { kind: "percent" },
              approximate: false,
              shown: "38.6%",
              show: { language: "en", as: "percent", decimals: null, scale: null },
              literals: [],
              engine: 1,
              written: null,
            },
          },
        }),
      ]);
    const figure = shownWith(figured("36.8%"));
    expect(offersUseFigure(figure.editor, figure.shown)).toBe(false);
    const other = shownWith(figured("40%"));
    expect(offersUseFigure(other.editor, other.shown)).toBe(true);
  });

  // protects=Cut the unsupported part has the whole sentence written again, so it is offered only where no value of the Word file would be lost with it (#4978); fails_when=the sentence with a control offers it, or the same sentence in plain words doesn't
  test("offers no cut of a sentence that holds a Word control's value", () => {
    const words = "The rate is 36.8% of sales";
    const attrs = checkWithParts(basis("one", `${words}.`), [
      part(0, words.length + 1, "unsupported", {
        unsupported: { reason: null, covered: "The rate is 36.8%", uncovered: "of sales" },
      }),
    ]);
    const control = {
      type: WORD_ATOM_NODE,
      attrs: {
        kind: "control",
        label: "36.8%",
        text: "",
        source: "w:sdt#0",
        hash: "h",
        info: null,
      },
    };
    const offered = (...content: JSONContent[]) => {
      const { editor } = editorWith([
        {
          type: "paragraph",
          content: [...content, citation(evidence()), marked(".", attrs)],
        },
      ]);
      return offersCut(editor, claim(editor, "one"));
    };
    expect(offered(marked(words, attrs))).toBe(true);
    expect(offered(marked("The rate is ", attrs), control, marked(" of sales", attrs))).toBe(false);
  });

  test("uses the first, newest Document's choice when two Documents disagree", () => {
    const attrs = check("one", "The rate is 36.8%.", "36.8%", [
      { wording: "38.6%", evidence: evidence("newer") },
      { wording: "39.4%", evidence: evidence("older", "The rate is 39.4%.") },
    ]);
    const { editor, doc } = editorWith([
      { type: "paragraph", content: [marked("The rate is 36.8%.", attrs)] },
    ]);

    expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

    expect(saveCheckpoint).toHaveBeenCalledWith("mind", "accept");
    expect(textOf(editor)).toBe(`The rate is 38.6%${INLINE_NODE}.`);
    expect(citationsOf(editor).map((each) => each.documentId)).toEqual(["newer"]);
  });

  test("adds no space between Chinese wording and its Citation", async () => {
    const attrs = check("one", "比率是 36.8%。", "36.8%", [
      { wording: "百分之三十八点六", evidence: evidence("报告", "比率是百分之三十八点六。") },
    ]);
    const { editor, doc } = editorWith([
      { type: "paragraph", attrs: { id: "block-one" }, content: [marked("比率是 36.8%。", attrs)] },
    ]);

    expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

    expect(textOf(editor)).toBe(`比率是 百分之三十八点六${INLINE_NODE}。`);
    await vi.waitFor(() => expect(asked.checks).toHaveLength(1));
  });

  test("corrects a check of the whole sentence, as the background watch writes it", async () => {
    const whole: ClaimCheckAttributes = {
      ...basis("one", "The rate is 36.8%."),
      state: "contradicted",
      evidence: evidence(),
      correction: { from: "36.8%", choices: [{ wording: "38.6%", evidence: evidence() }] },
      says: "The Document says 38.6%, not 36.8%.",
    };
    const { editor, doc } = editorWith([
      {
        type: "paragraph",
        attrs: { id: "block-one" },
        content: [marked("The rate is 36.8%.", whole)],
      },
    ]);

    expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

    expect(saveCheckpoint).toHaveBeenCalledWith("mind", "accept");
    expect(textOf(editor)).toBe(`The rate is 38.6%${INLINE_NODE}.`);
    await vi.waitFor(() =>
      expect(asked.checks).toEqual([
        expect.objectContaining({
          from: { blockId: "block-one", offset: 0 },
          action: "check-against-documents",
        }),
      ]),
    );
    expect(claim(editor, "one").shown.state).toBe("needs-recheck");
  });

  test("corrects words that hold a no-break space, which the model wrote as an ordinary one", () => {
    const sentence = "The rate\u00a0is 36.8% this\u00a0year.";
    const whole: ClaimCheckAttributes = {
      ...basis("one", sentence),
      state: "contradicted",
      evidence: evidence(),
      correction: {
        from: "rate is 36.8%",
        choices: [{ wording: "rate is 38.6%", evidence: evidence() }],
      },
    };
    const { editor, doc } = editorWith([
      { type: "paragraph", attrs: { id: "block-one" }, content: [marked(sentence, whole)] },
    ]);

    expect(correctableCount(editor)).toBe(1);
    expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);
    expect(textOf(editor)).toBe(`The rate is 38.6% this\u00a0year${INLINE_NODE}.`);
  });

  test("a sentence whose words no longer match gets a problem and no edit", () => {
    const attrs = check("one", "The rate is 36.8%.");
    const { editor, doc } = editorWith([
      { type: "paragraph", content: [marked("The rate was 36.8%.", attrs)] },
    ]);
    const current = claim(editor, "one");
    expect(current.shown.state).toBe("needs-recheck");
    expect(correctionsFor(editor, current)).toEqual([]);

    expect(applyCorrection(editor, "mind", doc, current)).toBe(false);

    expect(textOf(editor)).toBe("The rate was 36.8%.");
    expect(useNotices.getState().errors.at(-1)?.message).toBe("error.check.partChanged");
    expect(recordAiUse).not.toHaveBeenCalled();
    expect(saveCheckpoint).not.toHaveBeenCalled();
    expect(asked.checks).toEqual([]);
  });

  test("old words repeated in their part are not guessed at", () => {
    const attrs = check("one", "36.8% was above 36.8%.");
    const valid = check("valid", "The rate is 36.8%.");
    const { editor } = editorWith([
      { type: "paragraph", content: [marked("36.8% was above 36.8%.", attrs)] },
      { type: "paragraph", content: [marked("The rate is 36.8%.", valid)] },
    ]);

    expect(correctionsFor(editor, claim(editor, "one"))).toEqual([]);
    expect(correctionsFor(editor, claim(editor, "valid"))).toHaveLength(1);
    expect(correctableCount(editor)).toBe(1);
  });

  test("bulk correction changes two sentences in one Undo, asks for each, and restores both checks", async () => {
    const first = check("first", "The first rate is 36.8%.");
    const second = check("second", "The second rate is 36.8%.");
    const { editor, doc } = editorWith([
      {
        type: "paragraph",
        attrs: { id: "first" },
        content: [marked("The first rate is 36.8%.", first)],
      },
      {
        type: "paragraph",
        attrs: { id: "second" },
        content: [marked("The second rate is 36.8%.", second)],
      },
    ]);
    const before = textOf(editor);
    let updates = 0;
    editor.on("update", () => updates++);

    expect(correctContradictions(editor, "mind", doc)).toBe(2);
    expect(saveCheckpoint).toHaveBeenCalledWith("mind", "accept");
    expect(updates).toBe(1);
    expect(textOf(editor)).toBe(
      `The first rate is 38.6%${INLINE_NODE}.\nThe second rate is 38.6%${INLINE_NODE}.`,
    );
    await vi.waitFor(() => expect(asked.checks).toHaveLength(2));

    expect(undoManager(editor)?.undoStack).toHaveLength(1);
    undoManager(editor)?.undo();

    expect(textOf(editor)).toBe(before);
    expect(claim(editor, "first")).toMatchObject({
      shown: { state: "contradicted" },
      check: { state: "contradicted", correction: first.correction },
    });
    expect(claim(editor, "second")).toMatchObject({
      shown: { state: "contradicted" },
      check: { state: "contradicted", correction: second.correction },
    });
    expect(generatedText(editor)).toEqual([]);
    expect(citationsOf(editor)).toEqual([]);
  });

  test("the badge corrects every part of every sentence, citing each Passage once, in one Undo", async () => {
    const text = "The break fee is $75,000, and the deposit is returned within 60 days.";
    const fee = {
      wording: "$57,000",
      evidence: evidence("lease", "paying a break fee of $57,000"),
    };
    const days = {
      wording: "30 days",
      evidence: evidence("schedule", "The Landlord shall return it within 30 days."),
    };
    const two = checkWithParts(basis("two", text), [
      contradictedPart(0, 24, "$75,000", [fee]),
      contradictedPart(30, 68, "60 days", [days]),
    ]);
    const one = check("one", "The rate is 36.8%.");
    const { editor, doc } = editorWith([
      { type: "paragraph", attrs: { id: "two" }, content: [marked(text, two)] },
      { type: "paragraph", attrs: { id: "one" }, content: [marked("The rate is 36.8%.", one)] },
    ]);
    const before = textOf(editor);
    expect(correctableCount(editor)).toBe(3);

    expect(correctContradictions(editor, "mind", doc)).toBe(3);

    expect(textOf(editor)).toBe(
      `The break fee is $57,000, and the deposit is returned within 30 days${INLINE_NODE}${INLINE_NODE}.\nThe rate is 38.6%${INLINE_NODE}.`,
    );
    expect(generatedText(editor)).toEqual([]);
    await vi.waitFor(() => expect(asked.checks).toHaveLength(2));

    expect(undoManager(editor)?.undoStack).toHaveLength(1);
    undoManager(editor)?.undo();

    expect(textOf(editor)).toBe(before);
    expect(claim(editor, "two").check.parts?.map((each) => each.verdict)).toEqual([
      "contradicted",
      "contradicted",
    ]);
  });

  test("the badge counts contradicted parts with a correction, beside an unsupported part too", async () => {
    const valid = check("valid", "The rate is 36.8%.");
    const legacy = checkWithParts(basis("legacy", "The old rate is 36.8%."), [
      part(0, 22, "contradicted"),
    ]);
    const unsupported = checkWithParts(basis("unsupported", "An unsupported sentence."), [
      part(0, 24, "unsupported"),
    ]);
    const mixed = "The rate is 36.8%, and costs fell.";
    const halfway = checkWithParts(basis("halfway", mixed), [
      contradictedPart(0, 17),
      part(23, 33, "unsupported"),
    ]);
    const { editor, doc } = editorWith([
      { type: "paragraph", attrs: { id: "valid" }, content: [marked("The rate is 36.8%.", valid)] },
      {
        type: "paragraph",
        attrs: { id: "legacy" },
        content: [marked("The old rate is 36.8%.", legacy)],
      },
      {
        type: "paragraph",
        attrs: { id: "unsupported" },
        content: [marked("An unsupported sentence.", unsupported)],
      },
      { type: "paragraph", attrs: { id: "halfway" }, content: [marked(mixed, halfway)] },
    ]);
    expect(claim(editor, "halfway").shown.state).toBe("contradicted");

    expect(correctableCount(editor)).toBe(2);
    expect(correctContradictions(editor, "mind", doc)).toBe(2);
    await vi.waitFor(() => expect(asked.checks).toHaveLength(2));
    expect(claim(editor, "valid").shown.state).toBe("needs-recheck");
    expect(claim(editor, "halfway").shown.state).toBe("needs-recheck");
  });

  test.each([
    {
      text: "Customer churn fell to 3.9 per cent after the onboarding redesign.",
      first: "Customer churn fell to 3.9 per cent",
      timing: "after the onboarding redesign",
      from: "3.9 per cent",
      to: "4.2 per cent",
      fixed: "Customer churn fell to 4.2 per cent after the onboarding redesign.",
    },
    {
      text: "客户流失率降至 3.9%，时点在引导流程重新设计之后。",
      first: "客户流失率降至 3.9%",
      timing: "时点在引导流程重新设计之后",
      from: "3.9%",
      to: "4.2%",
      fixed: "客户流失率降至 4.2%，时点在引导流程重新设计之后。",
    },
  ] as const)("the walk's sentence is corrected in one press, never Cut ($text)", async (each) => {
    const deck = evidence("deck", each.fixed);
    const attrs = checkWithParts(basis("one", each.text), [
      contradictedPart(0, each.first.length, each.from, [{ wording: each.to, evidence: deck }]),
      part(
        each.text.indexOf(each.timing),
        each.text.indexOf(each.timing) + each.timing.length,
        "supported",
        {
          evidence: [deck],
        },
      ),
    ]);
    const { editor, doc } = editorWith([
      { type: "paragraph", attrs: { id: "walk" }, content: [marked(each.text, attrs)] },
    ]);
    const shown = claim(editor, "one");
    expect(shown.shown.state).toBe("contradicted");

    expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

    expect(textOf(editor)).toBe(`${each.fixed.slice(0, -1)}${INLINE_NODE}${each.fixed.slice(-1)}`);
    expect(offersFixes(editor, claim(editor, "one"))).toBe(false);
    await vi.waitFor(() => expect(asked.checks).toHaveLength(1));
  });

  test("corrects each contradicted part of a two-part sentence on its own, then the other", async () => {
    const text = "The break fee is $75,000, and the deposit is returned within 60 days.";
    const fee = {
      wording: "$57,000",
      evidence: evidence("lease", "paying a break fee of $57,000"),
    };
    const days = {
      wording: "30 days",
      evidence: evidence("lease", "The Landlord shall return it within 30 days."),
    };
    const attrs = checkWithParts(basis("two", text), [
      contradictedPart(0, 24, "$75,000", [fee]),
      contradictedPart(30, 68, "60 days", [days]),
    ]);
    const { editor, doc } = editorWith([
      { type: "paragraph", attrs: { id: "block-two" }, content: [marked(text, attrs)] },
    ]);
    expect(
      correctionsFor(editor, claim(editor, "two")).map(({ span, correction }) => [
        span,
        correction.choices[0]?.wording,
      ]),
    ).toEqual([
      [{ start: 0, end: 24 }, "$57,000"],
      [{ start: 30, end: 68 }, "30 days"],
    ]);

    expect(applyCorrection(editor, "mind", doc, claim(editor, "two"), { start: 30, end: 68 })).toBe(
      true,
    );

    expect(textOf(editor)).toBe(
      `The break fee is $75,000, and the deposit is returned within 30 days${INLINE_NODE}.`,
    );
    // The old check stays until the re-check answers, so the other part waits for it.
    expect(claim(editor, "two").shown.state).toBe("needs-recheck");
    await vi.waitFor(() => expect(asked.checks).toHaveLength(1));
    undoManager(editor)?.undo();
    expect(textOf(editor)).toBe(
      "The break fee is $75,000, and the deposit is returned within 60 days.",
    );
    expect(claim(editor, "two").shown.state).toBe("contradicted");
  });
});

describe("Old words a correction leaves alone (#1481)", () => {
  const cases = [
    { language: "English", before: "The rate is ", old: "36.8%", after: "." },
    { language: "Chinese", before: "增长率为", old: "36.8%", after: "。" },
  ];
  const deletionsIn = (editor: Editor) => {
    const found: string[] = [];
    editor.state.doc.descendants((node) => {
      if (node.marks.some((mark) => mark.type.name === PROPOSAL_DELETE_MARK))
        found.push(node.text ?? "");
      return true;
    });
    return found;
  };

  test.each(cases)(
    "in $language, words under someone's tracked deletion from Word keep it, and the same words without it are corrected",
    ({ before, old, after }) => {
      const text = `${before}${old}${after}`;
      for (const tracked of [true, false]) {
        const attrs = check(`rate-${tracked}`, text);
        const deletion = { type: PROPOSAL_DELETE_MARK, attrs: { id: "word-1", request: "word" } };
        const { editor, doc } = editorWith([
          {
            type: "paragraph",
            content: [
              marked(before, attrs),
              {
                type: "text",
                text: old,
                marks: [{ type: CLAIM_CHECK_MARK, attrs }, ...(tracked ? [deletion] : [])],
              },
              marked(after, attrs),
            ],
          },
        ]);
        const shown = claim(editor, `rate-${tracked}`);

        expect(correctionsFor(editor, shown)).toHaveLength(tracked ? 0 : 1);
        expect(applyCorrection(editor, "mind", doc, shown)).toBe(!tracked);
        expect(deletionsIn(editor)).toEqual(tracked ? [old] : []);
        expect(textOf(editor)).toBe(tracked ? text : `${before}38.6%${INLINE_NODE}${after}`);
      }
    },
  );

  test.each(cases)(
    "in $language, old words with a Citation inside them stay, and old words with one after them are corrected",
    ({ before, old, after }) => {
      for (const inside of [true, false]) {
        const text = `${before}${old}${after}`;
        const attrs = check(`cited-${inside}`, text);
        const source = citation(evidence("other", "Another quote."));
        const { editor, doc } = editorWith([
          {
            type: "paragraph",
            content: inside
              ? [
                  marked(`${before}${old.slice(0, 2)}`, attrs),
                  source,
                  marked(`${old.slice(2)}${after}`, attrs),
                ]
              : [marked(`${before}${old}`, attrs), source, marked(after, attrs)],
          },
        ]);
        const shown = claim(editor, `cited-${inside}`);
        const unchanged = textOf(editor);

        expect(correctionsFor(editor, shown)).toHaveLength(inside ? 0 : 1);
        expect(applyCorrection(editor, "mind", doc, shown)).toBe(!inside);
        if (inside) expect(textOf(editor)).toBe(unchanged);
        else expect(textOf(editor)).toContain(`${before}38.6%`);
      }
    },
  );
});

describe("A fix taken back and done again from outside the note (#2402)", () => {
  const { undo, redo } = useUndo.getState();

  const lineIn = (language: Language) => {
    const t: Translate = (key, params) => translate(language, key, params);
    const { line } = useUndo.getState();
    if (line?.change) return saidInLine(t, line.change.said).message;
    return line?.told ? saidInLine(t, line.told.says).message : null;
  };

  const contradicted = () => {
    const { editor, doc } = editorWith([
      {
        type: "paragraph",
        attrs: { id: "block-one" },
        content: [marked("The rate is 36.8%.", check("one", "The rate is 36.8%."))],
      },
    ]);
    return { editor, doc };
  };

  const shownOf = (editor: Editor) => ({
    text: textOf(editor),
    cited: citationsOf(editor).map((each) => each.documentId),
    mark: claim(editor, "one").shown.state,
  });
  const before = { text: "The rate is 36.8%.", cited: [], mark: "contradicted" };
  const fixed = {
    text: `The rate is 38.6%${INLINE_NODE}.`,
    cited: ["report"],
    mark: "needs-recheck",
  };

  beforeEach(() => {
    useUndo.setState({ done: [], undone: [], line: null, running: null, making: 0, places: [] });
  });

  test.each([
    { language: "en", said: "Changed to what the Document says" },
    { language: "zh-CN", said: "已改为文档的说法" },
  ] as const)(
    "⌘Z takes the fix back and ⇧⌘Z brings it back with its Citation, its line saying so ($language)",
    async ({ language, said }) => {
      const { editor, doc } = contradicted();
      expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);
      expect(shownOf(editor)).toEqual(fixed);
      expect(lineIn(language)).toBe(said);

      await undo();
      expect(shownOf(editor)).toEqual(before);
      expect(nextToRedo(useUndo.getState())).toBeDefined();

      await redo();
      expect(shownOf(editor)).toEqual(fixed);
      expect(lineIn(language)).toBe(said);

      await undo();
      expect(shownOf(editor)).toEqual(before);
    },
  );

  test("the note's own ⌘Z and ⇧⌘Z hand the fix to the window's Redo and Undo, and an edit after ends its Redo", async () => {
    const { editor, doc } = contradicted();
    applyCorrection(editor, "mind", doc, claim(editor, "one"));
    const [change] = useUndo.getState().done;

    editor.commands.undo();
    expect(shownOf(editor)).toEqual(before);
    expect(useUndo.getState().done).toEqual([]);
    expect(useUndo.getState().undone).toEqual([change]);
    expect(useUndo.getState().line).toBeNull();

    await redo();
    expect(shownOf(editor)).toEqual(fixed);
    expect(useUndo.getState().done).toEqual([change]);

    await undo();
    editor.commands.redo();
    expect(shownOf(editor)).toEqual(fixed);
    expect(useUndo.getState().done).toEqual([change]);
    expect(useUndo.getState().undone).toEqual([]);

    await undo();
    expect(nextToRedo(useUndo.getState())).toBe(change);
    editor.commands.insertContentAt(1, "Now ");
    expect(textOf(editor)).toBe("Now The rate is 36.8%.");
    expect(nextToRedo(useUndo.getState())).toBeUndefined();
    await redo();
    expect(textOf(editor)).toBe("Now The rate is 36.8%.");
  });
});

test("a correction of a whole sentence leaves its check to the model", async () => {
  const whole: ClaimCheckAttributes = {
    ...basis("one", "The rate is 36.8%."),
    state: "contradicted",
    evidence: evidence(),
    correction: { from: "36.8%", choices: [{ wording: "38.6%", evidence: evidence() }] },
    says: "The Document says 38.6%, not 36.8%.",
  };
  const { editor, doc } = editorWith([
    { type: "paragraph", content: [marked("The rate is 36.8%.", whole)] },
  ]);
  const earlier = claimCheckShown(claim(editor, "one").check, {
    footing: "not-yet-known",
    text: claim(editor, "one").sentence.text,
    versions: null,
    folderId: null,
    scope: null,
  });
  expect(earlier).toEqual({ state: "contradicted" });

  expect(applyCorrection(editor, "mind", doc, claim(editor, "one"))).toBe(true);

  await vi.waitFor(() => expect(asked.checks).toHaveLength(1));
});
