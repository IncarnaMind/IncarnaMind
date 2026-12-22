/** Where IncarnaMind's comments go in a Word file: on AI text's passages and on sentences. */
import type { FailedSentence } from "../mindText";

/** Who wrote a piece of text, for finding the passages of AI text. */
export type Authorship = "ai" | "own" | "neither";

/** A piece of the text a writer writes, in document order, for finding where comments go. */
export interface Piece {
  key: object;
  authorship: Authorship;
  /** Its own, or a footnote's, whose comments go on its number: Word has no comments in a note. */
  sentences?: readonly FailedSentence[];
  /** The comment the text is on (#328), by the record's id. */
  comments?: readonly string[];
}

/** Where IncarnaMind's comments on AI text start and end: at pieces of the text, by identity. */
export interface Passages {
  starts: ReadonlySet<object>;
  ends: ReadonlySet<object>;
}

/**
 * The passages of AI text in some pieces of text, in document order: each from
 * its first piece of AI text to its last, across paragraphs, until the User's
 * own words. Pieces that are neither (a Citation, a space, what a change
 * still waiting adds) don't end one.
 */
export function passagesOf(pieces: Iterable<{ key: object; authorship: Authorship }>): Passages {
  const starts = new Set<object>();
  const ends = new Set<object>();
  let last: object | null = null;
  for (const { key, authorship } of pieces) {
    if (authorship === "ai") {
      if (last === null) starts.add(key);
      last = key;
    } else if (authorship === "own" && last !== null) {
      ends.add(last);
      last = null;
    }
  }
  if (last !== null) ends.add(last);
  return { starts, ends };
}

/** Where IncarnaMind's comments on sentences start and end: at pieces of the text, by identity. */
export interface SentencePassages {
  starts: ReadonlyMap<object, readonly FailedSentence[]>;
  ends: ReadonlyMap<object, readonly FailedSentence[]>;
}

/** Each sentence whose check isn't good, from its first piece of text to its last. */
export function sentencePassagesOf(pieces: Iterable<Piece>): SentencePassages {
  const first = new Map<string, { key: object; sentence: FailedSentence }>();
  const last = new Map<string, object>();
  for (const { key, sentences = [] } of pieces) {
    for (const each of sentences) {
      if (!first.has(each.id)) first.set(each.id, { key, sentence: each });
      last.set(each.id, key);
    }
  }
  const starts = new Map<object, FailedSentence[]>();
  const ends = new Map<object, FailedSentence[]>();
  for (const { key, sentence } of first.values()) {
    starts.set(key, [...(starts.get(key) ?? []), sentence]);
    const end = last.get(sentence.id) ?? key;
    ends.set(end, [...(ends.get(end) ?? []), sentence]);
  }
  return { starts, ends };
}
