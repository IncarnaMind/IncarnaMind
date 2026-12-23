/**
 * Where notes written from a call name a Speaker by their label ("Speaker 2"), and the name the
 * User gives that Speaker in its place (#5036). A sentence is known by its words, so one the User
 * has changed since is never written to.
 */
import * as Y from "yjs";
import { targetHash } from "../../shared/proposals";
import { spansOf } from "../../shared/quotedSpans";
import { INLINE_NODE } from "../../shared/sentences";
import { nameOf, numberedVoice } from "../../shared/speakers";
import { type Run, waitingChangesIn } from "../answers/checks/inlinePieces";
import { readTextOf, sentenceSpansIn, textOf } from "../answers/checks/readText";
import { allAiText } from "../answers/checks/sentences";
import { CLAIM_CHECK_MARK, type TranscriptSpeakers } from "../api";
import { layout, textBlocksOf } from "../proposals/write";

export interface LabelPlace {
  /** The Speaker's label in the Transcript. */
  label: string;
  /** The label as the notes wrote it, "Speaker 2", with the space before Chinese words: "发言人 2 ". */
  wrote: string;
  /** The name the notes hold in its place now. */
  name?: string;
  /** Where it starts in the sentence, spaces and inline nodes not counted. */
  at: number;
}

/** A sentence that names a Speaker by label, by its words with spaces and inline nodes left out. */
export interface LabelledSentence {
  words: string;
  length: number;
  places: LabelPlace[];
}

const LATIN_OR_DIGIT = String.raw`[\p{Script=Latin}\p{N}]`;
/** "Speaker 2 and 3", "Speaker 2–4" and "Speaker 2.5" name no one Speaker. */
const MORE_NUMBERS = String.raw`[.,]\d|\s*(?:[-–—/&,、]|and|or|和|与|及|或|到|至)\s*\d`;
const LABEL = new RegExp(
  `(?:(?<!${LATIN_OR_DIGIT})Speaker |(?:发言人|说话人) ?)(\\d{1,3})(?!${LATIN_OR_DIGIT}|${MORE_NUMBERS})(?: (?=\\p{Script=Han}))?`,
  "gu",
);

const SKIPPED = new RegExp(String.raw`\s|${INLINE_NODE}`, "u");

/** A text without its spaces and inline nodes, and where each character of it stands. */
function compact(text: string): { words: string; at: number[] } {
  const at = Array.from({ length: text.length }, (_, index) => index).filter(
    (index) => !SKIPPED.test(text[index] ?? ""),
  );
  return { words: at.map((index) => text[index]).join(""), at };
}

const inQuoteBlock = (element: Y.XmlElement): boolean => {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent)
    if (at.nodeName === "blockquote") return true;
  return false;
};

const sentencesOf = (element: Y.XmlElement) => {
  const read = readTextOf(element);
  return sentenceSpansIn(element, read)
    .filter(({ from, to }) => to > from)
    .map(({ from, to }) => ({ from: read.at(from), to: read.at(to - 1) + 1 }));
};

/** The sentences of a Block that name a Speaker by label, outside words quoted from the call. */
export function labelledSentences(block: Y.XmlElement): LabelledSentence[] {
  return textBlocksOf(block).flatMap(({ element }) => {
    if (inQuoteBlock(element)) return [];
    const text = textOf(element);
    if (text.search(LABEL) < 0) return [];
    const quoted = spansOf(text);
    return sentencesOf(element).flatMap(({ from, to }): LabelledSentence[] => {
      const sentence = text.slice(from, to);
      const places = [...sentence.matchAll(LABEL)]
        .filter(
          ({ index }) =>
            !quoted.some(({ start, end }) => from + index >= start && from + index < end),
        )
        .map(({ 0: wrote, 1: number, index }) => ({
          label: numberedVoice(Number(number)),
          wrote,
          at: compact(sentence.slice(0, index)).words.length,
        }));
      if (places.length === 0) return [];
      const { words } = compact(sentence);
      return [{ words: targetHash(words), length: words.length, places }];
    });
  });
}

/** Whether a stretch cites, or was checked against, a moment of a call other than `transcriptId`'s. */
function restsOnOtherCall(
  element: Y.XmlElement,
  from: number,
  to: number,
  transcriptId: string,
): boolean {
  const other = (value: unknown) => {
    const cited = value as { documentId?: unknown; location?: { kind?: unknown } | null } | null;
    return cited?.location?.kind === "time" && cited.documentId !== transcriptId;
  };
  return layout(element).some(({ node, start, size }) => {
    if (start >= to || start + size <= from) return false;
    if (node instanceof Y.XmlElement) return other(node.getAttributes());
    let at = start;
    return (node.toDelta() as Run[]).some(({ insert, attributes }) => {
      const begins = at;
      at += typeof insert === "string" ? insert.length : 1;
      return (
        begins < to &&
        at > from &&
        Object.entries(attributes ?? {}).some(
          ([mark, value]) =>
            mark.startsWith(CLAIM_CHECK_MARK) &&
            other((value as { evidence?: unknown } | null)?.evidence),
        )
      );
    });
  });
}

/** What the notes say in a label's place: a Chinese name takes no space before Chinese words. */
const shownAt = ({ wrote }: LabelPlace, name: string | undefined) =>
  name === undefined
    ? wrote
    : wrote.endsWith(" ") && !/\p{Script=Han}$/u.test(name)
      ? `${name} `
      : name;

/** Writes `words` over `from`..`to` with the marks its first character has; false when it isn't one stretch of text. */
function writeOver(element: Y.XmlElement, from: number, to: number, words: string): boolean {
  for (const { node, start, size } of layout(element)) {
    if (!(node instanceof Y.XmlText) || from < start || to > start + size) continue;
    let at = start;
    for (const { insert, attributes } of node.toDelta() as Run[]) {
      at += typeof insert === "string" ? insert.length : 1;
      if (at <= from) continue;
      node.delete(from - start, to - from);
      node.insert(from - start, words, attributes ?? {});
      return true;
    }
  }
  return false;
}

/** `sentence` where the Block still has it word for word, a sentence of its own that `taken` doesn't hold. */
function findSentence(block: Y.XmlElement, sentence: LabelledSentence, taken: Set<string>) {
  for (const [index, { element }] of textBlocksOf(block).entries()) {
    const { words, at } = compact(textOf(element));
    if (words.length < sentence.length) continue;
    const spans = sentencesOf(element);
    const starts = new Set(spans.map(({ from }) => at.findIndex((place) => place >= from)));
    const ends = new Map(spans.map(({ to }) => [at.filter((place) => place < to).length, to]));
    for (const start of starts) {
      const end = start + sentence.length;
      const to = ends.get(end);
      if (start < 0 || to === undefined || taken.has(`${index} ${start}`)) continue;
      if (targetHash(words.slice(start, end)) !== sentence.words) continue;
      taken.add(`${index} ${start}`);
      return { element, at: at.slice(start, end), to };
    }
  }
  return null;
}

/**
 * The Block's labelled sentences once each says the names the Speakers have now, or their labels
 * again where a name was taken back; `sentences` itself when nothing was written.
 */
export function nameSpeakersIn(
  block: Y.XmlElement,
  sentences: LabelledSentence[],
  speakers: TranscriptSpeakers | null,
  transcriptId: string,
): LabelledSentence[] {
  const taken = new Set<string>();
  let written = false;
  const next = sentences.map((sentence) => {
    const found = findSentence(block, sentence, taken);
    if (!found) return sentence;
    const { element, at, to } = found;
    const from = at[0] ?? 0;
    if (
      !allAiText(element, from, to) ||
      waitingChangesIn(element, from, to).length > 0 ||
      restsOnOtherCall(element, from, to, transcriptId)
    )
      return sentence;
    const text = textOf(element);
    let words = compact(text.slice(from, to)).words;
    let places = sentence.places;
    for (const place of [...sentence.places].reverse()) {
      const name = nameOf(speakers, place.label) ?? undefined;
      const [shown, wanted] = [shownAt(place, place.name), shownAt(place, name)];
      const [before, after] = [compact(shown).words, compact(wanted).words];
      const start = at[place.at];
      if (shown === wanted || start === undefined) continue;
      if (text.slice(start, start + shown.length) !== shown) continue;
      if (!writeOver(element, start, start + shown.length, wanted)) continue;
      written = true;
      words = words.slice(0, place.at) + after + words.slice(place.at + before.length);
      const moved = after.length - before.length;
      places = places.map((each) => {
        if (each.at === place.at) {
          const { name: _was, ...rest } = each;
          return name === undefined ? rest : { ...rest, name };
        }
        return each.at > place.at ? { ...each, at: each.at + moved } : each;
      });
    }
    return places === sentence.places
      ? sentence
      : { words: targetHash(words), length: words.length, places };
  });
  return written ? next : sentences;
}
