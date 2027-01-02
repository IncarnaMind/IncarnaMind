import type { JSONContent } from "@tiptap/core";
import { getSchema } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { updateYFragment } from "@tiptap/y-tiptap";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { blockProposal } from "../../src/core/proposals/write";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalRewrites } from "../../src/renderer/src/editor/proposalRewrites";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { recordedTarget } from "../../src/shared/proposals";
import { boundEditorTo } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterEach(() => vi.restoreAllMocks());
afterAll(() => vi.unstubAllGlobals());

const schema = getSchema(noteExtensions());

const CITATION_ATTRS = {
  id: "cite-1",
  documentId: "doc-1",
  documentName: "Tides.pdf",
  quote: "The tide is 3.",
  check: "found",
};

const FIGURE_ATTRS = {
  id: "figure-1",
  figure: {
    label: "Tide count",
    formula: "tide",
    inputs: [
      {
        name: "tide",
        label: "Tide count",
        citation: CITATION_ATTRS,
        number: {
          chars: "3",
          at: 12,
          value: 3,
          scale: 1,
          scaleWord: null,
          unit: { kind: "plain" },
          decimals: 0,
          approximate: false,
          reading: null,
        },
        cell: null,
        unitStatement: null,
      },
    ],
    value: 3,
    unit: { kind: "plain" },
    approximate: false,
    shown: "3",
    show: { language: "en", as: "number", decimals: 0, scale: null },
    literals: [],
    engine: FORMULA_VERSION,
    written: null,
  },
};

const CLAIM_CHECK_ATTRS = {
  id: "checked-claim",
  request: "check-note",
  action: "check-against-documents",
  state: "supported",
  reason: null,
  detail: null,
  providerId: "provider",
  modelId: "model",
  text: "Checked.",
  evidence: null,
  says: null,
  unsupported: null,
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: true },
  versions: [],
  excluded: [],
  checkedAt: "2026-11-12T09:00:00.000Z",
};

function editorWith(content: JSONContent[]) {
  const doc = new Y.Doc();
  updateYFragment(
    doc,
    doc.getXmlFragment(MIND_CONTENT_FIELD),
    schema.nodeFromJSON({ type: "doc", content }),
    { mapping: new Map(), isOMark: new Map() },
  );
  return boundEditorTo(doc, [], true);
}

function fireBeforeInput(
  editor: ReturnType<typeof editorWith>,
  inputType: string,
  targetRange?: { from: number; to: number },
): boolean {
  let prevented = false;
  const startDom = targetRange ? editor.view.domAtPos(targetRange.from) : null;
  const endDom = targetRange ? editor.view.domAtPos(targetRange.to) : null;
  const event = {
    type: "beforeinput",
    inputType,
    defaultPrevented: false,
    preventDefault() {
      prevented = true;
      event.defaultPrevented = true;
    },
    getTargetRanges: () =>
      startDom && endDom
        ? [
            {
              startContainer: startDom.node,
              startOffset: startDom.offset,
              endContainer: endDom.node,
              endOffset: endDom.offset,
              collapsed: targetRange?.from === targetRange?.to,
            } as StaticRange,
          ]
        : [],
  };
  const handled = editor.view.someProp("handleDOMEvents", (handlers) => {
    const fn = handlers.beforeinput;
    return fn ? Boolean(fn(editor.view, event as unknown as InputEvent)) : false;
  });
  return Boolean(handled || prevented);
}

function fireKeyDown(
  editor: ReturnType<typeof editorWith>,
  init: Partial<KeyboardEvent> & { key: string },
): boolean {
  let prevented = false;
  const event = {
    type: "keydown",
    code: init.key,
    keyCode: init.key === "Delete" ? 46 : init.key === "Backspace" ? 8 : 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    defaultPrevented: false,
    preventDefault() {
      prevented = true;
      event.defaultPrevented = true;
    },
    ...init,
  };
  const handled = editor.view.someProp("handleKeyDown", (f) =>
    f(editor.view, event as unknown as KeyboardEvent),
  );
  return Boolean(handled || prevented);
}

function posOfParagraph(editor: ReturnType<typeof editorWith>, id: string, side: "start" | "end") {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.attrs.id === id) {
      found = pos + 1 + (side === "end" ? node.content.size : 0);
    }
  });
  if (found < 0) throw new Error(`Missing paragraph ${id}`);
  return found;
}

describe("safe browser delete (F1 and F2)", () => {
  test("beforeinput deleteContentForward across paragraph edge preserves citations, footnotes, chips, figures, checks, and proposals", () => {
    const ref = { id: "chg-1", request: "req-1", target: recordedTarget("old") };
    const editor = editorWith([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "First." }] },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [
          { type: "text", text: "See " },
          { type: "citation", attrs: CITATION_ATTRS },
          { type: "footnote", attrs: { id: "fn-1" }, content: [{ type: "text", text: "Note." }] },
          { type: "documentChip", attrs: { documentId: "doc-1", name: "Tides" } },
          { type: "calculatedFigure", attrs: FIGURE_ATTRS },
          {
            type: "text",
            text: " Checked.",
            marks: [{ type: CLAIM_CHECK_MARK, attrs: CLAIM_CHECK_ATTRS }],
          },
          { type: "text", text: " old", marks: [{ type: PROPOSAL_DELETE_MARK, attrs: ref }] },
          {
            type: "text",
            text: " new",
            marks: [{ type: PROPOSAL_INSERT_MARK, attrs: ref }, { type: GENERATED_MARK }],
          },
        ],
      },
    ]);
    try {
      const end1 = posOfParagraph(editor, "p1", "end");
      const start2 = posOfParagraph(editor, "p2", "start");
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, end1)),
      );
      const handled = fireBeforeInput(editor, "deleteContentForward", { from: end1, to: start2 });
      expect(handled).toBe(true);
      const json = JSON.stringify(editor.getJSON());
      expect(editor.state.doc.childCount).toBe(1);
      expect(json).toContain('"type":"citation"');
      expect(json).toContain('"type":"footnote"');
      expect(json).toContain("Note.");
      expect(json).toContain('"type":"documentChip"');
      expect(json).toContain('"type":"calculatedFigure"');
      expect(json).toContain(`"type":"${CLAIM_CHECK_MARK}"`);
      expect(json).toContain(`"type":"${PROPOSAL_DELETE_MARK}"`);
      expect(json).toContain(`"type":"${PROPOSAL_INSERT_MARK}"`);
    } finally {
      editor.destroy();
    }
  });

  test("beforeinput deleteContentForward on selected taskList before a table preserves table row proposal", () => {
    const editor = editorWith([
      {
        type: "taskList",
        attrs: { id: "tasks" },
        content: [
          {
            type: "taskItem",
            attrs: { checked: true },
            content: [{ type: "paragraph", content: [{ type: "text", text: "Todo." }] }],
          },
        ],
      },
      {
        type: "table",
        attrs: { id: "tbl" },
        content: [
          {
            type: "tableRow",
            attrs: { proposal: blockProposal({ id: "row-del", request: "r1" }, "delete", "Old") },
            content: [
              {
                type: "tableCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Old" }] }],
              },
            ],
          },
        ],
      },
    ]);
    try {
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)));
      expect(fireBeforeInput(editor, "deleteContentForward")).toBe(true);
      const json = JSON.stringify(editor.getJSON());
      expect(json).not.toContain('"type":"taskList"');
      expect(json).toContain('"id":"row-del"');
    } finally {
      editor.destroy();
    }
  });

  test("beforeinput deleteWordForward before an inline atom deletes only the word and space, keeping chip, formula, and figure", () => {
    const cases: { name: string; atom: JSONContent }[] = [
      {
        name: "documentChip",
        atom: { type: "documentChip", attrs: { documentId: "doc-1", name: "Tides" } },
      },
      { name: "inlineMath", atom: { type: "inlineMath", attrs: { latex: "a+b" } } },
      { name: "calculatedFigure", atom: { type: "calculatedFigure", attrs: FIGURE_ATTRS } },
    ];
    for (const { name, atom } of cases) {
      const editor = editorWith([
        {
          type: "paragraph",
          attrs: { id: "p1" },
          content: [{ type: "text", text: "Document " }, atom, { type: "text", text: " end." }],
        },
      ]);
      try {
        const start = posOfParagraph(editor, "p1", "start");
        let atomEnd = -1;
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === name) atomEnd = pos + node.nodeSize;
        });
        expect(atomEnd).toBeGreaterThan(start);
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, start)),
        );
        // Simulate Windows Chromium reporting targetRange covering "Document " + the inline atom.
        expect(fireBeforeInput(editor, "deleteWordForward", { from: start, to: atomEnd })).toBe(
          true,
        );
        const json = JSON.stringify(editor.getJSON());
        expect(json, name).toContain(`"type":"${name}"`);
        expect(editor.state.doc.textBetween(1, editor.state.doc.content.size - 1, "", "")).toBe(
          " end.",
        );
      } finally {
        editor.destroy();
      }
    }
  });

  test("beforeinput delete inside plain words stays the browser's, and composing stays untouched", () => {
    const editor = editorWith([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Hello world." }] },
    ]);
    try {
      const start = posOfParagraph(editor, "p1", "start");
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, start + 3)),
      );
      expect(
        fireBeforeInput(editor, "deleteContentBackward", { from: start + 2, to: start + 3 }),
      ).toBe(false);
      expect(fireBeforeInput(editor, "deleteWordForward", { from: start + 3, to: start + 6 })).toBe(
        false,
      );

      // Composing at a block edge is untouched.
      const end = posOfParagraph(editor, "p1", "end");
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, end)),
      );
      Object.defineProperty(editor.view, "composing", { value: true, configurable: true });
      expect(fireBeforeInput(editor, "deleteContentForward")).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  test("beforeinput delete inside marked text in one paragraph is left to the browser", () => {
    const ref = { id: "chg-1", request: "req-1", target: recordedTarget("old") };
    const editor = editorWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          {
            type: "text",
            text: "bold ",
            marks: [{ type: "bold" }, { type: GENERATED_MARK }],
          },
          {
            type: "text",
            text: "note ",
            marks: [{ type: COMMENT_MARK, attrs: { id: "c1" } }],
          },
          {
            type: "text",
            text: "checked ",
            marks: [{ type: CLAIM_CHECK_MARK, attrs: CLAIM_CHECK_ATTRS }],
          },
          {
            type: "text",
            text: "added",
            marks: [{ type: PROPOSAL_INSERT_MARK, attrs: ref }, { type: GENERATED_MARK }],
          },
        ],
      },
    ]);
    try {
      const start = posOfParagraph(editor, "p1", "start");
      for (const offset of [3, 8, 14, 21]) {
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, start + offset)),
        );
        expect(
          fireBeforeInput(editor, "deleteContentBackward", {
            from: start + offset - 1,
            to: start + offset,
          }),
          `offset=${offset}`,
        ).toBe(false);
      }
      // Non-empty selection inside marked text in one paragraph is also left to the browser.
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, start, start + 4)),
      );
      expect(fireBeforeInput(editor, "deleteContentBackward")).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  test("word delete beside an inline atom preserves active marks for subsequent typing", () => {
    const editor = editorWith([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Bold ", marks: [{ type: "bold" }, { type: GENERATED_MARK }] },
          { type: "documentChip", attrs: { documentId: "doc-1", name: "Tides" } },
          { type: "text", text: " end." },
        ],
      },
    ]);
    try {
      const start = posOfParagraph(editor, "p1", "start");
      let atomEnd = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "documentChip") atomEnd = pos + node.nodeSize;
      });
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, start)),
      );
      expect(fireBeforeInput(editor, "deleteWordForward", { from: start, to: atomEnd })).toBe(true);
      const stored = editor.state.storedMarks ?? [];
      expect(stored.some((m) => m.type.name === "bold")).toBe(true);
      expect(stored.some((m) => m.type.name === GENERATED_MARK)).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  test("macOS Shift+Delete forwards to plain Delete while non-macOS Shift+Delete stays Cut", () => {
    const platformSpy = vi.spyOn(navigator, "platform", "get");
    const content: JSONContent[] = [
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "First." }] },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [{ type: "documentChip", attrs: { documentId: "doc-1", name: "Tides" } }],
      },
    ];

    platformSpy.mockReturnValue("MacIntel");
    const macEditor = editorWith(content);
    try {
      const end1 = posOfParagraph(macEditor, "p1", "end");
      macEditor.view.dispatch(
        macEditor.state.tr.setSelection(TextSelection.create(macEditor.state.doc, end1)),
      );
      expect(fireKeyDown(macEditor, { key: "Delete", shiftKey: true })).toBe(true);
      expect(macEditor.state.doc.childCount).toBe(1);
      expect(JSON.stringify(macEditor.getJSON())).toContain('"type":"documentChip"');
    } finally {
      macEditor.destroy();
    }

    platformSpy.mockReturnValue("Win32");
    const winEditor = editorWith(content);
    try {
      const end1 = posOfParagraph(winEditor, "p1", "end");
      winEditor.view.dispatch(
        winEditor.state.tr.setSelection(TextSelection.create(winEditor.state.doc, end1)),
      );
      expect(fireKeyDown(winEditor, { key: "Delete", shiftKey: true })).toBe(false);
      expect(winEditor.state.doc.childCount).toBe(2);
    } finally {
      winEditor.destroy();
    }
  });

  test("beforeinput deleteContentBackward after a picture selects then deletes it, and does nothing at Note start", () => {
    const editor = editorWith([
      {
        type: "picture",
        attrs: { id: "pic-1", src: "data:image/png;base64,AA==", alt: "Chart" },
      },
      { type: "paragraph", attrs: { id: "p2" }, content: [{ type: "text", text: "After." }] },
    ]);
    try {
      const start2 = posOfParagraph(editor, "p2", "start");
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, start2)),
      );
      expect(fireBeforeInput(editor, "deleteContentBackward")).toBe(true);
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
      expect(editor.state.doc.childCount).toBe(2);

      expect(fireBeforeInput(editor, "deleteContentBackward")).toBe(true);
      expect(editor.state.doc.childCount).toBe(1);
      expect(editor.state.doc.child(0).type.name).toBe("paragraph");

      const startOnly = posOfParagraph(editor, "p2", "start");
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, startOnly)),
      );
      const before = editor.getJSON();
      expect(fireBeforeInput(editor, "deleteContentBackward")).toBe(true);
      expect(editor.getJSON()).toEqual(before);
    } finally {
      editor.destroy();
    }
  });

  test("beforeinput deleteWordBackward after an inline atom deletes only the word and space, keeping the atom", () => {
    const cases: { name: string; atom: JSONContent }[] = [
      {
        name: "documentChip",
        atom: { type: "documentChip", attrs: { documentId: "doc-1", name: "Tides" } },
      },
      { name: "inlineMath", atom: { type: "inlineMath", attrs: { latex: "a+b" } } },
      { name: "calculatedFigure", atom: { type: "calculatedFigure", attrs: FIGURE_ATTRS } },
    ];
    for (const { name, atom } of cases) {
      const editor = editorWith([
        {
          type: "paragraph",
          attrs: { id: "p1" },
          content: [{ type: "text", text: "Start " }, atom, { type: "text", text: " word" }],
        },
      ]);
      try {
        let atomStart = -1;
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === name) atomStart = pos;
        });
        const end = posOfParagraph(editor, "p1", "end");
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, end)),
        );
        expect(fireBeforeInput(editor, "deleteWordBackward", { from: atomStart, to: end })).toBe(
          true,
        );
        expect(JSON.stringify(editor.getJSON()), name).toContain(`"type":"${name}"`);
        expect(editor.state.doc.textBetween(1, editor.state.doc.content.size - 1, "", "")).toBe(
          "Start ",
        );
      } finally {
        editor.destroy();
      }
    }
  });

  test("typing at the start of a hidden rewrite inserts User text without altering the hidden original", () => {
    const ref = {
      id: "rw-1",
      request: "req-1",
      target: recordedTarget("Original paragraph stays."),
    };
    const doc = new Y.Doc();
    const editor = boundEditorTo(doc, [ProposalRewrites], true);
    try {
      updateYFragment(
        doc,
        doc.getXmlFragment(MIND_CONTENT_FIELD),
        editor.schema.nodeFromJSON({
          type: "doc",
          content: [
            {
              type: "paragraph",
              attrs: { id: "rw" },
              content: [
                {
                  type: "text",
                  text: "Original paragraph stays.",
                  marks: [{ type: PROPOSAL_DELETE_MARK, attrs: ref }],
                },
                {
                  type: "text",
                  text: "Replacement paragraph shows.",
                  marks: [{ type: PROPOSAL_INSERT_MARK, attrs: ref }, { type: GENERATED_MARK }],
                },
              ],
            },
          ],
        }),
        { mapping: new Map(), isOMark: new Map() },
      );
      let startOfNew = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === "Replacement paragraph shows.") startOfNew = pos;
      });
      expect(startOfNew).toBeGreaterThan(1);
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, startOfNew)),
      );
      const handled = editor.view.someProp("handleTextInput", (fn) =>
        fn(editor.view, startOfNew, startOfNew, "X", () => editor.state.tr),
      );
      expect(handled).toBe(true);
      const json = JSON.stringify(editor.getJSON());
      expect(json).toContain('"text":"Original paragraph stays."');
      expect(json).toContain('"text":"X"');
      expect(json).toContain('"text":"Replacement paragraph shows."');
    } finally {
      editor.destroy();
      doc.destroy();
    }
  });

  test("composing at the start of a hidden rewrite leaves handleTextInput to ProseMirror so one Undo removes preedit and commit", () => {
    const ref = {
      id: "rw-1",
      request: "req-1",
      target: recordedTarget("Original paragraph stays."),
    };
    const doc = new Y.Doc();
    const editor = boundEditorTo(doc, [ProposalRewrites], true);
    try {
      updateYFragment(
        doc,
        doc.getXmlFragment(MIND_CONTENT_FIELD),
        editor.schema.nodeFromJSON({
          type: "doc",
          content: [
            {
              type: "paragraph",
              attrs: { id: "rw" },
              content: [
                {
                  type: "text",
                  text: "Original paragraph stays.",
                  marks: [{ type: PROPOSAL_DELETE_MARK, attrs: ref }],
                },
                {
                  type: "text",
                  text: "Replacement paragraph shows.",
                  marks: [{ type: PROPOSAL_INSERT_MARK, attrs: ref }, { type: GENERATED_MARK }],
                },
              ],
            },
          ],
        }),
        { mapping: new Map(), isOMark: new Map() },
      );
      let startOfNew = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === "Replacement paragraph shows.") startOfNew = pos;
      });
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, startOfNew)),
      );
      Object.defineProperty(editor.view, "composing", { value: true, configurable: true });
      const handled = editor.view.someProp("handleTextInput", (fn) =>
        fn(editor.view, startOfNew, startOfNew, "nihao", () =>
          editor.state.tr.insertText("nihao", startOfNew, startOfNew).setMeta("composition", 1),
        ),
      );
      expect(Boolean(handled)).toBe(false);
    } finally {
      editor.destroy();
      doc.destroy();
    }
  });
});
