import type { JSONContent } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { AllSelection, NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { updateYFragment } from "@tiptap/y-tiptap";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { blockProposal } from "../../src/core/proposals/write";
import { NoteUndoKeys, undoInNote } from "../../src/renderer/src/editor/noteUndoKeys";
import { recordedTarget } from "../../src/shared/proposals";
import { boundEditorTo, editorExtensions, headlessEditor } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterEach(() => vi.restoreAllMocks());
afterAll(() => vi.unstubAllGlobals());

function startComposition(editor: ReturnType<typeof headlessEditor>, view: EditorView): void {
  for (const name of ["compositionSelection$", "compositionHistory$"]) {
    const plugin = editor.state.plugins.find((each) => {
      const key = Reflect.get(each, "key");
      return typeof key === "string" && key.startsWith(name);
    });
    const start = plugin?.props.handleDOMEvents?.compositionstart;
    if (!plugin || !start) throw new Error("The composition handler is missing.");
    expect(start.call(plugin, view, { type: "compositionstart" } as CompositionEvent)).toBe(false);
  }
}

function compositionKey(
  editor: ReturnType<typeof headlessEditor>,
  code: string,
  modifiers: Partial<KeyboardEvent> = {},
): void {
  const event = {
    key: "Process",
    keyCode: 229,
    code,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...modifiers,
  } as KeyboardEvent;
  for (const plugin of editor.state.plugins) {
    const key = Reflect.get(plugin, "key");
    if (
      typeof key !== "string" ||
      !["compositionHistory$", "compositionSelection$"].some((name) => key.startsWith(name))
    )
      continue;
    const keydown = plugin.props.handleDOMEvents?.keydown;
    if (keydown) keydown.call(plugin, editor.view, event);
  }
}

function expectPreservedWithEmptyParagraph(
  editor: ReturnType<typeof headlessEditor>,
  before: ReturnType<typeof editor.getJSON>,
): void {
  const content = editor.getJSON().content ?? [];
  const added = content.filter((node) => node.type === "paragraph" && !node.content?.length);
  expect(added).toHaveLength(1);
  expect(content.filter((node) => node !== added[0])).toEqual(before.content);
  expect(editor.state.selection).toBeInstanceOf(TextSelection);
  expect(editor.state.selection.empty).toBe(true);
}

describe("the page selection at composition start", () => {
  test("leaves direct input on a Note containing only a picture to the editor", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    editor.commands.setContent({
      type: "doc",
      content: [{ type: "picture", attrs: { src: "data:image/png;base64,AA==" } }],
    });
    const selection = NodeSelection.create(editor.state.doc, 0);
    editor.view.dispatch(editor.state.tr.setSelection(selection));
    const before = editor.getJSON();
    startComposition(editor, editor.view);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection.eq(selection)).toBe(true);
  });

  for (const place of ["selected", "before", "after", "inside"] as const)
    test(`keeps a picture ${place} a waiting Block`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
      const pending = blockProposal({ id: "change", request: "request" }, "delete", "");
      const picture = {
        type: "picture",
        attrs: { id: "target", src: "data:image/png;base64,AA==", alt: "Picture" },
      };
      const other = {
        type: "picture",
        attrs: { src: "data:image/png;base64,AA==", proposal: pending },
      };
      const selected =
        place === "selected"
          ? { ...picture, attrs: { ...picture.attrs, proposal: pending } }
          : picture;
      const content =
        place === "inside"
          ? [{ type: "blockquote", attrs: { proposal: pending }, content: [selected] }]
          : place === "before"
            ? [other, selected]
            : place === "after"
              ? [selected, other]
              : [selected];
      editor.commands.setContent({ type: "doc", content });
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.attrs.id === "target") at = pos;
      });
      expect(at).toBeGreaterThanOrEqual(0);
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)),
      );
      const before = editor.getJSON();
      startComposition(editor, editor.view);
      expectPreservedWithEmptyParagraph(editor, before);
    });

  for (const side of ["before", "after"] as const)
    test(`leaves a picture next to a paragraph with a waiting mark ${side}`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
      const mark = {
        type: "proposalDelete",
        attrs: { id: "change", request: "request", target: recordedTarget("Old words.") },
      };
      const pending = {
        type: "paragraph",
        content: [{ type: "text", text: "Old words.", marks: [mark] }],
      };
      const picture = {
        type: "picture",
        attrs: { id: "target", src: "data:image/png;base64,AA==", alt: "Picture" },
      };
      editor.commands.setContent({
        type: "doc",
        content: side === "before" ? [pending, picture] : [picture, pending],
      });
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.attrs.id === "target") at = pos;
      });
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)),
      );
      const before = editor.getJSON();
      startComposition(editor, editor.view);
      expectPreservedWithEmptyParagraph(editor, before);
    });

  test("keeps a selected checklist when composition starts without a key", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Checked." }] }],
            },
          ],
        },
      ],
    });
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)));
    startComposition(editor, editor.view);
    expect(editor.state.doc.child(0).type.name).toBe("taskList");
    expect(editor.state.doc.child(1).type.name).toBe("paragraph");
    expect(editor.state.selection).toBeInstanceOf(TextSelection);
  });

  test("leaves Select all containing a waiting change to the input method", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Before." }] },
        {
          type: "picture",
          attrs: {
            src: "data:image/png;base64,AA==",
            proposal: blockProposal({ id: "change", request: "request" }, "delete", ""),
          },
        },
        { type: "paragraph", content: [{ type: "text", text: "After." }] },
      ],
    });
    editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
    const before = editor.getJSON();
    startComposition(editor, editor.view);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection).toBeInstanceOf(AllSelection);
  });

  test("reads the caret before acting on a stale picture selection", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Before words." }] },
        { type: "picture", attrs: { src: "data:image/png;base64,AA==", alt: "Picture" } },
        { type: "paragraph", content: [{ type: "text", text: "After words." }] },
      ],
    });
    const actual = editor.view;
    const picture = actual.state.doc.child(0).nodeSize;
    actual.dispatch(actual.state.tr.setSelection(NodeSelection.create(actual.state.doc, picture)));
    const before = editor.getJSON();
    const force = vi.fn(() => {
      actual.dispatch(actual.state.tr.setSelection(TextSelection.create(actual.state.doc, 1)));
    });
    const flush = vi.fn();
    const focus = vi.fn();
    const view = {
      get state() {
        return editor.state;
      },
      editable: true,
      composing: false,
      hasFocus: () => true,
      focus,
      dispatch: actual.dispatch.bind(actual),
      domObserver: { forceFlush: force, flush },
    } as unknown as EditorView;
    startComposition(editor, view);
    expect(force).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledOnce();
    expect(view.state.selection.empty).toBe(true);
    expect(editor.getJSON()).toEqual(before);
    expect(focus).not.toHaveBeenCalled();
  });

  test("leaves an ordinary text selection to the input method without refocusing", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    editor.commands.setContent({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Before words." }] }],
    });
    const actual = editor.view;
    actual.dispatch(actual.state.tr.setSelection(TextSelection.create(actual.state.doc, 1, 7)));
    const before = editor.getJSON();
    const focus = vi.fn();
    const view = {
      get state() {
        return editor.state;
      },
      editable: true,
      composing: false,
      hasFocus: () => true,
      focus,
      dispatch: actual.dispatch.bind(actual),
      domObserver: { forceFlush: vi.fn(), flush: vi.fn() },
    } as unknown as EditorView;
    startComposition(editor, view);
    expect(view.state.selection.empty).toBe(false);
    expect(editor.getJSON()).toEqual(before);
    expect(focus).not.toHaveBeenCalled();
  });
});

describe("composing over a selected piece", () => {
  const chip: JSONContent = { type: "documentChip", attrs: { documentId: "doc", name: "Tides" } };
  for (const target of [
    { type: "picture", attrs: { src: "data:image/png;base64,AA==", alt: "Picture" } },
    { type: "blockMath", attrs: { latex: "a+b" } },
  ])
    test(`keeps a selected ${target.type} when composition starts without a key`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
      editor.commands.setContent({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Before." }] },
          target,
          { type: "paragraph", content: [{ type: "text", text: "After." }] },
        ],
      });
      const at = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)),
      );
      const before = editor.getJSON();
      startComposition(editor, editor.view);
      expect(editor.getJSON()).toEqual(before);
      expect(editor.state.selection.$from.parent.textContent).toBe("After.");
    });

  for (const blocked of ["code", "folded"] as const)
    test(`does not put input in ${blocked} text beside a waiting Block`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
      const proposal = blockProposal({ id: "change", request: "request" }, "delete", "");
      editor.commands.setContent({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Before." }] },
          { type: "picture", attrs: { src: "data:image/png;base64,AA==", proposal } },
          {
            type: blocked === "code" ? "codeBlock" : "paragraph",
            content: [{ type: "text", text: "Hidden or code." }],
          },
        ],
      });
      const at = editor.state.doc.child(0).nodeSize;
      if (blocked === "folded") {
        const next = editor.view.nodeDOM(at + editor.state.doc.child(1).nodeSize);
        if (!(next instanceof HTMLElement)) throw new Error("The next paragraph is missing.");
        next.hidden = true;
      }
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)),
      );
      startComposition(editor, editor.view);
      expect(editor.state.selection.$from.parent.textContent).toBe("Before.");
    });
  test("uses the next textblock beyond another Block", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    const proposal = blockProposal({ id: "change", request: "request" }, "delete", "");
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "picture", attrs: { src: "data:image/png;base64,AA==", proposal } },
        { type: "picture", attrs: { src: "data:image/png;base64,AA==" } },
        { type: "paragraph", content: [{ type: "text", text: "After." }] },
      ],
    });
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)));
    startComposition(editor, editor.view);
    expect(editor.state.selection.$from.parent.textContent).toBe("After.");
    expect(editor.state.doc.childCount).toBe(3);
  });
  const inlineSelections: [string, JSONContent[]][] = [
    ["one chip", [chip]],
    ["two chips", [chip, chip]],
    ["a footnote", [{ type: "footnote", content: [{ type: "text", text: "Footnote words." }] }]],
    ["a formula", [{ type: "inlineMath", attrs: { latex: "x+1" } }]],
  ];
  for (const [name, nodes] of inlineSelections)
    for (const withKey of [false, true])
      test(`prepares ${name} selected as text ${withKey ? "with" : "without"} a key`, () => {
        const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
        editor.commands.setContent({
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Before " },
                ...nodes,
                { type: "text", text: " after" },
              ],
            },
          ],
        });
        let from = -1;
        let to = -1;
        editor.state.doc.descendants((node, pos) => {
          if (node.isInline && node.isAtom && !node.isText) {
            if (from < 0) from = pos;
            to = pos + node.nodeSize;
            return false;
          }
          return true;
        });
        expect(from).toBeGreaterThan(0);
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
        );
        if (withKey) compositionKey(editor, "KeyC");
        else startComposition(editor, editor.view);
        expect(editor.state.selection.empty).toBe(true);
        expect(editor.state.doc.textContent).toBe("Before  after");
        expect(editor.state.doc.nodeAt(from)?.type.name).toBe("text");
      });

  test("leaves a text selection containing a chip and a letter untouched", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Before " }, chip, { type: "text", text: " after" }],
        },
      ],
    });
    let at = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "documentChip") at = pos;
    });
    expect(at).toBeGreaterThan(1);
    const selection = TextSelection.create(editor.state.doc, at - 1, at + 1);
    editor.view.dispatch(editor.state.tr.setSelection(selection));
    const before = editor.getJSON();
    startComposition(editor, editor.view);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection.eq(selection)).toBe(true);
  });

  test("leaves a selected line break to the editor", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Before" },
            { type: "hardBreak" },
            { type: "text", text: "After" },
          ],
        },
      ],
    });
    let at = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "hardBreak") at = pos;
    });
    expect(at).toBeGreaterThan(0);
    const selection = TextSelection.create(editor.state.doc, at, at + 1);
    editor.view.dispatch(editor.state.tr.setSelection(selection));
    const before = editor.getJSON();
    startComposition(editor, editor.view);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection.eq(selection)).toBe(true);
  });

  for (const withKey of [false, true])
    test(`keeps a text-selected chip inside a waiting Block ${withKey ? "with" : "without"} a key`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
      const proposal = blockProposal({ id: "change", request: "request" }, "insert", "");
      editor.commands.setContent({
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { proposal },
            content: [{ type: "text", text: "Before " }, chip],
          },
          { type: "paragraph", content: [{ type: "text", text: "After." }] },
        ],
      });
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "documentChip") at = pos;
      });
      expect(at).toBeGreaterThan(0);
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at, at + 1)),
      );
      const before = editor.getJSON();
      if (withKey) compositionKey(editor, "KeyC");
      else startComposition(editor, editor.view);
      expect(editor.getJSON()).toEqual(before);
      expect(editor.state.selection.empty).toBe(true);
      expect(editor.state.selection.$from.parent.textContent).toBe("After.");
    });

  for (const mode of ["node", "text"] as const)
    test(`replaces a ${mode}-selected chip away from a waiting change in the same paragraph`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
      const mark = {
        type: "proposalDelete",
        attrs: { id: "change", request: "request", target: recordedTarget("Old words.") },
      };
      editor.commands.setContent({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Old words.", marks: [mark] },
              { type: "text", text: " Unchanged words. " },
              chip,
              { type: "text", text: " after." },
            ],
          },
        ],
      });
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "documentChip") at = pos;
      });
      expect(at).toBeGreaterThan(0);
      editor.view.dispatch(
        editor.state.tr.setSelection(
          mode === "node"
            ? NodeSelection.create(editor.state.doc, at)
            : TextSelection.create(editor.state.doc, at, at + 1),
        ),
      );
      startComposition(editor, editor.view);
      expect(JSON.stringify(editor.getJSON())).not.toContain('"type":"documentChip"');
      expect(editor.state.doc.textContent).toBe("Old words. Unchanged words.  after.");
      expect(JSON.stringify(editor.getJSON())).toContain('"type":"proposalDelete"');
    });

  for (const mode of ["node", "text"] as const)
    test(`keeps a ${mode}-selected chip next to a waiting inline change`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
      const mark = {
        type: "proposalDelete",
        attrs: { id: "change", request: "request", target: recordedTarget("Old words.") },
      };
      editor.commands.setContent({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Old words.", marks: [mark] }, chip],
          },
          { type: "paragraph", content: [{ type: "text", text: "After." }] },
        ],
      });
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "documentChip") at = pos;
      });
      expect(at).toBeGreaterThan(0);
      editor.view.dispatch(
        editor.state.tr.setSelection(
          mode === "node"
            ? NodeSelection.create(editor.state.doc, at)
            : TextSelection.create(editor.state.doc, at, at + 1),
        ),
      );
      const before = editor.getJSON();
      compositionKey(editor, "KeyC");
      expect(editor.getJSON()).toEqual(before);
      expect(editor.state.selection.empty).toBe(true);
      expect(editor.state.selection.from).toBe(at + 1);
      editor.commands.insertContent("潮汐");
      const written: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.isText && node.text?.includes("潮汐"))
          written.push(...node.marks.map((mark) => mark.type.name));
      });
      expect(written).not.toContain("proposalDelete");
    });

  for (const side of ["after", "both"] as const)
    test(`puts input outside waiting words ${side} a chip`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
      const mark = {
        type: "proposalDelete",
        attrs: { id: "change", request: "request", target: recordedTarget("Old words.") },
      };
      editor.commands.setContent({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Before.", ...(side === "both" && { marks: [mark] }) },
              chip,
              { type: "text", text: "Old words.", marks: [mark] },
            ],
          },
          { type: "paragraph", content: [{ type: "text", text: "After." }] },
        ],
      });
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "documentChip") at = pos;
      });
      expect(at).toBeGreaterThan(0);
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)),
      );
      const before = editor.getJSON();
      compositionKey(editor, "KeyC");
      expect(editor.getJSON()).toEqual(before);
      if (side === "after") expect(editor.state.selection.from).toBe(at);
      else expect(editor.state.selection.$from.parent.textContent).toBe("After.");
      editor.commands.insertContent("潮汐");
      const written: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.isText && node.text?.includes("潮汐"))
          written.push(...node.marks.map((mark) => mark.type.name));
      });
      expect(written).not.toContain("proposalDelete");
    });

  test("uses the next textblock for direct input beside a chip and waiting words", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    const mark = {
      type: "proposalDelete",
      attrs: { id: "change", request: "request", target: recordedTarget("Old words.") },
    };
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Old words.", marks: [mark] },
            chip,
            { type: "text", text: " after" },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "Next." }] },
      ],
    });
    let at = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "documentChip") at = pos;
    });
    expect(at).toBeGreaterThan(0);
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)));
    const before = editor.getJSON();
    startComposition(editor, editor.view);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection.$from.parent.textContent).toBe("Next.");
  });

  for (const picture of [false, true])
    test(`leaves direct input beside waiting words in a Note with only one paragraph ${picture ? "and a picture" : ""} to the editor`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
      const mark = {
        type: "proposalDelete",
        attrs: { id: "change", request: "request", target: recordedTarget("Old words.") },
      };
      editor.commands.setContent({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Old words.", marks: [mark] }, chip],
          },
          ...(picture ? [{ type: "picture", attrs: { src: "data:image/png;base64,AA==" } }] : []),
        ],
      });
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "documentChip") at = pos;
      });
      expect(at).toBeGreaterThan(0);
      const selection = NodeSelection.create(editor.state.doc, at);
      editor.view.dispatch(editor.state.tr.setSelection(selection));
      const before = editor.getJSON();
      const forceFlush = vi.fn();
      const flush = vi.fn();
      const view = {
        get state() {
          return editor.state;
        },
        editable: true,
        composing: false,
        domObserver: { forceFlush, flush },
      } as unknown as EditorView;
      startComposition(editor, view);
      expect(editor.getJSON()).toEqual(before);
      expect(editor.state.selection.eq(selection)).toBe(true);
      expect(forceFlush).not.toHaveBeenCalled();
      expect(flush).not.toHaveBeenCalled();
    });

  for (const [code, modifiers] of [
    ["KeyC", {}],
    ["Digit3", { shiftKey: true }],
    ["Semicolon", {}],
    ["NumpadComma", {}],
  ] as const)
    test(`prepares a selected picture for composition from ${code}`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
      editor.commands.setContent({
        type: "doc",
        content: [
          { type: "picture", attrs: { src: "data:image/png;base64,AA==", alt: "Picture" } },
        ],
      });
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)));
      compositionKey(editor, code, modifiers);
      expect(editor.state.selection).toBeInstanceOf(TextSelection);
      expect(editor.state.doc.child(0).type.name).toBe("paragraph");
    });

  for (const [code, modifiers] of [
    ["Lang1", {}],
    ["ShiftLeft", {}],
    ["CapsLock", {}],
    ["ArrowLeft", {}],
    ["Escape", {}],
    ["Enter", {}],
    ["Backspace", {}],
    ["KeyC", { ctrlKey: true }],
    ["KeyC", { altKey: true }],
    ["KeyC", { metaKey: true }],
  ] as const)
    test(`leaves a selected picture on ${code} ${JSON.stringify(modifiers)}`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
      editor.commands.setContent({
        type: "doc",
        content: [
          { type: "picture", attrs: { src: "data:image/png;base64,AA==", alt: "Picture" } },
        ],
      });
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)));
      const before = editor.getJSON();
      compositionKey(editor, code, modifiers);
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
      expect(editor.getJSON()).toEqual(before);
    });

  test("replaces a selected inline formula without touching its neighbours", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Before " },
            { type: "inlineMath", attrs: { latex: "x+1" } },
            { type: "text", text: " after" },
          ],
        },
      ],
    });
    let position = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "inlineMath") position = pos;
    });
    expect(position).toBeGreaterThan(0);
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position)),
    );
    startComposition(editor, editor.view);
    expect(editor.state.doc.textContent).toBe("Before  after");
    expect(editor.state.doc.nodeAt(position)?.type.name).toBe("text");
    expect(editor.state.selection).toBeInstanceOf(TextSelection);
    expect(editor.state.selection.from).toBe(position);
  });

  test("keeps a selected waiting picture and places the caret beside it", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    const pending = blockProposal({ id: "change", request: "request" }, "delete", "");
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Before." }] },
        {
          type: "picture",
          attrs: { id: "target", src: "data:image/png;base64,AA==", proposal: pending },
        },
        { type: "paragraph", content: [{ type: "text", text: "After." }] },
      ],
    });
    let position = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "picture") position = pos;
    });
    expect(position).toBeGreaterThanOrEqual(0);
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position)),
    );
    const before = editor.getJSON();
    startComposition(editor, editor.view);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection).toBeInstanceOf(TextSelection);
    expect(editor.state.selection.empty).toBe(true);
  });

  test("does not flush the page when composing over plain selected text", () => {
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
    editor.commands.setContent({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Before words." }] }],
    });
    const actual = editor.view;
    actual.dispatch(actual.state.tr.setSelection(TextSelection.create(actual.state.doc, 1, 7)));
    const flush = vi.fn();
    const force = vi.fn();
    const view = {
      get state() {
        return editor.state;
      },
      editable: true,
      composing: false,
      hasFocus: () => true,
      focus: vi.fn(),
      dispatch: actual.dispatch.bind(actual),
      domObserver: { forceFlush: force, flush },
    } as unknown as EditorView;
    startComposition(editor, view);
    expect(flush).not.toHaveBeenCalled();
    expect(force).not.toHaveBeenCalled();
    expect(view.state.selection).toBeInstanceOf(TextSelection);
    expect(view.state.selection.empty).toBe(false);
  });

  test("composing at a GapCursor beside a picture, wordBlock, or divider undoes both words and created paragraph in one Undo", async () => {
    const blocks: JSONContent[] = [
      { type: "wordBlock", attrs: { id: "wb", kind: "control", text: "Kept Word." } },
      { type: "picture", attrs: { id: "pic", src: "data:image/png;base64,AA==", alt: "Pic" } },
      { type: "horizontalRule", attrs: { id: "hr" } },
      { type: "paragraph", attrs: { id: "tail" }, content: [{ type: "text", text: "End." }] },
    ];
    for (const gapPos of [0, 2]) {
      const doc = new Y.Doc();
      const editor = boundEditorTo(doc, [NoteUndoKeys], true);
      try {
        updateYFragment(
          doc,
          doc.getXmlFragment(MIND_CONTENT_FIELD),
          editor.schema.nodeFromJSON({ type: "doc", content: blocks }),
          { mapping: new Map(), isOMark: new Map() },
        );
        const undoManager = (
          editor.state.plugins
            .find((each) => Reflect.get(each, "key") === "y-undo$")
            ?.getState(editor.state) as { undoManager?: { clear(): void } } | undefined
        )?.undoManager;
        undoManager?.clear();

        editor.view.dispatch(
          editor.state.tr.setSelection(new GapCursor(editor.state.doc.resolve(gapPos))),
        );
        expect(editor.state.selection).toBeInstanceOf(GapCursor);
        const before = editor.getJSON();

        // Simulate CDP/direct compositionstart at the GapCursor, then gapcursor's beforeinput
        // (after microtask clears `starting`), then ProseMirror's composition transaction + end.
        startComposition(editor, editor.view);
        await Promise.resolve();
        // If compositionSelection did not prepare the GapCursor yet, prosemirror-gapcursor's
        // beforeinput runs here and creates a paragraph without `composition` meta.
        if (editor.state.selection instanceof GapCursor) {
          const event = { inputType: "insertCompositionText" } as InputEvent;
          editor.view.someProp("handleDOMEvents", (handlers) =>
            handlers.beforeinput ? handlers.beforeinput(editor.view, event) : false,
          );
        }
        expect(editor.state.selection).toBeInstanceOf(TextSelection);
        editor.view.dispatch(
          editor.state.tr
            .insertText("chao", editor.state.selection.from, editor.state.selection.to)
            .setMeta("composition", 1),
        );
        editor.view.dispatch(
          editor.state.tr
            .insertText("潮汐", editor.state.selection.from - 4, editor.state.selection.from)
            .setMeta("composition", 1),
        );
        for (const plugin of editor.state.plugins) {
          const key = Reflect.get(plugin, "key");
          if (typeof key === "string" && key.startsWith("compositionHistory$")) {
            plugin.props.handleDOMEvents?.compositionend?.call(plugin, editor.view, {
              type: "compositionend",
              data: "潮汐",
            } as CompositionEvent);
          }
        }
        const afterCommit = editor.getJSON();
        expect(JSON.stringify(afterCommit)).toContain("潮汐");

        undoInNote(editor);
        expect(editor.getJSON(), `gapPos=${gapPos}`).toEqual(before);
      } finally {
        editor.destroy();
        doc.destroy();
      }
    }
  });

  test("cancelling composition at a GapCursor removes the temporary paragraph", async () => {
    const doc = new Y.Doc();
    const editor = boundEditorTo(doc, [NoteUndoKeys], true);
    try {
      updateYFragment(
        doc,
        doc.getXmlFragment(MIND_CONTENT_FIELD),
        editor.schema.nodeFromJSON({
          type: "doc",
          content: [
            {
              type: "picture",
              attrs: { id: "pic", src: "data:image/png;base64,AA==", alt: "Pic" },
            },
            { type: "paragraph", attrs: { id: "tail" }, content: [{ type: "text", text: "End." }] },
          ],
        }),
        { mapping: new Map(), isOMark: new Map() },
      );
      editor.view.dispatch(
        editor.state.tr.setSelection(new GapCursor(editor.state.doc.resolve(0))),
      );
      const before = editor.getJSON();
      startComposition(editor, editor.view);
      expect(editor.state.doc.childCount).toBe(3);
      for (const plugin of editor.state.plugins) {
        const key = Reflect.get(plugin, "key");
        if (typeof key === "string" && key.startsWith("compositionHistory$")) {
          plugin.props.handleDOMEvents?.compositionend?.call(plugin, editor.view, {
            type: "compositionend",
            data: "",
          } as CompositionEvent);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(editor.getJSON()).toEqual(before);
    } finally {
      editor.destroy();
      doc.destroy();
    }
  });
});
