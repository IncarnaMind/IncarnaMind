/**
 * Which Blocks of a file's reference list code confirms as entries (#4244), for its Check to leave
 * out the ones its model names too, and how many entries are left out as the file stands. Read by
 * the core to ask and to judge, and by the window to count, so both read the same entries.
 */
import { blockLineKey, blockTextKey } from "./mindCheck";
import {
  type ListBlock,
  type ParsedReference,
  parsedReferences,
  readsAsEntry,
} from "./referenceList";

/** Fewer entries side by side than this, and none is proposed: one alone may be a sentence. */
const LEAST_RUN = 2;
/** How many characters of a Block the model is shown: enough to tell an entry from a sentence. */
export const SHOWN_CHARACTERS = 200;

/** A Block's words as the model is shown them, its runs of space as one. */
export const shownCharacters = (text: string): string[] => [...text.replace(/\s+/g, " ").trim()];

export interface ReferenceProposal {
  /** The entries proposed, in order, each with all its Blocks. */
  entries: readonly ParsedReference[];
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
 * Anything else, before the first entry or after the last, is checked.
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
      !blockIds.some((id) => sharedAcross.has(id)) &&
      readsAsEntry(texts.get(first) ?? "")
    );
  });
  const goesOnInto = (id: string) => !other.has(id) && shown(id) <= SHOWN_CHARACTERS;
  const kept: ParsedReference[] = [];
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
        if (index === run.length - 1) kept.push({ ...entry, blockIds: entry.blockIds.slice(0, 1) });
        else if (entry.blockIds.slice(1).every(goesOnInto)) kept.push(entry);
      }
    }
    at = Math.max(end, at + 1);
  }
  const proposed = new Set(kept.flatMap(({ blockIds }) => blockIds));
  return proposed.size > 0 ? { entries: kept, proposed, texts } : null;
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
