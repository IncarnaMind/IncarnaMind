import type { ChatModelChoice, ChatReadiness, RunStop, WatchStop } from "./accounts";
import type { LibrarySource } from "./citationBasics";
import type { SearchScope } from "./comparison";
import type {
  ClaimCheckAction,
  ClaimPartSpan,
  LibraryListName,
  LimitRelation,
  RecordCiteResult,
  TextPlace,
} from "./editActions";
import type { CalculatedFigure, Citation, FigureInput } from "./figures";
import type { Money } from "./providers";
import type { SkillAvailability } from "./skills";

/** How the User's paragraph may go on, from one Passage of their Documents, with its Citation. */
export interface Suggestion {
  suggestionId: string;
  requestId: string;
  /** The words to add after the paragraph: the rest of its sentence, or its next one. */
  text: string;
  /** Checked when it was made, and its quote found: no other suggestion is given. */
  citation: Citation;
  /** The model that wrote it. */
  providerId: string;
  modelId: string;
}

/** What a pause at the end of a paragraph gives. */
export type SuggestionOutcome =
  | { kind: "suggestion"; suggestion: Suggestion }
  /**
   * Suggestions are off. `scopeHasDocuments`: the Search scope has Documents
   * to suggest from, so offering to turn them on could help.
   */
  | { kind: "off"; scopeHasDocuments: boolean }
  /**
   * Nothing to suggest: the Documents don't support a continuation strongly
   * enough, the quote wasn't found, the model can't be used now (see
   * `SuggestionStatus.paused`) or failed, or the request was cancelled.
   */
  | { kind: "none" };

/** A suggestion the User accepted into a Mind: for today's count, and the record of AI use. */
export interface SuggestionAccepted {
  suggestionId: string;
  mindId: string;
  providerId: string;
  modelId: string;
  /** How much was accepted, in characters. */
  characters: number;
  /** When, ISO 8601, UTC. */
  acceptedAt: string;
  /** The suggestion's Citation, now in the Mind. */
  citation: Citation;
}

/**
 * How a check worked a sentence's figure out again over a data file's rows (#3282): the code its
 * model wrote and the rows it read. What the check's card opens.
 */
export interface CheckWorking {
  title: string;
  code: string;
  /** Each sheet or CSV file it read: its rows as a Citation, and how many. */
  rows: { citation: Citation; range: string; count: number }[];
  /** The Library's own lists it read (#2525), as the Note's check saw them, and how many rows of each. */
  library?: { source: LibrarySource; lists: { list: LibraryListName; count: number }[] };
  ranAt: string;
}

/**
 * How a check worked out a figure the sentence states but the Documents don't
 * (#707): the figure, calculated from numbers they state (ADR-0021), and the
 * number the sentence writes for it. They agree to the sentence's rounding;
 * agreement settles only that number, never the whole sentence by itself.
 */
export interface ClaimCalculation {
  figure: CalculatedFigure;
  /** The number as the sentence writes it: "1.1x". */
  stated: string;
  /**
   * The sentence's number is a limit the figure stays within ("inside a 3.25x covenant": at most)
   * or above (at least), rather than the figure itself (#1908). Absent: it is the figure.
   */
  relation?: LimitRelation;
  /**
   * Whether they agree. One that doesn't contradicts the sentence; one that
   * does settles only that number, and a Passage may still contradict the rest.
   */
  agrees: boolean;
}

export interface FigureSourceFooting {
  axis: "row" | "column";
  componentIds: string[];
  /** Source rows the Note leaves out; only their used, checked inputs are retained. */
  inputs: FigureInput[];
  sum: number | null;
  agrees: boolean | null;
}

export interface ChooseRecordCiteSourceResult {
  cite: RecordCiteResult;
}

/**
 * Where a sentence's check searched: the Search scope the User set for the
 * Mind (`chosen`, #1623), else the Mind's Folder (null for a Mind in none,
 * which searches every Document), or every Document (`widened`) because the
 * User asked ("Search all Documents") or the Mind's Folder held no Document
 * (#1359). A Mind moved to another Folder since needs its sentences checked
 * again, unless they were checked in its chosen scope or widened.
 */
export interface ClaimCheckScope {
  folderId: string | null;
  widened: boolean;
  chosen?: SearchScope;
  /**
   * What the check really searched when less than its scope (#4292): within an outside AI's reach
   * for an unfiled, unscoped Note, or `chosen` without the Documents it couldn't search.
   */
  searched?: SearchScope;
}

/**
 * Each kind of what a result was judged with (`ClaimCheckBasis.judgedWith`), as a fingerprint.
 * "file": a file's line, its claim and what frames it there, a deck's slide or the headings it is
 * under (#3412). "framing": legacy combined Note framing (#3986), kept for results stored before
 * #4873 and frozen in-app checks. "frame": a Note sentence's structural framing (#4873): its
 * headings, list/table lead-ins, and table caption, header row, row and column. "opening": the
 * Note's opening lines (before its first heading, and outer sections' opening lines, #4873),
 * recorded only when the check tied results below them. "rows": a workbook's figure, its own row
 * as given and the rows of its sheets without figures that apply to it, as the agent that checked
 * it said (`workbookReadBy`, #3986). A result that has it keeps "file" too, which a reading that
 * knows "rows" leaves aside, and a build before it reads as before: every unit, note or heading
 * row of the workbook. "sum" is of what the rows above its totals add to (#2994). "table": what a
 * table row of a file was given beside its claim, the column headings of a table that marks none and
 * the row whole (`rowGivenWith`); it keeps "file" too. "footnote": a footnote's sentence, judged as
 * one of its own; a check without it on a footnote's words is of the sentence around it (#4978).
 * "clauses": what stood in the text at each clause the sentence names (#5090). "question": what a
 * form asks above a short answer, which its words alone don't say. "numbers": the entries of the
 * text's own reference list that the numbers the sentence cites stood for (#5143). "links": the
 * web pages the sentence links to and the Documents saved from each, readable (`recordedPages`),
 * so that a page added since asks for a new check (#5152). "work": the figures worked out from
 * others that the check confirmed, which stands while they still work out (`WorkedFigures`).
 * "units": unit or scale lines standing above a figure-bearing sentence in its own section (or a
 * headingless Note/file), recorded only on results made with it so older results don't go stale.
 * "firstRow": the leading rows a file's table row was given in `firstRow` (`rowGivenWith`),
 * recorded only on results made with it so older results don't go stale.
 * "context": the surrounding `tableNote`, `notes`, or `slide` text a sentence was given
 * (`contextGiven`), recorded only when present so older results don't go stale.
 * "sectionOpening": the `sectionOpening` delivered in a sentence's frame, recorded only when given.
 */
export type JudgedWithKind =
  | "file"
  | "framing"
  | "frame"
  | "opening"
  | "units"
  | "rows"
  | "sum"
  | "table"
  | "firstRow"
  | "context"
  | "sectionOpening"
  | "footnote"
  | "clauses"
  | "question"
  | "numbers"
  | "links"
  | "work";

/** A result's record of what it was judged with; a build that knows more kinds keeps them too. */
export type JudgedWith = Partial<Record<JudgedWithKind, string>>;

/** Pages read of a whole-read pick's total pages; a page without text cannot be read. */
export interface WholeRead {
  pages: number;
  of: number;
}

/** Contradiction watch (#112) on a whole Mind, on demand. */
export interface CheckContradictionsInput {
  /** Chosen by the caller, so it can stop the request (`cancelCheck`). */
  requestId: string;
  mindId: string;
  /** The model to use; none, or null: the Mind's own, else the default chat model. */
  model?: ChatModelChoice | null;
}

/** What a check for contradictions found, on demand or after a new version (`ContradictionWatchRun`). */
export interface ContradictionCheckOutcome {
  /** The cited sentences checked: a contradicted one has its mark, the others none. */
  claims: number;
  /** Of them, those the model gave a verdict for. */
  checked: number;
  contradicted: number;
  /** What its requests billed per token cost; null when none was priced. */
  cost: Money | null;
  /** The monthly cap or a plan's limit stopped it; the claims after it weren't checked. */
  stop: RunStop | null;
  /** The verdicts came from a model too small to judge reliably (#680). */
  smallModel: boolean;
}

/**
 * The last check for contradictions a new version of a Document in the Mind's
 * Folder started (#112), kept in the Mind's settings so its line can show
 * what it found and cost (`src/shared/contradictionWatch.ts`).
 */
export interface ContradictionWatchRun {
  /** The cited sentences checked: a contradicted one has its mark, the others none. */
  claims: number;
  /** Of them, those the model gave a verdict for. */
  checked: number;
  contradicted: number;
  /** What its requests billed per token cost; null when none was priced. */
  cost: Money | null;
  /** The monthly cap or a plan's limit stopped it, or the User stopped it: the claims after it weren't checked. */
  stop: WatchStop | null;
  /** The verdicts came from a model too small to judge reliably (#680). */
  smallModel: boolean;
  /** When it ended. ISO 8601, UTC. */
  at: string;
  /**
   * The Document whose new version started it, by name; null when a Document
   * joining the Folder, the Mind joining it, or an on-demand check started it.
   */
  documentName: string | null;
}

/**
 * What "Check this Mind" checks (#737): "all", every sentence that makes a
 * claim, found afresh; "changed", the checks that need a re-check and the
 * sentences never checked since, found among those the last run didn't
 * leave out; "added", only the checks Documents added since could change
 * (`documentsAddedSinceChecks`), each in the scope it used.
 */
export type CheckMindMode = "all" | "changed" | "added";

/**
 * A sentence's check that Documents added or changed since could change (#993): one found
 * unsupported or not checked, by any in the scope it used, and one supported or contradicted by a
 * Document added that shares the text of one it rests on. Contradiction watch checks its own marks.
 */
export interface DocumentsAddedSince {
  checkId: string;
  /** Those added to that scope since. */
  documentIds: string[];
  /** Those there before that have a newer version since, with none of it read by the check. */
  changed?: string[];
  /** Those there before, with words of its sentence in a picture read since. */
  pictures?: string[];
}

export interface CheckMindInput {
  /** Only these current figures; sibling judgments and personal-view choices are kept. */
  figureIds?: string[];
  /**
   * Only the sentences in these top-level Blocks, a write's: the rest of the Note is left as it
   * is, and the run is not recorded as a check of the whole Note.
   */
  blockIds?: string[];
  requestId: string;
  mindId: string;
  mode: CheckMindMode;
  /** Every Document, not only the Mind's Folder, as for `checkSentences`. */
  allDocuments?: boolean;
  /** The model; the Mind's own, else the default, when absent. */
  model?: ChatModelChoice | null;
}

/** A Note kept for one Check from its planning until it runs or is dropped (#2240). */
export interface HoldMindCheckInput {
  /** The request that plans and runs the Check; `cancelCheck` drops its hold. */
  requestId: string;
  mindId: string;
  /** The window holding it: the core frees the Note if that window goes before the Check runs. */
  clientId: string;
}

/** A held Check that waits for the Documents it is checked against to be read (#3906). */
export interface WaitForCheckDocumentsInput {
  /** The request that holds the Note (`holdMindCheck`); `cancelCheck` stops the wait. */
  requestId: string;
  mindId: string;
  /** As the Check's `allDocuments`: every Document instead of the Note's Folder. */
  allDocuments?: boolean;
}

/**
 * The last whole-Mind check (#737), in the Mind's settings
 * (`src/shared/mindCheck.ts`), for the line under its title: "Checked 48
 * sentences, 2 Oct, 15:20".
 */
export interface MindCheckRun {
  /** When it finished. ISO 8601, UTC. */
  at: string;
  /** The Mind's sentences with a check then. */
  sentences: number;
  stop: RunStop | null;
  /**
   * The sentences it found make no claim, by `sentenceKey`, so a later run doesn't send them again;
   * and the lines of the Blocks it left out whole, such as a file's reference entries, by
   * `blockLineKey` (#4244).
   */
  skipped: string[];
  /**
   * The sentences the model decided nothing about, even asked twice (#1682), by `sentenceKey`:
   * not examined, so they stay to check and a later run asks about them again. One with
   * a figure, a Citation, a record cite or a court decision is never among them: it is checked all
   * the same (#2447).
   */
  unexamined: string[];
  /**
   * Sentences an outside check task left unreported (#3862), by `sentenceKey`: they keep the
   * Check button on the Note until checked, undone, or removed, without marking them as
   * classifier-undecided (`unexamined`, #1682).
   */
  unchecked?: string[];
  /**
   * Blocks an outside AI wrote or changed since the last whole check (#3862), by Block id: any
   * `to-check` sentence inside them keeps the Check button on the Note until checked, undone, or
   * removed, while User edits in other Blocks stay under `#3840`.
   */
  uncheckedBlocks?: string[];
  /**
   * How much of a Note the check read (`CHECK_READS`); absent for one by an older release, which
   * read less: a sentence it left may be one the User wrote long before (#5003).
   */
  reads?: number;
}

export interface TextStretch {
  from: TextPlace;
  to: TextPlace;
}

export interface CheckSentencesInput {
  /** Chosen by the caller, so it can stop the request (`cancelCheck`). */
  requestId: string;
  mindId: string;
  part?: { id: string; span: ClaimPartSpan };
  /** Where the selection starts, and where it ends: each sentence it touches is checked, whole. */
  from: TextPlace;
  to: TextPlace;
  /** More stretches checked with `from`..`to`, each sentence once. */
  more?: TextStretch[];
  action: ClaimCheckAction;
  /** Search every Document, not the Mind's Folder ("Search all Documents"). */
  allDocuments?: boolean;
  /** The model to use: the Mind's own; none, or null, the default chat model. */
  model?: ChatModelChoice | null;
}

export interface WaitingSentences {
  sentences: TextStretch[];
  changeIds: string[];
}

/**
 * The sentences a Check this Note run checks before it has marked them (#1624): each from when its
 * check starts, while the model still names the rest, until the run marks its claims or ends,
 * when `sentences` is empty. A window draws them as checking; the Note never stores them.
 */
export interface MindCheckEarly {
  mindId: string;
  requestId: string;
  sentences: (TextStretch & { text?: string; occurrence?: number })[];
}

/** What asking a Question (or regenerating its Answer) did. */
export type AskResult =
  /** The Answer is being written into the Mind, right after its Question. */
  | { asked: true; answerId: string }
  /** Nothing was sent: Questions can't be asked yet, and `readiness` says why. */
  | { asked: false; reason: "not-ready"; readiness: Extract<ChatReadiness, { ready: false }> }
  /**
   * Nothing was sent: the Question forces a Skill (`skill`, its name) that is
   * turned off or no longer there. Turn it on, or take it off the Question.
   */
  | { asked: false; reason: "skill-unavailable"; skill: string; state: SkillAvailability };

/**
 * Where an Answer the events are about is written: in a Mind, or in one of the
 * assistant's conversations (ADR-0017).
 */
export interface AnswerPlace {
  /** The Mind it is written into; null for an Answer in a conversation. */
  mindId: string | null;
  /** The conversation it is in; absent for an Answer in a Mind. */
  conversationId?: string;
}

/** An Answer started: it is in its Mind or conversation with status "streaming". */
export interface AnswerStarted extends AnswerPlace {
  answerId: string;
  questionId: string;
  /** The model writing it. */
  model: ChatModelChoice;
}

/** More of an Answer's text arrived, as the model wrote it (Markdown). */
export interface AnswerDelta extends AnswerPlace {
  answerId: string;
  text: string;
}

/**
 * What an Answer being written is doing, for its meta line:
 * "waiting-for-consent", the User is asked whether to send the Question to
 * the model's service, and nothing is sent until they say; "loading", Ollama
 * is loading the local model; "searching", the User's Documents are being
 * searched; "writing", the model is at work; "checking-quotes", a local model
 * that answered with structured output is asked once more for the quotes of
 * its Citations that the check didn't find (ADR-0007), or an Answer in the
 * assistant checks its sentences against what they cite (#2311); "checking-figures", it
 * is asked once more for the calculated figures it gave that couldn't be
 * worked out (ADR-0021); "checking-claims", the quick model is checking the
 * reply's claims of changes against what the Tools did.
 */
export type AnswerPhase =
  | "waiting-for-consent"
  /** Asked during a call: the live transcript is brought up to now first (#144). */
  | "listening"
  | "loading"
  | "searching"
  | "writing"
  | "checking-quotes"
  | "checking-figures"
  | "checking-claims";
