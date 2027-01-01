import type { PartVerdictWord } from "../../../shared/claimReason";
import type { CitedNumber } from "../../answers/checks/citedNumbers";
import type { OutsideCheck } from "../../answers/checks/mindCheck";
import type { ReferenceAsked, ReferenceQuestions } from "../../answers/checks/referenceEntries";
import type { GivenWorking, SumGap } from "../../answers/checks/tableTotals";
import type { TextEnds } from "../../answers/checks/textEnds";
import type { ClaimChange } from "../../api";
import type { CheckRecord } from "../../checkRecord";
import type { CheckVerdictEntry } from "../../ownAiUsage";
import type { RulesDeliveryOutcome } from "../checkRulesPaging";
import type { JudgingRules } from "../ownCheck";
import type { ReportCiteInput } from "../reportCheckInputs";
import type { ChangedCite } from "../reportMovedFiles";
import type { SheetFramingInput, SheetFramingPlan } from "../sheetParts";
import type { AgentPassage } from "./readTypes";

export type AgentCheckRecord = Pick<CheckRecord, "models" | "sentences"> &
  Partial<Pick<CheckRecord, "notChecked" | "unlisted">>;

export interface AgentCheckMindInput {
  /** A Note the agent wrote with `create_mind`. */
  mindId: string;
}

export interface AgentCheckYourselfInput extends AgentCheckMindInput {
  /** Every sentence, its result or not: the agent judges the Note again. */
  again?: boolean;
  /** Row offset from `sheetsNext` to read the next part of a large workbook's sheets before judging (#3974). */
  sheetsFrom?: number;
  /** Optional task id when reading remaining sheet parts with `sheetsFrom` (#3974). */
  task?: string;
  /** Sentence texts copied from the Note when the User asked about specific sentences (#4036). */
  only?: string[];
}

/** One part of a multi-part checked claim, strictly inside the agent's reach. */
export interface AgentCheckedClaimPart {
  word: PartVerdictWord;
  says: string | null;
  document: string | null;
}

/** A claim of a checked Note that needs a look, isn't checked or can be cited. */
export interface AgentCheckedClaim {
  sentence: string;
  /** The count of the Note's page it is in. */
  group: "needLook" | "notChecked" | "canBeCited";
  /** "supported" only for a sentence that can be cited, "citation-not-found" for one with a Citation whose quote isn't found. */
  result:
    | "supported"
    | "citation-not-found"
    | "unsupported"
    | "overstated"
    | "partly-supported"
    | "units-may-differ"
    | "doesnt-add-up"
    | "contradicted"
    | "not-found"
    | "not-checked"
    | "needs-recheck"
    | "changed";
  /**
   * Why a "not-checked" claim shows no verdict, as the check names it ("rate-limit", "cost-cap"),
   * or "beyond-reach": the User had it checked against Documents this agent may not read.
   */
  reason: string | null;
  /** What the Document says, in the check's words; null when it gave none or only parts carry reasons. */
  says: string | null;
  /** The Passage it was judged on: its Document, Location and quote; null when none backs it. */
  document: string | null;
  location: string | null;
  quote: string | null;
  /** A token to cite that quote by, when it is found in its Document now. */
  cite: string | null;
  /** Per-part verdict, reason and Document when the sentence was judged in parts, inside reach. */
  parts?: AgentCheckedClaimPart[];
}

/** How many of a Note's sentences its page counts in each non-empty result row (#4138). */
export interface AgentCheckCounts {
  /** Supported by the Passage it cites; omitted when 0. */
  supported?: number;
  /** Need a look: unsupported, contradicted, or a quote not found; omitted when 0. */
  needLook?: number;
  /** Weren't checked: no verdict, or one on Documents this agent can't read; omitted when 0. */
  notChecked?: number;
  /** Supported by a Passage, with no Citation yet: the page's "can be cited"; omitted when 0. */
  canBeCited?: number;
  /** Writer's own views (#3322): none needs a look; omitted when 0. */
  ownViews?: number;
  /** Figures no Document states that others in the file come to (#5150); omitted when 0. */
  worksOut?: number;
}

/** A Note's results, counted as its page counts them. */
export interface AgentCheckedNote extends AgentCheckCounts {
  /** The models that judged, as the Note's check record names them. */
  models: string[];
  /** The first `MAX_CHECKED_CLAIMS` of the sentences that need a look, then those not checked, then those that can be cited, each in the Note's order. */
  claims: AgentCheckedClaim[];
  /** When not every claim fits (#3941): how many more are in the Note. */
  left?: string;
}

export interface AgentMindCheck extends AgentCheckedNote {
  mindId: string;
  title: string;
  /**
   * "running": the check goes on, and the same call again gives its result.
   * "stopped": it ended early, and `stopped` says why.
   */
  status: "checked" | "running" | "stopped";
  stopped: string | null;
  message?: string;
}

/** Deduplicated structural frame shared by sentences in a check response (#3973, #4873). */
export interface AgentCheckFrame {
  id: number;
  heading?: string;
  opening?: string;
  above?: string;
  table?: string;
  headers?: string;
  firstRow?: string;
  rowLine?: string;
  sectionOpening?: string;
  tableNote?: string;
  notes?: string;
  slide?: number;
}

/** A sentence to judge, with the Passages a check started by IncarnaMind reads first (#3946). */
export interface AgentCheckSentence {
  n: number;
  text: string;
  before?: string;
  grouped?: string;
  takesOnly?: readonly string[];
  frame?: number;
  cell?: string;
  row?: string;
  column?: string;
  rowText?: string;
  sums?: SumGap[];
  /** Its figures that others of its file work out (#5150). */
  workings?: GivenWorking[];
  /** What stands in the text at each clause it names (#5090). */
  clauses?: string[];
  /** The Documents its links lead to, by name, with what each link stands on (#5152). */
  links?: { on: string; document: string }[];
  /** The `ref` of each Passage its Citations quote, then of those a search for its words found. */
  passages?: string[];
  /** The [cite:…] of each quote it cites, as `report_check` takes it. */
  cited?: string[];
}

/** A Passage given with a check's sentences, named once by its `ref` for all of them. */
export interface AgentCheckPassage extends AgentPassage {
  ref: string;
}

/** What a check's page says beside its sentences, the same on each. */
export interface CheckAside {
  /** Present when any Document in the Note's scope was read in part (#3962). */
  notRead?: string;
  textEnds?: TextEnds;
}

export interface CheckAsideDeps {
  /** Warms per-block figure caches for a loaded Mind in short cooperative slices. */
  warmNote?(mindId: string, yieldTurn: () => Promise<void>): Promise<void>;
  /** How the text a check of the Note or file judges begins and ends. */
  textEnds?(mindId: string): TextEnds | null;
  /** The entries of its own reference list that `texts`, sentences of it, cite by number (#5143). */
  citedNumbers?(mindId: string, texts: readonly string[]): CitedNumber[];
  /** Records the exact `before` and `sectionOpening` kept on `task` after result-bound fitting. */
  reconcileDelivered?(
    task: string,
    sentences: readonly { n: number; before?: string; frame?: number }[],
    frames: readonly { id: number; sectionOpening?: string }[] | undefined,
  ): void;
}

/** A Note's sentences that hold no result yet, for the agent to judge with its own model (#3342). */
export interface AgentCheckTask extends CheckAside {
  mindId: string;
  title: string;
  /** Hands the results back to this task: `report_check` refuses another state of the Note. */
  task: string;
  /** How to judge the sentences and hand the results back; with none, that none is left. */
  how: string;
  /** Distinct Note framing entries referenced by `sentences[].frame`, sent once per result (#3973). */
  frames?: AgentCheckFrame[];
  sentences: AgentCheckSentence[];
  /** What the numbers the sentences cite stand for, each once (#5143). */
  citedNumbers?: CitedNumber[];
  /** In a file's check, Blocks of its reference list the page asks about, by number (#4244). */
  references?: ReferenceAsked[];
  /** In a check IncarnaMind started, the Passages its sentences name (#3946). */
  passages?: AgentCheckPassage[];
  /** In a check IncarnaMind started, how many sentences are still to be given out after these. */
  left?: number;
  /** For a deck, each referenced slide's text as the file holds it, keyed by slide number (#3455). */
  slides?: Record<string, string>;
  /** For a workbook, each sheet's text (titles, units, notes and headings) as context (#3506). */
  sheets?: string[];
  /** When present, pass as `sheetsFrom` to `check_mind_yourself` to read remaining sheet parts before judging (#3974). */
  sheetsNext?: number;
  /** With no sentence left, the results the Note holds (#3465). */
  checked?: AgentCheckedNote;
  /** When not every sentence or sheet fits (#3941): how many remain, and the call for them. */
  more?: string;
}

export interface AgentReportInput {
  mindId: string;
  task: string;
  results: {
    n: number;
    verdict: string;
    cites?: ReportCiteInput[];
    /** The id of a run IncarnaMind made for this agent in this check (#3363). */
    run?: string;
    /**
     * A figure the agent worked out itself (#3393): each input's number with the Citation of its
     * quote, the expression over their names and the figure it gives.
     */
    working?: {
      inputs: { name: string; value: number; cite: ReportCiteInput }[];
      expression: string;
      figure: string;
    };
    explanation?: string;
    /** Of `cites`, each one whose quote says otherwise than the sentence (#3715). */
    otherwise?: ReportCiteInput[];
    replaced?: ReportCiteInput[];
    /** The change that makes the sentence state what its quotes say (#3715). */
    change?: ClaimChange;
    /** True when the sentence cannot be read without its frame's `opening` lines (#4873). */
    opening?: boolean;
    /** Of its `sums`, the ones whose total should be the plain sum of their rows (#2994). */
    doesntAddUp?: number[];
    /** Of its `workings`, the figures meant to be what they come to (#5150). */
    worksOut?: number[];
  }[];
  /**
   * For a workbook, what each row of `sheets` without figures applies to: "all", every figure on
   * its sheet, or the figures it applies to, by their rows or cells (#3986). Any value is taken:
   * what can't be read is said back, and its rows count for every figure.
   */
  rows?: unknown;
  /** Of the reference-list Blocks the page asked about, the numbers of those that are entries. */
  references?: unknown;
}

/** `CheckAside`'s with the next sentences. */
export interface AgentReported extends CheckAside {
  mindId: string;
  title: string;
  /** How many sentences got a mark in the Note. */
  marked: number;
  /**
   * Supported or contradicted with no Citation IncarnaMind could confirm: marked Not checked; and
   * any result naming a run that isn't this agent's, of this check, in its reach: marked nothing.
   */
  unconfirmed: number[];
  unreported: number[];
  /** Sentences whose enclosing framing changed before this report, left unmarked to draw again (#3973). */
  changed?: number[];
  /** What of `rows` couldn't be read, as the agent wrote it (#3986). */
  rowsNotGiven?: string[];
  /** What to do about those, or with the next sentences; null when there is nothing. */
  next: string | null;
  /**
   * In a check IncarnaMind started, the next sentences to judge while any are left, with their
   * task and Passages, as `check_mind_yourself` gives them (#3946).
   */
  task?: string;
  frames?: AgentCheckFrame[];
  sentences?: AgentCheckSentence[];
  citedNumbers?: CitedNumber[];
  references?: ReferenceAsked[];
  passages?: AgentCheckPassage[];
  left?: number;
  /** How to judge the next sentences: the rules, or that this check gave them (#3948). */
  how?: string;
  /** For a deck, each referenced slide's text as the file holds it, keyed by slide number (#3455). */
  slides?: Record<string, string>;
  /** Updated workbook sheet context when the sheets changed since the last draw (#3920). */
  sheets?: string[];
  /** When present, pass as `sheetsFrom` to `check_mind_yourself` to read remaining sheet parts before judging (#3974). */
  sheetsNext?: number;
  /** With the next sentences of a check asked for in chat, how many remain after them (#3948). */
  more?: string;
  /** When a check that answers the User ends, its Note's results as the page counts them. */
  counts?: AgentCheckCounts;
  /** With `counts`, the first `LOOK_LISTED` sentences the page says need a look, in Note order (#3948). */
  toLook?: AgentLookSentence[];
  /** How many more need a look than `toLook` lists. */
  toLookMore?: number;
}

/** A sentence a Note's page says needs a look, named for the reply to the User (#3948). */
export interface AgentLookSentence {
  /** Its place among the Note's checked sentences, in Note order, from 1. */
  n: number;
  /** Its first words. */
  words: string;
  result: AgentCheckedClaim["result"];
}

/** What the report that ends a check asked for in chat gives for the reply to the User. */
export interface CheckEnd {
  counts: AgentCheckCounts;
  toLook: AgentLookSentence[];
  toLookMore?: number;
}

export type AgentThisNoteCheck =
  | { status: "running"; progress?: { done: number; total: number } }
  | { status: "unavailable"; message: string }
  | ({ status: "checked" } & CheckEnd)
  | ({ status: "failed" | "stopped"; message: string } & Partial<CheckEnd>);

/** A workbook's sheets as `check_mind_yourself` gives them, in parts when they don't fit. */
export interface CheckSheets {
  sheets: string[];
  framingSheets: string[];
  sheetFraming?: readonly SheetFramingInput[];
}

/** Sentences drawn from a shared check, with the workbook sheets this connection is still to be given (#3974). */
export interface DrawnTask {
  task: string;
  frames?: AgentCheckFrame[];
  sentences: AgentCheckSentence[];
  references?: ReferenceAsked[];
  passages?: AgentCheckPassage[];
  /** How to judge them: the rules, or that they were given (#3948). */
  how?: string;
  facts?: string;
  redoLead?: string;
  tooLongCount?: number;
  tooLongVerdicts?: readonly CheckVerdictEntry[];
  /** None of them fits beside the rules or a report, though each fits a page of its own (#3948). */
  waits?: boolean;
  slides?: Record<string, string>;
  sheets?: string[];
  framingSheets?: string[];
  sheetFraming?: readonly SheetFramingInput[];
  /** Sheets this connection was given whole for an earlier task, which count as given for this one. */
  inheritedSheets?: {
    sheetsKey: string;
    framingSheets: readonly string[];
    plan?: SheetFramingPlan;
    requiredEnd: number;
    totalEntries: number;
  };
}

/** What a draw puts in a Tool's result: its sentences, and the part of its sheets that fits (#3974). */
export interface DrawnPart {
  task: string;
  frames?: AgentCheckFrame[];
  sentences: AgentCheckSentence[];
  references?: ReferenceAsked[];
  passages?: AgentCheckPassage[];
  left: number;
  how?: string;
  facts?: string;
  redoLead?: string;
  slides?: Record<string, string>;
  sheets?: string[];
  sheetsNext?: number;
  /** Sheets whose rows past the cap are left to read with `sheetsFrom`, one line each. */
  sheetNotes?: readonly string[];
}

/** A check page built with its part of a workbook's sheets (#3974). */
export type SheetsBuild<P> = (
  useSheets: string[] | undefined,
  sheetsNext: number | undefined,
  sheetNotes: readonly string[],
) => P;

/** The next page of a check its own AI was asked for in chat, or what is left when none is (#3948). */
export type DirectPage<R> =
  | { kind: "page"; result: R; count: number; sent?: JudgingRules }
  | { kind: "alone"; result: R; rules: RulesDeliveryOutcome<JudgingRules> }
  | { kind: "waits"; tooLongNotice?: string }
  | { kind: "none"; task: string; title: string; tooLongNotice?: string };

/** Sentences of a report's task its result's page gives first, to report again (#3948). */
export interface Redo {
  /** By sentence id: given no result, or a supported or contradicted one IncarnaMind couldn't confirm. */
  why: ReadonlyMap<string, "unreported" | "unconfirmed">;
  /** By sentence id, what the working or run the report gave for it got wrong. */
  problems: ReadonlyMap<string, readonly string[]>;
  /** By sentence id, the Documents whose cited Passage changed since it was read (#4040). */
  changedCites: ReadonlyMap<string, ChangedCite>;
  /** The sentences whose Citations aren't known, by id (#4040). */
  unknownCites: ReadonlySet<string>;
}

/**
 * The Checks agents started (#3317): each Note's until a call has had its end, so a second call
 * joins it and one that stopped waiting still learns how it ended, and when each pairing started
 * one, by `clock`, for the hour's limit.
 */
export interface CheckRuns {
  running: Map<string, Promise<OutsideCheck>>;
  started: Map<string, number[]>;
  /**
   * Each AI's check of a Note it was asked for in chat, by pairing and Note, so another of its
   * connections carries it on (#3948).
   */
  direct: Map<string, DirectCheck>;
  /** How many of those checks began or gave a task, so which came first is known. */
  order: { last: number };
  /** Pairing/Note keys whose asked Check stopped on a newer-version Note (#4392). */
  newerVersionStops?: Set<string>;
}

/** An AI's check of a Note asked for in chat, whichever of its connections it goes on in. */
export interface DirectCheck {
  /**
   * The tasks it handed out, the last given last, so a call that names one is of this check, with
   * the sentence each number of each named.
   */
  tasks: Map<string, Map<number, string>>;
  /**
   * Each sentence a report of it landed, with the id of the result that report put on it, or null
   * for one reported nothing to check, which a list of every sentence leaves out. The result stands
   * as its own while the sentence holds that id: any later check gives it another (#3948).
   */
  landed: Map<string, string | null>;
  /** Tasks that landed at least one result, excluding lines set aside. */
  resultTasks: Set<string>;
  /** Whether a report ended it; it is kept so a late report of it is still known as its own. */
  ended: boolean;
  /**
   * In a check of every sentence again (#3941), the sentences judged in it, by `lineId`, and the
   * sentence each number of each task named; `done` once every sentence was. `apart` names its
   * tasks apart from another such check's of the same sentences.
   */
  again?: {
    ids: Set<string>;
    byTask: Map<string, Map<number, string>>;
    done: boolean;
    apart: string;
  };
  /** For a check of every sentence again begun while a plain one was going on, that one. */
  over?: DirectCheck;
  /** When it began, in `CheckRuns.order`. */
  began: number;
  /** When each of its tasks was last given, in `CheckRuns.order`. */
  givenAt: Map<string, number>;
  /** Reference-list Blocks asked about on this check's pages (#4244). */
  references?: ReferenceQuestions;
  /**
   * The checks of this Note by this AI that came before it, the latest first, so a report of one
   * heard late is still known as its own (#3948); past `DIRECT_CHECKS_BEFORE`, its report is
   * refused as a task IncarnaMind doesn't hold.
   */
  before: DirectCheck[];
}

export const createCheckRuns = (): CheckRuns => ({
  running: new Map(),
  started: new Map(),
  direct: new Map(),
  order: { last: 0 },
  newerVersionStops: new Set(),
});
