/**
 * Picture insertion while typing elsewhere (src/renderer/src/editor/pictures.ts; #1741):
 * - When the User moves the caret or edits the Note while a large photo is being resized, inserting
 *   the picture must not steal the caret to after the picture.
 * - When the User stays where they pasted without moving or editing, the caret still moves after
 *   the inserted picture as before.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD, PICTURE_NODE } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { stubEditorDom } from "../helpers/editorDom";

const preparePictureMock = vi.hoisted(() => vi.fn());

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => {} },
  files: { decodePicture: vi.fn() },
}));

vi.mock("../../src/renderer/src/pictureFile", () => ({
  isHeicPicture: () => false,
  preparePicture: preparePictureMock,
}));

import { insertPictures } from "../../src/renderer/src/editor/pictures";

const READY_PICTURE = {
  picture: { src: "data:image/jpeg;base64,AAAA", width: 800, height: 600 },
};

function editorWith(lines: string[]): Editor {
  return editorWithBlocks(
    lines.map((line) => ({
      type: "paragraph",
      content: line ? [{ type: "text", text: line }] : [],
    })),
  );
}

function editorWithBlocks(blocks: JSONContent[]): Editor {
  const content: JSONContent = { type: "doc", content: blocks };
  const editor = new Editor({
    element: null,
    extensions: noteExtensions(),
    content,
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  Object.defineProperty(editor, "isDestroyed", { get: () => false });
  onTestFinished(() => editor.destroy());
  return editor;
}

function blockOrder(editor: Editor): string[] {
  const blocks: string[] = [];
  editor.state.doc.forEach((child) => {
    blocks.push(child.type.name === PICTURE_NODE ? "PICTURE" : child.textContent);
  });
  return blocks;
}

function typeAtCaret(editor: Editor, text: string): void {
  editor.view.dispatch(editor.state.tr.insertText(text));
}

function deferredPicture() {
  let resolve!: (value: typeof READY_PICTURE) => void;
  const promise = new Promise<typeof READY_PICTURE>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("insertPictures selection preservation (#1741)", () => {
  afterEach(() => {
    preparePictureMock.mockReset();
    vi.unstubAllGlobals();
  });

  test.each([
    {
      name: "table",
      block: {
        type: "table",
        content: ["AB", "CD"].map((row) => ({
          type: "tableRow",
          content: [...row].map((word) => ({
            type: "tableCell",
            content: [{ type: "paragraph", content: [{ type: "text", text: word }] }],
          })),
        })),
      },
    },
    ...(["bulletList", "taskList"] as const).map((name) => ({
      name,
      block: {
        type: name,
        content: ["One", "Two"].map((word) => ({
          type: name === "taskList" ? "taskItem" : "listItem",
          content: [{ type: "paragraph", content: [{ type: "text", text: word }] }],
        })),
      },
    })),
    {
      name: "quote",
      block: {
        type: "blockquote",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Quote" }] }],
      },
    },
    { name: "code", block: { type: "codeBlock", content: [{ type: "text", text: "x = 1" }] } },
    {
      name: "footnote",
      block: {
        type: "paragraph",
        content: [
          { type: "text", text: "Before" },
          { type: "footnote", content: [{ type: "text", text: "footnote" }] },
          { type: "text", text: "After" },
        ],
      },
    },
    {
      name: "answer",
      block: {
        type: "answer",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Answer" }] }],
      },
    },
    {
      name: "comparison",
      block: {
        type: "comparisonTable",
        content: [
          {
            type: "comparisonRow",
            content: [
              {
                type: "comparisonCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Comparison" }] }],
              },
            ],
          },
        ],
      },
    },
  ])("keeps $name intact at every insertion position", async ({ name, block }) => {
    const content: JSONContent[] = [
      block,
      { type: "paragraph", content: [{ type: "text", text: "End" }] },
    ];
    const sample = editorWithBlocks(content);
    const size = sample.state.doc.content.size;
    const counts = (editor: Editor) => {
      const nodes: Record<string, number> = {};
      const words: string[] = [];
      editor.state.doc.descendants((node) => {
        nodes[node.type.name] = (nodes[node.type.name] ?? 0) + 1;
        if (node.isTextblock && node.textContent) words.push(node.textContent);
      });
      return { nodes, words, text: editor.state.doc.textContent };
    };
    const before = counts(sample);
    for (let at = 0; at <= size; at++) {
      vi.unstubAllGlobals();
      const editor = editorWithBlocks(content);
      const initialTopSize = editor.state.doc.child(0).nodeSize;
      const initialPosition = editor.state.doc.resolve(at);
      let textblock = 0;
      for (let depth = 1; depth <= initialPosition.depth; depth++) {
        if (textblock === 0 && initialPosition.node(depth).isTextblock) textblock = depth;
      }
      vi.stubGlobal("document", { activeElement: {}, body: {} });
      preparePictureMock.mockResolvedValueOnce(READY_PICTURE);
      await insertPictures(editor, [new File(["x"], "picture.jpg")], { at });
      editor.state.doc.check();
      const after = counts(editor);
      expect(after.nodes[PICTURE_NODE], `${name} at ${at}`).toBe(1);
      expect(after.text, `${name} at ${at}`).toBe(before.text);
      expect(after.words, `${name} at ${at}`).toEqual(before.words);
      for (const type of [
        "table",
        "tableRow",
        "tableCell",
        "tableHeader",
        "bulletList",
        "listItem",
        "taskList",
        "taskItem",
        "blockquote",
        "codeBlock",
        "footnote",
        "answer",
        "comparisonTable",
        "comparisonRow",
        "comparisonCell",
      ]) {
        expect(after.nodes[type] ?? 0, `${name} at ${at}: ${type}`).toBe(before.nodes[type] ?? 0);
      }
      if (
        (name === "answer" || name === "comparison" || textblock === 0) &&
        at > 0 &&
        at < initialTopSize
      ) {
        expect(editor.state.doc.child(1).type.name, `${name} at ${at}`).toBe(PICTURE_NODE);
      } else if (textblock > 0) {
        expect(
          editor.state.doc.nodeAt(initialPosition.after(textblock))?.type.name,
          `${name} at ${at}`,
        ).toBe(PICTURE_NODE);
      }
    }
  });

  test("typing after a new picture above two existing pictures keeps both", async () => {
    const picture: JSONContent = { type: PICTURE_NODE, attrs: READY_PICTURE.picture };
    const editor = editorWithBlocks([
      { type: "paragraph" },
      picture,
      picture,
      { type: "paragraph", content: [{ type: "text", text: "After." }] },
    ]);
    vi.stubGlobal("document", { activeElement: {}, body: {} });
    editor.commands.setTextSelection(1);
    preparePictureMock.mockResolvedValueOnce(READY_PICTURE);
    await insertPictures(editor, [new File(["x"], "picture.jpg", { type: "image/jpeg" })]);
    typeAtCaret(editor, "Here.");
    expect(blockOrder(editor)).toEqual(["", "PICTURE", "Here.", "PICTURE", "PICTURE", "After."]);
  });

  test.each([
    {
      name: "a table cell",
      container: {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Cell" }] }],
              },
            ],
          },
        ],
      },
      expected: "Cell",
    },
    {
      name: "a list",
      container: {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Item" }] }],
          },
        ],
      },
      expected: "Item",
    },
  ])(
    "a picture in $name leaves typing in the paragraph after it",
    async ({ container, expected }) => {
      const editor = editorWithBlocks([
        container,
        { type: "paragraph", content: [{ type: "text", text: "After." }] },
      ]);
      vi.stubGlobal("document", { activeElement: {}, body: {} });
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && at < 0) at = pos + 1;
      });
      editor.commands.setTextSelection(at);
      preparePictureMock.mockResolvedValueOnce(READY_PICTURE);
      await insertPictures(editor, [new File(["x"], "picture.jpg", { type: "image/jpeg" })]);
      typeAtCaret(editor, "Here.");
      const first = editor.state.doc.child(0).child(0);
      const parent = container.type === "table" ? first.child(0) : first;
      expect(parent.child(0).textContent).toBe(expected);
      expect(parent.child(1).type.name).toBe(PICTURE_NODE);
      expect(parent.child(2).textContent).toBe("Here.");
      expect(editor.state.doc.child(1).textContent).toBe("After.");
    },
  );

  test("several pictures dropped together leave the caret after the last", async () => {
    const editor = editorWith(["One.", "After."]);
    vi.stubGlobal("document", { activeElement: {}, body: {} });
    editor.commands.setTextSelection(1);
    preparePictureMock.mockResolvedValue(READY_PICTURE);
    await insertPictures(editor, [new File(["1"], "one.jpg"), new File(["2"], "two.jpg")], {
      at: 1,
    });
    typeAtCaret(editor, "Here.");
    expect(blockOrder(editor)).toEqual(["One.", "PICTURE", "PICTURE", "Here.After."]);
  });

  test("one Undo takes back each insertion and its new paragraph", async () => {
    stubEditorDom();
    const host = document.createElement("div");
    document.body.append(host);
    const note = new Y.Doc();
    const editor = new Editor({
      element: host,
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({ document: note, field: MIND_CONTENT_FIELD }),
      ],
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    try {
      editor.commands.setContent({ type: "doc", content: [{ type: "paragraph" }] });
      const history = yUndoPluginKey.getState(editor.state)?.undoManager;
      if (!history) throw new Error("No Note history");
      history.clear();
      Object.defineProperty(document, "activeElement", { value: host, configurable: true });
      typeAtCaret(editor, "Before.");
      preparePictureMock.mockResolvedValue(READY_PICTURE);
      await insertPictures(editor, [new File(["1"], "one.jpg")]);
      expect(blockOrder(editor)).toEqual(["Before.", "PICTURE", ""]);
      await insertPictures(editor, [new File(["2"], "two.jpg")]);
      expect(blockOrder(editor)).toEqual(["Before.", "PICTURE", "", "PICTURE", ""]);
      expect(editor.commands.undo()).toBe(true);
      expect(blockOrder(editor)).toEqual(["Before.", "PICTURE", ""]);
      expect(editor.commands.undo()).toBe(true);
      expect(blockOrder(editor)).toEqual(["Before."]);
    } finally {
      editor.destroy();
      note.destroy();
      host.remove();
    }
  });

  test("a picture finishing in one Note does not focus it while the User types in another", async () => {
    const first = editorWith(["First."]);
    const second = editorWith(["Second."]);
    vi.stubGlobal("document", { activeElement: {}, body: {} });
    first.commands.setTextSelection(1);
    const pending = deferredPicture();
    preparePictureMock.mockReturnValueOnce(pending.promise);
    const pasting = insertPictures(first, [new File(["x"], "picture.jpg")]);
    second.commands.setTextSelection(1);
    typeAtCaret(second, "Here.");
    const focus = vi.fn();
    Object.defineProperty(first.view, "focus", { value: focus, configurable: true });
    pending.resolve(READY_PICTURE);
    await pasting;
    typeAtCaret(second, "Still.");
    expect(blockOrder(second)).toEqual(["Here.Still.Second."]);
    expect(focus).not.toHaveBeenCalled();
  });

  // protects=a large photo finishing resize mid-word while the User is typing above it must not jump the caret to the trailing paragraph (#1741); fails_when=insertContentAt steals selection and splits the typed word across the picture
  test("keeps the User's caret when a pasted photo finishes mid-word above the paste point", async () => {
    const editor = editorWith(["One.", "Two."]);
    vi.stubGlobal("document", { activeElement: {}, body: {} });
    // Put caret at the end of "Two." and paste a photo.
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);

    const pending = deferredPicture();
    preparePictureMock.mockReturnValueOnce(pending.promise);
    const pasting = insertPictures(editor, [
      new File(["x"], "IMG_2205.jpg", { type: "image/jpeg" }),
    ]);

    // While resizing, User clicks at the start of "One." and types "E".
    editor.commands.setTextSelection(1);
    typeAtCaret(editor, "E");
    expect(blockOrder(editor)).toEqual(["EOne.", "Two."]);

    // Photo finishes resizing right between "E" and "arly.".
    pending.resolve(READY_PICTURE);
    await pasting;

    // User finishes typing "arly." at the current caret without re-clicking.
    typeAtCaret(editor, "arly.");

    expect(blockOrder(editor)).toEqual(["Early.One.", "Two.", "PICTURE", ""]);
  });

  test("keeps the User's caret when they clicked above before typing and the photo lands first", async () => {
    const editor = editorWith(["One.", "Two."]);
    vi.stubGlobal("document", { activeElement: {}, body: {} });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);

    const pending = deferredPicture();
    preparePictureMock.mockReturnValueOnce(pending.promise);
    const pasting = insertPictures(editor, [
      new File(["x"], "IMG_2205.jpg", { type: "image/jpeg" }),
    ]);

    // User clicks at the start of "One." before the photo lands, then types "Early." after it lands.
    editor.commands.setTextSelection(1);
    pending.resolve(READY_PICTURE);
    await pasting;

    typeAtCaret(editor, "Early.");
    expect(blockOrder(editor)).toEqual(["Early.One.", "Two.", "PICTURE", ""]);
  });

  test("maps the User's caret cleanly when typing below the paste point while the photo resizes", async () => {
    const editor = editorWith(["One.", "Two.", "Three."]);
    vi.stubGlobal("document", { activeElement: {}, body: {} });
    // Caret at end of "Two." (between "One." and "Three.").
    const endOfTwo = 1 + "One.".length + 2 + "Two.".length;
    editor.commands.setTextSelection(endOfTwo);

    const pending = deferredPicture();
    preparePictureMock.mockReturnValueOnce(pending.promise);
    const pasting = insertPictures(editor, [
      new File(["x"], "IMG_2205.jpg", { type: "image/jpeg" }),
    ]);

    // User clicks at the start of "Three." and types "La".
    const startOfThree = endOfTwo + 2;
    editor.commands.setTextSelection(startOfThree);
    typeAtCaret(editor, "La");

    pending.resolve(READY_PICTURE);
    await pasting;

    // User finishes typing "te." — caret must remain mapped inside "Late.Three.".
    typeAtCaret(editor, "te.");
    expect(blockOrder(editor)).toEqual(["One.", "Two.", "PICTURE", "Late.Three."]);
  });

  test("still places the caret after the picture when the User stays put after pasting", async () => {
    const editor = editorWith(["One.", "Two."]);
    vi.stubGlobal("document", { activeElement: {}, body: {} });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);

    const pending = deferredPicture();
    preparePictureMock.mockReturnValueOnce(pending.promise);
    const pasting = insertPictures(editor, [
      new File(["x"], "IMG_2205.jpg", { type: "image/jpeg" }),
    ]);

    pending.resolve(READY_PICTURE);
    await pasting;

    // Typing after waiting lands in the new paragraph below the picture.
    typeAtCaret(editor, "Below.");
    expect(blockOrder(editor)).toEqual(["One.", "Two.", "PICTURE", "Below."]);
  });
});
