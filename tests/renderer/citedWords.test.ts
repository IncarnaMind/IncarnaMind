import { getSchema, type JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { describe, expect, test } from "vitest";
import { CITATION_NODE, type CitationCheck } from "../../src/core/api";
import { chipHidden } from "../../src/renderer/src/editor/citationMarker";
import { citationNumbersPlugin } from "../../src/renderer/src/editor/citationNumbers";
import {
  citedWordsOf,
  citedWordsPlugin,
  pressesWords,
  wordsAt,
} from "../../src/renderer/src/editor/citedWords";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import type { CitationForm } from "../../src/shared/citationStyles";

const schema = getSchema(noteExtensions());

const cite = (documentId: string, page: number): JSONContent => ({
  type: CITATION_NODE,
  attrs: {
    documentId,
    documentName: documentId,
    contentHash: `${documentId}-v1`,
    pageFrom: page,
    pageTo: page,
    quote: "A quote from the page.",
    check: "found",
    checkReason: null,
  },
});
const text = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });

const stateWith = (...blocks: JSONContent[]) =>
  EditorState.create({
    doc: schema.nodeFromJSON({ type: "doc", content: blocks }),
    plugins: [citationNumbersPlugin()],
  });

/** Where `phrase` starts in the document. */
function posOf(state: EditorState, phrase: string): number {
  let found = -1;
  state.doc.descendants((node, pos) => {
    const at = node.isText ? (node.text ?? "").indexOf(phrase) : -1;
    if (found < 0 && at >= 0) found = pos + at;
    return found < 0;
  });
  if (found < 0) throw new Error(`No "${phrase}" in the document.`);
  return found;
}

/** Where each Citation is, top to bottom. */
function citationsIn(state: EditorState): number[] {
  const found: number[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === CITATION_NODE) found.push(pos);
  });
  return found;
}

const NO_MARK = () => false;

/** The words a press on `phrase` opens a card for, as the User reads them, and the Citations it opens. */
function pressed(state: EditorState, phrase: string) {
  const words = wordsAt(state, posOf(state, phrase), NO_MARK);
  if (!words) return null;
  return {
    words: state.doc.textBetween(words.from, words.to),
    opens: "citations" in words ? words.citations : words.check,
  };
}

describe("The words a Citation follows (#4155)", () => {
  test("are its sentence up to it, in a paragraph, a list, a heading and a table cell", () => {
    const state = stateWith(
      paragraph(text("The sky is blue. Tides rise twice a day."), cite("tides", 1)),
      {
        type: "bulletList",
        content: [{ type: "listItem", content: [paragraph(text("Seas warm."), cite("sea", 2))] }],
      },
      { type: "heading", attrs: { level: 2 }, content: [text("Spring tides"), cite("tides", 3)] },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [paragraph(text("Winds turn."), cite("wind", 4))] },
            ],
          },
        ],
      },
    );
    const [inParagraph, inList, inHeading, inCell] = citationsIn(state);
    expect(pressed(state, "rise")).toEqual({
      words: "Tides rise twice a day.",
      opens: [inParagraph],
    });
    expect(pressed(state, "warm")).toEqual({ words: "Seas warm.", opens: [inList] });
    expect(pressed(state, "Spring")).toEqual({ words: "Spring tides", opens: [inHeading] });
    expect(pressed(state, "turn")).toEqual({ words: "Winds turn.", opens: [inCell] });
    // The sentence before belongs to no Citation.
    expect(pressed(state, "sky")).toBeNull();
  });

  test("start after the Citation before them, past its punctuation, and words after the last open nothing", () => {
    const state = stateWith(
      paragraph(
        text("Tides rise "),
        cite("tides", 1),
        text(", and the moon pulls them "),
        cite("moon", 2),
        text(" every day."),
      ),
    );
    const [first, second] = citationsIn(state);
    expect(pressed(state, "rise")).toEqual({ words: "Tides rise", opens: [first] });
    expect(pressed(state, "moon")).toEqual({ words: "and the moon pulls them", opens: [second] });
    expect(pressed(state, "every")).toBeNull();
    expect(citedWordsOf(state, second ?? -1)).toEqual({
      from: posOf(state, "and the moon"),
      to: posOf(state, "and the moon") + "and the moon pulls them".length,
    });
  });

  test("of Citations side by side open each source's card, and one place quoted twice opens one", () => {
    const state = stateWith(
      paragraph(text("Tides rise."), cite("tides", 1), cite("tides", 1), cite("moon", 2)),
    );
    const [first, again, other] = citationsIn(state);
    expect(pressed(state, "rise")).toEqual({ words: "Tides rise.", opens: [first, other] });
    expect(citedWordsOf(state, again ?? -1)).toEqual(citedWordsOf(state, first ?? -1));
  });

  test("give way to a sentence whose check's mark is drawn, which opens that check's card", () => {
    const state = stateWith(paragraph(text("Tides rise."), cite("tides", 1)));
    // No check in this editor: whatever the margin draws, the Citation's words open its card.
    expect(wordsAt(state, posOf(state, "rise"), () => true)).toMatchObject({
      citations: citationsIn(state),
    });
  });
});

describe("A Citation's number hides (#4155)", () => {
  const hides = (check: CitationCheck, more: Partial<Parameters<typeof chipHidden>[0]> = {}) =>
    chipHidden({
      numbersShown: false,
      pressable: true,
      styled: { kind: "numbered" },
      check,
      recheck: false,
      ...more,
    });

  test("when its check needs no look: found, still checking and not checked", () => {
    expect(
      ["found", "checking", "not-checked"].map((check) => hides(check as CitationCheck)),
    ).toEqual([true, true, true]);
    const problems = ["not-found", "contradicted", "cant-check", "unsupported"] as const;
    expect(problems.map((check) => hides(check))).toEqual([false, false, false, false]);
    expect(hides("found", { recheck: true })).toBe(false);
  });

  test("only while the User keeps numbers off, in the Note's own text, in the numbered style", () => {
    expect(hides("found", { numbersShown: true })).toBe(false);
    expect(hides("found", { pressable: false })).toBe(false);
    expect(hides("found", { styled: { kind: "note" } })).toBe(false);
    expect(hides("found", { styled: { kind: "runs", runs: [], raised: false } })).toBe(false);
  });
});

describe("Pressed words open cards (#4155)", () => {
  const inStyle = (form: CitationForm) =>
    EditorState.create({
      doc: schema.nodeFromJSON({
        type: "doc",
        content: [paragraph(text("Tides rise."), cite("tides", 1))],
      }),
      plugins: [citationNumbersPlugin(() => form), citedWordsPlugin(() => false)],
    });

  test("only in the Numbered style, whose chips are the numbers; other styles' text shows as before", () => {
    expect(pressesWords(inStyle("numbered"))).toBe(true);
    expect(pressesWords(inStyle("in-text"))).toBe(false);
    expect(pressesWords(inStyle("note"))).toBe(false);
  });

  test("not in an editor without them, such as a reply", () => {
    expect(pressesWords(stateWith(paragraph(text("Tides rise."), cite("tides", 1))))).toBe(false);
  });
});
