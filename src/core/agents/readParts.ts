/**
 * Many Documents read in parts (#3970): their Passages, without what each repeats of the one
 * before, packed in reading order into parts that each fit a Tool result, so an agent asks for
 * every part of a Folder at once. Each Passage is weighed as the read writes it, so what a plan
 * counts for a part is what the part holds.
 */
import type { MessageParams } from "../../shared/i18n";
import type { NoteReadBatch } from "../api";
import { MAX_ENTRIES_PER_PAIRING } from "./passageCites";
import { type JsonSize, joinedFits, type ResultBound, sizesAdded } from "./resultBound";

export type ReadDocSummaryKey = "noteColumn.readDoc.two" | "noteColumn.readDoc.more";

/**
 * Bounds the Document names of a multi-Document `read_passages` call to at most two names plus
 * how many more were read (#3977), returning both a localized summary string and the structured
 * batch for step labels.
 */
export function summarizeReadNames(
  names: readonly string[],
  say: (key: ReadDocSummaryKey, params: MessageParams) => string,
): { summary: string; readBatch?: NoteReadBatch } {
  const unique = [...new Set(names.filter((name) => name !== ""))];
  const [first, second] = unique;
  if (!first) return { summary: "" };
  if (!second) return { summary: first };
  const total = unique.length;
  const readBatch: NoteReadBatch = { first, second, total };
  if (total === 2) {
    return { summary: say("noteColumn.readDoc.two", { first, second }), readBatch };
  }
  return {
    summary: say("noteColumn.readDoc.more", { first, second, count: total - 2, total }),
    readBatch,
  };
}

/** A Passage as a part weighs it: its entry's JSON as a read writes it. */
export interface PartPassage {
  passageId: string;
  position: number;
  size: JsonSize;
}

/**
 * A Document as a part weighs it: its entry with no Passages and the longest line it may carry,
 * and what the part holding its end may add besides, should it grow before the part is read.
 */
export interface PartDocument {
  documentId: string;
  size: JsonSize;
  ending: JsonSize;
  passages: readonly PartPassage[];
}

/** The Passages of one Document a part holds, `from` to `to` by position. */
export interface PartSegment {
  documentId: string;
  from: number;
  to: number;
}

/** The most Passage text one plan weighs: past it, a Folder is searched, not read whole. */
export const MAX_PARTED_CHARS = 16_000_000;
/**
 * The most Passages one plan reads, fewer than a pairing keeps handles for, so each `[cite:…]`
 * a Folder's parts give still holds when the agent writes.
 */
export const MAX_PARTED_PASSAGES = MAX_ENTRIES_PER_PAIRING - 1_000;

/** The comma before an item of a JSON list. */
const COMMA: JsonSize = { wide: 0, other: 1, ascii: 1, bytes: 1 };

/**
 * The parts, in reading order: as many Passages as fit `bound` in each beside `frame`, a part's
 * JSON with no Documents and the lines it may carry, a Document's Passages kept together where
 * they fit and split between parts where they don't. Sizes add up as the result's JSON is
 * joined, so a part holds what was counted for it, and still does when a Document in it grows
 * since. A Passage larger than a part has a part of its own.
 */
export function planParts(
  documents: readonly PartDocument[],
  frame: JsonSize,
  bound: ResultBound,
): PartSegment[][] {
  const parts: PartSegment[][] = [];
  let current: PartSegment[] = [];
  let used = frame;
  for (const document of documents) {
    let segment: PartSegment | null = null;
    const last = document.passages.at(-1);
    for (const passage of document.passages) {
      const weight = (opening: boolean) => {
        const entry = sizesAdded([passage.size, COMMA]);
        const ends = passage === last ? sizesAdded([entry, document.ending]) : entry;
        return opening ? sizesAdded([document.size, COMMA, ends]) : ends;
      };
      let adds = weight(segment === null);
      const begun = current.length > 0 || segment !== null;
      if (begun && !joinedFits([used, adds], bound)) {
        if (segment) current.push(segment);
        parts.push(current);
        current = [];
        segment = null;
        used = frame;
        adds = weight(true);
      }
      if (segment === null) {
        segment = {
          documentId: document.documentId,
          from: passage.position,
          to: passage.position,
        };
      } else {
        segment.to = passage.position;
      }
      used = sizesAdded([used, adds]);
    }
    if (segment) current.push(segment);
  }
  if (current.length > 0) parts.push(current);
  return parts;
}
