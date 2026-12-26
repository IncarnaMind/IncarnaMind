import type { DocumentStatus } from "../../api";
import type { WindowedPassage } from "../../documents/search";
import type { PartSegment } from "../readParts";
import type { JsonSize } from "../resultBound";

/** A sentence a phrase search looks in, with the Passage it is read from and its handle's span. */
export interface CountedDocument {
  version: string;
  /** Each Passage by its place and a fingerprint of its words: a new version renumbers them all. */
  passages: readonly { position: number; words: string }[];
}

export function samePlan(a: PartPlan, b: PartPlan): boolean {
  return JSON.stringify([a.ids, a.plan]) === JSON.stringify([b.ids, b.plan]);
}

/** The Documents a plan's parts were asked for by. */
export type PartsAsked = { folderId: string } | { documentIds: string[] };

/** Parts of many Documents as planned, and the Documents read when they were (#3970). */
export interface PartPlan {
  /** What a part names it by: random, so one from before the app started again names no other. */
  handle: string;
  asked: PartsAsked;
  /** Whether its Passages are served, and were weighed, with their sentences' handles. */
  cited: boolean;
  /** Counted by `list_minds`, which counts again what changed since. */
  listed: boolean;
  ids: readonly string[];
  /** Each Document's name as counted, to say which one is gone since. */
  names: ReadonlyMap<string, string>;
  plan: PartSegment[][];
  /** Each Document split over parts as counted: its version, and its Passages' words in order. */
  split: ReadonlyMap<string, CountedDocument>;
  /** Each Document's last Passage as counted, and its length: what is past it grew since. */
  ends: ReadonlyMap<string, { position: number; chars: number }>;
  /** The split Documents a part has named as changed before it: each once a plan. */
  reread: Set<string>;
  /** Outer plan's `later` target for Documents whose passages after `segment.to` live in later outer parts (#3948). */
  continued?: ReadonlyMap<string, LaterParts | undefined>;
  /** The outermost plan a continuation continues (#3948), and the Documents it counted (#4132). */
  parent?: { asked: PartsAsked; ids: readonly string[] };
  /** Its whole text's size by the estimate: from `ONE_READ_TOKENS` its parts are read a few at a time. */
  tokens: number;
}

/** Parts of a plan, `from` to `to`. */
export interface PartRange {
  from: number;
  to: number;
}

/** Later parts of the plan named by `plan`, which hold the rest of a Document. */
export interface LaterParts extends PartRange {
  plan: string;
  /** The plan's whole text is `ONE_READ_TOKENS` or more: an answer may go without them, and says so. */
  beyondOneRead: boolean;
}

/**
 * What a read says of a Document it gives (#3970): all of it; its end, after what came before or
 * what `parts` gave; the rest in later `parts`; or `count` more Passages by `next`, then the rest
 * in later `parts` or none.
 */
export type DocumentState =
  | { kind: "whole" }
  | { kind: "end" }
  | { kind: "endAfter"; parts: PartRange; beyondOneRead?: boolean }
  | { kind: "later"; parts: LaterParts }
  | { kind: "nextLater"; count: number; parts: LaterParts }
  | { kind: "next"; count: number; total: number };

/** A number as long as a state's numbers get: a plan holds fewer Passages than this. */
export const WIDEST = 99_999;

/** How long a plan's handle is: random, among 32 to the power of it. */
export const PLAN_HANDLE_LENGTH = 6;

export const SOME_PLAN = "p".repeat(PLAN_HANDLE_LENGTH);

export const ANY_STATE: readonly DocumentState[] = [
  { kind: "whole" },
  { kind: "end" },
  { kind: "endAfter", parts: { from: 1, to: 2 } },
  { kind: "endAfter", parts: { from: 1, to: 2 }, beyondOneRead: true },
  ...[false, true].flatMap((beyondOneRead): DocumentState[] => [
    { kind: "later", parts: { from: 1, to: 2, plan: SOME_PLAN, beyondOneRead } },
    { kind: "nextLater", count: 0, parts: { from: 1, to: 2, plan: SOME_PLAN, beyondOneRead } },
  ]),
  { kind: "next", count: 0, total: 0 },
];

export const larger = (a: JsonSize, b: JsonSize): JsonSize => ({
  wide: Math.max(a.wide, b.wide),
  other: Math.max(a.other, b.other),
  ascii: Math.max(a.ascii, b.ascii),
  bytes: Math.max(a.bytes, b.bytes),
});

/** The Transcript versions whose text before each Passage one connection keeps counted. */
export const MAX_COUNTED_VERSIONS = 8;

/** A Passage a part gives, and the window of its text it gives. */
export interface PartEntry {
  passage: WindowedPassage;
  window: { start: number; end: number };
  /** Overlap-trimmed start of this Passage's required span for full-read tracking (#3977). */
  requiredStart?: number;
  /** The rest of a Passage that grew past its counted end, after the planned window of it. */
  rest?: true;
}

/** Entries in reading order, a Passage's planned window and its rest joined into one. */
export function joinedWindows(entries: readonly PartEntry[]): PartEntry[] {
  const joined: PartEntry[] = [];
  for (const entry of entries) {
    const before = joined.at(-1);
    if (
      before?.passage.passageId === entry.passage.passageId &&
      before.window.end === entry.window.start
    ) {
      joined[joined.length - 1] = {
        passage: before.passage,
        window: { start: before.window.start, end: entry.window.end },
        ...(before.requiredStart !== undefined && { requiredStart: before.requiredStart }),
      };
    } else {
      joined.push(entry);
    }
  }
  return joined;
}

/** A Document with no Passages to read, and why in a word (#3970). */
export interface Unread {
  id: string;
  name: string;
  why: "reading" | "failed" | "noText";
}

export const UNREAD_WHY = ["reading", "failed", "noText"] as const;

/** The statuses of a Document whose text is still to come. */
export const BEING_READ: ReadonlySet<DocumentStatus> = new Set([
  "queued",
  "extracting",
  "waiting-for-model",
  "embedding",
]);

/** How long a phrase search scans before it lets a Stop through. */
export const PHRASE_SCAN_SLICE_MS = 50;

/** How many Documents not read a line names before it counts the rest. */
export const MAX_UNREAD_NAMED = 10;

/** The Passages read at a time past a Document's counted end, while a part still has room. */
export const TAIL_BATCH = 32;

/**
 * The most Documents read after a part was counted that the part gives by id; past it, the part
 * says how to count every part anew.
 */
export const MAX_SINCE_IDS = 50;

/** The most of each name such a line shows. */
export const MAX_UNREAD_NAME = 100;
