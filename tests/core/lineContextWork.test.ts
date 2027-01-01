import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { contextReader } from "../../src/core/answers/checks/lineContext";
import { createTableCache } from "../../src/core/answers/checks/verifyTables";
import * as figures from "../../src/shared/figures";
import * as unitLines from "../../src/shared/unitLines";

it("skips figure parsing when no unit line stands above the sentence", () => {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText();
  text.insert(0, "The total was 42 in 2025.");
  paragraph.insert(0, [text]);
  doc.getXmlFragment("content").insert(0, [paragraph]);
  const line = { element: paragraph, from: 0, to: 25, text: "The total was 42 in 2025." };
  const readFigures = vi.spyOn(figures, "holdsFigures");
  try {
    const first = contextReader(null, createTableCache(), "")(line);
    expect(first.frame).toBeUndefined();
    expect(readFigures).not.toHaveBeenCalled();
  } finally {
    readFigures.mockRestore();
    doc.destroy();
  }
});

// protects=contextReader memoizes pure figure checks across TableCaches so editing one paragraph in a long Note with unit lines does not re-parse every unchanged sentence; fails_when=a fresh TableCache re-runs holdsFigures on unchanged sentence text
it("reads the same sentence's figures once across Check pages and fresh TableCaches", () => {
  const doc = new Y.Doc();
  const unitParagraph = new Y.XmlElement("paragraph");
  const unitText = new Y.XmlText();
  unitText.insert(0, "All amounts are in USD thousands.");
  unitParagraph.insert(0, [unitText]);
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText();
  text.insert(0, "The total was 42 in 2025.");
  paragraph.insert(0, [text]);
  doc.getXmlFragment("content").insert(0, [unitParagraph, paragraph]);
  const line = { element: paragraph, from: 0, to: 25, text: "The total was 42 in 2025." };
  const cache = createTableCache();
  const readFigures = vi.spyOn(figures, "holdsFigures");
  try {
    const first = contextReader(null, cache, "")(line);
    expect(first.frame?.above).toContain("All amounts are in USD thousands.");
    const second = contextReader(null, cache, "")(line);
    expect(second).toEqual(first);
    expect(readFigures).toHaveBeenCalledTimes(1);
    const changed = { ...line, text: "The total was 43 in 2025." };
    expect(contextReader(null, cache, "")(changed).frame?.above).toContain(
      "All amounts are in USD thousands.",
    );
    expect(readFigures).toHaveBeenCalledTimes(2);
    // A fresh TableCache (as after an edit in another paragraph) still reuses the pure figure memo.
    expect(contextReader(null, createTableCache(), "")(line)).toEqual(first);
    expect(readFigures).toHaveBeenCalledTimes(2);
    const chinese = { ...line, text: "这个结果很好。" };
    const withoutFigures = contextReader(null, cache, "")(chinese);
    expect(withoutFigures.frame).toBeUndefined();
    expect(contextReader(null, cache, "")(chinese)).toEqual(withoutFigures);
    expect(readFigures).toHaveBeenCalledTimes(3);
  } finally {
    readFigures.mockRestore();
    doc.destroy();
  }
});

it("reads earlier unit lines once across Check pages", () => {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment("content");
  const paragraphs = ["Revenue was 1.", "Revenue was 2.", "Revenue was 3."].map((words) => {
    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    text.insert(0, words);
    paragraph.insert(0, [text]);
    return paragraph;
  });
  blocks.insert(0, paragraphs);
  const element = paragraphs[2];
  if (!element) throw new Error("Missing paragraph");
  const line = { element, from: 0, to: 14, text: "Revenue was 3." };
  const cache = createTableCache();
  const readUnit = vi.spyOn(unitLines, "statesUnitOrScale");
  try {
    const first = contextReader(null, cache, "")(line);
    const calls = readUnit.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    expect(contextReader(null, cache, "")(line)).toEqual(first);
    expect(readUnit).toHaveBeenCalledTimes(calls);
    const edited = paragraphs[0]?.toArray()[0];
    if (!(edited instanceof Y.XmlText)) throw new Error("Missing text");
    edited.delete(0, edited.length);
    edited.insert(0, "All amounts are in USD thousands.");
    const afterEdit = contextReader(null, createTableCache(), "")(line);
    expect(afterEdit.frame?.above).toContain("All amounts are in USD thousands.");
  } finally {
    readUnit.mockRestore();
    doc.destroy();
  }
});
