import { getSchema, type JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { describe, expect, test } from "vitest";
import { changedTextBlocks, textBlocksChanged } from "../../src/renderer/src/editor/changedBlocks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

/*
 * Which text blocks a change to a Note touched, so the margin measures only their marks again
 * (#3943): a key or a check landing touches its own blocks; a block added or taken away, or a
 * table's rows changed, may move every mark under it.
 */

const schema = getSchema(noteExtensions());

const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: text ? [{ type: "text", text }] : [],
});
const row = (...cells: string[]): JSONContent => ({
  type: "tableRow",
  content: cells.map((text) => ({ type: "tableCell", content: [paragraph(text)] })),
});

const NEAP = "Neap tides come at the quarter moons.";
const HARBOURS = "Harbours publish the times of high water.";

const state = () =>
  EditorState.create({
    schema,
    doc: schema.nodeFromJSON({
      type: "doc",
      content: [
        paragraph("Tide notes"),
        { type: "table", content: [row(NEAP, "Ferry at 6.")] },
        paragraph(HARBOURS),
      ],
    }),
  });

/** Where the text block holding `words` starts. */
function blockOf(doc: ProseMirrorNode, words: string): number {
  let at = -1;
  doc.descendants((node, pos) => {
    if (at < 0 && node.isTextblock && node.textContent.includes(words)) at = pos;
    return at < 0;
  });
  return at;
}

/** Where `words` start in the text. */
const textAt = (doc: ProseMirrorNode, words: string) => {
  const block = blockOf(doc, words);
  return block + 1 + (doc.nodeAt(block)?.textContent.indexOf(words) ?? 0);
};

describe("The text blocks a change to a Note touched", () => {
  test("a key touches the block typed in, in a table's cell too", () => {
    const before = state();
    const typed = before.tr.insertText(" boat", textAt(before.doc, "Ferry") + 5).doc;
    expect(textBlocksChanged(before.doc, before.doc)).toEqual([]);
    expect(textBlocksChanged(before.doc, typed)).toEqual([blockOf(typed, "Ferry")]);
  });

  test("a check landing touches each block of its sentences and no other", () => {
    const before = state();
    const mark = schema.marks.bold?.create();
    if (!mark) throw new Error("The Note's schema has no bold.");
    const { tr } = before;
    for (const sentence of [NEAP, HARBOURS]) {
      const from = textAt(tr.doc, sentence);
      tr.addMark(from, from + sentence.length, mark);
    }
    expect(tr.doc.textContent).toBe(before.doc.textContent);
    expect(textBlocksChanged(before.doc, tr.doc)).toEqual([
      blockOf(tr.doc, NEAP),
      blockOf(tr.doc, HARBOURS),
    ]);
  });

  test("a block added, a row added or a block taken away may move every mark under it", () => {
    const before = state();
    const { doc } = before;
    const added = before.tr.insert(0, schema.nodeFromJSON(paragraph("Read them first."))).doc;
    expect(textBlocksChanged(doc, added)).toBeNull();
    const table = blockOf(doc, NEAP) - 3;
    const firstRow = doc.nodeAt(table + 1)?.nodeSize ?? 0;
    const rowAdded = before.tr.insert(table + 1 + firstRow, schema.nodeFromJSON(row("", ""))).doc;
    expect(rowAdded.nodeAt(table)?.childCount).toBe(2);
    expect(textBlocksChanged(doc, rowAdded)).toBeNull();
    const removed = before.tr.delete(0, doc.firstChild?.nodeSize ?? 0).doc;
    expect(textBlocksChanged(doc, removed)).toBeNull();
  });

  test("a paragraph turned into a heading touches that block", () => {
    const before = state();
    const heading = schema.nodes.heading;
    if (!heading) throw new Error("The Note's schema has no heading.");
    const turned = before.tr.setBlockType(0, 1, heading, { level: 2 }).doc;
    expect(turned.firstChild?.type).toBe(heading);
    expect(textBlocksChanged(before.doc, turned)).toEqual([0]);
  });

  test("changedTextBlocks reports exact before and after spans for each changed text block", () => {
    const before = state();
    const pos = textAt(before.doc, "Ferry") + 5;
    const after = before.tr.insertText(" boat", pos).doc;
    const blocks = changedTextBlocks(before.doc, after);
    expect(blocks).toHaveLength(1);
    const [entry] = blocks ?? [];
    expect(entry?.beforeFrom).toBe(blockOf(before.doc, "Ferry"));
    expect(entry?.afterFrom).toBe(blockOf(after, "Ferry"));
    expect(entry ? entry.afterTo - entry.afterFrom : 0).toBe(
      (entry ? entry.beforeTo - entry.beforeFrom : 0) + " boat".length,
    );
    expect(entry?.block.textContent).toBe("Ferry boat at 6.");
  });
});
