import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { createElement, type NodeJSON } from "../../src/core/answers/blocks";
import { claimSentenceFrame } from "../../src/shared/claimSentences";
import { projectedContent } from "../../src/shared/inlineText";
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
  // protects=whatever may say something is named, in English and Chinese, and only what surely says nothing isn't (#4978); fails_when=a figure that starts a line, a two-word sentence, a title, a chart or a footnote with a fact in it goes unnamed, or a prompt, a date, a page number, a contents list or a bare source is named
  test.each<[string, NodeJSON, number]>([
    ["a sentence", atom("textBox", "Tolls went up in May."), 1],
    ["two words", atom("textBox", "Fares fell."), 1],
    ["a sentence with no full stop", atom("textBox", "Fares rose sharply"), 1],
    ["a Chinese sentence", atom("textBox", "营收增长。"), 1],
    ["a figure", atom("textBox", "Tolls\n£4.20"), 1],
    ["a figure with its unit", atom("textBox", "400 metres"), 1],
    ["an amount in words", atom("textBox", "1.2 million visitors"), 1],
    ["a figure of a word", atom("textBox", "42%"), 1],
    ["a title", atom("textBox", "Harbour report"), 1],
    ["a title with a year", atom("textBox", "Annual report 2026"), 1],
    ["one word", atom("textBox", "Confidential"), 0],
    ["one Chinese word", atom("textBox", "机密"), 0],
    ["a date", atom("textBox", "12 March 2026"), 0],
    ["a month", atom("textBox", "March 2026"), 0],
    ["a Chinese date", atom("textBox", "2026年3月12日"), 0],
    ["a page number", atom("textBox", "Page 3 of 12"), 0],
    ["a Chinese page number", atom("textBox", "第3页"), 0],
    ["a list's number", atom("textBox", "4.2."), 0],
    ["nothing", atom("textBox", ""), 0],
    ["a contents list", atom("field", "Costs 4.20\t3", { field: "TOC" }), 0],
    ["a prompt", atom("control", "[vessels in the port]", { prompt: true }), 0],
    ["a prompt imported before", atom("control", "Click or tap here to enter text."), 0],
    ["a control with a sentence", atom("control", "The office answers in 5 days."), 1],
    ["an inserted sentence", atom("insertion", "The south pier stays open."), 1],
    ["a chart", atom("chart", ""), 1],
    ["a diagram", atom("smartArt", ""), 1],
    ["an equation", atom("equation", ""), 1],
    ["an equation held as text", { type: "inlineMath", attrs: { latex: "r=7" } }, 1],
    ["a picture", atom("picture", ""), 0],
    ["a footnote's sentence", footnote("The count leaves out school trips."), 0],
    [
      "words after a footnote's source",
      footnote("Works cost £2.1 million. See annex.pdf. The council agreed."),
      1,
    ],
    ["a fact with its source", footnote("Fares rose 7% in May, Harbour office, p. 4."), 0],
    ["a Chinese fact with its source", footnote("工程费用为210万元，见附件.pdf。"), 0],
    ["a footnote with a link", footnote("See https://harbour.example/2026/annual-7."), 0],
    ["a footnote with a page", footnote("Harbour office, 2019, pp. 12–14."), 0],
    ["a footnote with a report's number", footnote("Report NE-2291 (2026), p. 4."), 0],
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

  // protects=each hole in a sentence is named with that sentence's words, and a field still to fill in is one wherever it stands but alone (#4978); fails_when=a sentence not asked for its hole goes unnamed, or a prompt alone is named
  test("what a sentence isn't asked for is named", () => {
    const equation = atom("equation", "");
    const prompt = atom("control", "[number of vessels]", { prompt: true });
    const named = (...content: NodeJSON[]) => {
      const blocks = new Y.Doc().getXmlFragment("blocks");
      blocks.insert(0, [createElement(paragraph(...content))]);
      return unreadPlacesIn(blocks).map(({ kind, words }) => [kind, words]);
    };
    expect(
      named(text("It fell in May. The toll is "), equation, text(" times "), equation, text(".")),
    ).toEqual([
      ["equation", "The toll is"],
      ["equation", "The toll is"],
    ]);
    expect(named(text("It fell in May. "), equation, text(" is the toll now."))).toEqual([
      ["equation", "is the toll now."],
    ]);
    const written = { type: "inlineMath", attrs: { latex: "t = 1. 2" } };
    expect(named(text("The toll is "), written, text(" times higher."))).toEqual([]);

    expect(named(text("The count was "), prompt, text(" in 2025."))).toEqual([
      ["control", "The count was"],
    ]);
    expect(named(text("Vessels: "), prompt)).toEqual([["control", "Vessels:"]]);
    expect(named(prompt)).toEqual([]);
    const row = (...cells: NodeJSON[]) => ({
      type: "table",
      content: [{ type: "tableRow", content: cells }],
    });
    const vessels = cell(paragraph(text("Vessels")));
    expect(kindsIn(row(vessels, cell(paragraph(prompt))))).toEqual(["control"]);
    expect(kindsIn(row(vessels, cell(paragraph(equation))))).toEqual(["equation"]);
    expect(kindsIn(row(cell(paragraph(prompt)), cell(paragraph())))).toEqual([]);
  });

  // protects=a check box's sign is no words of its line, which is asked as it always was (#4978); fails_when=the sign joins the sentence, so every stored result on such a line asks for a new check, or the box is named
  test("a check box is no part of its line", () => {
    const line = "The north berth is open to ferries.";
    const content = [atom("control", "☒"), text(` ${line}`)];
    expect(kindsIn(paragraph(...content))).toEqual([]);
    const { pieces } = projectedContent(content);
    expect(claimSentenceFrame(pieces).spans.map((span) => span.text)).toEqual([line]);
  });
});
