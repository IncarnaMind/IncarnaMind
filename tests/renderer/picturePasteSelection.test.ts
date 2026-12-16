/**
 * Picture insertion while typing elsewhere (src/renderer/src/editor/pictures.ts; #1741):
 * - When the User moves the caret or edits the Note while a large photo is being resized, inserting
 *   the picture must not steal the caret to after the picture.
 * - When the User stays where they pasted without moving or editing, the caret still moves after
 *   the inserted picture as before.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { PICTURE_NODE } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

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
  const content: JSONContent = {
    type: "doc",
    content: lines.map((line) => ({
      type: "paragraph",
      content: line ? [{ type: "text", text: line }] : [],
    })),
  };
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
