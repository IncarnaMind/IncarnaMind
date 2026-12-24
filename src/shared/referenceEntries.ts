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
  isCheckable,
  type ListBlock,
  type ListedReference,
  type ParsedReference,
  parsedReferences,
} from "./referenceList";

/** Fewer entries side by side than this, and none is proposed: one alone may be a sentence. */
const LEAST_RUN = 2;
/** How many characters of a Block the model is shown: enough to tell an entry from a sentence. */
export const SHOWN_CHARACTERS = 200;
/** A Block of more entries than this, a whole list in one paragraph, is asked about once. */
const MOST_PIECES = 10;

/** A Block's words as the model is shown them, its runs of space as one. */
export const shownCharacters = (text: string): string[] => [...text.replace(/\s+/g, " ").trim()];

export interface ReferenceProposal {
  /** Every entry the reference check may look up, in order: the model is asked about its Blocks. */
  entries: readonly ParsedReference[];
  /** The Blocks a Check may leave out, each only when the model names it. */
  proposed: ReadonlySet<string>;
  /** Each Block's text, by id. */
  texts: ReadonlyMap<string, string>;
  /** Each Block that holds several entries whole: their words, in order, each asked about alone. */
  pieces: ReadonlyMap<string, readonly string[]>;
}

/** The words of the entries that each Block holding several of them whole says, by its id. */
function piecesOf(entries: readonly ParsedReference[]): Map<string, string[]> {
  const holders = new Map<string, ParsedReference[]>();
  for (const entry of entries) {
    for (const id of entry.blockIds) holders.set(id, [...(holders.get(id) ?? []), entry]);
  }
  return new Map(
    [...holders]
      .filter(
        ([, held]) =>
          held.length > 1 &&
          held.length <= MOST_PIECES &&
          held.every(({ blockIds }) => blockIds.length === 1),
      )
      .map(([id, held]) => [id, held.flatMap(({ texts }) => texts)]),
  );
}

/** The key by which the model's naming of the entry at `at` in a Block of several is kept (#4244). */
export const pieceKey = (blockId: string, text: string, at: number): string =>
  `${blockTextKey(blockId, text)}#${at}`;

/** An entry's first Block and each straight after it, up to one `ends` it: `blocks` by id or key. */
function upTo(blocks: readonly string[], ends: (block: string) => boolean): readonly string[] {
  const end = blocks.findIndex((block, at) => at > 0 && ends(block));
  return end < 0 ? blocks : blocks.slice(0, end);
}

/** The words of an entry's first `count` Blocks. */
const wordsOf = (texts: readonly string[], count: number) => texts.slice(0, count).join(" ");

/** Whether an entry can be looked up, however far it goes on. */
const mayBeSent = ({ texts }: ParsedReference): boolean =>
  texts.some((_, at) => isCheckable(wordsOf(texts, at + 1)));

/**
 * The Blocks a Check may leave out, for the model to name each by itself: one that is an entry by
 * its shape, holds nothing else and sits in a run of such entries, and each Block between it and
 * the next entry of the run that is no longer than the model is shown. A first Block longer than
 * that is proposed only when it holds one entry alone, and one two entries share only when neither
 * goes on into another and the model is shown every word of each. Anything else, before the first entry or after the last, is checked.
 */
export function referenceProposalOf(blocks: readonly ListBlock[]): ReferenceProposal | null {
  const { entries, other } = parsedReferences(blocks);
  const texts = new Map(blocks.map((block) => [block.id, block.text]));
  const holders = new Map<string, number>();
  for (const id of entries.flatMap((entry) => entry.blockIds)) {
    holders.set(id, (holders.get(id) ?? 0) + 1);
  }
  const kept = new Set(blocks.flatMap((block) => (block.kept ? [block.id] : [])));
  const isWholeList = (id: string) => (texts.get(id) ?? "").trim().includes("\n");
  const shown = (id: string) => shownCharacters(texts.get(id) ?? "").length;
  const pieces = piecesOf(entries);
  const shownWhole = (id: string) =>
    pieces.get(id)?.every((text) => shownCharacters(text).length <= SHOWN_CHARACTERS) ?? false;
  // One answer about a shared Block would leave out part of an entry that goes on past it.
  const sharedAcross = new Set(
    entries
      .filter(({ blockIds }) => blockIds.length > 1)
      .flatMap(({ blockIds }) => blockIds)
      .filter((id) => (holders.get(id) ?? 0) > 1),
  );
  const stands = entries.map((entry) => {
    const [first] = entry.blockIds;
    return (
      first !== undefined &&
      mayBeSent(entry) &&
      !other.has(first) &&
      (shown(first) <= SHOWN_CHARACTERS || holders.get(first) === 1 || shownWhole(first)) &&
      !entry.blockIds.some((id) => sharedAcross.has(id) || kept.has(id))
    );
  });
  const proposed = new Set<string>();
  for (let at = 0; at < entries.length; ) {
    let end = at;
    while (end < entries.length && stands[end] && entries[end]?.list === entries[at]?.list) {
      end += 1;
    }
    const run = entries.slice(at, end);
    if (run.length >= LEAST_RUN) {
      for (const [index, { blockIds }] of run.entries()) {
        // An entry goes on into its next Blocks only up to the next entry: after the last, they
        // may be prose.
        const between = index === run.length - 1 ? [] : blockIds.slice(1);
        const [first = ""] = blockIds;
        proposed.add(first);
        for (const id of between) {
          if (!other.has(id) && shown(id) <= SHOWN_CHARACTERS) proposed.add(id);
        }
      }
    }
    at = Math.max(end, at + 1);
  }
  // One answer about a content control would stand for the whole list: its entries go by their shape.
  const lookedUp = entries.filter(
    (entry) => mayBeSent(entry) && !entry.blockIds.some((id) => kept.has(id) && isWholeList(id)),
  );
  return lookedUp.length > 0 ? { entries: lookedUp, proposed, texts, pieces } : null;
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
 * How many entries a check left out, as the file is now (#4244): those with a Block none of whose
 * lines was judged, each once. `keysOf`: a Block's lines, by `sentenceKey`.
 */
export function entriesLeftOut(
  proposal: ReferenceProposal | null,
  skipped: ReadonlySet<string>,
  keysOf: (blockId: string) => readonly string[],
): number {
  const out = (id: string) => {
    const lines = proposal?.proposed.has(id) ? keysOf(id) : [];
    return lines.length > 0 && lines.every((key) => skipped.has(blockLineKey(id, key)));
  };
  return (proposal?.entries ?? []).filter((entry) => entry.blockIds.some(out)).length;
}

/**
 * The Blocks an answer about the list leaves out (#4244): each proposed one that is `named`, but
 * for those of an entry whose first Block isn't, or too short to look up as far as it is named, or
 * left out already (`out`): a line left out of the sentences is one the lookup reads.
 */
export function leavesOut(
  proposal: ReferenceProposal,
  named: ReadonlySet<string>,
  out: (blockId: string) => boolean,
): Set<string> {
  const unread = new Set(
    proposal.entries
      .filter(({ blockIds, texts }) => {
        const missed = (id: string) => !named.has(id) && !out(id);
        const own = upTo(blockIds, missed);
        return blockIds.slice(0, 1).some(missed) || !isCheckable(wordsOf(texts, own.length));
      })
      .flatMap(({ blockIds }) => blockIds),
  );
  return new Set([...named].filter((id) => proposal.proposed.has(id) && !unread.has(id)));
}

/** Where a check keeps the model's answers about which reference-list Blocks are entries (#4382). */
export const REFERENCE_ANSWERS_KEY = "referenceAnswers";

/** The model's answers, by `blockTextKey`: the Blocks it was asked about, and those it named. */
export interface ReferenceAnswers {
  answered: ReadonlySet<string>;
  named: ReadonlySet<string>;
}

const keysIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [];

export function readReferenceAnswers(doc: Y.Doc | null | undefined): ReferenceAnswers {
  const value = doc?.getMap(MIND_SETTINGS_FIELD).get(REFERENCE_ANSWERS_KEY);
  const record =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return { answered: new Set(keysIn(record.answered)), named: new Set(keysIn(record.named)) };
}

/**
 * Keeps the model's answer about `asked`, Blocks by their id and the words it was shown, `named`
 * those it called entries, over any earlier answer about the same words; an answer about words a
 * Block no longer says (`now`, each Block's words by id) is dropped. `namedPieces`: the `pieceKey`
 * of each entry it named in a Block of several it didn't name whole.
 */
export function writeReferenceAnswers(
  settings: Y.Map<unknown>,
  asked: readonly { blockId: string; full: string }[],
  named: ReadonlySet<string>,
  now: ReadonlyMap<string, string>,
  namedPieces: readonly string[] = [],
): void {
  const before = readReferenceAnswers(settings.doc);
  const standing = new Set([...now].map(([id, text]) => blockTextKey(id, text)));
  const answered = new Set([...before.answered].filter((key) => standing.has(key)));
  const blockOf = (key: string) => key.replace(/#\d+$/, "");
  const askedNow = new Set(asked.map(({ blockId, full }) => blockTextKey(blockId, full)));
  const namedNow = new Set(
    [...before.named].filter((key) => standing.has(blockOf(key)) && !askedNow.has(blockOf(key))),
  );
  for (const { blockId, full } of asked) {
    const key = blockTextKey(blockId, full);
    answered.add(key);
    if (named.has(blockId)) namedNow.add(key);
  }
  for (const key of namedPieces) namedNow.add(key);
  settings.set(REFERENCE_ANSWERS_KEY, { answered: [...answered], named: [...namedNow] });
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
  settings.set(REFERENCE_ANSWERS_KEY, {
    answered: kept(before.answered),
    named: kept(before.named),
  });
}

/** An entry the reference check may send, with the keys its model's answers are kept by. */
export interface ReferenceCandidate extends Pick<ParsedReference, "texts" | "shaped"> {
  blockId: string;
  /** Each of its Blocks' `blockTextKey` as it reads now. */
  keys: readonly string[];
  /** Its own `pieceKey`, where its Block holds several entries whole. */
  piece: string | null;
}

/** Every entry of `blocks`' reference lists the reference check may send, in order. */
export function referenceCandidatesOf(blocks: readonly ListBlock[]): ReferenceCandidate[] {
  const words = new Map(blocks.map((block) => [block.id, block.text]));
  const { entries } = parsedReferences(blocks);
  const pieces = piecesOf(entries);
  const passed = new Map<string, number>();
  return entries.flatMap((entry) => {
    const { blockIds, texts, shaped } = entry;
    const [blockId] = blockIds;
    if (blockId === undefined) return [];
    const at = passed.get(blockId) ?? 0;
    passed.set(blockId, at + 1);
    if (!mayBeSent(entry)) return [];
    const keys = blockIds.map((id) => blockTextKey(id, words.get(id) ?? ""));
    const piece = pieces.has(blockId) ? pieceKey(blockId, words.get(blockId) ?? "", at) : null;
    return [{ blockId, texts, shaped, keys, piece }];
  });
}

/**
 * The entries the reference check sends (#4382): each the model named in a Block of several, or
 * whose first Block it named, with the Blocks straight after it up to one it didn't, by the words it was shown; where the model has no
 * answer about one of those as it reads, each whose shape is an entry's, so no line goes out by its
 * place alone. `withheld`: how many of those with no answer it doesn't send, any of which may be an
 * entry.
 */
export function referencesToSend(
  candidates: readonly ReferenceCandidate[],
  { answered, named }: ReferenceAnswers,
): { references: ListedReference[]; withheld: number } {
  let withheld = 0;
  const references = candidates.flatMap(({ blockId, keys, piece, texts, shaped }) => {
    const own = upTo(keys, (key) => answered.has(key) && !named.has(key));
    const text = wordsOf(texts, own.length);
    if (!isCheckable(text)) return [];
    const known = own.every((key) => answered.has(key));
    if (!known && !shaped) withheld += 1;
    const isNamed = own.every((key) => named.has(key)) || (piece !== null && named.has(piece));
    return (known ? isNamed : shaped) ? [{ blockId, text }] : [];
  });
  return { references, withheld };
}
