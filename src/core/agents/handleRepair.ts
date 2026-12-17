/**
 * A sentence Citation handle the AI copied with a slip (#4131): it is compared only with the
 * handles this conversation, or this connection of an outside program, was given. Exactly one
 * given handle in reach within one edit, with a sentence that agrees with its quote, is read as
 * that handle; otherwise the answer names the closest given handles, so the AI fixes them all in
 * one call with no search.
 */
import type { SentenceRef } from "./inlineCitations";
import type { PassageCiteEntry } from "./passageCites";
import { MAX_SHORT_HANDLE_SENTENCES } from "./shortCiteHandles";

/**
 * Passages one conversation or connection keeps as given, newest kept: the handle registry keeps
 * no more for one program, so an older one could not be read anyway.
 */
export const MAX_GIVEN_PASSAGES = 4_000;
/** How many closest given handles an unknown handle's answer names. */
const MAX_CLOSEST = 3;
/** Words shared in a row that tie a sentence to a quote, for an outside program's connection. */
const SHARED_RUN = 3;

/** The Passages whose sentence handles one conversation or connection was given. */
export interface GivenHandles {
  add(entry: PassageCiteEntry): void;
  entries(): Iterable<PassageCiteEntry>;
}

export function createGivenHandles(limit = MAX_GIVEN_PASSAGES): GivenHandles {
  const byHandle = new Map<string, PassageCiteEntry>();
  return {
    add(entry) {
      byHandle.delete(entry.handle);
      byHandle.set(entry.handle, entry);
      if (byHandle.size <= limit) return;
      const oldest = byHandle.keys().next();
      if (!oldest.done) byHandle.delete(oldest.value);
    },
    entries: () => byHandle.values(),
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

/** The given sentence handles within `most` edits of `typed`, nearest first. */
export function givenNear(typed: string, given: GivenHandles, most = 2): NearGiven[] {
  const asTyped = typed.toLowerCase();
  const near: NearGiven[] = [];
  for (const entry of given.entries()) {
    for (let index = 1; index <= entry.spans.length; index++) {
      const cite = entry.shortTag(index);
      const distance = cite === asTyped ? 0 : slipDistance(cite, asTyped, most);
      if (distance <= most) near.push({ cite, ref: refOf(entry, index), distance });
    }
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

const QUOTED = /[“"「『]([^”"」』\n]{2,})[”"」』]/gu;
const FIGURE = /\d[\d,.]*/g;
const NAME = /(?<=\S\s+)\p{Lu}[\p{L}\p{N}]+/gu;
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const tokensOf = (text: string) =>
  plain(text)
    .replace(/(\p{Script=Han})/gu, " $1 ")
    .split(/\s+/)
    .filter((each) => each !== "");

/**
 * Whether `sentence` agrees with `quote` as far as it carries the quote: words it puts in
 * quotation marks are the quote's own. On a connection that may serve several chats, it must also
 * share a figure, a name or a run of words with the quote, since the handle may be another chat's.
 */
export function agreesWithQuote(sentence: string, quote: string, shared: boolean): boolean {
  const said = plain(quote);
  for (const [, words] of sentence.matchAll(QUOTED)) {
    if (!said.includes(plain(words ?? ""))) return false;
  }
  if (!shared) return true;
  const figures = new Set((quote.match(FIGURE) ?? []).map((each) => each.replace(/\D/g, "")));
  if ((sentence.match(FIGURE) ?? []).some((each) => figures.has(each.replace(/\D/g, "")))) {
    return true;
  }
  if ((sentence.match(NAME) ?? []).some((name) => quote.includes(name))) return true;
  const words = tokensOf(sentence);
  const quoted = ` ${tokensOf(quote).join(" ")} `;
  for (let at = 0; at + SHARED_RUN <= words.length; at++) {
    if (quoted.includes(` ${words.slice(at, at + SHARED_RUN).join(" ")} `)) return true;
  }
  return false;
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
          .replace(/\[(?:cite:|:)[^\]]*\]/g, "")
          .trim(),
      );
    }
  }
  return found;
}
