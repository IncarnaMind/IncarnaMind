/**
 * A file's reference list kept out of its sentence check (#4244). Code proposes the Blocks it reads
 * as entries and what goes on between them (../../../shared/referenceEntries), a page that goes to
 * the model asks about each Block of as many entries as fit beside its sentences, a Block that holds
 * several entries by each of them, the model says
 * which are entries or parts of one in the report it makes anyway, and a Block is left out only when
 * it is named. Everything else is checked.
 */
import {
  type ReferenceProposal,
  SHOWN_CHARACTERS,
  shownCharacters,
} from "../../../shared/referenceEntries";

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
  /** The entries it holds, when they are several: each asked about by its own words. */
  pieces?: readonly string[] | undefined;
  /** The lines the page holds for it, by their ids then: none for one a Check never leaves out. */
  lines: readonly string[];
}

/** A Block a page asks about. */
export interface ReferenceAsk extends ReferenceAsked, OfferedBlock {
  entry: number;
  /** Which of its Block's `pieces` it asks about. */
  piece?: number;
}

/** An entry a draw offers its page: its Blocks still to ask about, in order. */
export type OfferedEntry = readonly OfferedBlock[];

/** A Block's words as the model is shown them: its start, and its end when it is longer. */
const shown = (text: string): string => {
  const characters = shownCharacters(text);
  if (characters.length <= SHOWN_CHARACTERS) return characters.join("");
  const start = characters.slice(0, SHOWN_CHARACTERS - SHOWN_TAIL).join("");
  return `${start.trimEnd()} … ${characters.slice(-SHOWN_TAIL).join("").trimStart()}`;
};

/** The Blocks of `entries` as a page asks about them, numbered from 1. */
export const numberedAsks = (entries: readonly OfferedEntry[]): ReferenceAsk[] =>
  entries
    .flatMap((blocks, entry) => blocks.map((block) => ({ ...block, entry })))
    .flatMap((block) =>
      block.pieces
        ? block.pieces.map((text, piece) => ({ ...block, text: shown(text), piece }))
        : [block],
    )
    .map((ask, at) => ({ ...ask, b: at + 1 }));

/**
 * Whether a page's answer about `asked` is one: a list, an empty one too, of numbers it asked by.
 * A number it didn't ask by makes the whole list no answer, for the shape to decide on that page.
 */
export const answered = (asked: readonly ReferenceAsked[], answer: unknown): answer is number[] =>
  Array.isArray(answer) && answer.every((b) => asked.some((each) => each.b === b));

/**
 * The Blocks of `asked` the model named as entries, one it was asked about by several only when it
 * named each: none when its answer isn't one.
 */
export function namedOf(asked: readonly ReferenceAsk[], answer: unknown): Set<string> {
  if (!answered(asked, answer)) return new Set();
  const missed = new Set(
    asked.filter(({ b }) => !answer.includes(b)).map(({ blockId }) => blockId),
  );
  return new Set(asked.map(({ blockId }) => blockId).filter((blockId) => !missed.has(blockId)));
}

/** The proposed Blocks a shared check's pages asked about, and what each task's page asked. */
export interface ReferenceQuestions {
  asked: Set<string>;
  byTask: Map<string, ReferenceAsk[]>;
  retriedEmpty?: boolean;
}

export function deferEmpty(
  questions: ReferenceQuestions | undefined,
  task: string,
  answer: unknown,
): boolean {
  if (
    !questions ||
    questions.retriedEmpty ||
    (answer != null && (!Array.isArray(answer) || answer.length > 0))
  )
    return false;
  const asks = questions.byTask.get(task) ?? [];
  if (new Set(asks.map((ask) => `${ask.entry}:${ask.piece ?? ""}`)).size < 5) return false;
  questions.retriedEmpty = true;
  return true;
}

/** A direct check's reference questions and, for `again: true`, lines already judged. */
export interface DirectRefs {
  references?: ReferenceQuestions;
  doneIds?: ReadonlySet<string>;
  /** When set, settles walled chart/figure/chip sentences as kept-inside before reading tasks. */
  settleAgent?: string;
}

/**
 * What a draw may offer its page of the reference list: each entry's Blocks no page asked about
 * yet, in order, each by itself; and the lines of the proposed ones, which wait for a page that asks
 * about them rather than go as sentences. A proposed Block is offered while its lines still to judge
 * (`open`) are all `free`; any other is asked about for the lookup alone (#4382), and none of its
 * lines waits. Null when no Block is left to offer.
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
  const offered = new Set<string>();
  const toAsk = (blockId: string) => {
    if (offered.has(blockId) || questions?.asked.has(blockId)) return false;
    if (!proposal.proposed.has(blockId)) return true;
    // A Block with no line open was settled by an earlier page or Check; it is not asked about
    // again, and those after it still are.
    const ofBlock = byBlock.get(blockId) ?? [];
    return ofBlock.length > 0 && ofBlock.every((line) => free.has(line));
  };
  const offer = proposal.entries.flatMap(({ blockIds }) => {
    const blocks = blockIds.filter(toAsk).map((blockId): OfferedBlock => {
      offered.add(blockId);
      const full = proposal.texts.get(blockId) ?? "";
      const lines = (byBlock.get(blockId) ?? []).map(idOf);
      return { blockId, text: shown(full), full, pieces: proposal.pieces.get(blockId), lines };
    });
    return blocks.length > 0 ? [blocks] : [];
  });
  if (offer.length === 0) return null;
  const waiting = offer.flat().flatMap(({ blockId }) => byBlock.get(blockId) ?? []);
  return { offer, waiting: new Set(waiting) };
}
