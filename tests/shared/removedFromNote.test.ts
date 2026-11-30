import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { removedFromNote } from "../../src/shared/proposals";

/** What the public API shows: each part listed among its parent's children, up to the Note. */
const listedUpTo = (blocks: Y.XmlFragment, part: Y.XmlElement | Y.XmlText): boolean => {
  for (let at: Y.XmlElement | Y.XmlText = part; ; ) {
    const parent = at.parent;
    if (!(parent instanceof Y.XmlFragment) || !parent.toArray().includes(at)) return false;
    if (parent === blocks) return true;
    if (!(parent instanceof Y.XmlElement)) return false;
    at = parent;
  }
};

const table = () => {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment("content");
  const element = new Y.XmlElement("table");
  const row = new Y.XmlElement("tableRow");
  const cell = new Y.XmlElement("tableCell");
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText("a1");
  paragraph.insert(0, [text]);
  cell.insert(0, [paragraph]);
  row.insert(0, [cell]);
  element.insert(0, [row]);
  blocks.insert(0, [element]);
  return { doc, blocks, element, row, cell, paragraph, text };
};

describe("a part taken out of a Note (#3958)", () => {
  it("reads as Yjs lists it: each part of one in the Note, none of one taken out", () => {
    const { blocks, element, row, cell, paragraph, text } = table();
    const parts = [element, row, cell, paragraph, text];
    expect(parts.map((part) => removedFromNote(part))).toEqual([false, false, false, false, false]);
    expect(parts.map((part) => listedUpTo(blocks, part))).toEqual([true, true, true, true, true]);

    row.delete(0, 1);
    expect(parts.map((part) => removedFromNote(part))).toEqual([false, false, true, true, true]);
    expect(parts.map((part) => !listedUpTo(blocks, part))).toEqual([
      false,
      false,
      true,
      true,
      true,
    ]);

    blocks.delete(0, 1);
    expect(parts.map((part) => removedFromNote(part))).toEqual([true, true, true, true, true]);
    expect(parts.map((part) => !listedUpTo(blocks, part))).toEqual([true, true, true, true, true]);
  });

  it("reads a part an Undo took out as taken out, and one it brought back as in the Note", () => {
    const { doc, blocks, row } = table();
    const undo = new Y.UndoManager(blocks, { captureTimeout: 0 });
    const added = new Y.XmlElement("tableCell");
    doc.transact(() => row.insert(1, [added]));
    undo.undo();
    expect(removedFromNote(added)).toBe(true);
    expect(listedUpTo(blocks, added)).toBe(false);

    const { blocks: other, row: kept, cell } = table();
    const back = new Y.UndoManager(other, { captureTimeout: 0 });
    kept.delete(0, 1);
    back.undo();
    const now = kept.get(0);
    expect(now).toBeInstanceOf(Y.XmlElement);
    expect(removedFromNote(now as Y.XmlElement)).toBe(false);
    expect(listedUpTo(other, now as Y.XmlElement)).toBe(true);
    expect(removedFromNote(cell)).toBe(true);
  });
});
