import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { prosemirrorToYXmlFragment, yUndoPluginKey } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CITATION_NODE,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  type ClaimChange,
  type ClaimCheckAttributes,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_INSERT_MARK,
  WORD_ATOM_NODE,
} from "../../src/core/api";
import { useChecks } from "../../src/renderer/src/checks";
import { placeChange } from "../../src/renderer/src/editor/changePlacement";
import { CitationNumbers } from "../../src/renderer/src/editor/citationNumbers";
import { ClaimChecks, shownClaims } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { paragraphPlaces } from "../../src/renderer/src/editor/paragraphPlaces";
import { changeOnCard } from "../../src/renderer/src/editor/rowResults";
import { useNotices } from "../../src/renderer/src/notices";
import { acceptChange, changeAt, changeToMake } from "../../src/renderer/src/ownChange";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { INLINE_NODE } from "../../src/shared/sentences";

/*
 * The change the User's own AI gives with a check (#3715) is offered only where it can be written:
 * the card, ⌘K and Accept ask one test. It is written word by word, so a Citation or a worked-out
 * figure between the words it changes stays exactly where it was; words it takes out that hold one
 * are refused, and the card leads with asking the AI instead.
 */

const { recordAiUse, recordUsage, saveCheckpoint } = vi.hoisted(() => ({
  recordAiUse: vi.fn(() => Promise.resolve([])),
  recordUsage: vi.fn(() => Promise.resolve()),
  saveCheckpoint: vi.fn(() => Promise.resolve(undefined)),
}));
vi.mock("../../src/renderer/src/core", () => ({
  core: {
    recordAiUse,
    saveCheckpoint,
    recordUsage,
    checkSentences: () => Promise.resolve({ kind: "checked" }),
  },
}));
const edits = vi.hoisted(() => ({ pending: {} as Record<string, unknown> }));
vi.mock("../../src/renderer/src/editWithAi", () => ({
  resolveProposalsIn: vi.fn(),
  requestEdit: vi.fn(),
  useEdits: { getState: () => ({ pending: edits.pending }) },
}));
vi.mock("../../src/renderer/src/modelInUse", () => ({ modelInUseOf: vi.fn() }));
vi.mock("../../src/renderer/src/handedFiles", () => ({ checksHandedFile: () => false }));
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

const MIND = "mind";

/** A check by the User's own AI that found the sentence overstated and gave `change`. */
const overstated = (text: string, change: ClaimChange): ClaimCheckAttributes => ({
  id: "own",
  request: "request-own",
  action: "check-against-documents",
  state: "unsupported",
  reason: null,
  detail: null,
  providerId: null,
  modelId: "Claude Code",
  text,
  evidence: null,
  says: null,
  unsupported: { reason: "The quotes say less.", covered: null, uncovered: null },
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [],
  excluded: [],
  checkedAt: "2026-01-01T00:00:00.000Z",
  change,
});

type MarkJSON = { type: string; attrs: Record<string, unknown> };

const marked = (text: string, attrs: ClaimCheckAttributes, more: MarkJSON[] = []): JSONContent => ({
  type: "text",
  text,
  marks: [{ type: CLAIM_CHECK_MARK, attrs: { ...attrs } }, ...more],
});

const source: CitationAttributes = {
  passageId: "passage-report",
  documentId: "report",
  documentName: "Harbour report",
  contentHash: "hash-report",
  pageFrom: 1,
  pageTo: 1,
  location: null,
  quote: "The pontoon takes one boat at a time until 2027.",
  check: "found",
  checkReason: null,
};
const citation: JSONContent = { type: CITATION_NODE, attrs: source };

const figure = calculatedFigureNode(
  {
    label: "Growth",
    formula: "",
    inputs: [],
    value: 0.2,
    unit: { kind: "percent" },
    approximate: false,
    shown: "20.0%",
    show: { language: "en", as: "percent", decimals: 1, scale: null },
    literals: [],
    engine: FORMULA_VERSION,
    written: null,
    analysis: { analysis: 1, result: "growth" },
  },
  "figure",
  "run-1",
);

const editorWith = (content: JSONContent[]) =>
  editorOf([{ type: "paragraph", attrs: { id: "block" }, content }]);

function editorOf(blocks: JSONContent[]): { editor: Editor; doc: Y.Doc } {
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

const claim = (editor: Editor) => {
  const found = shownClaims(editor.state).find((each) => each.check.id === "own");
  if (!found) throw new Error("No shown claim.");
  return found;
};

/** The paragraph's text, a Citation or figure as the object character. */
const textOf = (editor: Editor) => {
  let found = "";
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    found = paragraphPlaces(node, pos).text;
    return false;
  });
  return found;
};

const nodesOf = (editor: Editor) => {
  const names: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isInline && !node.isText) names.push(node.type.name);
    return true;
  });
  return names;
};

const generatedText = (editor: Editor) => {
  const found: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isText && node.marks.some((mark) => mark.type.name === GENERATED_MARK))
      found.push(node.text ?? "");
    return true;
  });
  return found;
};

const errors = () => useNotices.getState().errors.map((each) => each.message);

beforeEach(() => {
  recordAiUse.mockClear();
  recordUsage.mockClear();
  saveCheckpoint.mockClear();
  edits.pending = {};
  useChecks.setState({ running: {} });
  useNotices.setState({ errors: [], confirmation: null });
});

describe("Accept writes the change and keeps every Citation and figure where it is", () => {
  test("a change inside the sentence leaves it checked, waiting for its AI's next check", () => {
    const text = "The ferry runs every 30 minutes all summer.";
    const replace = "every 30 minutes all summer";
    const written = "on spring tides in July and August";
    const { editor, doc } = editorWith([
      marked(text, overstated(text, { replace, with: written })),
    ]);

    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(true);

    expect(saveCheckpoint).toHaveBeenCalledWith(MIND, "accept");
    expect(recordUsage).toHaveBeenCalledWith({
      event: "check_fix_applied",
      fields: { way: "check_change" },
    });
    expect(claim(editor).sentence.text).toBe(text.replace(replace, written));
    expect(claim(editor).shown.state).toBe("needs-recheck");
  });

  test("a change of the whole sentence, up to the stop after its Citation, keeps the Citation before the stop", () => {
    const text = "The pontoon takes two boats at a time.";
    const written = "The pontoon takes one boat at a time until 2027.";
    const attrs = overstated(text, { replace: text, with: written });
    const { editor, doc } = editorWith([
      marked("The pontoon takes two boats at a time", attrs),
      citation,
      marked(".", attrs),
    ]);
    expect(placeChange(editor.state, claim(editor)).ok).toBe(true);

    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(true);

    expect(textOf(editor)).toBe(`The pontoon takes one boat at a time until 2027${INLINE_NODE}.`);
    expect(nodesOf(editor)).toEqual([CITATION_NODE]);
    expect(claim(editor).sentence.text).toBe(written);
    expect(claim(editor).shown.state).toBe("needs-recheck");
    expect(generatedText(editor)).toEqual(["one", "boat", " until 2027"]);
  });

  // protects=words the source's quote holds aren't marked as AI text once the User accepts them, and words the AI wrote stay marked (#5017); fails_when=a quoted correction is marked as AI text, or the AI's own wording loses its mark
  test("the source's own words aren't marked as AI text, and the AI's own words are", () => {
    const text = "The pontoon takes two boats at a time.";
    for (const [written, marks] of [
      ["one boat at a time", []],
      ["only one boat at a time", ["only", "one boat"]],
    ] as const) {
      const attrs = {
        ...overstated(text, { replace: "two boats at a time", with: written }),
        evidence: source,
      };
      const { editor, doc } = editorWith([marked(text, attrs)]);
      expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(true);
      expect(textOf(editor)).toBe(`The pontoon takes ${written}.`);
      expect(generatedText(editor)).toEqual(marks);
    }
  });

  test("a change around a Citation in the middle of the sentence keeps it after the words it cites", () => {
    const text = "Revenue rose 8% in Q3 and margins fell.";
    const attrs = overstated(text, { replace: "8% in Q3", with: "9% in Q4" });
    const { editor, doc } = editorWith([
      marked("Revenue rose 8%", attrs),
      citation,
      marked(" in Q3 and margins fell.", attrs),
    ]);

    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(true);

    expect(textOf(editor)).toBe(`Revenue rose 9%${INLINE_NODE} in Q4 and margins fell.`);
    expect(nodesOf(editor)).toEqual([CITATION_NODE]);
  });

  // protects=a change whose only difference beside a Citation is the spacing the sentence's text has where the Citation stands is written, the Citation kept; fails_when=the whole change is refused for a space
  test("a change that writes one space where a mid-sentence Citation leaves two is written, the Citation kept", () => {
    const text = "Kestrel Ferries carried 48,200  passengers in 2025.";
    const attrs = overstated(text, { replace: "48,200  passengers", with: "42,800 passengers" });
    const { editor, doc } = editorWith([
      marked("Kestrel Ferries carried 48,200 ", attrs),
      citation,
      marked(" passengers in 2025.", attrs),
    ]);
    expect(claim(editor).sentence.text).toBe(text);

    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(true);

    expect(textOf(editor)).toBe(
      `Kestrel Ferries carried 42,800 ${INLINE_NODE} passengers in 2025.`,
    );
    expect(generatedText(editor)).toEqual(["42,800"]);
  });

  test("a change beside a worked-out figure keeps the figure", () => {
    const text = "Growth was 20.0% in Q3.";
    const attrs = overstated(text, { replace: "20.0% in Q3", with: "20.0% in Q4" });
    const { editor, doc } = editorWith([
      marked("Growth was ", attrs),
      figure,
      marked(" in Q3.", attrs),
    ]);

    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(true);

    expect(textOf(editor)).toBe(`Growth was ${INLINE_NODE} in Q4.`);
    expect(nodesOf(editor)).toEqual([figure.type]);
  });
});

describe("a change to words with a raised digit is written as the AI wrote it (#5040)", () => {
  const RAISED = { type: "superscript", attrs: {} };
  /** The Note's words, a raised one as "<2>". */
  const shownOf = (editor: Editor) => {
    let words = "";
    editor.state.doc.descendants((node) => {
      const raised = node.marks.some((mark) => mark.type.name === "superscript");
      if (node.isText) words += raised ? `<${node.text}>` : node.text;
      return true;
    });
    return words;
  };

  // protects=a correction of 10², which the Note holds as "102" with its 2 raised, is offered and written as the AI wrote it, new digits plain unless it wrote them raised, a power it keeps still raised, and one Undo brings the power and its result back, in English and Chinese (#5040); fails_when=the change isn't offered, its new digits come out raised, the sentence keeps the old result, or Undo leaves plain digits
  test.each([
    ["10² litres", "102 litres", "The tank held 102 litres of water."],
    ["10² litres", "10³ litres", "The tank held 10³ litres of water."],
    ["10² litres", "10^2 litres", "The tank held 10^2 litres of water."],
    ["10² litres", "10², or 100, litres", "The tank held 10<2>, or 100, litres of water."],
    ["10² litres of water", "10² litres of oil", "The tank held 10<2> litres of oil."],
    ["The tank held 10² litres", "A tank held 12 litres", "A tank held 12 litres of water."],
    ["10²升", "102升", "储罐存有102升水。"],
    ["10²升水", "10³升水", "储罐存有10³升水。"],
  ])("%s to %s", (replace, written, shown) => {
    const zh = replace.includes("升");
    const [before, after] = zh
      ? ["储罐存有10", "升水。"]
      : ["The tank held 10", " litres of water."];
    const attrs = {
      ...overstated(`${before}2${after}`, { replace, with: written }),
      raised: `${before}²${after}`,
    };
    const { editor, doc } = editorWith([
      marked(before, attrs),
      marked("2", attrs, [RAISED]),
      marked(after, attrs),
    ]);
    const asked = shownOf(editor);
    expect(claim(editor).shown.state).toBe("unsupported");

    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(true);
    expect(errors()).toEqual([]);
    expect(shownOf(editor)).toBe(shown);
    expect(claim(editor).shown).toEqual({ state: "needs-recheck", why: "edited" });

    yUndoPluginKey.getState(editor.state)?.undoManager.undo();
    expect(shownOf(editor)).toBe(asked);
    expect(claim(editor).shown.state).toBe("unsupported");
    expect(changeToMake(editor, MIND, claim(editor)).ok).toBe(true);
  });

  // protects=a result asked about "102" offers no change on 10² (#5040); fails_when=its change is written over the power
  test("a result asked about the plain digits offers nothing on the power", () => {
    const attrs = overstated("The tank held 102 litres.", { replace: "102", with: "120" });
    const { editor } = editorWith([
      marked("The tank held 10", attrs),
      marked("2", attrs, [RAISED]),
      marked(" litres.", attrs),
    ]);
    expect(claim(editor).shown).toEqual({ state: "needs-recheck", why: "edited" });
    expect(changeToMake(editor, MIND, claim(editor)).ok).toBe(false);
  });
});

describe("Undo of Accept brings back the check where the sentence is then", () => {
  test("after another writer added a paragraph before it: on its words, and nowhere else", () => {
    const text = "The pontoon takes two boats at a time.";
    const attrs = overstated(text, { replace: "two boats", with: "one boat" });
    const { editor, doc } = editorWith([marked(text, attrs)]);

    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(true);
    expect(claim(editor).shown.state).toBe("needs-recheck");

    // Someone else, in another window, adds a paragraph before it: not a step of this Undo.
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    const added = new Y.XmlElement("paragraph");
    added.insert(0, [new Y.XmlText("The harbour office opens at nine.")]);
    other.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [added]);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)));
    other.destroy();

    yUndoPluginKey.getState(editor.state)?.undoManager.undo();

    const back = shownClaims(editor.state);
    expect(back).toHaveLength(1);
    expect(back[0]?.sentence.text).toBe(text);
    expect(back[0]?.shown.state).toBe("unsupported");
    expect(back[0]?.check.change).toEqual({ replace: "two boats", with: "one boat" });
  });
});

describe("a change that can't be written is never offered", () => {
  test.each([
    [
      "takes out words a Citation stands in",
      "Revenue rose 8% in Q3.",
      { replace: "rose 8% in Q3", with: "fell" },
      (attrs: ClaimCheckAttributes) => [
        marked("Revenue rose 8%", attrs),
        citation,
        marked(" in Q3.", attrs),
      ],
    ],
    [
      "takes out a worked-out figure",
      "Growth was 20.0% in Q3.",
      { replace: "Growth was 20.0%", with: "Growth was 25.0%" },
      (attrs: ClaimCheckAttributes) => [
        marked("Growth was ", attrs),
        figure,
        marked(" in Q3.", attrs),
      ],
    ],
  ] as const)(
    "one that %s: refused, and Accept leaves the Note as it was",
    (_, text, change, content) => {
      const { editor, doc } = editorWith(content(overstated(text, change)));
      const before = editor.state.doc.toJSON();

      expect(changeToMake(editor, MIND, claim(editor))).toEqual({ ok: false, why: "inside" });
      expect(changeAt(editor, MIND)).toBeNull();
      expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(false);

      expect(editor.state.doc.toJSON()).toEqual(before);
      expect(errors()).toEqual(["claim.change.inside"]);
      expect(saveCheckpoint).not.toHaveBeenCalled();
      expect(recordUsage).not.toHaveBeenCalled();
    },
  );

  // protects=a wrong answer in a drop-down is shown with the right one, and never written over the control; fails_when=the card shows no change at all, or Accept takes the drop-down out of the form
  test("one in a drop-down: refused, with the change to choose in Word", () => {
    const change = { replace: "Yes", with: "No" };
    const text = "Lone working permitted: Yes";
    const attrs = overstated(text, change);
    const chosen = (info: object | null): JSONContent => ({
      type: WORD_ATOM_NODE,
      attrs: { kind: "control", label: "Yes", source: "w:sdt#1", info },
      marks: [{ type: CLAIM_CHECK_MARK, attrs: { ...attrs } }],
    });
    const line = [marked("Lone working permitted: ", attrs)];
    const { editor, doc } = editorWith([...line, chosen({ choice: true })]);
    const before = editor.state.doc.toJSON();
    expect(changeToMake(editor, MIND, claim(editor))).toEqual({ ok: false, why: "choice", change });
    expect(changeAt(editor, MIND)).toBeNull();
    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(false);
    expect(editor.state.doc.toJSON()).toEqual(before);
    expect(errors()).toEqual(["claim.change.dropDown"]);

    const other = editorWith([...line, chosen(null)]).editor;
    expect(changeToMake(other, MIND, claim(other))).toEqual({ ok: false, why: "inside" });
  });

  test("words written right after a waiting change stay apart from it", () => {
    const text = "The pontoon takes two boats at a time.";
    const attrs = overstated(text, {
      replace: "boats at a time",
      with: "boats, at most, at a time",
    });
    const { editor, doc } = editorWith([
      marked("The pontoon takes two ", attrs),
      marked("boats", attrs, [
        { type: PROPOSAL_INSERT_MARK, attrs: { id: "change", request: "request" } },
      ]),
      marked(" at a time.", attrs),
    ]);

    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(true);

    const waiting: string[] = [];
    editor.state.doc.descendants((node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === PROPOSAL_INSERT_MARK))
        waiting.push(node.text ?? "");
      return true;
    });
    expect(waiting).toEqual(["boats"]);
    expect(textOf(editor)).toBe("The pontoon takes two boats, at most, at a time.");
  });

  test("a change waiting for the User over the words: refused, and says so", () => {
    const text = "The pontoon takes two boats at a time.";
    const attrs = overstated(text, { replace: "two boats", with: "one boat" });
    const { editor, doc } = editorWith([
      marked("The pontoon takes ", attrs),
      marked("two boats", attrs, [
        { type: PROPOSAL_INSERT_MARK, attrs: { id: "change", request: "request" } },
      ]),
      marked(" at a time.", attrs),
    ]);

    expect(changeToMake(editor, MIND, claim(editor))).toEqual({ ok: false, why: "review" });
    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(false);
    expect(errors()).toEqual(["claim.change.underReview"]);
  });

  test("while a check or an edit runs in the Note: not offered, nor by ⌘K, and Accept says why", () => {
    const text = "The pontoon takes two boats at a time.";
    const { editor, doc } = editorWith([
      marked(text, overstated(text, { replace: "two boats", with: "one boat" })),
    ]);
    editor.commands.setTextSelection(5);
    expect(changeAt(editor, MIND)).not.toBeNull();

    useChecks.setState({ running: { [MIND]: { requestId: "r", action: "whole-mind" } } });
    expect(changeToMake(editor, MIND, claim(editor))).toEqual({ ok: false, why: "checking" });
    expect(changeAt(editor, MIND)).toBeNull();
    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(false);
    expect(errors()).toEqual(["error.check.partChecking"]);

    useChecks.setState({ running: {} });
    edits.pending = { [MIND]: {} };
    expect(changeToMake(editor, MIND, claim(editor))).toEqual({ ok: false, why: "editing" });
    expect(changeAt(editor, MIND)).toBeNull();
  });

  test("words to change that aren't the sentence's any more: says the words changed", () => {
    const text = "The pontoon takes two boats at a time.";
    const { editor, doc } = editorWith([
      marked(text, overstated(text, { replace: "three boats", with: "one boat" })),
    ]);

    expect(changeToMake(editor, MIND, claim(editor))).toEqual({ ok: false, why: "changed" });
    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(false);
    expect(errors()).toEqual(["error.check.partChanged"]);
  });

  // protects=accepting a check change carries the own-AI program and reported model into recordAiUse (#4303 M7d); fails_when=acceptChange drops modelId or agent
  test("accepting a check change records both agent and reported model in ai_use", () => {
    const text = "The pontoon takes two boats at a time.";
    const check: ClaimCheckAttributes = {
      ...overstated(text, { replace: "two boats", with: "one boat" }),
      modelId: "claude-sonnet-5-5[1m]",
      agent: "Claude Code",
    };
    const { editor, doc } = editorWith([marked(text, check)]);
    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(true);
    expect(recordAiUse).toHaveBeenCalledWith([
      expect.objectContaining({
        mindId: MIND,
        kind: "outside-agent-change-accepted",
        providerId: null,
        modelId: "claude-sonnet-5-5[1m]",
        agent: "Claude Code",
      }),
    ]);
  });

  // protects=a checked form's wrong answer is corrected in its own cell, and the row is no longer said to be checked; fails_when=是 is changed in the question, the answer's cell takes the check of the row's first cell, or Accept isn't offered
  test.each([
    ["Is lone working permitted? (Yes or No)", "Yes", "No"],
    ["是否允许单独作业？", "是", "否"],
  ])("a row's change is written in the cell it is of: %s", (question, wrong, right) => {
    const cell = (id: string, content: JSONContent): JSONContent => ({
      type: "tableCell",
      content: [{ type: "paragraph", attrs: { id }, content: [content] }],
    });
    const check: ClaimCheckAttributes = {
      ...overstated(question, { replace: wrong, with: right }),
      state: "contradicted",
      judgedWith: { file: "file", table: "table" },
    };
    const { editor, doc } = editorOf([
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              cell("question", marked(question, check)),
              cell("answer", { type: "text", text: wrong }),
            ],
          },
        ],
      },
    ]);

    const shown = changeOnCard(editor.state.doc, claim(editor), { replace: wrong, with: right });
    expect(shown).toEqual({ kind: "anew", was: wrong, now: right });
    expect(acceptChange(editor, MIND, doc, claim(editor), false)).toBe(true);

    const cells: string[] = [];
    editor.state.doc.descendants((node) => {
      if (node.isTextblock) cells.push(node.textContent);
    });
    expect(cells).toEqual([question, right]);
    expect(shownClaims(editor.state).map(({ sentence }) => sentence.text)).toEqual([question]);
  });
});
