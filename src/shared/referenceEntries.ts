/**
 * Which Blocks of a file's reference list code confirms as entries (#4244), for its Check to leave
 * out the ones its model names too, and how many entries are left out as the file stands. Read by
 * the core to ask and to judge, and by the window to count, so both read the same entries.
 */
import { blockLineKey } from "./mindCheck";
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
  /** The entries proposed, in order, each with the Blocks of it that are proposed. */
  entries: readonly ParsedReference[];
  /** Their Blocks: what would be left out were every one of them named. */
  proposed: ReadonlySet<string>;
  /** Each Block's text, by id. */
  texts: ReadonlyMap<string, string>;
}

/**
 * The Blocks proposed: the one each entry starts in, when that Block is an entry by itself, holds
 * nothing else, and sits in a run of such entries; and a Block an entry goes on into, when the next
 * entry of the run follows it. A Block longer than the model is shown is proposed only when it
 * holds one entry alone. Anything else, before the first entry or after the last, is checked.
 */
export function referenceProposalOf(blocks: readonly ListBlock[]): ReferenceProposal | null {
  const { entries, other } = parsedReferences(blocks);
  const texts = new Map(blocks.map((block) => [block.id, block.text]));
  const holders = new Map<string, number>();
  for (const id of entries.flatMap((entry) => entry.blockIds)) {
    holders.set(id, (holders.get(id) ?? 0) + 1);
  }
  const shown = (id: string) => shownCharacters(texts.get(id) ?? "").length;
  const stands = entries.map(({ blockIds: [first], checkable }) =>
    first === undefined
      ? false
      : checkable &&
        !other.has(first) &&
        (shown(first) <= SHOWN_CHARACTERS || holders.get(first) === 1) &&
        readsAsEntry(texts.get(first) ?? ""),
  );
  const kept: ParsedReference[] = [];
  for (let at = 0; at < entries.length; ) {
    let end = at;
    while (end < entries.length && stands[end] && entries[end]?.list === entries[at]?.list) {
      end += 1;
    }
    const run = entries.slice(at, end);
    // An entry goes on into its next Blocks only up to the next entry: after the last, they may be
    // prose.
    if (run.length >= LEAST_RUN) {
      kept.push(
        ...run.map((entry, index) =>
          index < run.length - 1 ? entry : { ...entry, blockIds: entry.blockIds.slice(0, 1) },
        ),
      );
    }
    at = Math.max(end, at + 1);
  }
  const proposed = new Set(
    kept.flatMap(({ blockIds }) =>
      blockIds.filter(
        (id, index) => index === 0 || (!other.has(id) && shown(id) <= SHOWN_CHARACTERS),
      ),
    ),
  );
  return proposed.size > 0 ? { entries: kept, proposed, texts } : null;
}

/**
 * How many proposed entries a check left out, as the file is now (#4244): those each of whose
 * Blocks has every line left out by that Block. `keysOf`: a Block's lines, by `sentenceKey`.
 */
export function entriesLeftOut(
  proposal: ReferenceProposal | null,
  skipped: ReadonlySet<string>,
  keysOf: (blockId: string) => readonly string[],
): number {
  const out = (id: string) => {
    const keys = keysOf(id);
    return keys.length > 0 && keys.every((key) => skipped.has(blockLineKey(id, key)));
  };
  return (proposal?.entries ?? []).filter((entry) => entry.blockIds.every(out)).length;
}
