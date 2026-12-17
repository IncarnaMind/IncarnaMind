/**
 * Reject and Reject all of a whole Block the AI adds, a paragraph, a list or a table, in real
 * bound editors (#4392). The Block goes whole, words the User typed inside it with it, and one ⌘Z
 * gives it all back, even when the AI wrote elsewhere in the Note meanwhile. A Block the User
 * starts inside it, by Enter or by a paste, is theirs and stays.
 */
import type { Editor } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
} from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { pendingProposals } from "../../src/shared/proposals";
import { boundEditorTo, clickIn, lineUp, pressEnter, typeText } from "../helpers/editor";

const FROM_HUB = Symbol("hub");
const AI_CHANGE = { id: "change-ai", request: "req-ai" };
const WORD_CHANGE = { id: "word:w:ins#1", request: "word:w:ins#1" };
const AI = { [GENERATED_MARK]: {} };

type Change = typeof AI_CHANGE | typeof WORD_CHANGE;

function line(text: string, marks: Record<string, unknown> = {}): Y.XmlElement {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, globalThis.crypto.randomUUID());
  const words = new Y.XmlText();
  words.insert(0, text, marks);
  paragraph.insert(0, [words]);
  return paragraph;
}

function wrap(name: string, children: Y.XmlElement[]): Y.XmlElement {
  const element = new Y.XmlElement(name);
  element.insert(0, children);
  return element;
}

const shapes = {
  paragraph: (marks: Record<string, unknown>) => line("alpha bravo charlie.", marks),
  cited: (marks: Record<string, unknown>) => {
    const paragraph = line("alpha bravo ", marks);
    const citation = new Y.XmlElement(CITATION_NODE);
    for (const [key, value] of Object.entries({
      id: "c1",
      passageId: "passage-1",
      documentId: "moon",
      documentName: "Moon",
      contentHash: "hash-moon",
      quote: "The Moon has no air.",
      check: "found",
    })) {
      citation.setAttribute(key, value);
    }
    const rest = new Y.XmlText();
    rest.insert(0, " charlie.", marks);
    paragraph.insert(1, [citation, rest]);
    return paragraph;
  },
  list: (marks: Record<string, unknown>) =>
    wrap("bulletList", [
      wrap("listItem", [line("alpha bravo.", marks)]),
      wrap("listItem", [line("charlie delta.", marks)]),
    ]),
  table: (marks: Record<string, unknown>) =>
    wrap("table", [
      wrap("tableRow", [
        wrap("tableCell", [line("alpha.", marks)]),
        wrap("tableCell", [line("bravo.", marks)]),
      ]),
      wrap("tableRow", [
        wrap("tableCell", [line("charlie.", marks)]),
        wrap("tableCell", [line("delta.", marks)]),
      ]),
    ]),
};

/**
 * The Note "Mine." with a Block of `shape` added whole after it, waiting: the AI's, its words
 * the AI's, or a Word file's, whose words are no one's in particular. Two windows and the core
 * sync with each other at once, as the app's do.
 */
function note(shape: keyof typeof shapes, change: Change = AI_CHANGE) {
  const core = new Y.Doc();
  const blocks = core.getXmlFragment(MIND_CONTENT_FIELD);
  const added = shapes[shape](change === AI_CHANGE ? AI : {});
  added.setAttribute(BLOCK_ID_ATTRIBUTE, "added");
  setProposal(added, blockProposal(change, "insert", ""));
  core.transact(() => blocks.insert(0, [line("Mine."), added]));
  const docs = [new Y.Doc(), new Y.Doc()];
  for (const doc of docs) Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), FROM_HUB);
  const all = [core, ...docs];
  for (const doc of all) {
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_HUB) return;
      for (const other of all) if (other !== doc) Y.applyUpdate(other, update, FROM_HUB);
    });
  }
  const [mine, other] = docs.map((doc) => boundEditorTo(doc, [ProposalReview])) as [Editor, Editor];
  return { core, blocks, mine, other };
}

/** Puts the caret `offset` characters into the first `words` in the Note, and types `typed`. */
function typeAt(editor: Editor, words: string, offset: number, typed: string): void {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isTextblock) return found < 0;
    const index = node.textContent.indexOf(words);
    if (index >= 0) found = pos + 1 + index + offset;
    return false;
  });
  if (found < 0) throw new Error(`"${words}" isn't in the Note.`);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, found)));
  typeText(editor, typed);
}

/** The Note as the User reads it: a line per text block, indented by its depth in lists and tables. */
function read(editor: Editor): string[] {
  const lines: string[] = [];
  const walk = (node: ProseMirrorNode, depth: number) => {
    if (node.isTextblock) {
      lines.push(`${"  ".repeat(depth)}${node.textContent}`);
      return;
    }
    node.forEach((child) => {
      walk(child, node.type.name === "doc" ? 0 : depth + 1);
    });
  };
  walk(editor.state.doc, 0);
  return lines;
}

type Decision = "Reject item" | "Reject all";

function reject(editor: Editor, decision: Decision, change: Change = AI_CHANGE): void {
  resolveInEditor(editor, decision === "Reject all" ? "all" : new Set([change.id]), "reject");
}

const undo = (editor: Editor) => yUndoPluginKey.getState(editor.state)?.undoManager.undo();

/** The AI writes a line at the end of the Note, from the core, as a Run does. */
function aiWrites(core: Y.Doc, text: string): void {
  const blocks = core.getXmlFragment(MIND_CONTENT_FIELD);
  core.transact(() => blocks.insert(blocks.length, [line(text, AI)]));
}

/** Pastes paragraphs at the caret as ProseMirror takes a paste from another app: open at both ends. */
function paste(editor: Editor, lines: string[]): void {
  const paragraphs = lines.map((text) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  }));
  const slice = Slice.maxOpen(Fragment.fromJSON(editor.schema, paragraphs));
  editor.view.dispatch(
    editor.state.tr.replaceSelection(slice).setMeta("paste", true).setMeta("uiEvent", "paste"),
  );
}

describe.each<Decision>(["Reject item", "Reject all"])(
  "%s of a Block the AI adds whole",
  (decision) => {
    it.each([
      ["a paragraph", "paragraph", "alpha bravo charlie.", 6],
      ["a list", "list", "charlie delta.", 0],
      ["a table", "table", "delta.", 0],
    ] as const)(
      "gives %s back with the User's words in it on one ⌘Z, after the AI wrote elsewhere",
      (_what, shape, words, offset) => {
        const { core, blocks, mine } = note(shape);
        typeAt(mine, words, offset, "XYZ");
        aiWrites(core, "Later.");
        const before = read(mine);
        expect(before.join("\n")).toContain("XYZ");
        reject(mine, decision);
        expect(read(mine).join("\n")).not.toContain("XYZ");
        aiWrites(core, "Later still.");
        undo(mine);
        expect(read(mine)).toEqual([...before, "Later still."]);
        expect(pendingProposals(blocks).map((each) => each.id)).toEqual([AI_CHANGE.id]);
      },
    );

    it("keeps a paragraph the User starts with Enter at the end of the AI's", () => {
      const { blocks, mine } = note("paragraph");
      clickIn(mine, "alpha bravo charlie.", { end: true });
      pressEnter(mine);
      typeText(mine, "my own line");
      reject(mine, decision);
      expect(read(mine)).toEqual(["Mine.", "my own line"]);
      expect(pendingProposals(blocks)).toEqual([]);
    });

    it("keeps a paragraph the User starts with Enter inside the AI's, and the AI's words after it go", () => {
      const { blocks, mine } = note("paragraph");
      typeAt(mine, "alpha bravo charlie.", 12, "");
      pressEnter(mine);
      pressEnter(mine);
      lineUp(mine);
      typeText(mine, "my own line");
      expect(read(mine)).toEqual(["Mine.", "alpha bravo ", "my own line", "charlie."]);
      reject(mine, decision);
      expect(read(mine)).toEqual(["Mine.", "my own line"]);
      expect(pendingProposals(blocks)).toEqual([]);
    });

    it("keeps an item the User starts with Enter in the AI's list", () => {
      const { blocks, mine } = note("list");
      clickIn(mine, "alpha bravo.", { end: true });
      pressEnter(mine);
      typeText(mine, "my item");
      expect(read(mine)).toEqual([
        "Mine.",
        "    alpha bravo.",
        "    my item",
        "    charlie delta.",
      ]);
      const before = read(mine);
      reject(mine, decision);
      expect(read(mine).map((each) => each.trim())).toEqual(["Mine.", "my item"]);
      expect(pendingProposals(blocks)).toEqual([]);
      undo(mine);
      expect(read(mine)).toEqual(before);
      expect(pendingProposals(blocks).map((each) => each.id)).toEqual([AI_CHANGE.id]);
    });

    it("keeps a paragraph the User pastes on a new line after the AI's", () => {
      const { blocks, mine } = note("paragraph");
      clickIn(mine, "alpha bravo charlie.", { end: true });
      pressEnter(mine);
      paste(mine, ["pasted line"]);
      reject(mine, decision);
      expect(read(mine)).toEqual(["Mine.", "pasted line"]);
      expect(pendingProposals(blocks)).toEqual([]);
    });

    it("keeps the paragraphs of a paste that start new lines inside the AI's", () => {
      const { blocks, mine } = note("paragraph");
      typeAt(mine, "alpha bravo charlie.", 12, "");
      paste(mine, ["one", "two", "three"]);
      reject(mine, decision);
      expect(read(mine).join("\n")).not.toMatch(/alpha|charlie/);
      expect(read(mine)).toContain("two");
      expect(pendingProposals(blocks)).toEqual([]);
    });
  },
);
