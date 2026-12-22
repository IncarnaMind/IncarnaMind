/**
 * Which Blocks of a file's reference list code confirms as entries (#4244), for its Check to leave
 * out the ones its model names too, and how many entries are left out as the file stands; and which
 * of its entries the reference check sends, those the model named (#4382). Read by the core to ask,
 * to judge and to look up, and by the window to count, so both read the same entries.
 */
import type * as Y from "yjs";
import { MIND_SETTINGS_FIELD } from "../core/api";
import { blockLineKey, blockTextKey } from "./mindCheck";
import {
  type ListBlock,
  type ListedReference,
  type ParsedReference,
  parsedReferences,
} from "./referenceList";
import { goesOnAsEntry } from "./referenceShape";

/** Fewer entries side by side than this, and none is proposed: one alone may be a sentence. */
const LEAST_RUN = 2;
/** How many characters of a Block the model is shown: enough to tell an entry from a sentence. */
export const SHOWN_CHARACTERS = 200;

/** A Block's words as the model is shown them, its runs of space as one. */
export const shownCharacters = (text: string): string[] => [...text.replace(/\s+/g, " ").trim()];

export interface ReferenceProposal {
  /** The entries proposed, in order, each with all its Blocks. */
  entries: readonly ParsedReference[];
  /** Every entry the reference check may look up, in order: the model is asked about each. */
  candidates: readonly ParsedReference[];
  /** What the lookup reads as the rest of an entry proposed without it: asked about for it alone. */
  cutOff: readonly ParsedReference[];
  /** Their Blocks: what would be left out were every one of them named. */
  proposed: ReadonlySet<string>;
  /** Each Block's text, by id. */
  texts: ReadonlyMap<string, string>;
}

/**
 * The entries proposed, whole: one that starts in a Block that is an entry by itself, holds
 * nothing else and sits in a run of such entries, with each Block it goes on into when the next
 * entry of the run follows it; an entry is not proposed at all when one of those Blocks holds
 * anything else or is longer than the model is shown. A Block longer than that is proposed only
 * when it holds one entry alone, and one two entries share only when neither goes on into another.
 * An entry ends before a Block that opens with its list's own number or doesn't read as the rest of
 * an entry (`goesOnAsEntry`). Anything else, before the first entry or after the last, is checked.
 */
export function referenceProposalOf(blocks: readonly ListBlock[]): ReferenceProposal | null {
  const { entries, other } = parsedReferences(blocks);
  const texts = new Map(blocks.map((block) => [block.id, block.text]));
  const holders = new Map<string, number>();
  for (const id of entries.flatMap((entry) => entry.blockIds)) {
    holders.set(id, (holders.get(id) ?? 0) + 1);
  }
  const shown = (id: string) => shownCharacters(texts.get(id) ?? "").length;
  // One answer about a shared Block would leave out part of an entry that goes on past it.
  const sharedAcross = new Set(
    entries
      .filter(({ blockIds }) => blockIds.length > 1)
      .flatMap(({ blockIds }) => blockIds)
      .filter((id) => (holders.get(id) ?? 0) > 1),
  );
  const stands = entries.map(({ blockIds, checkable }) => {
    const [first] = blockIds;
    return (
      first !== undefined &&
      checkable &&
      !other.has(first) &&
      (shown(first) <= SHOWN_CHARACTERS || holders.get(first) === 1) &&
      !blockIds.some((id) => sharedAcross.has(id))
    );
  });
  const goesOnInto = (id: string) => !other.has(id) && shown(id) <= SHOWN_CHARACTERS;
  const numbered = new Set(blocks.filter((block) => block.numbered).map(({ id }) => id));
  const text = (id: string | undefined) => texts.get(id ?? "")?.trim() ?? "";
  /** How many of an entry's Blocks are its own, before one that isn't the rest of it. */
  const ownBlocks = (blockIds: readonly string[]) => {
    const end = blockIds.findIndex(
      (id, at) => at > 0 && (numbered.has(id) || !goesOnAsEntry(text(blockIds[at - 1]), text(id))),
    );
    return end < 0 ? blockIds.length : end;
  };
  const kept: ParsedReference[] = [];
  const cutOff: ParsedReference[] = [];
  for (let at = 0; at < entries.length; ) {
    let end = at;
    while (end < entries.length && stands[end] && entries[end]?.list === entries[at]?.list) {
      end += 1;
    }
    const run = entries.slice(at, end);
    if (run.length >= LEAST_RUN) {
      for (const [index, entry] of run.entries()) {
        // An entry goes on into its next Blocks only up to the next entry: after the last, they
        // may be prose.
        if (index === run.length - 1) {
          kept.push({ ...entry, blockIds: entry.blockIds.slice(0, 1) });
          continue;
        }
        const own = ownBlocks(entry.blockIds);
        const blockIds = entry.blockIds.slice(0, own);
        if (!blockIds.slice(1).every(goesOnInto)) continue;
        kept.push({ ...entry, blockIds });
        const rest = entry.blockIds.slice(own);
        if (rest.length > 0) cutOff.push({ ...entry, blockIds: rest });
      }
    }
    at = Math.max(end, at + 1);
  }
  const proposed = new Set(kept.flatMap(({ blockIds }) => blockIds));
  const candidates = entries.filter((entry) => entry.checkable);
  return proposed.size > 0 || candidates.length > 0
    ? { entries: kept, candidates, cutOff, proposed, texts }
    : null;
}

/**
 * The keys a check leaves a Block of a reference list out by (#4244): its words', and each of its
 * lines' with the Block, `lineKeys` by `sentenceKey`.
 */
export const leftOutKeys = (
  blockId: string,
  text: string,
  lineKeys: readonly string[],
): string[] => [blockTextKey(blockId, text), ...lineKeys.map((key) => blockLineKey(blockId, key))];

/** The `blockTextKey` of each Block of `proposal`, as it reads now. */
export const blockTextKeysOf = (proposal: ReferenceProposal | null | undefined): string[] =>
  [...(proposal?.proposed ?? [])].map((id) => blockTextKey(id, proposal?.texts.get(id) ?? ""));

/**
 * The Blocks of `proposal` whose lines a check left out stay so (#4244): those that still say what
 * the model named, so a word written into an entry since it answered is checked.
 */
export const standingBlocks = (
  proposal: ReferenceProposal | null | undefined,
  skipped: Iterable<string>,
): Set<string> => {
  const keys = new Set(skipped);
  return new Set(
    [...(proposal?.proposed ?? [])].filter((id) =>
      keys.has(blockTextKey(id, proposal?.texts.get(id) ?? "")),
    ),
  );
};

/**
 * How many proposed entries a check left out, as the file is now (#4244): those with a line left
 * out by its Block, each once, so no line is left out that the count doesn't hold. `keysOf`: a
 * Block's lines, by `sentenceKey`.
 */
export function entriesLeftOut(
  proposal: ReferenceProposal | null,
  skipped: ReadonlySet<string>,
  keysOf: (blockId: string) => readonly string[],
): number {
  const out = (id: string) => keysOf(id).some((key) => skipped.has(blockLineKey(id, key)));
  return (proposal?.entries ?? []).filter((entry) => entry.blockIds.some(out)).length;
}

/**
 * The Blocks an answer about the list leaves out (#4244): those `named` of each entry every Block
 * of which is named, or left out already (`out`), so an entry is left out whole or not at all.
 */
export function namedWhole(
  proposal: ReferenceProposal,
  named: ReadonlySet<string>,
  out: (blockId: string) => boolean,
): Set<string> {
  return new Set(
    proposal.entries
      .filter(({ blockIds }) => blockIds.every((id) => named.has(id) || out(id)))
      .flatMap(({ blockIds }) => blockIds.filter((id) => named.has(id))),
  );
}

/** Where a check keeps the model's answers about which reference-list Blocks are entries (#4382). */
const ANSWERS_KEY = "referenceAnswers";

/** The model's answers, by `blockTextKey`: the Blocks it was asked about, and those it named. */
export interface ReferenceAnswers {
  answered: ReadonlySet<string>;
  named: ReadonlySet<string>;
}

const keysIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [];

export function readReferenceAnswers(doc: Y.Doc | null | undefined): ReferenceAnswers {
  const value = doc?.getMap(MIND_SETTINGS_FIELD).get(ANSWERS_KEY);
  const record =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return { answered: new Set(keysIn(record.answered)), named: new Set(keysIn(record.named)) };
}

/**
 * Keeps the model's answer about `asked`, Blocks by their id and the words it was shown, `named`
 * those it called entries, over any earlier answer about the same words; an answer about words a
 * Block no longer says (`now`, each Block's words by id) is dropped.
 */
export function writeReferenceAnswers(
  settings: Y.Map<unknown>,
  asked: readonly { blockId: string; full: string }[],
  named: ReadonlySet<string>,
  now: ReadonlyMap<string, string>,
): void {
  const before = readReferenceAnswers(settings.doc);
  const standing = new Set([...now].map(([id, text]) => blockTextKey(id, text)));
  const answered = new Set([...before.answered].filter((key) => standing.has(key)));
  const namedNow = new Set([...before.named].filter((key) => standing.has(key)));
  for (const { blockId, full } of asked) {
    const key = blockTextKey(blockId, full);
    answered.add(key);
    if (named.has(blockId)) namedNow.add(key);
    else namedNow.delete(key);
  }
  settings.set(ANSWERS_KEY, { answered: [...answered], named: [...namedNow] });
}

/**
 * Drops every answer about `blockIds`, for the lookup to read them by their shape alone: a page
 * whose answer about them was no answer (#4382).
 */
export function forgetReferenceAnswers(
  settings: Y.Map<unknown>,
  blockIds: ReadonlySet<string>,
): void {
  const before = readReferenceAnswers(settings.doc);
  const kept = (keys: ReadonlySet<string>) =>
    [...keys].filter((key) => !blockIds.has(key.slice(0, key.lastIndexOf("="))));
  settings.set(ANSWERS_KEY, { answered: kept(before.answered), named: kept(before.named) });
}

/** An entry the reference check may send, with the keys its model's answer is kept by. */
export interface ReferenceCandidate extends ListedReference {
  /** Each of its Blocks' `blockTextKey` as it reads now. */
  keys: readonly string[];
  shaped: boolean;
}

/** Every entry of `blocks`' reference lists the reference check may send, in order. */
export function referenceCandidatesOf(blocks: readonly ListBlock[]): ReferenceCandidate[] {
  const texts = new Map(blocks.map((block) => [block.id, block.text]));
  return parsedReferences(blocks).entries.flatMap(({ blockIds, text, checkable, shaped }) => {
    const [blockId] = blockIds;
    const keys = blockIds.map((id) => blockTextKey(id, texts.get(id) ?? ""));
    return checkable && blockId !== undefined ? [{ blockId, text, shaped, keys }] : [];
  });
}

/**
 * The entries the reference check sends (#4382): each the model named, every one of its Blocks by
 * the words it was shown; where the model has no answer about all of them as they read, each whose
 * shape is an entry's, so no line goes out by its place alone. `withheld`: how many of those with
 * no answer it doesn't send, any of which may be an entry.
 */
export function referencesToSend(
  candidates: readonly ReferenceCandidate[],
  answers: ReferenceAnswers,
): { references: ListedReference[]; withheld: number } {
  const all = (keys: readonly string[], of: ReadonlySet<string>) => keys.every((k) => of.has(k));
  let withheld = 0;
  const sent = candidates.filter(({ keys, shaped }) => {
    if (all(keys, answers.answered)) return all(keys, answers.named);
    if (!shaped) withheld += 1;
    return shaped;
  });
  return { references: sent.map(({ blockId, text }) => ({ blockId, text })), withheld };
}
