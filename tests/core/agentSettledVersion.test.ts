import { getSchema } from "@tiptap/core";
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { settledOf } from "../../src/core/agents/proposals";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  COMMENT_MARK,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { INLINE_CODE_MARK } from "../../src/shared/aiText";
import { checkKeyOf, markKeyOf } from "../../src/shared/markKeys";
import { random } from "../helpers/random";

/** What the agent's reading of a paragraph shows of its formatting: the look its version keeps. */
const LOOKS = ["bold", "italic", "strike"] as const;
type Look = (typeof LOOKS)[number];

/** Each mark a run can carry that the agent's reading doesn't show, as the Note keeps it. */
const BESIDE_THE_LOOK: [string, string, Record<string, unknown>][] = [
  ["a Check's sentence mark", checkKeyOf("sentence-1"), { verdict: "supported" }],
  ["a comment", markKeyOf(COMMENT_MARK, "comment-1"), { id: "comment-1" }],
  ["the AI's own words", GENERATED_MARK, {}],
  ["a Word run's look", WORD_RUN_MARK, { look: "{}" }],
  ["a Word tab", WORD_TAB_MARK, {}],
  ["inline code", INLINE_CODE_MARK, {}],
  ["a link", "link", { href: "https://example.org" }],
  ["an underline", "underline", {}],
  ["a highlight", "highlight", {}],
  ["a colour", TEXT_COLOR_MARK, { color: "#aa3300" }],
  ["a font", TEXT_FONT_MARK, { font: "Georgia" }],
  ["a size", TEXT_SIZE_MARK, { size: "14pt" }],
  ["superscript", SUPERSCRIPT_MARK, {}],
  ["subscript", SUBSCRIPT_MARK, {}],
];

type Piece =
  | { kind: "words"; text: string; looks: readonly Look[] }
  | { kind: "citation"; passageId: string; quote: string };

const WORDS = ["Ferries", "ran", "late", "fares", "rose", "9,412", "of", "9,684", "operated", "at"];

function piecesOf(rand: ReturnType<typeof random>): Piece[] {
  const pieces: Piece[] = [];
  const count = 1 + Math.floor(rand.next() * 5);
  for (let at = 0; at < count; at++) {
    if (at > 0 && rand.next() < 0.3) {
      pieces.push({ kind: "citation", passageId: `p${at}`, quote: rand.pick(WORDS) });
    }
    const words = Array.from({ length: 1 + Math.floor(rand.next() * 6) }, () => rand.pick(WORDS));
    pieces.push({
      kind: "words",
      text: `${words.join(" ")} `,
      looks: LOOKS.filter(() => rand.next() < 0.25),
    });
  }
  return pieces;
}

/** A Note of one paragraph holding `pieces`, written as one run a piece. */
function noteOf(pieces: readonly Piece[]) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact(() => {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, "block-1");
    blocks.insert(0, [paragraph]);
    let text: Y.XmlText | null = null;
    for (const piece of pieces) {
      if (piece.kind === "citation") {
        const citation = new Y.XmlElement(CITATION_NODE);
        citation.setAttribute("passageId", piece.passageId);
        citation.setAttribute("quote", piece.quote);
        paragraph.insert(paragraph.length, [citation]);
        text = null;
        continue;
      }
      if (!text) {
        text = new Y.XmlText();
        paragraph.insert(paragraph.length, [text]);
      }
      text.insert(
        text.length,
        piece.text,
        Object.fromEntries(piece.looks.map((look) => [look, {}])),
      );
    }
  });
  const texts = () =>
    (blocks.get(0) as Y.XmlElement)
      .toArray()
      .filter((node): node is Y.XmlText => node instanceof Y.XmlText);
  const citations = () =>
    (blocks.get(0) as Y.XmlElement)
      .toArray()
      .filter(
        (node): node is Y.XmlElement =>
          node instanceof Y.XmlElement && node.nodeName === CITATION_NODE,
      );
  const runs = () => texts().reduce((sum, text) => sum + text.toDelta().length, 0);
  const version = () => settledOf(blocks, "pairing", () => true).version;
  return { doc, blocks, texts, citations, runs, version };
}

type Note = ReturnType<typeof noteOf>;

/** A random stretch of one of the Note's texts: its text, start and length (at least one). */
function stretch(note: Note, rand: ReturnType<typeof random>) {
  const text = rand.pick(note.texts());
  const from = Math.floor(rand.next() * text.length);
  const length = 1 + Math.floor(rand.next() * (text.length - from));
  return { text, from, length };
}

/**
 * Cuts `text` at `at` into two texts side by side, each run as it was: the same words and look.
 * The editor's reading joins two, not three: a text is cut once (`cut`).
 */
function cutAt(text: Y.XmlText, at: number, cut: Set<Y.XmlText>): void {
  const paragraph = text.parent;
  if (!(paragraph instanceof Y.XmlElement) || cut.has(text) || at <= 0 || at >= text.length) {
    return;
  }
  const runs = text.toDelta() as { insert: string; attributes?: Record<string, unknown> }[];
  const tail = new Y.XmlText();
  paragraph.insert(paragraph.toArray().indexOf(text) + 1, [tail]);
  let start = 0;
  for (const run of runs) {
    const kept = run.insert.slice(Math.max(0, at - start));
    if (kept !== "") tail.insert(tail.length, kept, run.attributes ?? {});
    start += run.insert.length;
  }
  text.delete(at, text.length - at);
  cut.add(text).add(tail);
}

/** Whether the character at `at` of `text` has `look`. */
function looksAt(text: Y.XmlText, at: number, look: Look): boolean {
  let start = 0;
  for (const run of text.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
    const size = typeof run.insert === "string" ? run.insert.length : 1;
    if (at < start + size) return run.attributes?.[look] != null;
    start += size;
  }
  return false;
}

/**
 * The Note as the editor writes it again from its own reading of a copy: every run joined as it
 * joins them, and two texts side by side made one.
 */
function writtenByTheEditor(note: Note): string {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(note.doc));
  const schema = getSchema(noteExtensions());
  const node = yXmlFragmentToProseMirrorRootNode(copy.getXmlFragment(MIND_CONTENT_FIELD), schema);
  const again = new Y.Doc();
  prosemirrorToYXmlFragment(node, again.getXmlFragment(MIND_CONTENT_FIELD));
  return settledOf(again.getXmlFragment(MIND_CONTENT_FIELD), "pairing", () => true).version;
}

describe("a Note's version for the AI", () => {
  // protects=a mark the agent's reading doesn't show leaves the version as it was, on and off, though it cuts the paragraph's runs (#4033); fails_when=a Check's mark, a comment or any other such mark on part of a paragraph gives it a new version and the AI's next change is refused as changed by the User
  it.each(BESIDE_THE_LOOK)("is kept under %s", (_, key, value) => {
    const note = noteOf([
      { kind: "words", text: "Ferries ran late. Fares rose by a tenth.", looks: [] },
    ]);
    const before = note.version();
    const [text] = note.texts();
    if (!text) throw new Error("The paragraph has no text.");
    note.doc.transact(() => text.format(0, 17, { [key]: value }));
    expect(note.runs()).toBe(2);
    expect(note.version()).toBe(before);
    note.doc.transact(() => text.format(0, 17, { [key]: null }));
    expect(note.version()).toBe(before);
  });

  // protects=the version is the paragraph's words, their look and what they cite, however its runs are cut or joined, by a mark beside the look or by the editor writing the Note again, while any change of a word, a look or a Citation gives a new one (#4033); fails_when=cutting or joining runs moves the version, or a change the AI must read again leaves it as it was
  it("moves with words, look and Citations only, over random paragraphs", () => {
    const rand = random(4033);
    let cut = 0;
    for (let round = 0; round < 300; round++) {
      const pieces = piecesOf(rand);
      const note = noteOf(pieces);
      const first = note.version();
      expect(writtenByTheEditor(note)).toBe(first);
      const marked: { text: Y.XmlText; from: number; length: number; key: string }[] = [];
      const cutOnce = new Set<Y.XmlText>();
      for (let step = 0; step < 6; step++) {
        const { text, from, length } = stretch(note, rand);
        const runs = note.runs();
        if (rand.next() < 0.5) {
          note.doc.transact(() => cutAt(text, from, cutOnce));
          if (note.runs() > runs) cut += 1;
        } else {
          const [, key, value] = rand.pick(BESIDE_THE_LOOK);
          note.doc.transact(() => text.format(from, length, { [key]: value }));
          marked.push({ text, from, length, key });
          if (note.runs() > runs) cut += 1;
        }
        expect(note.version()).toBe(first);
      }
      expect(writtenByTheEditor(note)).toBe(first);
      for (const { text, from, length, key } of marked) {
        // Formatted past its end, a text grows line breaks: a cut may have shortened it since.
        const upTo = Math.min(from + length, text.length);
        if (from < upTo) note.doc.transact(() => text.format(from, upTo - from, { [key]: null }));
        expect(note.version()).toBe(first);
      }
      expect(noteOf(pieces).version()).toBe(first);

      const change = rand.next();
      if (change < 0.4) {
        const { text, from } = stretch(note, rand);
        note.doc.transact(() => text.insert(from, "x"));
      } else if (change < 0.8 || note.citations().length === 0) {
        const { text, from, length } = stretch(note, rand);
        const look = rand.pick(LOOKS);
        const has = looksAt(text, from, look);
        note.doc.transact(() => text.format(from, length, { [look]: has ? null : {} }));
      } else {
        const citation = rand.pick(note.citations());
        note.doc.transact(() =>
          rand.next() < 0.5
            ? citation.setAttribute("passageId", "another")
            : citation.setAttribute("quote", "other words"),
        );
      }
      expect(note.version()).not.toBe(first);
    }
    expect(cut).toBeGreaterThan(100);
  });
});
