/**
 * A file's reference list kept out of its sentence check (#4244). The reference check's parser
 * proposes the Blocks of its entries that sit beside another, the model says which are entries in
 * the report it makes anyway, and a Block is left out only when both agree. Everything else is
 * checked.
 */
import {
  type ListBlock,
  type ParsedReference,
  parsedReferences,
} from "../../../shared/referenceList";
import { estimateTokens } from "../context";

/** Fewer entries side by side than this, and none is left out: one alone may be a sentence. */
const LEAST_RUN = 2;
/** About how much of a page the Blocks asked about take, so it keeps room for its sentences. */
const ASKED_TOKENS = 1_500;
/** How many characters of a Block the model is shown: enough to tell an entry from a sentence. */
const SHOWN_CHARACTERS = 200;

export interface ReferenceList {
  entries: readonly ParsedReference[];
  /** Blocks that hold a heading or words no entry was read from. */
  other: ReadonlySet<string>;
  /** Each Block's text, by id. */
  texts: ReadonlyMap<string, string>;
}

export function referenceListOf(blocks: readonly ListBlock[]): ReferenceList {
  return {
    ...parsedReferences(blocks),
    texts: new Map(blocks.map((block) => [block.id, block.text])),
  };
}

/**
 * The entries proposed: those the reference check looks up, side by side in a list with another
 * such entry, sharing no Block with words or a heading no entry was read from.
 */
function proposedEntries(list: ReferenceList): ParsedReference[] {
  const dropped = new Set(list.other);
  for (;;) {
    const kept = list.entries.map(
      (entry) => entry.checkable && entry.blockIds.every((id) => !dropped.has(id)),
    );
    const inRun = kept.map(() => false);
    for (let at = 0; at < kept.length; ) {
      let end = at;
      while (end < kept.length && kept[end] && list.entries[end]?.list === list.entries[at]?.list)
        end += 1;
      if (end - at >= LEAST_RUN) inRun.fill(true, at, end);
      at = Math.max(end, at + 1);
    }
    const before = dropped.size;
    for (const [at, entry] of list.entries.entries()) {
      if (!inRun[at]) for (const id of entry.blockIds) dropped.add(id);
    }
    if (dropped.size === before) return list.entries.filter((_, at) => inRun[at]);
  }
}

/** How many proposed entries have a Block `out` holds: each counts once, wrapped or not. */
export function entriesOut(proposal: ReferenceProposal, out: (blockId: string) => boolean): number {
  return proposal.entries.filter((entry) => entry.blockIds.some(out)).length;
}

/** A Block of a reference list as a page shows it, by the number the model answers with. */
export interface ReferenceAsked {
  b: number;
  text: string;
}

/** A Block a page asks about. */
export interface ReferenceAsk extends ReferenceAsked {
  blockId: string;
}

/**
 * The proposed Blocks a page asks about: whole entries, in order, each Block of which `waiting`
 * holds or has nothing left to judge (`settled`, and not shown), as many as fit beside the page's
 * sentences.
 */
function nextReferenceAsk(
  list: ReferenceList,
  proposed: ReadonlySet<string>,
  waiting: (blockId: string) => boolean,
  settled: (blockId: string) => boolean,
): ReferenceAsk[] {
  const asks: ReferenceAsk[] = [];
  const taken = new Set<string>();
  let tokens = 0;
  for (const entry of list.entries) {
    const askable = entry.blockIds.every(
      (id) => proposed.has(id) && (taken.has(id) || waiting(id) || settled(id)),
    );
    const fresh = entry.blockIds.filter((id) => !taken.has(id) && waiting(id));
    if (!askable || fresh.length === 0) continue;
    const texts = fresh.map((id) => shown(list.texts.get(id) ?? ""));
    const more = texts.reduce((sum, text) => sum + estimateTokens(text), 0);
    if (asks.length > 0 && tokens + more > ASKED_TOKENS) break;
    tokens += more;
    for (const [at, id] of fresh.entries()) {
      taken.add(id);
      asks.push({ b: asks.length + 1, blockId: id, text: texts[at] ?? "" });
    }
  }
  return asks;
}

const shown = (text: string): string => {
  const characters = [...text.replace(/\s+/g, " ").trim()];
  const start = characters.slice(0, SHOWN_CHARACTERS).join("");
  return characters.length > SHOWN_CHARACTERS ? `${start.trimEnd()}…` : start;
};

/**
 * The Blocks of `asked` the model named as entries: none when its answer isn't a list of whole
 * numbers, and a number no Block was asked by is passed over.
 */
export function namedOf(asked: readonly ReferenceAsk[], answer: unknown): Set<string> {
  if (!Array.isArray(answer) || !answer.every((each) => Number.isInteger(each))) return new Set();
  const byNumber = new Map(asked.map((each) => [each.b, each.blockId]));
  return new Set(answer.flatMap((b) => byNumber.get(b) ?? []));
}

/** What a file's check may ask its model about its reference list. */
export interface ReferenceProposal {
  list: ReferenceList;
  entries: readonly ParsedReference[];
  /** Their Blocks: what would be left out were every one of them named. */
  proposed: ReadonlySet<string>;
}

export function referenceProposalOf(blocks: readonly ListBlock[]): ReferenceProposal | null {
  const list = referenceListOf(blocks);
  const entries = proposedEntries(list);
  const proposed = new Set(entries.flatMap((entry) => entry.blockIds));
  return proposed.size > 0 ? { list, entries, proposed } : null;
}

/** The proposed Blocks a shared check's pages asked about, and what each task's page asked. */
export interface ReferenceQuestions {
  asked: Set<string>;
  byTask: Map<string, ReferenceAsk[]>;
}

/**
 * What a draw asks about the reference list: the next proposed Blocks no page asked about yet
 * whose lines still to judge (`open`) are all `free`, and the lines of every such Block, which
 * wait for a page that asks about them. Null when none is left to ask about.
 */
export function referenceAskIn<L extends { blockId: string }>(
  proposal: ReferenceProposal | null,
  questions: ReferenceQuestions | undefined,
  open: readonly L[],
  free: ReadonlySet<L>,
): { ask: ReferenceAsk[]; waiting: ReadonlySet<L> } | null {
  if (!proposal) return null;
  const byBlock = new Map<string, L[]>();
  for (const line of open) {
    if (proposal.proposed.has(line.blockId)) {
      byBlock.set(line.blockId, [...(byBlock.get(line.blockId) ?? []), line]);
    }
  }
  // A line is skipped by its words, so leaving one entry out can skip a line of another that
  // reads the same; that entry is still asked about for the lines it has left.
  const isWaiting = (blockId: string) => {
    const ofBlock = byBlock.get(blockId) ?? [];
    return (
      !questions?.asked.has(blockId) &&
      ofBlock.length > 0 &&
      ofBlock.every((line) => free.has(line))
    );
  };
  const isSettled = (blockId: string) => !byBlock.has(blockId);
  const ask = nextReferenceAsk(proposal.list, proposal.proposed, isWaiting, isSettled);
  if (ask.length === 0) return null;
  const waiting = [...proposal.proposed].filter(isWaiting).flatMap((id) => byBlock.get(id) ?? []);
  return { ask, waiting: new Set(waiting) };
}
