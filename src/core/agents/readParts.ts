/**
 * Many Documents read in parts (#3970): their Passages, without what each repeats of the one
 * before, packed in reading order into parts that each fit a Tool result, so an agent asks for
 * every part of a Folder at once. The plan rests on each Passage's text alone, never on the
 * `[cite:…]` handles a read adds, so a listing and each part's read agree on it.
 */
import { estimateTokens } from "../answers/context";
import { MAX_ENTRIES_PER_PAIRING } from "./passageCites";
import type { ResultBound } from "./resultBound";

/** A Passage as a part weighs it. */
export interface PartPassage {
  passageId: string;
  position: number;
  tokens: number;
  bytes: number;
}

/** A Document as a part weighs it: what its entry adds beyond its Passages, and its Passages. */
export interface PartDocument {
  documentId: string;
  tokens: number;
  bytes: number;
  passages: readonly PartPassage[];
}

/** The Passages of one Document a part holds, `from` to `to` by position, and the ids at either end. */
export interface PartSegment {
  documentId: string;
  from: number;
  to: number;
  first: string;
  last: string;
}

/** The most Passage text one plan weighs: past it, a Folder is searched, not read whole. */
export const MAX_PARTED_CHARS = 16_000_000;
/**
 * The most Passages one plan reads, fewer than a pairing keeps handles for, so each `[cite:…]`
 * a Folder's parts give still holds when the agent writes.
 */
export const MAX_PARTED_PASSAGES = MAX_ENTRIES_PER_PAIRING - 1_000;

/** What a Passage's entry adds beyond its text: its id, its Location and the keys. */
const PASSAGE_EXTRA = 96;
/** A `[cite:k3x9a2.12] ` handle before a sentence. */
const CITE_EXTRA = 18;
const SENTENCE_ENDS = /[.!?]+(?=\s|$)|[。！？]+|\n/gu;
/** A Transcript's Passage comes with its words twice: as said, and with who said them when. */
const TIMED = 2.5;

const encoder = new TextEncoder();

/** What a Passage's text weighs in a part, with a handle before each of its sentences. */
export function passageWeight(text: string, timed: boolean): { tokens: number; bytes: number } {
  const json = JSON.stringify(text);
  const handles = ((text.match(SENTENCE_ENDS)?.length ?? 0) + 1) * CITE_EXTRA;
  const scale = timed ? TIMED : 1;
  return {
    tokens: Math.ceil(estimateTokens(json) * scale + (PASSAGE_EXTRA + handles) / 4),
    bytes: Math.ceil(encoder.encode(json).length * scale + PASSAGE_EXTRA + handles),
  };
}

/** Room for a part's own lines (part, parts, left, notRead) beside its Documents. */
export function partBudget(bound: ResultBound): ResultBound {
  return { tokens: bound.tokens - 400, bytes: bound.bytes - 1_600 };
}

/**
 * The parts, in reading order: as many Passages as fit `budget` in each, a Document's Passages
 * kept together where they fit and split between parts where they don't. A Passage larger than a
 * part has a part of its own.
 */
export function planParts(
  documents: readonly PartDocument[],
  budget: ResultBound,
): PartSegment[][] {
  const parts: PartSegment[][] = [];
  let current: PartSegment[] = [];
  let used = { tokens: 0, bytes: 0 };
  for (const document of documents) {
    let segment: PartSegment | null = null;
    for (const passage of document.passages) {
      const weight = (opening: boolean) => ({
        tokens: passage.tokens + (opening ? document.tokens : 0),
        bytes: passage.bytes + (opening ? document.bytes : 0),
      });
      let adds = weight(segment === null);
      const begun = current.length > 0 || segment !== null;
      if (
        begun &&
        (used.tokens + adds.tokens > budget.tokens || used.bytes + adds.bytes > budget.bytes)
      ) {
        if (segment) current.push(segment);
        parts.push(current);
        current = [];
        segment = null;
        used = { tokens: 0, bytes: 0 };
        adds = weight(true);
      }
      if (segment === null) {
        segment = {
          documentId: document.documentId,
          from: passage.position,
          to: passage.position,
          first: passage.passageId,
          last: passage.passageId,
        };
      } else {
        segment.to = passage.position;
        segment.last = passage.passageId;
      }
      used = { tokens: used.tokens + adds.tokens, bytes: used.bytes + adds.bytes };
    }
    if (segment) current.push(segment);
  }
  if (current.length > 0) parts.push(current);
  return parts;
}
