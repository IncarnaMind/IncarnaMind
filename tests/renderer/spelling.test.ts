/** Spelling corrections in the right-click menu (#5207), as the User sees the Note after one. */
import type { Editor, JSONContent } from "@tiptap/core";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { GENERATED_MARK, PROPOSAL_INSERT_MARK } from "../../src/core/api";
import { undoStackOf } from "../../src/renderer/src/editor/editorUndo";
import { correctInNote, wordAt } from "../../src/renderer/src/spelling";
import { boundEditorTo, clickIn, typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

vi.mock("../../src/renderer/src/core", () => {
  const nothing = new Proxy({}, { get: () => () => () => undefined });
  return { core: nothing, files: nothing };
});

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());

describe("the word a place in the text is in", () => {
  // protects=a right-click or the cursor finds the whole word it stands on, at either end too, and never its punctuation or a Chinese neighbour; fails_when=a correction would be asked for, or written over, more or less than the word
  test.each([
    ["Tides recieve light.", 8, "recieve"],
    ["Tides recieve light.", 6, "recieve"],
    ["Tides recieve light.", 13, "recieve"],
    ["(recieve), then", 8, "recieve"],
    ["They dont’t know", 7, "dont’t"],
    ["well-knwon tides", 7, "knwon"],
    ["潮汐recieve光", 5, "recieve"],
    ["one  two", 4, null],
    ["", 0, null],
  ])("%j at %i", (text, index, word) => {
    const at = wordAt(text, index);
    expect(at && text.slice(at.from, at.to)).toBe(word);
  });
});

describe("a correction in a Note", () => {
  const LOOK = [
    { type: "link", attrs: { href: "https://example.com/" } },
    { type: "bold" },
    { type: "highlight" },
  ];
  const line = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
  const words = (text: string, marks: JSONContent["marks"] = []): JSONContent => ({
    type: "text",
    text,
    marks,
  });
  function note(...content: JSONContent[]): Editor {
    const editor = boundEditorTo(new Y.Doc());
    editor.commands.setContent({ type: "doc", content });
    undoStackOf(editor)?.stopCapturing();
    return editor;
  }
  /** Each stretch of the Note's text with the names of its marks. */
  const read = (editor: Editor) => {
    const stretches: string[] = [];
    editor.state.doc.descendants((node) => {
      if (node.isText)
        stretches.push([node.text, ...node.marks.map((mark) => mark.type.name).sort()].join("|"));
    });
    return stretches;
  };

  // protects=a correction is one step of Undo apart from the typing before it, and keeps the word's bold, link and highlight, also where the word ends a link; fails_when=Undo takes the typing with it or leaves the correction, or the word loses its look
  test("is one step of Undo and keeps the word's look", () => {
    const editor = note(line(words("Tides "), words("recieve", LOOK), words(" light")));
    clickIn(editor, "Tides recieve light", { end: true });
    typeText(editor, " daily");
    correctInNote(editor, "recieve", 7, "receive");
    expect(read(editor)).toEqual(["Tides ", "receive|bold|highlight|link", " light daily"]);
    editor.commands.undo();
    expect(read(editor)).toEqual(["Tides ", "recieve|bold|highlight|link", " light daily"]);
  });

  // protects=#5207: a corrected word is the User's, as one typed over it is: no longer AI text, nor a waiting suggestion's word; fails_when=a word the User put right still counts as the AI's, or a Reject takes it
  test("makes the word the User's, as typing over it does", () => {
    for (const mark of [
      { type: GENERATED_MARK },
      { type: PROPOSAL_INSERT_MARK, attrs: { id: "one", request: "one" } },
    ]) {
      const editor = note(line(words("Tides recieve light", [mark])));
      correctInNote(editor, "recieve", 7, "receive");
      expect(read(editor)).toEqual([`Tides |${mark.type}`, "receive", ` light|${mark.type}`]);
    }
  });

  // protects=words written above the word while its menu was open don't send the correction to another place; fails_when=the correction overwrites other words
  test("finds the word again after the text above it grew", () => {
    const editor = note(line(words("First line")), line(words("Tides recieve light")));
    clickIn(editor, "First line");
    typeText(editor, "A much longer ");
    correctInNote(editor, "recieve", 19, "receive");
    expect(read(editor)).toEqual(["A much longer First line", "Tides receive light"]);
    correctInNote(editor, "recieve", 19, "receive");
    expect(read(editor)).toEqual(["A much longer First line", "Tides receive light"]);
  });

  // protects=a spelling correction stays in the page's text as typed and never writes into a footnote or over an accented word; fails_when=correctInNote picks a nearer footnote match or overwrites an accented word
  test("corrects the body word rather than a nearer footnote or an accented word", () => {
    const editor = note(
      line(words("First line")),
      line(
        words("Lead "),
        { type: "footnote", content: [words("Note recieve here.")] },
        words(" body"),
      ),
      line(words("Tides recieve light")),
    );
    let bodyPos = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "Tides recieve light") bodyPos = pos + "Tides ".length;
    });
    expect(bodyPos).toBeGreaterThan(0);
    // Insert text before the footnote and body so the footnote's "recieve" moves closer to the old
    // `bodyPos` than the shifted body "recieve" is.
    clickIn(editor, "First line");
    typeText(editor, "Added enough extra words here to shift it ");
    let fnAfter = -1;
    let bodyAfter = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "Note recieve here.") fnAfter = pos + "Note ".length;
      if (node.isText && node.text === "Tides recieve light") bodyAfter = pos + "Tides ".length;
    });
    expect(Math.abs(fnAfter - bodyPos)).toBeLessThan(Math.abs(bodyAfter - bodyPos));

    correctInNote(editor, "recieve", bodyPos, "receive");
    expect(read(editor)).toEqual([
      "Added enough extra words here to shift it First line",
      "Lead ",
      "Note recieve here.",
      " body",
      "Tides receive light",
    ]);

    // An accented word nearer than the exact typed word is left untouched.
    const accented = note(line(words("Send résumé now, then resume later.")));
    correctInNote(accented, "resume", 6, "continue");
    expect(read(accented)).toEqual(["Send résumé now, then continue later."]);
  });
});
