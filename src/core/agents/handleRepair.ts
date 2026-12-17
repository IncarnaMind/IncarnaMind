/**
 * A sentence Citation handle the AI copied with a slip (#4131): it is compared only with the
 * handles a Tool's result showed this conversation, or this connection of an outside program.
 * Exactly one shown handle in reach within one edit, in sentences whose own words are in its
 * quote, is read as that handle; otherwise the answer names the closest shown handles, so the AI
 * fixes them all in one call with no search.
 */
import { findQuote } from "../../shared/quoteMatch";
import type { SentenceRef } from "./inlineCitations";
import type { PassageCiteEntry } from "./passageCites";
import { MAX_SHORT_HANDLE_SENTENCES } from "./shortCiteHandles";

/**
 * Passages one conversation or connection keeps, newest kept: the handle registry keeps no more
 * for one program, so an older one could not be read anyway.
 */
export const MAX_GIVEN_PASSAGES = 4_000;
/** How many closest given handles an unknown handle's answer names. */
const MAX_CLOSEST = 3;

/** The sentence handles one conversation or connection was shown. */
export interface GivenHandles {
  /** A Passage indexed here; its handles count once a result shows them. */
  add(entry: PassageCiteEntry): void;
  /** Counts every handle of an indexed Passage that `text`, a Tool's result as sent, holds. */
  show(text: string): void;
  shown(): Iterable<{ entry: PassageCiteEntry; index: number }>;
}

const SHOWN_SHORT = /\[:(\d{1,9})\.(\d{1,3})([a-z]{2})\]/g;
const SHOWN_LEGACY = /\[cite:([^\].\s]+)\.(\d{1,5})\]/g;

export function createGivenHandles(limit = MAX_GIVEN_PASSAGES): GivenHandles {
  const byHandle = new Map<string, { entry: PassageCiteEntry; shown: Set<number> }>();
  const byNumber = new Map<number, string>();
  const mark = (handle: string | undefined, index: number, check?: string) => {
    const given = handle === undefined ? undefined : byHandle.get(handle);
    if (!given || index < 1 || index > given.entry.spans.length) return;
    if (check !== undefined && given.entry.checkOf(index) !== check) return;
    given.shown.add(index);
  };
  return {
    add(entry) {
      const shown = byHandle.get(entry.handle)?.shown ?? new Set<number>();
      byHandle.delete(entry.handle);
      byHandle.set(entry.handle, { entry, shown });
      if (entry.number !== null) byNumber.set(entry.number, entry.handle);
      if (byHandle.size <= limit) return;
      const [oldest] = byHandle.values();
      if (!oldest) return;
      byHandle.delete(oldest.entry.handle);
      if (oldest.entry.number !== null) byNumber.delete(oldest.entry.number);
    },
    show(text) {
      for (const [, number, index, check] of text.matchAll(SHOWN_SHORT)) {
        mark(byNumber.get(Number(number)), Number(index), check);
      }
      for (const [, handle, index] of text.matchAll(SHOWN_LEGACY)) mark(handle, Number(index));
    },
    *shown() {
      for (const { entry, shown } of byHandle.values()) {
        for (const index of shown) yield { entry, index };
      }
    },
  };
}

/** A given sentence handle near a typed one: `distance` edits, letter case aside. */
export interface NearGiven {
  cite: string;
  ref: SentenceRef;
  distance: number;
}

/**
 * Edits between `a` and `b` (a character changed, missing, added, or two neighbours swapped), or
 * `most + 1` once it is more than `most`.
 */
export function slipDistance(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d = Math.min(d, (before[j - 2] ?? 0) + 1);
      }
      row.push(d);
      least = Math.min(least, d);
    }
    if (least > most) return most + 1;
    before = prev;
    prev = row;
  }
  return Math.min(prev[b.length] ?? most + 1, most + 1);
}

const refOf = (entry: PassageCiteEntry, index: number): SentenceRef =>
  entry.number !== null && index <= MAX_SHORT_HANDLE_SENTENCES
    ? {
        handle: String(entry.number),
        index,
        passageNumber: entry.number,
        check: entry.checkOf(index),
      }
    : { handle: entry.handle, index };

/** The shown sentence handles within `most` edits of `typed`, nearest first. */
export function givenNear(typed: string, given: GivenHandles, most = 2): NearGiven[] {
  const asTyped = typed.toLowerCase();
  const near: NearGiven[] = [];
  for (const { entry, index } of given.shown()) {
    const cite = entry.shortTag(index);
    const distance = cite === asTyped ? 0 : slipDistance(cite, asTyped, most);
    if (distance <= most) near.push({ cite, ref: refOf(entry, index), distance });
  }
  return near.sort((a, b) => a.distance - b.distance);
}

/** What a slipped handle comes to: the one handle it is read as, or the closest to name. */
export type Slip<T> = { read: T } | { closest: T[] };

/**
 * The one given handle in reach within one edit whose quote the sentence agrees with, or else the
 * closest given handles in reach. `live` gives a handle's quote while its Document is in reach.
 */
export function slipOf<T extends { quote: string }>(
  near: readonly NearGiven[],
  live: (each: NearGiven) => T | null,
  agrees: (quote: string) => boolean,
): Slip<T> {
  const reached = near.flatMap((each) => {
    const now = live(each);
    return now ? [{ each, now }] : [];
  });
  const oneEdit = reached.filter(({ each }) => each.distance <= 1);
  const [only] = oneEdit;
  if (oneEdit.length === 1 && only && agrees(only.now.quote)) return { read: only.now };
  return { closest: reached.slice(0, MAX_CLOSEST).map(({ now }) => now) };
}

const SENTENCE_CLOSE = /[\s.!?。！？;；:：,，]+$/u;

/** Whether `sentence`'s own words are in `quote`, by the Check's own quote matching. */
export function wordsInQuote(sentence: string, quote: string): boolean {
  const words = sentence.replace(SENTENCE_CLOSE, "");
  return words.trim() !== "" && findQuote(quote, words) !== null;
}

const SENTENCE_END = /[.!?]\s|[。！？]|\n/g;

/** The sentences of `texts` each place `raw` stands in, its tags left out. */
export function sentencesAround(texts: readonly string[], raw: string): string[] {
  const found: string[] = [];
  for (const text of texts) {
    for (let at = text.indexOf(raw); at !== -1; at = text.indexOf(raw, at + raw.length)) {
      let start = 0;
      for (const end of text.slice(0, at).matchAll(SENTENCE_END)) {
        start = (end.index ?? 0) + end[0].length;
      }
      const rest = text.slice(at + raw.length);
      const after = rest.search(/[.!?](\s|$)|[。！？]|\n/);
      const end = at + raw.length + (after === -1 ? rest.length : after + 1);
      found.push(
        text
          .slice(start, end)
          .replace(/`?\[(?:cite:|:)[^\]]*\]`?/g, "")
          .trim(),
      );
    }
  }
  return found;
}
