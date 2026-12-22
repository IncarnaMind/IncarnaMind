import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { createElement, type NodeJSON } from "../../src/core/answers/blocks";
import { unreadPlacesIn } from "../../src/shared/unreadPlaces";

const atom = (kind: string, text: string, info: Record<string, unknown> | null = null) => ({
  type: "wordAtom",
  attrs: { kind, label: "", text, source: "x", hash: "h", info },
});
const paragraph = (...content: NodeJSON[]): NodeJSON => ({ type: "paragraph", content });
const text = (words: string): NodeJSON => ({ type: "text", text: words });
const footnote = (words: string): NodeJSON => ({ type: "footnote", content: [text(words)] });
const cell = (...content: NodeJSON[]): NodeJSON => ({
  type: "tableCell",
  attrs: { colspan: 1, rowspan: 1 },
  content,
});

const kindsIn = (...content: NodeJSON[]) => {
  const blocks = new Y.Doc().getXmlFragment("blocks");
  blocks.insert(
    0,
    content.map((node) => createElement(node)),
  );
  return unreadPlacesIn(blocks).map(({ kind }) => kind);
};

describe("the places a check doesn't read", () => {
  // protects=only a place with a sentence or a figure in it is named, in English and Chinese (#4978); fails_when=a cover's title or date, a page number, an empty control, a contents list or a footnote that only names a source is named, or a sentence, a figure or a Chinese amount isn't
  test.each<[string, NodeJSON, number]>([
    ["a sentence", atom("textBox", "Tolls went up in May."), 1],
    ["a Chinese sentence", atom("textBox", "五月起过路费上涨。"), 1],
    ["a figure", atom("textBox", "Tolls\n£4.20"), 1],
    ["a Chinese figure", atom("textBox", "营收增长42%"), 1],
    ["an amount in words", atom("textBox", "42 million"), 1],
    ["a numbered title", atom("textBox", "4. Harbour report"), 0],
    ["a title", atom("textBox", "Harbour report"), 0],
    ["a date", atom("textBox", "12 March 2026"), 0],
    ["a Chinese date", atom("textBox", "2026年3月12日"), 0],
    ["a year in a title", atom("textBox", "Annual report 2026"), 0],
    ["a page number", atom("textBox", "Page 3 of 12"), 0],
    ["a Chinese page number", atom("textBox", "第3页"), 0],
    ["a version", atom("textBox", "Version 2.1"), 0],
    ["nothing", atom("textBox", ""), 0],
    ["a contents list", atom("field", "Costs 4.20\t3", { field: "TOC" }), 0],
    ["an empty control", atom("control", "Click or tap here to enter text."), 0],
    ["an empty Chinese control", atom("control", "单击或点击此处输入文字。"), 0],
    ["a control with a sentence", atom("control", "The office answers in 5 days."), 1],
    ["an inserted sentence", atom("insertion", "The south pier stays open."), 1],
    ["a footnote that says something", footnote("The count leaves out school trips."), 1],
    ["a footnote with a link", footnote("See https://harbour.example/2026."), 0],
    ["a footnote with a page", footnote("Harbour office, p. 12."), 0],
    ["a footnote with a Chinese source", footnote("港务处：《统计》[M]，2026。"), 0],
    ["a footnote kept closed", atom("footnote", "The count leaves out school trips."), 1],
    ["a closed endnote with a source", atom("endnote", "Harbour office, p. 12."), 0],
  ])("%s", (_name, node, count) => {
    expect(kindsIn(paragraph(node))).toHaveLength(count);
  });

  // protects=a value read in its sentence or its row is never named as not read, and one no sentence can take is (#4978); fails_when=a filled-in contract names its parties as not read, or two sentences inserted into one are passed over
  test("a value inside a sentence is read with it", () => {
    const control = atom("control", "£4.20");
    expect(kindsIn(paragraph(text("The toll is "), control, text(" a car.")))).toEqual([]);
    expect(kindsIn(paragraph(control))).toEqual(["control"]);
    const row = (...cells: NodeJSON[]) => ({
      type: "table",
      content: [{ type: "tableRow", content: cells }],
    });
    expect(kindsIn(row(cell(paragraph(text("Toll"))), cell(paragraph(control))))).toEqual([]);
    expect(kindsIn(row(cell(paragraph(control))))).toEqual(["control"]);
    expect(
      kindsIn(
        paragraph(
          text("It fell. The "),
          atom("insertion", "toll rose. A new"),
          text(" pier opens."),
        ),
      ),
    ).toEqual(["change"]);
  });

  // protects=a sentence with an equation no words stand for is named once, wherever the equation is in it, and only that sentence (#4978); fails_when=a sentence asked with a hole goes unnamed, or the sentence beside it is named too
  test("a sentence with an equation that has no words is named", () => {
    const equation = atom("equation", "");
    const named = (...content: NodeJSON[]) => {
      const blocks = new Y.Doc().getXmlFragment("blocks");
      blocks.insert(0, [createElement(paragraph(...content))]);
      return unreadPlacesIn(blocks).map(({ kind, words }) => [kind, words]);
    };
    expect(
      named(text("It fell in May. The toll is "), equation, text(" times "), equation, text(".")),
    ).toEqual([["equation", "The toll is"]]);
    expect(named(text("It fell in May. "), equation, text(" is the toll now."))).toEqual([
      ["equation", "is the toll now."],
    ]);
    expect(named(text("It fell in May. "), equation)).toEqual([]);
    expect(named(equation)).toEqual([]);
    expect(named(text("where "), equation)).toEqual([]);
    expect(named(text("The toll is given by "), equation)).toEqual([
      ["equation", "The toll is given by"],
    ]);
    const written = { type: "inlineMath", attrs: { latex: "t = 1. 2" } };
    expect(named(text("The toll is "), written, text(" times higher."))).toEqual([]);
  });
});
