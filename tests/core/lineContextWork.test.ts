import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createDeliveredContext } from "../../src/core/answers/checks/contextStanding";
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

// protects=buildForTask checks whether later sections have opening lines without reading unit lines across every undelivered sentence in a long Note; fails_when=buildForTask scans undelivered sentences through full contextReader and triggers statesUnitOrScale on later sections
it("checks opening lines across remaining sentences without reading unit lines in later sections", () => {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment("content");
  const makeEl = (tag: string, words: string) => {
    const el = new Y.XmlElement(tag);
    const t = new Y.XmlText();
    t.insert(0, words);
    el.insert(0, [t]);
    return el;
  };
  const h1 = makeEl("heading", "Section 1");
  const p1 = makeEl("paragraph", "First sentence. Second sentence.");
  const h2 = makeEl("heading", "Section 2");
  const p2 = makeEl("paragraph", "Third sentence. Fourth sentence.");
  blocks.insert(0, [h1, p1, h2, p2]);
  const s1 = { element: p1, from: 0, to: 15, text: "First sentence." };
  const s2 = { element: p2, from: 16, to: 32, text: "Fourth sentence." };
  const readUnit = vi.spyOn(unitLines, "statesUnitOrScale");
  try {
    const contextOf = contextReader(null, createTableCache(), "Survey");
    const delivered = createDeliveredContext();
    const res = delivered.buildForTask(
      "t1",
      false,
      blocks,
      null,
      [s1],
      [1],
      [contextOf(s1)],
      [s1, s2],
      contextOf,
      null,
    );
    expect(res.framed).toBe(true);
    expect(res.opening).toBe(false);
    expect(readUnit).not.toHaveBeenCalled();

    const openingPara = makeEl("paragraph", "Note opening framing line.");
    blocks.insert(0, [openingPara]);
    const contextWithOpening = contextReader(null, createTableCache(), "Survey");
    const resOpening = delivered.buildForTask(
      "t2",
      false,
      blocks,
      null,
      [s1],
      [1],
      [contextWithOpening(s1)],
      [s1, s2],
      contextWithOpening,
      null,
    );
    expect(resOpening.opening).toBe(true);
    expect(contextWithOpening.hasOpening(p2)).toBe(true);
  } finally {
    readUnit.mockRestore();
    doc.destroy();
  }
});
