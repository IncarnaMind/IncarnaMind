import type { SingleSentenceCheckScope } from "./narrowCheck";
import type { ReferenceQuestions } from "./referenceEntries";

/** Per-conversation, per-Note sentence numbering carried across turns and into a CheckShare (#4057). */
export interface CheckNumbering {
  /** Number first handed to each sentence line in this conversation on this Note (#4057). */
  readonly numberOf: Map<string, number>;
  /** Next unused sentence number for this conversation on this Note. */
  next: number;
}

export const newCheckNumbering = (): CheckNumbering => ({
  numberOf: new Map(),
  next: 1,
});

/**
 * One check's sentences shared out to the runs that judge them side by side (#3946): each draw
 * takes the next sentences in the Note's order that no task holds. Across parties sharing one
 * `CheckShare`, a task and a sentence number together name one sentence, and each party sees only
 * its own numbers (#4057).
 */
export interface CheckDraw {
  share: CheckShare;
  most: number;
  /** Per-cell workbook page cap, used instead of `most` on per-cell workbooks (#4232). */
  workbookMost?: number;
  /** When pending non-workbook sentences are at most this count, take them all in one turn (#4036). */
  oneTurnUpTo?: number;
  /** Sentence line ids placed first in the draw, such as sentences to report again (#4057). */
  prioritize?: ReadonlySet<string>;
  /** Draw only these sentence line ids after sizing a page from a peek (#4057). */
  onlyIds?: ReadonlySet<string>;
  /** Identifies the caller's check party so `again: true` stays scoped to that party (#4057). */
  party?: string;
  /** Conversation's per-Note numbering carried across turns and into this share (#4057). */
  numbering?: CheckNumbering;
  /** Explicit task-id suffix so an unheld offer draw never collides with a live share's task ids (#4213). */
  taskSuffix?: string;
  /** Narrows the draw and scope to specific sentence(s) from a card or selection (#4265). */
  narrow?: SingleSentenceCheckScope;
  /** Widens this draw's search scope to all shared Documents (within any work wall) (#4392). */
  allDocuments?: boolean;
  /** When set, settles walled chart/figure/chip sentences as kept-inside before reading tasks. */
  settleAgent?: string;
}

export interface CheckShare {
  /** Every sentence the check is to judge, by its line: each one a draw found with no result. */
  readonly all: Set<string>;
  /** The task holding each sentence given out, by its line: one task at a time. */
  readonly held: Map<string, string>;
  /** Each sentence a result landed for in this check, by its line. */
  readonly landed: Set<string>;
  /** The mark id of each standing result landed in this check (null for "nothing to check"), by its line (#4057). */
  readonly landedResults: Map<string, string | null>;
  /** Each sentence whose evidence couldn't be kept in this check, by its line (#3961). */
  readonly unkept: Set<string>;
  /** Each sentence whose report hit a repeated whole-call refusal in this check, by its line (#3961). */
  readonly refused: Set<string>;
  /** Each sentence given out again once its landed result needed a re-check, by its line. */
  readonly rechecked: Set<string>;
  /** Each workbook row whose words had changed when a report of this check answered for it (#5002). */
  readonly changedRows: Set<string>;
  /** Each task drawn, with its sentences' numbers, lines, and whether it was given back. */
  readonly tasks: Map<string, { numbers: number[]; lines: string[]; givenBack: boolean }>;
  /** How many sentences no task holds, as the last draw counted them and give-backs since. */
  left: number;
  /** The next fresh sentence number a draw hands out (including a Check button re-hand). */
  next: number;
  /** Parties in this check that asked for `again: true`, so follow-up draws reach past batch 1 without affecting another party (#3961, #4057). */
  readonly everyParties: Set<string>;
  /** True once a draw in this share has claimed the single small first draw (#4036). */
  firstDrawClaimed: boolean;
  /** The reference-list Blocks its pages asked the model about (#4244). */
  references?: ReferenceQuestions;
  /** The Passages left out of each cell still due of a workbook row cut over pages, by cell (#4232). */
  readonly rowRest: Map<string, ReadonlySet<string>>;
}

export const newCheckShare = (): CheckShare => ({
  all: new Set(),
  held: new Map(),
  landed: new Set(),
  landedResults: new Map(),
  unkept: new Set(),
  refused: new Set(),
  rechecked: new Set(),
  changedRows: new Set(),
  tasks: new Map(),
  left: 0,
  next: 1,
  everyParties: new Set(),
  firstDrawClaimed: false,
  rowRest: new Map(),
});
