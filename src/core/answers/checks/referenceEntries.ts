/**
 * A file's reference list kept out of its sentence check (#4244). Code proposes the Blocks it reads
 * as entries (../../../shared/referenceEntries), a page that goes to the model asks about as many
 * whole entries as fit beside its sentences, the model says which are entries in the report it
 * makes anyway, and a Block is left out only when both agree. Everything else is checked.
 */
import {
  pieceKey,
  type ReferenceProposal,
  SHOWN_CHARACTERS,
  shownCharacters,
} from "../../../shared/referenceEntries";
import type { ParsedReference } from "../../../shared/referenceList";

/** Of a Block longer than the model is shown, how much of its end it sees after its start. */
const SHOWN_TAIL = 60;

/** A Block of a reference list as a page shows it, by the number the model answers with. */
export interface ReferenceAsked {
  b: number;
  text: string;
}

/** A Block of an entry a draw offers its page, with the lines a page that asks about it holds. */
export interface OfferedBlock {
  blockId: string;
  text: string;
  /** All its words when it was asked about, for its answer to stand only while it says them. */
  full: string;
  /** The lines the page holds for it, by their ids then. */
  lines: readonly string[];
  /** The Blocks an answer about it is for, each with its words then; itself alone if not given. */
  parts?: readonly { blockId: string; full: string }[];
  /** When it holds more than one entry, each one's words: asked about one by one (#4244). */
  pieces?: readonly string[];
}

/** A Block a page asks about; `shown`, each of its pieces by its own number. */
export interface ReferenceAsk extends ReferenceAsked, OfferedBlock {
  shown?: readonly ReferenceAsked[];
}

/** What a page shows the model of `ask`: the Block, or each of its pieces. */
export const askedOf = (ask: ReferenceAsk): readonly ReferenceAsked[] =>
  ask.shown ?? [{ b: ask.b, text: ask.text }];

/** The Blocks an answer about `ask` is for, each with the words the model was shown. */
export const partsOf = (ask: OfferedBlock): readonly { blockId: string; full: string }[] =>
  ask.parts ?? [{ blockId: ask.blockId, full: ask.full }];

/** A whole entry a draw offers its page: its Blocks still to ask about, in order. */
export type OfferedEntry = readonly OfferedBlock[];

/** A Block's words as the model is shown them: its start, and its end when it is longer. */
const shown = (text: string): string => {
  const characters = shownCharacters(text);
  if (characters.length <= SHOWN_CHARACTERS) return characters.join("");
  const start = characters.slice(0, SHOWN_CHARACTERS - SHOWN_TAIL).join("");
  return `${start.trimEnd()} … ${characters.slice(-SHOWN_TAIL).join("").trimStart()}`;
};

/**
 * An entry a page asks about for the lookup alone (#4382), by its first Block: the model is shown
 * all its Blocks' words, as the lookup would send them, and none of its lines waits for the answer.
 */
export const lookupBlock = (proposal: ReferenceProposal, entry: ParsedReference): OfferedBlock => {
  const parts = entry.blockIds.map((blockId) => ({
    blockId,
    full: proposal.texts.get(blockId) ?? "",
  }));
  const full = parts.map((part) => part.full).join(" ");
  const blockId = entry.blockIds[0] ?? "";
  const pieces = proposal.pieces.get(blockId);
  return { blockId, text: shown(full), full, lines: [], parts, ...(pieces && { pieces }) };
};

/** Each entry of `proposal` the reference check may send, once by its first Block, in order. */
export const lookupEntries = (proposal: ReferenceProposal): ParsedReference[] => {
  const firsts = new Set<string>();
  return proposal.candidates.filter(({ blockIds: [first] }) => {
    if (first === undefined || firsts.has(first)) return false;
    firsts.add(first);
    return true;
  });
};

/** The Blocks of `entries` as a page asks about them, numbered from 1, a Block's pieces each. */
export function numberedAsks(entries: readonly OfferedEntry[]): ReferenceAsk[] {
  let next = 1;
  return entries.flat().map((block) => {
    const b = next;
    if (!block.pieces || block.pieces.length < 2) {
      next += 1;
      return { ...block, b };
    }
    const shownPieces = block.pieces.map((piece, at) => ({ b: b + at, text: shown(piece) }));
    next += shownPieces.length;
    return { ...block, b, shown: shownPieces };
  });
}

/**
 * Whether a page's answer about `asked` is one: a list, an empty one too, of numbers it asked by.
 * A number it didn't ask by makes the whole list no answer, for the shape to decide on that page.
 */
export const answered = (asked: readonly ReferenceAsk[], answer: unknown): answer is number[] =>
  Array.isArray(answer) &&
  answer.every((b) => asked.some((each) => askedOf(each).some((one) => one.b === b)));

/**
 * The Blocks of `asked` the model named as entries, a Block of pieces only when it named each:
 * none when its answer isn't one.
 */
export function namedOf(asked: readonly ReferenceAsk[], answer: unknown): Set<string> {
  if (!answered(asked, answer)) return new Set();
  const named = (ask: ReferenceAsk) => askedOf(ask).every(({ b }) => answer.includes(b));
  return new Set(asked.filter(named).map(({ blockId }) => blockId));
}

/** The pieces of `asked` the model named, by `pieceKey`, for the lookup to send them alone. */
export function namedPiecesOf(asked: readonly ReferenceAsk[], answer: unknown): string[] {
  if (!answered(asked, answer)) return [];
  return asked.flatMap((ask) =>
    (ask.shown ?? []).flatMap(({ b }, at) =>
      answer.includes(b) ? [pieceKey(ask.blockId, ask.full, at)] : [],
    ),
  );
}

/** The proposed Blocks a shared check's pages asked about, and what each task's page asked. */
export interface ReferenceQuestions {
  asked: Set<string>;
  byTask: Map<string, ReferenceAsk[]>;
}

/**
 * What a draw may offer its page of the reference list: every whole entry, in order, each proposed
 * Block of which no page asked about yet and has its lines still to judge (`open`) all `free`, or
 * has none left to judge, and the first Block of each other entry the lookup may send that no page
 * asked about yet; and the lines of the proposed Blocks offered, which wait for a page that asks
 * about them rather than go as sentences. Null when no entry is left to offer.
 */
export function referenceOfferIn<L extends { blockId: string }>(
  proposal: ReferenceProposal | null,
  questions: ReferenceQuestions | undefined,
  open: readonly L[],
  free: ReadonlySet<L>,
  idOf: (line: L) => string,
): { offer: OfferedEntry[]; waiting: ReadonlySet<L> } | null {
  if (!proposal) return null;
  const byBlock = new Map<string, L[]>();
  for (const line of open) {
    if (proposal.proposed.has(line.blockId)) {
      byBlock.set(line.blockId, [...(byBlock.get(line.blockId) ?? []), line]);
    }
  }
  // A Block with no line open was settled by an earlier page or Check; it is not asked about
  // again, and the entries after it still are.
  const waits = (blockId: string) => {
    const ofBlock = byBlock.get(blockId) ?? [];
    return (
      !questions?.asked.has(blockId) &&
      ofBlock.length > 0 &&
      ofBlock.every((line) => free.has(line))
    );
  };
  const offered = new Set<string>();
  const offerOf = (blockId: string): OfferedBlock => {
    const full = proposal.texts.get(blockId) ?? "";
    const lines = (byBlock.get(blockId) ?? []).map(idOf);
    const pieces = proposal.pieces.get(blockId);
    return { blockId, text: shown(full), full, lines, ...(pieces && { pieces }) };
  };
  const whole = proposal.entries.flatMap(({ blockIds }) => {
    // Entries a Block holds together are offered by it once, each shown on its own words.
    if (blockIds.every((id) => offered.has(id))) return [];
    if (!blockIds.every((id) => waits(id) || !byBlock.has(id))) return [];
    const blocks = blockIds.filter(waits).map(offerOf);
    for (const { blockId } of blocks) offered.add(blockId);
    return blocks.length > 0 ? [blocks] : [];
  });
  // Every other entry the reference check may send is asked about too, for the lookup alone
  // (#4382): none of its lines waits, as none is left out on that answer.
  const lookupOnly = lookupEntries(proposal).flatMap((entry) => {
    const first = entry.blockIds[0] ?? "";
    if (proposal.proposed.has(first) || offered.has(first) || questions?.asked.has(first)) {
      return [];
    }
    return [[lookupBlock(proposal, entry)]];
  });
  const order = new Map([...proposal.texts.keys()].map((id, at) => [id, at]));
  const at = (entry: OfferedEntry) => order.get(entry[0]?.blockId ?? "") ?? 0;
  const offer = [...whole, ...lookupOnly].sort((a, b) => at(a) - at(b));
  if (offer.length === 0) return null;
  const waiting = offer.flat().flatMap(({ blockId }) => byBlock.get(blockId) ?? []);
  return { offer, waiting: new Set(waiting) };
}
