/**
 * A Note judged by the outside agent that wrote it, on that agent's own model (#3342). IncarnaMind
 * hands over the sentences that hold no result yet, and marks the Note with what the agent hands
 * back. Nothing goes to a model from here. A verdict that a quote decides stands only on a Citation
 * IncarnaMind found in its Document, among the Documents the Note's own Check searches; one worked
 * out stands only on a calculation or a run IncarnaMind made for that agent in this check (#3363).
 */
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { type ChangeProblem, changeProblem, givenChange } from "../../../shared/claimChange";
import { restsOn } from "../../../shared/claimChecks";
import {
  GRANT_LIBRARY_FACTS,
  isLibraryCitation,
  LIBRARY_FACTS,
  versionsWithLibrary,
} from "../../../shared/libraryFacts";
import { perNote } from "../../../shared/memo";
import {
  blockLineKey,
  readMindCheck,
  sentenceKey,
  writeMindCheck,
} from "../../../shared/mindCheck";
import { mindScopeIn } from "../../../shared/mindScope";
import { targetHash } from "../../../shared/proposals";
import { isClaim } from "../../../shared/sentences";
import { type Verification, verificationOf } from "../../../shared/verification";
import {
  groupedWorkbookFigure,
  hashWorkbookTables,
  importedSheetPages,
  parseWorkbookSkipKey,
  type ResolvedWorkbookBasis,
  resolveBasesWithActiveSkips,
  resolveWorkbookSheets,
  rowTextAsGiven,
  unmarkedRowAboveChanged,
  type WorkbookBases,
  type WorkbookRowsApplying,
  type WorkbookSheetFraming,
  type WorkbookTableInput,
  workbookBases,
  workbookItemKey,
  workbookReadBy,
  workbookRowsApplying,
  workbookSkipKey,
} from "../../../shared/workbookTable";
import {
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  type CheckedVersion,
  type CheckWorking,
  type Citation,
  type CitedQuote,
  type ClaimChange,
  type ClaimCheckAttributes,
  type ClaimCheckFailure,
  type ClaimCheckResult,
  type ClaimCheckScope,
  type UnsupportedReason,
} from "../../api";
import type { EvidenceScope } from "../../documents/evidence";
import { type RetainVersion, retainedVersionProblem } from "../../documents/retention";
import type { Language } from "../../language";
import { type LibraryLists, libraryVersion } from "../../library/lists";
import type { MindContent } from "../../mindContent";
import { mindTextLanguage } from "../../mindText";
import { type CheckVerdictEntry, verdictKindOf } from "../../ownAiUsage";
import { listBlocksOf } from "../../referenceChecks/list";
import { admitReachDocuments } from "./chosenScopeReach";
import { explanationLanguage } from "./explanations";
import {
  inValueCell,
  type SentenceContext,
  type SentenceFrame,
  sectionsRead,
  sentenceContext,
  type TableLayout,
} from "./figureOccurrences";
import {
  createCheckAnywayTracker,
  isLineSkipped,
  isNarrowLine,
  narrowLinesOf,
  narrowPendingId,
  type SingleSentenceCheckScope,
  updateOutsideMindCheck,
} from "./narrowCheck";
import {
  carriedMarkSignature,
  createBasisCache,
  createShareStandingCache,
  type VerifiedStanding,
} from "./outsideCache";
import { outsidePendingMark } from "./outsideMark";
import {
  confirmOutsideVerdict,
  otherwiseQuotesOf,
  reportedResult,
  workedResult,
} from "./outsideResult";
import { recordOutsideMeta, type UnreadInScope } from "./recordOutsideMeta";
import {
  entriesOut,
  namedOf,
  type ReferenceAsked,
  type ReferenceProposal,
  type ReferenceQuestions,
  referenceAskIn,
  referenceProposalOf,
} from "./referenceEntries";
import {
  claimTextOf,
  everySentence,
  hasAiText,
  markedSentences,
  markSentence,
  type SelectedSentence,
  unmarkSentence,
} from "./sentences";
import {
  fileCheckLines,
  framingReader,
  isPerCellWorkbook,
  judgedWithOf,
  liveSheetText,
  type Reader,
  readingOf,
  workbookCellsOf,
  workbookTablesFromBlocks,
} from "./standing";
import type { MindCheckScope } from "./verify";
import { createTableCache, type TableCache, workbookCellHeadings } from "./verifyTables";

export type JudgedVerdict =
  | "supported"
  | "contradicted"
  | NonNullable<UnsupportedReason["word"]>
  /** A sentence about the Library that its facts can't settle: marked Not checked (#2525). */
  | "library-unsettled"
  /** The sentence says nothing a Document could state: it gets no mark. */
  | "nothing-to-check";

/** What a calculation or a run IncarnaMind made for an agent gives a verdict that rests on it. */
export interface WorkedBacking {
  /** What its card cites: a calculation's inputs, a run's rows or the Library's lists. */
  evidence: readonly Citation[];
  /** A run's code and what it read. */
  working?: CheckWorking;
  /** Its one line of working: the formula with its numbers, or the figures the code gave. */
  workedOut: string;
  versions: readonly CheckedVersion[];
  /** The Documents it read: each must be one the Note's Check searches. */
  documentIds: readonly string[];
}

export type Worked =
  | { ok: true; backing: WorkedBacking }
  /** It ran, and gave no result a verdict can rest on. */
  | {
      ok: false;
      reason: ClaimCheckFailure;
      detail: string | null;
      versions?: readonly CheckedVersion[];
    };

/** One result of a report, with what its `rows` says each row without figures applies to (#3986). */
export interface JudgedSentence extends WorkbookRowsApplying {
  /** The sentence's number in the task. */
  n: number;
  verdict: JudgedVerdict;
  /** The Citations the agent rests it on, each found in its Document now. */
  evidence: readonly Citation[];
  /**
   * The calculation or run it names, made for this agent in this check; null for one IncarnaMind
   * can't confirm as that, which marks nothing.
   */
  worked?: Worked | null;
  explanation: string | null;
  /** Of `evidence`, the Citations whose quotes the agent said say otherwise than the sentence. */
  otherwise?: readonly Citation[];
  /** The change the agent gave, kept only where its verdict takes one and its words can be (#3715). */
  change?: ClaimChange | null;
  /** Why a supported/contradicted result lacked a confirmed Citation (#4040). */
  evidenceProblem?: "no-cite" | "unknown-cite" | "changed-cite";
}

/** Deduplicated structural frame shared by one or more sentences in a check task (#3973). */
export interface CheckFrame extends SentenceFrame {
  id: number;
}

export interface CheckTask {
  /**
   * Names the Note's sentences as numbered here, for every report on them: results after any of
   * their words changed are refused.
   */
  task: string;
  /** Distinct structural frames referenced by `sentences[i].frame`, sent once per result (#3973). */
  frames?: CheckFrame[];
  sentences: {
    n: number;
    text: string;
    grouped?: string;
    id?: string;
    frame?: number;
    cell?: string;
    row?: string;
    column?: string;
    rowText?: string;
    /** Read with `peek`: the id of the result the sentence holds now, which a later one replaces. */
    result?: string;
  }[];
  /** Read with `peek`: the Note's sentences no check judges, such as one found nothing to check, by id. */
  skippedIds?: string[];
  /** True when any open sentence carries structural framing in `frames` (#3973). */
  framed?: boolean;
  /** Blocks of a file's reference list the page asks the model about, by number (#4244). */
  references?: ReferenceAsked[];
  /** For a workbook, each sheet's text (titles, units, notes and headings) as context (#3506). */
  sheets?: string[];
  /** Framing-row-only sheet text from the same resolved rows, used when full previews pass the Tool result bound (#3974). */
  framingSheets?: string[];
  /** Two-class framing inputs (Class 1 units/headers/preamble, Class 2 commentary) per sheet (#3974). */
  sheetFraming?: WorkbookSheetFraming[];
  /** Drawn from a share: each sentence's Citations, in `sentences`' order, and the Documents its check searches. */
  drawn?: { cited: readonly CitedQuote[][]; documentIds: readonly string[] };
}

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
  /** Each task drawn, with its sentences' numbers, lines, and whether it was given back. */
  readonly tasks: Map<string, { numbers: number[]; lines: string[]; givenBack: boolean }>;
  /** How many sentences no task holds, as the last draw counted them and give-backs since. */
  left: number;
  /** The next fresh sentence number a draw hands out (including a Check button re-hand). */
  next: number;
  /** Parties in this check that asked for `again: true`, so follow-up draws reach past batch 1 without affecting another party (#3961, #4057). */
  readonly everyParties: Set<string>;
  /** The reference-list Blocks its pages asked the model about (#4244). */
  references?: ReferenceQuestions;
}

export const newCheckShare = (): CheckShare => ({
  all: new Set(),
  held: new Map(),
  landed: new Set(),
  landedResults: new Map(),
  unkept: new Set(),
  refused: new Set(),
  rechecked: new Set(),
  tasks: new Map(),
  left: 0,
  next: 1,
  everyParties: new Set(),
});

/**
 * Records the sentences belonging to a run's repeated refusal so orphan recovery never loops on
 * them while still recovering unrelated leftovers from other runs (#3961).
 */
export function markRefused(
  share: CheckShare,
  tasks: readonly string[],
  numbers: readonly number[],
): void {
  const matched = new Set<string>();
  const want = new Set(numbers);
  for (const task of tasks) {
    const entry = share.tasks.get(task);
    if (!entry) continue;
    for (let i = 0; i < entry.lines.length; i++) {
      const line = entry.lines[i];
      const n = entry.numbers[i];
      if (line === undefined || share.landed.has(line)) continue;
      // Scope refusal to this run's held sentences (and any sentence numbers it named even if
      // already given back), leaving every other run's leftovers recoverable (#3961).
      if (share.held.get(line) === task || (n !== undefined && want.has(n))) {
        matched.add(line);
      }
    }
  }
  for (const line of matched) {
    if (share.refused.has(line)) continue;
    share.refused.add(line);
    if (!share.held.has(line) && share.left > 0) share.left -= 1;
  }
}

/**
 * Gives back every sentence a task holds with no result yet, as when every run has ended: true when
 * any is left to draw. Sentences already refused repeatedly stay out so recovery never loops (#3961).
 */
export function releaseUnlanded(share: CheckShare, onlyTasks?: ReadonlySet<string>): boolean {
  for (const [line, task] of share.held) {
    if (onlyTasks && !onlyTasks.has(task)) continue;
    if (share.landed.has(line) || share.refused.has(line)) continue;
    share.held.delete(line);
    share.left += 1;
    const entry = share.tasks.get(task);
    if (entry) entry.givenBack = true;
  }
  return share.left > 0;
}

export type NotJudgedReason =
  /** The Note is checked against Documents the agent may not read. */
  | "beyond-reach"
  | "no-documents"
  /** None of the Documents it is checked against has text yet: they are still being read (#3906). */
  | "reading"
  /** The words of a sentence the task gave are not in the Note any more. */
  | "changed"
  /** A task this app doesn't hold, as it restarted since it gave it, whose sentences aren't those open now. */
  | "unknown-task";

export type Judged<T> = { ok: true; value: T } | { ok: false; reason: NotJudgedReason };

const isPositiveUnit = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

/**
 * Document versions a check mark's evidence retains, shared with `retainEvidenceOn` (#3961).
 * Reversed positive Unit ranges left by earlier versions normalize to `min..max`, and a
 * half-missing range falls back to the whole version so damaged Notes open, check and heal;
 * non-positive ranges stay untouched so retention rejects them (#3889).
 */
export function retainedEvidenceOf(check: ClaimCheckAttributes): RetainVersion[] {
  return restsOn(check).flatMap((evidence) => {
    // The Library's facts an earlier check quoted are no Document's text to keep (#2525).
    if (!evidence.documentId || !evidence.contentHash || isLibraryCitation(evidence)) return [];
    const from = evidence.pageFrom ?? null;
    const to = evidence.pageTo ?? null;
    let pageFrom = from;
    let pageTo = to;
    if (isPositiveUnit(from) && isPositiveUnit(to) && from > to) {
      pageFrom = to;
      pageTo = from;
    } else if ((from === null && isPositiveUnit(to)) || (isPositiveUnit(from) && to === null)) {
      pageFrom = null;
      pageTo = null;
    }
    return [
      {
        documentId: evidence.documentId,
        contentHash: evidence.contentHash,
        pageFrom,
        pageTo,
        location: evidence.location,
      },
    ];
  });
}

/** A sentence in a report whose evidence couldn't be kept by retention (#3961). */
export interface EvidenceUnkeptResult {
  n: number;
  cite: { document: string; pageFrom: number | null; pageTo: number | null };
  reason: string;
  /** True when the same sentence failed for the same reason twice back-to-back and was marked not checked. */
  ended: boolean;
  /** The sentence text IncarnaMind holds for `n`, when asking the agent to report it again (#3973). */
  text?: string;
}

/** Checks a newly built mark's raw evidence before writing it; null when retention accepts every cite. */
function rawEvidenceProblem(check: ClaimCheckAttributes): {
  cite: { document: string; pageFrom: number | null; pageTo: number | null };
  reason: string;
} | null {
  for (const evidence of restsOn(check)) {
    if (!evidence.documentId || !evidence.contentHash || isLibraryCitation(evidence)) continue;
    const problem = retainedVersionProblem({
      documentId: evidence.documentId,
      contentHash: evidence.contentHash,
      pageFrom: evidence.pageFrom,
      pageTo: evidence.pageTo,
      location: evidence.location,
    });
    if (problem) {
      const from = evidence.pageFrom;
      const to = evidence.pageTo;
      const reason =
        isPositiveUnit(from) && isPositiveUnit(to) && from > to
          ? "reversed-units"
          : (from === null) !== (to === null)
            ? "incomplete-units"
            : from !== null && to !== null && (!isPositiveUnit(from) || !isPositiveUnit(to))
              ? "invalid-units"
              : problem;
      return {
        cite: {
          document: evidence.documentName || evidence.documentId,
          pageFrom: evidence.pageFrom,
          pageTo: evidence.pageTo,
        },
        reason,
      };
    }
  }
  return null;
}

/** First non-library citation on a mark, for naming which cite failed retention (#3961). */
function firstCiteOf(check: ClaimCheckAttributes): EvidenceUnkeptResult["cite"] {
  for (const evidence of restsOn(check)) {
    if (!evidence.documentId || !evidence.contentHash || isLibraryCitation(evidence)) continue;
    return {
      document: evidence.documentName || evidence.documentId,
      pageFrom: evidence.pageFrom,
      pageTo: evidence.pageTo,
    };
  }
  return { document: "", pageFrom: null, pageTo: null };
}

export interface LandedCheck {
  marked: number;
  /** The check run's request id, matching each landed mark's `request` (#4303). */
  request?: string;
  /** Landed verdicts of this report by sentence id, for `check_run` usage counts (#4048). */
  verdicts?: CheckVerdictEntry[];
  /** Supported or contradicted on no Citation IncarnaMind could confirm: marked Not checked. */
  unconfirmed: number[];
  /** Check anyway sentences first reported as own-view or nothing-to-check and refused (#4265). */
  checkAnywayRefused?: number[];
  unreported: number[];
  /** Sentences whose text or framing changed before this report, left unmarked. */
  changed: number[];
  /** Sentences left unmarked because every cite given was unknown (#4040). */
  unknownCites?: number[];
  /** Sentences left unmarked because a handle's Passage changed since it was read (#4040). */
  changedCites?: number[];
  /** Sentence numbers reported that are not in this check (#3961). */
  unknown: number[];
  /** Each change given that wasn't kept, why, and the sentence text IncarnaMind holds for `n` (#3973). */
  changesNotKept: { n: number; why: ChangeNotKept; text?: string }[];
  /** What of `rows` couldn't be read, as the agent wrote it (`workbookRowsApplying`, #3986). */
  rowsNotGiven?: string[];
  /** The keys of `rows` that aren't rows without figures, as the agent wrote them (#3986). */
  rowsNotListed?: string[];
  /** Rows answered with neither "all" nor a list, and each spelling of one answered twice (#3986). */
  rowsNotAnswered?: string[];
  /** A row with a figure as `sheets` names it, for the reply to show a figure's row by (#3986). */
  rowExample?: string;
  /**
   * The results marked with an explanation in another language than the Note's, the first time in
   * this check a sentence's is, with the Note's language to report them again in (#3886).
   */
  explainIn: {
    language: Language;
    sentences: number[];
    texts?: { n: number; text: string }[];
  } | null;
  /** Results whose evidence couldn't be kept, either awaiting repair or ended as not checked (#3961). */
  evidenceUnkept: EvidenceUnkeptResult[];
  /** The id of each result this report marked, by its sentence's line (#3948). */
  results: ReadonlyMap<string, string>;
  /** Whether the task was given in a check of every sentence again (#3941). */
  again?: true;
  /**
   * What the Note has left to check once the report landed, as `task` would give it next, worked
   * out from what the report read (#3948): whether a sentence holds no result that stands, and the
   * id of each sentence no skip keeps out.
   */
  left?: { pending(): boolean; unskipped(): readonly string[] };
}

/**
 * Why a change given with a sentence isn't kept: its verdict takes none, its words to change
 * aren't in the sentence exactly once, or what it holds.
 */
export type ChangeNotKept = "takes-none" | "not-once" | ChangeProblem;

/** The verdicts a change is for: words of the sentence the quotes say otherwise of. */
const CHANGED: ReadonlySet<JudgedVerdict> = new Set([
  "overstated",
  "partly-supported",
  "contradicted",
]);

/**
 * The change a mark keeps, or why the one given isn't kept: one for a verdict that takes one, on a
 * sentence that isn't a chart, of the sentence's words only, whose words to change are in it once.
 * None for a result that isn't checked: the agent is asked to report that sentence again anyway.
 */
function changeOf(
  judged: JudgedSentence,
  result: ClaimCheckResult,
  text: string,
  chart: boolean,
): { change: ClaimChange } | { notKept: ChangeNotKept } | null {
  const change = givenChange(judged.change);
  if (!change || result.verdict === "not-checked") return null;
  if (chart || !CHANGED.has(judged.verdict)) return { notKept: "takes-none" };
  const problem = changeProblem(change);
  if (problem) return { notKept: problem };
  const at = text.indexOf(change.replace);
  return at >= 0 && at === text.lastIndexOf(change.replace) ? { change } : { notKept: "not-once" };
}

/**
 * The Documents a Check of `scope` searches, when an outside agent may read every one of them;
 * null when it may not. A scope of every Document, a Note's in no Folder (#3364), is every one
 * there is now. Only what the Check searches counts: a file an agent handed over, which is no
 * source, is in a Folder's scope but never read (#3492).
 */
export function readsWithin(
  scope: EvidenceScope,
  reach: ReadonlySet<string>,
  searched: Searched,
  chosen = false,
): string[] | null {
  if (chosen && scope.documentIds?.some((id) => !reach.has(id))) return null;
  const read = [...searched(scope.documentIds)];
  return read.every((id) => reach.has(id)) ? read : null;
}

/** The Documents a check of these (null: of all) searches: the sources among them with Passages. */
export type Searched = (documentIds: readonly string[] | null) => readonly string[];

export interface JudgedOutsideOptions {
  content: Pick<MindContent, "read" | "edit" | "readSettings" | "editSettings"> & {
    batch?: <T>(targetId: string, run: () => T) => T;
  };
  scopeOf(mindId: string, allDocuments: boolean): MindCheckScope;
  /** Each live Document's version now. */
  documentVersions(): ReadonlyMap<string, string>;
  /** The Library's lists as the Note's own Check counts them, for stamping `library-unsettled` (#2525). */
  libraryLists?(mindId: string | null): LibraryLists;
  searched: Searched;
  /** Whether the Document is a file an agent cited by its path: evidence for what cites it (#3509). */
  citedOutside(documentId: string): boolean;
  /** Throws unless the Mind exists and this version may write to it. */
  requireMind(mindId: string): void;
  /** The Mind's current title (empty for untitled Notes or reply targets), used to omit matching headings (#3973). */
  titleOf?(mindId: string): string;
  withResult(
    check: ClaimCheckAttributes,
    result: ClaimCheckResult,
    at: string,
    blocks: Y.XmlFragment,
    mindId: string,
    sourceText?: string,
  ): ClaimCheckAttributes;
  /**
   * Persists `versions` for `mindId` before any mark referencing them is written (#3961).
   * Must never throw; returns `{ ok: false, reason }` when retention rejects or fails.
   */
  keepEvidence?(
    mindId: string,
    versions: readonly RetainVersion[],
  ): { ok: true } | { ok: false; reason: string };
  retainEvidence(mindId: string): void;
  unread?: UnreadInScope;
  /** Logs a post-edit retention prune failure without throwing after marks were already written (#3961). */
  onRetainError?(mindId: string, error: unknown): void;
  now(): Date;
}

const SETTLED: ReadonlySet<ClaimCheckAttributes["state"]> = new Set([
  "supported",
  "unsupported",
  "contradicted",
]);

const isSettled = (check: Pick<ClaimCheckAttributes, "state" | "reason">) =>
  SETTLED.has(check.state) ||
  (check.state === "not-checked" &&
    (check.reason === "library-unsettled" ||
      check.reason === "too-long" ||
      check.reason === "rows-cut"));

const needsCheck = (sentence: SelectedSentence, always: boolean): boolean =>
  always ||
  isClaim(sentence.text) ||
  (sentence.figures?.length ?? 0) > 0 ||
  sentence.cited.length > 0;

/** The Block ids of `element` and its enclosing Blocks, so nested cells/items clear their parent Block too. */
const blockIdsOf = (element: Y.XmlElement): string[] => {
  const ids: string[] = [];
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    const id = at.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id === "string" && id !== "") ids.push(id);
  }
  return ids;
};

const inAnswerBlock = (element: Y.XmlElement): boolean => {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName === ANSWER_BLOCK) return true;
  }
  return false;
};

const lineId = (sentence: Pick<Line, "blockId" | "occurrence" | "text" | "said">): string =>
  `${sentence.blockId}\u0000${sentence.occurrence}\u0000${sentence.text}\u0000${sentence.said}`;

export interface SheetDeliveryRecord<P = unknown> {
  mindId: string;
  task: string;
  /** The connection that drew the task: its own reads count toward its report (#3974). */
  connection: string;
  pairingId?: string;
  framingSheets: readonly string[];
  plan?: P;
  sheetsKey: string;
  requiredEnd: number;
  totalEntries: number;
  covered: [number, number][];
  stale: boolean;
}

export interface SheetDeliveryStore<P = unknown> {
  isWorkbookTask(task: string): boolean;
  record(entry: SheetDeliveryRecord<P>): void;
  /**
   * The connection's own record of the task. A connection of `pairingId` taking up a task another
   * of its connections drew, as after a reconnect, is given its own record of it with nothing read.
   */
  forTask(connection: string, task: string, pairingId?: string): SheetDeliveryRecord<P> | undefined;
}

/** The tasks given most lately, each with its sentences as given: enough for any check under way. */
const TASKS_KEPT = 200;
/**
 * A task's name, as long as `targetHash`'s longest (53 bits in base 36) whatever it hashes: the
 * name is part of the task a sentence is sized in alone, so the same Note splits into sentences
 * given and too long the same way whatever its block ids are (#3948).
 */
const taskName = (text: string) =>
  targetHash(text).padStart(Number.MAX_SAFE_INTEGER.toString(36).length, "0");
/** The task of a Note with no sentence left to give: the name of no sentences. */
export const NOTHING_LEFT_TASK = taskName("");
/** Distinct hand-out table snapshots kept across tasks: bounds snapshot memory while sharing unchanged sheets (#3920). */
export const WORKBOOK_SNAPSHOTS_KEPT = 16;

const hashSkippedItems = (items: ReadonlySet<string>): string =>
  items.size === 0 ? "0:" : `${items.size}:${targetHash([...items].sort().join("\u0001"))}`;

/** The language a card explains a Note's results in, when an explanation's grammar can tell it. */
const explainedLanguageOf = perNote((blocks): Language | null => {
  const language = mindTextLanguage(blocks);
  return language === "Chinese" ? "zh-CN" : language === "English" ? "en" : null;
});

function inOtherLanguage(explanation: string | null, language: Language | null): boolean {
  if (explanation === null || language === null) return false;
  const written = explanationLanguage(explanation);
  return written !== null && written !== language;
}

function workbookSheetsOf(
  blocks: Y.XmlFragment,
  verification: Verification | null,
  handoutTables?: readonly WorkbookTableInput[],
): { sheets: string[]; framingSheets: string[]; sheetFraming: WorkbookSheetFraming[] } {
  if (!verification) return { sheets: [], framingSheets: [], sheetFraming: [] };
  const resolvedSheets =
    handoutTables && verification.sheets
      ? resolveWorkbookSheets(
          handoutTables,
          verification.sheets,
          importedSheetPages(verification.pages),
        )
      : undefined;
  const liveSheets = resolvedSheets
    ? Object.fromEntries(Object.entries(resolvedSheets).map(([page, each]) => [page, each.text]))
    : liveSheetText(blocks, verification);
  if (!liveSheets) return { sheets: [], framingSheets: [], sheetFraming: [] };
  const sortedPages = Object.keys(liveSheets).sort((a, b) => Number(a) - Number(b));
  const sheets = sortedPages.flatMap((page) => {
    const text = liveSheets[page];
    return text !== undefined ? [text] : [];
  });
  const framingSheets = resolvedSheets
    ? sortedPages.flatMap((page) => {
        const text = resolvedSheets[page]?.framingText;
        return text !== undefined && text !== "" ? [text] : [];
      })
    : sheets;
  const sheetFraming: WorkbookSheetFraming[] = resolvedSheets
    ? sortedPages.flatMap((page) => {
        const entry = resolvedSheets[page];
        return entry &&
          (entry.class1Lines.length > 0 ||
            entry.class2Lines.length > 0 ||
            entry.rowKinds.withoutFigures.length > 0 ||
            entry.rowKinds.asTyped.length > 0)
          ? [
              {
                headerLine: entry.headerLine,
                class1Lines: entry.class1Lines,
                class2Lines: entry.class2Lines,
                rowsWithoutFigures: entry.rowKinds.withoutFigures,
                holdsFigures: entry.rowKinds.withFigures.length > 0,
                asTyped: entry.rowKinds.asTyped,
              },
            ]
          : [];
      })
    : [];
  return { sheets, framingSheets, sheetFraming };
}

export interface HandoutWorkbook {
  tableKey: string;
  skipsKey: string;
  tables: readonly WorkbookTableInput[];
  activeSkippedItems: ReadonlySet<string>;
}

/**
 * Ref-counted, LRU-bounded pool of hand-out workbook snapshots (#3920): tasks drawn from an
 * unchanged workbook share one `WorkbookTableInput[]` (and one `activeSkippedItems` set when
 * skips match), and distinct table snapshots never exceed `maxSnapshots`.
 */
export function createWorkbookSnapshotPool(maxSnapshots = WORKBOOK_SNAPSHOTS_KEPT) {
  const sharedTables = new Map<string, { tables: readonly WorkbookTableInput[]; refs: number }>();
  const sharedSkips = new Map<string, { items: ReadonlySet<string>; refs: number }>();

  const acquire = (
    tables: readonly WorkbookTableInput[],
    activeSkippedItems: ReadonlySet<string>,
  ): HandoutWorkbook => {
    const tableKey = hashWorkbookTables(tables);
    const existingTable = sharedTables.get(tableKey);
    let keptTables: readonly WorkbookTableInput[];
    if (existingTable) {
      sharedTables.delete(tableKey);
      existingTable.refs++;
      sharedTables.set(tableKey, existingTable);
      keptTables = existingTable.tables;
    } else {
      sharedTables.set(tableKey, { tables, refs: 1 });
      keptTables = tables;
    }

    const skipsKey = hashSkippedItems(activeSkippedItems);
    const existingSkips = sharedSkips.get(skipsKey);
    let keptSkips: ReadonlySet<string>;
    if (existingSkips) {
      existingSkips.refs++;
      keptSkips = existingSkips.items;
    } else {
      sharedSkips.set(skipsKey, { items: activeSkippedItems, refs: 1 });
      keptSkips = activeSkippedItems;
    }

    return { tableKey, skipsKey, tables: keptTables, activeSkippedItems: keptSkips };
  };

  const release = (workbook: HandoutWorkbook | undefined): void => {
    if (!workbook) return;
    const tableEntry = sharedTables.get(workbook.tableKey);
    if (tableEntry) {
      tableEntry.refs--;
      if (tableEntry.refs <= 0) sharedTables.delete(workbook.tableKey);
    }
    const skipsEntry = sharedSkips.get(workbook.skipsKey);
    if (skipsEntry) {
      skipsEntry.refs--;
      if (skipsEntry.refs <= 0) sharedSkips.delete(workbook.skipsKey);
    }
  };

  const evictOverflow = (): string[] => {
    const evicted: string[] = [];
    for (const oldestTableKey of sharedTables.keys()) {
      if (sharedTables.size <= maxSnapshots) break;
      sharedTables.delete(oldestTableKey);
      evicted.push(oldestTableKey);
    }
    return evicted;
  };

  return {
    acquire,
    release,
    evictOverflow,
    tableSnapshotCount: () => sharedTables.size,
    skipSnapshotCount: () => sharedSkips.size,
  };
}

interface GivenTask {
  mindId: string;
  sentences: readonly GivenSentence[];
  /** Each sentence's number, in `sentences`' order: from 1, or on from a shared check's last draw. */
  numbers: readonly number[];
  /** True when the task was created with `again: true` to re-judge already-checked sentences (#3941). */
  every: boolean;
  conversation: boolean;
  /** Numbers of sentences in this task that have already landed in this pass (#3941). */
  landedNs: Set<number>;
  /** The sentences whose explanation this check asked for again in the Note's language (#3886). */
  explainAsked: Set<string>;
  /** Hand-out table & skip snapshot for per-cell workbooks, locking every reported item's basis (#3920). */
  workbook?: HandoutWorkbook;
}

interface LineContext extends SentenceContext {
  cell?: string;
}

const frameKeyOf = (frame: SentenceFrame | undefined): string =>
  frame
    ? JSON.stringify([
        frame.heading ?? "",
        frame.above ?? "",
        frame.table ?? "",
        frame.headers ?? "",
        frame.rowLine ?? "",
      ])
    : "";

const contextKeyOf = (ctx: LineContext): string => {
  const frameKey = frameKeyOf(ctx.frame);
  return frameKey !== "" ||
    ctx.cell !== undefined ||
    ctx.row !== undefined ||
    ctx.column !== undefined
    ? JSON.stringify([frameKey, ctx.cell ?? "", ctx.row ?? "", ctx.column ?? ""])
    : "";
};

function contextReader(
  verification: Verification | null,
  tableCache: TableCache,
  title: string,
): (element: Y.XmlElement) => LineContext {
  const perCellWorkbook = isPerCellWorkbook(verification);
  const workbookCells = workbookCellsOf(verification);
  const grids = new Map<Y.XmlElement, TableLayout>();
  const read = sectionsRead();
  return (element: Y.XmlElement): LineContext =>
    perCellWorkbook
      ? workbookCellHeadings(element, workbookCells, tableCache)
      : verification === null
        ? sentenceContext(element, grids, true, title, read)
        : !verification.sheets
          ? sentenceContext(element, grids, false, title, read)
          : {};
}

interface GivenSentence {
  blockId: string;
  occurrence: number;
  text: string;
  said: string;
  /** Serialized framing context handed out with the sentence, so edits to headings/captions/labels invalidate landing (#3973). */
  contextKey?: string;
}

/** A line a check of the Note judges, with the claim it is judged as. */
interface Line extends SelectedSentence {
  said: string;
  /** Its key in the Note's list of lines a check found nothing to check in. */
  key: string;
  /** Checked whatever a check calls it. */
  always: boolean;
  /** Whether this line is a per-cell workbook table cell (skip keyed by `basisHash`, #3920). */
  inWorkbookCell: boolean;
}

const matchesClaim = (
  line: SelectedSentence,
  claims: NonNullable<Verification["claims"]>,
): boolean =>
  claims.some(
    (claim) =>
      claim.blockId === line.blockId &&
      claim.text === line.text &&
      (claim.occurrence ?? 0) === line.occurrence,
  );

/**
 * The lines a check of the Note judges: a file's as its check reads them (`fileCheckLines`), each
 * table row whole with its headings (or per cell for a #3920 workbook); a Note's own every
 * sentence, as the Note counts them.
 */
function linesOf(
  blocks: Y.XmlFragment,
  tableCache?: TableCache,
): {
  verification: Verification | null;
  lines: Line[];
  /** Every sentence of the Note's paragraphs, as `everySentence` gives them. */
  every: readonly SelectedSentence[];
} {
  const verification = blocks.doc ? verificationOf(blocks.doc) : null;
  if (verification) {
    const { claims } = verification;
    const sentences = everySentence(blocks, { headings: true });
    const allLines = fileCheckLines(blocks, verification, tableCache, sentences);
    const perCellWorkbook = isPerCellWorkbook(verification);
    const lines = allLines
      // Once the check has sorted the file, a line it found no claim in is no check's.
      .filter((line) => claims === null || matchesClaim(line, claims))
      .map((line) => {
        const parent = line.element.parent;
        const inWorkbookCell =
          perCellWorkbook && parent instanceof Y.XmlElement && parent.nodeName === "tableCell";
        return {
          ...line,
          key: sentenceKey(line.said),
          always: false,
          inWorkbookCell,
        };
      });
    const every = sentences.filter((sentence) => sentence.element.nodeName !== "heading");
    return { verification, lines, every };
  }
  const every = everySentence(blocks);
  const lines = every.map((sentence) => ({
    ...sentence,
    said: claimTextOf(sentence),
    key: sentenceKey(sentence.text),
    // A value cell's figure is checked whatever a check calls it, as the Note counts it (#2447).
    always: inValueCell(sentence.figures),
    inWorkbookCell: false,
  }));
  return { verification: null, lines, every };
}

/** What a check reads of the Note, each part read once and only when it is needed. */
interface NoteRead extends ReturnType<typeof linesOf> {
  tableCache: TableCache;
  importedPages: ReadonlySet<string> | undefined;
  /** A per-cell workbook's tables (#3920); undefined for any other Note. */
  tables(): readonly WorkbookTableInput[] | undefined;
  bases(): WorkbookBases | undefined;
  resolveBasis(skipped: ReadonlySet<string>): ResolvedWorkbookBasis | undefined;
  resolveActiveBasis(activeSkippedItems: ReadonlySet<string>): ResolvedWorkbookBasis | undefined;
  byId(): ReadonlyMap<string, Line>;
  lineIds(): ReadonlySet<string>;
  staticKeys(): ReadonlySet<string>;
  sheets(): ReturnType<typeof workbookSheetsOf>;
  /** A file's reference-list Blocks a check may ask its model about (#4244). */
  references(): ReferenceProposal | null;
}

function readNote(blocks: Y.XmlFragment): NoteRead {
  const tableCache = createTableCache();
  const read = linesOf(blocks, tableCache);
  const { verification } = read;
  const workbook = verification && isPerCellWorkbook(verification) ? verification : null;
  const importedPages = verification ? importedSheetPages(verification.pages) : undefined;
  let tables: readonly WorkbookTableInput[] | undefined;
  let bases: WorkbookBases | undefined;
  let sheets: ReturnType<typeof workbookSheetsOf> | undefined;
  let references: ReferenceProposal | null | undefined;
  let byId: Map<string, Line> | undefined;
  let lineIds: Set<string> | undefined;
  let staticKeys: Set<string> | undefined;
  const tablesOf = () => {
    if (workbook) tables ??= workbookTablesFromBlocks(blocks, workbook);
    return tables;
  };
  const basesOf = () => {
    const found = tablesOf();
    if (workbook && found) bases ??= workbookBases(found, workbook.sheets, importedPages);
    return bases;
  };
  const basisCache = createBasisCache(basesOf);
  return {
    ...read,
    tableCache,
    importedPages,
    tables: tablesOf,
    bases: basesOf,
    resolveBasis: basisCache.resolve,
    resolveActiveBasis: basisCache.resolveActive,
    byId: () => {
      if (!byId) {
        byId = new Map();
        for (const candidate of read.lines) {
          const id = lineId(candidate);
          if (!byId.has(id)) byId.set(id, candidate);
        }
      }
      return byId;
    },
    lineIds: () => {
      lineIds ??= new Set(read.lines.map(lineId));
      return lineIds;
    },
    staticKeys: () => {
      staticKeys ??= new Set([
        ...read.every.map((each) => sentenceKey(each.text)),
        ...read.lines
          .filter((each) => !each.inWorkbookCell)
          .flatMap((each) => [each.key, blockLineKey(each.blockId, each.key)]),
      ]);
      return staticKeys;
    },
    sheets: () => {
      sheets ??= workbookSheetsOf(blocks, verification, tablesOf());
      return sheets;
    },
    references: () => {
      if (references === undefined) {
        const file = verification && !verification.workbook && !verification.canvas;
        references = file ? referenceProposalOf(listBlocksOf(blocks)) : null;
      }
      return references;
    },
  };
}

/**
 * What a check reads of the Note, read again only once something other than a check's marks or
 * record changes: each report and each draw of a long Note reads none of it again (#3948).
 */
const noteReadOf = perNote(readNote);

const resolvedIn = (
  note: NoteRead,
  skipped: ReadonlySet<string>,
): ResolvedWorkbookBasis | undefined => note.resolveBasis(skipped);

/**
 * The sheet parts each workbook task's connection was given, which its report waits on (#3974):
 * the newest {@link TASKS_KEPT}, never dropping the task a connection holds while it can be kept.
 * A task's name is its sentences', so two connections drawing the same one each keep their own.
 */
export function createSheetDeliveryStore(workbookTasks: ReadonlySet<string>): SheetDeliveryStore {
  const sheetDeliveries = new Map<string, SheetDeliveryRecord>();
  const keyOf = (connection: string, task: string) => `${connection}\u0000${task}`;
  const record = (entry: SheetDeliveryRecord) => {
    const key = keyOf(entry.connection, entry.task);
    sheetDeliveries.delete(key);
    sheetDeliveries.set(key, entry);
    if (sheetDeliveries.size <= TASKS_KEPT) return;
    // Each connection's newest record is the task it holds: losing it would leave its report
    // nothing to read the sheets from (#3974).
    const newestByHolder = new Map<string, string>();
    for (const [key, each] of sheetDeliveries) {
      newestByHolder.set(`${each.connection}\u0000${each.mindId}`, key);
    }
    const held = new Set(newestByHolder.values());
    for (const key of [...sheetDeliveries.keys()]) {
      if (sheetDeliveries.size <= TASKS_KEPT) return;
      if (!held.has(key)) sheetDeliveries.delete(key);
    }
    for (const key of [...sheetDeliveries.keys()]) {
      if (sheetDeliveries.size <= TASKS_KEPT) return;
      sheetDeliveries.delete(key);
    }
  };
  return {
    isWorkbookTask: (task) => workbookTasks.has(task),
    record,
    forTask: (connection, task, pairingId) => {
      const own = sheetDeliveries.get(keyOf(connection, task));
      if (own || pairingId === undefined) return own;
      const drawn = [...sheetDeliveries.values()].find(
        (each) => each.task === task && each.pairingId === pairingId,
      );
      if (!drawn) return undefined;
      // No reads carry over: the store can't tell a reconnect from another conversation of the
      // same pairing, whose report must not land on reads it never made (#3974).
      const taken: SheetDeliveryRecord = { ...drawn, connection, covered: [] };
      record(taken);
      return taken;
    },
  };
}

export function createJudgedOutside(options: JudgedOutsideOptions) {
  const { content } = options;

  const EMPTY_MARKS: ReturnType<typeof markedSentences> = [];

  /** The marks each line carries on its words as they are now, the Note read once. */
  const marksCarried = (blocks: Y.XmlFragment) => {
    const byElement = new Map<Y.XmlElement, ReturnType<typeof markedSentences>>();
    for (const mark of markedSentences(blocks)) {
      const list = byElement.get(mark.element);
      if (list) list.push(mark);
      else byElement.set(mark.element, [mark]);
    }
    return (line: Pick<Line, "element" | "from" | "to" | "text">) => {
      const list = byElement.get(line.element);
      if (!list) return EMPTY_MARKS;
      if (list.length === 1) {
        const only = list[0];
        return only && only.from < line.to && only.to > line.from && only.check.text === line.text
          ? list
          : EMPTY_MARKS;
      }
      return list.filter(
        ({ from, to, check }) => from < line.to && to > line.from && check.text === line.text,
      );
    };
  };
  /**
   * Whether a sentence holds no result that stands for the agent now: the Note counts it as not
   * checked yet, as the Note's own Check reads it, or its result no longer stands for `reader`
   * (`readingOf`); with no reader, every settled result stands.
   */
  const shareStanding = createShareStandingCache();

  const isPending = (
    blocks: Y.XmlFragment,
    skipped: ReadonlySet<string>,
    reader: Reader | null,
    resolvedBasis?: ResolvedWorkbookBasis,
    verified?: ReadonlyMap<string, VerifiedStanding> | null,
  ): ((sentence: Line) => boolean) => {
    const carried = marksCarried(blocks);
    let reading: ReturnType<typeof readingOf> | null | undefined;
    const read = () => {
      if (reading === undefined) {
        reading = reader ? readingOf(blocks, reader, skipped, resolvedBasis) : null;
      }
      return reading;
    };
    return (sentence) => {
      if (isLineSkipped(sentence, skipped, resolvedBasis)) return false;
      const marks = carried(sentence);
      if (marks.length === 0) return true;
      if (verified) {
        const hit = verified.get(lineId(sentence));
        if (hit?.settled && hit.sig === carriedMarkSignature(marks)) return false;
      }
      return !marks.some(
        ({ check }) =>
          isSettled(check) && read()?.ofSentence(sentence, check).state !== "needs-recheck",
      );
    };
  };

  /** The sentences `isPending` holds, in the Note's order. */
  const pending = (
    blocks: Y.XmlFragment,
    lines: readonly Line[],
    skipped: ReadonlySet<string>,
    reader: Reader | null,
    resolvedBasis?: ResolvedWorkbookBasis,
    verified?: ReadonlyMap<string, VerifiedStanding> | null,
  ): Line[] => lines.filter(isPending(blocks, skipped, reader, resolvedBasis, verified));

  /**
   * Forgets each result a shared check landed whose sentence is no longer in the Note, and each
   * whose sentence no longer carries it, or that `reader` reads as needing a re-check, and lets
   * that one be drawn again (#3946): a sentence's line counts the earlier copies of its words in
   * its paragraph, so deleting a copy, or adding one before it, gives another copy a judged copy's
   * line.
   */
  const unlandMoved = (
    share: CheckShare,
    blocks: Y.XmlFragment,
    note: NoteRead,
    skipped: ReadonlySet<string>,
    reader: Reader | null,
    resolvedBasis?: ResolvedWorkbookBasis,
  ): ReadonlyMap<string, VerifiedStanding> | null => {
    const verified = shareStanding.verifiedFor(share, blocks, skipped, reader);
    if (share.landed.size === 0) return verified;
    const byId = note.byId();
    const carriedBy = marksCarried(blocks);
    let reading: ReturnType<typeof readingOf> | null | undefined;
    const read = () => {
      if (reading === undefined) {
        reading = reader ? readingOf(blocks, reader, skipped, resolvedBasis) : null;
      }
      return reading;
    };
    for (const id of [...share.landed]) {
      const line = byId.get(id);
      if (!line) {
        share.landed.delete(id);
        share.landedResults.delete(id);
        verified?.delete(id);
        continue;
      }
      if (isLineSkipped(line, skipped, resolvedBasis)) continue;
      const carried = carriedBy(line);
      const sig = verified ? carriedMarkSignature(carried) : "";
      if (verified && carried.length > 0 && verified.get(id)?.sig === sig) continue;
      let stands = false;
      let settled = false;
      for (const { check } of carried) {
        if (read()?.ofSentence(line, check).state !== "needs-recheck") {
          stands = true;
          if (isSettled(check)) settled = true;
        }
      }
      if (stands) {
        if (verified && carried.length > 0) verified.set(id, { sig, settled });
        continue;
      }
      // One more run is all a check spends on a result needing a re-check: a Document that changes
      // again leaves its mark reading so (#3946).
      if (carried.length > 0 && share.rechecked.has(id)) continue;
      if (carried.length > 0) share.rechecked.add(id);
      share.landed.delete(id);
      share.landedResults.delete(id);
      verified?.delete(id);
      if (share.held.delete(id)) share.left += 1;
    }
    return verified;
  };

  const nameOf = (
    sentences: readonly Line[],
    resolvedBasis?: ResolvedWorkbookBasis,
    contextKeyOfLine?: (sentence: Line) => string,
  ) =>
    taskName(
      sentences
        .map((each) => {
          const basis =
            each.inWorkbookCell && resolvedBasis
              ? (resolvedBasis.items.get(workbookItemKey(each.blockId, each.occurrence, each.text))
                  ?.basisHash ?? "")
              : "";
          const ctxKey = contextKeyOfLine ? contextKeyOfLine(each) : "";
          const base = basis
            ? `${each.blockId}\u0000${each.text}\u0000${each.said}\u0000${basis}`
            : `${each.blockId}\u0000${each.text}\u0000${each.said}`;
          return ctxKey ? `${base}\u0000${ctxKey}` : base;
        })
        .join("\u0001"),
    );

  // A report lands on the sentences its task gave, not on those still without a result: the
  // agent's own earlier report on the task changes which those are, never the task (#3432).
  const given = new Map<string, GivenTask>();
  const workbookTasks = new Set<string>();
  const sheetDelivery = createSheetDeliveryStore(workbookTasks);
  /** Per-run back-to-back invalid-evidence refusal tracking: runKey -> (sentenceId -> reason) (#3961). */
  const prevInvalidByRun = new Map<string, Map<string, string>>();
  const checkAnywayTracker = createCheckAnywayTracker();
  interface PendingUnkept {
    mindId: string;
    sentence: GivenSentence;
    agent: string;
    modelId?: string | null;
    scope: ClaimCheckScope;
    /**
     * Each mark already on this sentence when the evidence failure occurred, by id, with its
     * revision then, so a verdict written later, or settled since in a mark that was there, is
     * never overwritten.
     */
    priorMarks: ReadonlyMap<string, string>;
  }
  const unrepairedByRun = new Map<string, Map<string, PendingUnkept>>();
  const revisionOf = (check: Pick<ClaimCheckAttributes, "state" | "checkedAt">) =>
    `${check.state}\u0000${check.checkedAt}`;
  /**
   * Whether `marks` hold a verdict on `sentence`, one `stands` accepts, that isn't one of
   * `priorMarks` as they were then.
   */
  const hasNewerSettledMark = (
    marks: readonly ReturnType<typeof markedSentences>[number][],
    sentence: Pick<Line, "element" | "from" | "to" | "text">,
    priorMarks: ReadonlyMap<string, string>,
    stands: (check: ClaimCheckAttributes) => boolean = () => true,
  ): boolean =>
    marks.some(
      ({ element, from, to, check }) =>
        element === sentence.element &&
        from < sentence.to &&
        to > sentence.from &&
        check.text === sentence.text &&
        isSettled(check) &&
        priorMarks.get(check.id) !== revisionOf(check) &&
        stands(check),
    );
  const unkeptByRun = new Map<string, { mindId: string; ids: Set<string> }>();
  const capMap = <V>(map: Map<string, V>) => {
    while (map.size > TASKS_KEPT) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };
  const workbookSnapshots = createWorkbookSnapshotPool();
  const keep = (
    task: string,
    mindId: string,
    sentences: readonly Line[],
    numbers: readonly number[],
    contextKeys: readonly string[],
    every: boolean,
    conversation: boolean,
    rawWorkbook?: {
      tables: readonly WorkbookTableInput[];
      activeSkippedItems: ReadonlySet<string>;
    },
  ) => {
    const previous = given.get(task);
    const workbook = rawWorkbook
      ? workbookSnapshots.acquire(rawWorkbook.tables, rawWorkbook.activeSkippedItems)
      : undefined;
    workbookSnapshots.release(previous?.workbook);
    given.delete(task);
    given.set(task, {
      mindId,
      sentences: sentences.map(({ blockId, occurrence, text, said }, index) => {
        const contextKey = contextKeys[index] ?? "";
        return {
          blockId,
          occurrence,
          text,
          said,
          ...(contextKey && { contextKey }),
        };
      }),
      numbers,
      every,
      conversation,
      landedNs: new Set(),
      explainAsked: new Set(),
      ...(workbook && { workbook }),
    });
    for (const [oldestKey, oldestTask] of given) {
      if (given.size <= TASKS_KEPT) break;
      workbookSnapshots.release(oldestTask.workbook);
      given.delete(oldestKey);
    }
    const evictedTables = workbookSnapshots.evictOverflow();
    if (evictedTables.length > 0) {
      const evictedSet = new Set(evictedTables);
      for (const [keptKey, keptTask] of given) {
        if (keptTask.workbook && evictedSet.has(keptTask.workbook.tableKey)) {
          workbookSnapshots.release(keptTask.workbook);
          given.delete(keptKey);
        }
      }
    }
  };

  /**
   * Match a task's original numbers to the sentences as the Note holds them now.
   * Conversation reports can leave edited or removed sentences out and keep the rest.
   */
  const sentencesOf = (
    task: string,
    mindId: string,
    byId: ReadonlyMap<string, Line>,
    openNow: () => readonly Line[],
    resolvedBasis?: ResolvedWorkbookBasis,
    contextKeyOfLine?: (sentence: Line) => string,
    keepUnchanged = false,
  ):
    | {
        matches: { sentence: Line; n: number; contextKey: string }[];
        missing: { id: string; n: number }[];
      }
    | "changed"
    | "unknown-task" => {
    const kept = given.get(task);
    // A task from before the app last started: its sentences are those still without a result.
    if (kept?.mindId !== mindId) {
      const open = openNow();
      return nameOf(open, resolvedBasis, contextKeyOfLine) === task
        ? {
            matches: open.map((sentence, index) => ({
              sentence,
              n: index + 1,
              contextKey: contextKeyOfLine?.(sentence) ?? "",
            })),
            missing: [],
          }
        : "unknown-task";
    }
    const matches = [];
    const missing = [];
    for (const [index, each] of kept.sentences.entries()) {
      const id = lineId(each);
      const n = kept.numbers[index] ?? index + 1;
      const sentence = byId.get(id);
      if (sentence) matches.push({ sentence, n, contextKey: each.contextKey ?? "" });
      else if (keepUnchanged) missing.push({ id, n });
      else return "changed";
    }
    return { matches, missing };
  };

  /** The Documents the Note's Check searches, when all of them are in `reach`. */
  const scopeWithin = (
    mindId: string,
    reach: ReadonlySet<string>,
    agentLibraryVersion?: string | null,
    allDocuments = false,
  ) => {
    const { empty, check, folderId } = options.scopeOf(mindId, allDocuments);
    if (empty?.unsearchable === "reading") return { ok: false, reason: "reading" } as const;
    if (empty) return { ok: false, reason: "no-documents" } as const;
    const admitted = admitReachDocuments(check, reach, options.searched, allDocuments);
    if (!admitted.ok) return admitted;
    const reader: Reader = {
      versions: versionsWithLibrary(options.documentVersions(), agentLibraryVersion),
      folderId,
      scope: content.readSettings(mindId, mindScopeIn),
      reach,
      title: options.titleOf?.(mindId) ?? "",
    };
    return { ...admitted, reader };
  };

  const skippedOf = (mindId: string) =>
    new Set(content.readSettings(mindId, readMindCheck)?.skipped ?? []);

  return {
    sheetDelivery,
    /** The sentences with no result that stands, or with `every` all it judges, to judge again (#3541). */
    task(
      mindId: string,
      reach: ReadonlySet<string>,
      every = false,
      agentLibraryVersion?: string | null,
      draw?: CheckDraw,
      peek = false,
      runKey?: string,
      apart?: string,
    ): Judged<CheckTask> {
      options.requireMind(mindId);
      const narrow = draw?.narrow;
      const scope = scopeWithin(mindId, reach, agentLibraryVersion, narrow?.allDocuments);
      // A sentence whose evidence couldn't be kept is done for the rest of its run; a later run
      // retries it (#3961).
      const endedInRun = runKey !== undefined ? unkeptByRun.get(runKey) : undefined;
      const unkeptInRun = endedInRun?.mindId === mindId ? endedInRun.ids : null;
      if (!scope.ok) return scope;
      const skipped = skippedOf(mindId);
      return content.read(mindId, (blocks) => {
        const note = noteReadOf(blocks);
        const { verification, lines, tableCache } = note;
        const perCellWorkbook = isPerCellWorkbook(verification);
        const handoutTables = note.tables();
        const resolvedBasis = resolvedIn(note, skipped);
        const partyKey = draw?.party ?? "";
        if (draw && every && !peek) draw.share.everyParties.add(partyKey);
        const allAgain = every || (draw?.share.everyParties.has(partyKey) ?? false);
        const verified = draw
          ? unlandMoved(draw.share, blocks, note, skipped, scope.reader, resolvedBasis)
          : null;
        const open = (
          narrow
            ? narrowLinesOf(lines, narrow)
            : allAgain
              ? lines.filter((sentence) => !isLineSkipped(sentence, skipped, resolvedBasis))
              : pending(blocks, lines, skipped, scope.reader, resolvedBasis, verified)
        ).filter((sentence) => !unkeptInRun?.has(lineId(sentence)));
        const unheld = draw
          ? open.filter(
              (each) =>
                !draw.share.held.has(lineId(each)) &&
                !draw.share.landed.has(lineId(each)) &&
                !draw.share.refused.has(lineId(each)),
            )
          : open;
        const ordered =
          draw?.prioritize && draw.prioritize.size > 0
            ? [
                ...unheld.filter((each) => draw.prioritize?.has(lineId(each))),
                ...unheld.filter((each) => !draw.prioritize?.has(lineId(each))),
              ]
            : unheld;
        const notHeld = draw?.onlyIds
          ? ordered.filter((each) => draw.onlyIds?.has(lineId(each)))
          : ordered;
        // A file's reference list waits for a page that asks the model about it, so long as
        // other sentences are left to go with the question (#4244).
        const asking =
          draw && !narrow && draw.taskSuffix === undefined
            ? referenceAskIn(note.references(), draw.share.references, open, new Set(unheld))
            : null;
        const besideAsk = asking ? notHeld.filter((each) => !asking.waiting.has(each)) : notHeld;
        const sentences = draw
          ? (besideAsk.length > 0 ? besideAsk : notHeld).slice(0, draw.most)
          : open;
        const ask = asking && besideAsk.length > 0 && sentences.length > 0 ? asking.ask : null;
        const title = options.titleOf?.(mindId) ?? "";
        const contextOf = contextReader(verification, tableCache, title);
        const sentenceContexts = sentences.map((sentence) => contextOf(sentence.element));
        const contextKeys = sentenceContexts.map(contextKeyOf);
        const contextKeyBySentence = new Map(
          sentences.map((sentence, index) => [sentence, contextKeys[index] ?? ""]),
        );
        let task = nameOf(
          sentences,
          resolvedBasis,
          (sentence) =>
            contextKeyBySentence.get(sentence) ?? contextKeyOf(contextOf(sentence.element)),
        );
        // A check of every sentence again names its task apart from a plain one of the same
        // sentences, and from an earlier check of every sentence again, so a late report of their
        // pages never counts toward it (#3948).
        if (!draw && allAgain && sentences.length > 0) {
          task = taskName(`${task}\u0000again${apart === undefined ? "" : `\u0000${apart}`}`);
        }
        let numbers = sentences.map((_, index) => index + 1);
        if (draw) {
          const { share, numbering } = draw;
          if (peek) {
            let nextNumber = numbering ? Math.max(share.next, numbering.next) : share.next;
            numbers = sentences.map((each) => {
              const existing = numbering?.numberOf.get(lineId(each));
              if (existing !== undefined) return existing;
              const assigned = nextNumber;
              nextNumber += 1;
              return assigned;
            });
            if (sentences.length > 0) task = `${task}.${draw.taskSuffix ?? share.tasks.size + 1}`;
          } else {
            for (const each of open) share.all.add(lineId(each));
            if (numbering && share.next < numbering.next) share.next = numbering.next;
            numbers = sentences.map((each) => {
              const id = lineId(each);
              const existing = numbering?.numberOf.get(id);
              if (existing !== undefined) return existing;
              const assigned = share.next;
              share.next += 1;
              if (numbering) {
                numbering.numberOf.set(id, assigned);
                if (numbering.next < share.next) numbering.next = share.next;
              }
              return assigned;
            });
            if (sentences.length > 0) {
              // The same sentences drawn again, after a run gave them back, are another run's task (#3946).
              task = `${task}.${draw.taskSuffix ?? share.tasks.size + 1}`;
              share.tasks.set(task, { numbers, lines: sentences.map(lineId), givenBack: false });
              for (const each of sentences) share.held.set(lineId(each), task);
            }
            let askedLines = 0;
            if (ask) {
              share.references ??= { asked: new Set(), byTask: new Map() };
              const questions = share.references;
              questions.byTask.set(task, ask);
              const askedBlocks = new Set(ask.map((each) => each.blockId));
              for (const id of askedBlocks) questions.asked.add(id);
              for (const line of unheld) {
                if (!askedBlocks.has(line.blockId)) continue;
                share.held.set(lineId(line), task);
                askedLines += 1;
              }
            }
            share.left = unheld.length - sentences.length - askedLines;
          }
        }
        if (!peek) {
          keep(
            task,
            mindId,
            sentences,
            numbers,
            contextKeys,
            allAgain,
            draw?.numbering !== undefined,
            handoutTables && resolvedBasis
              ? { tables: handoutTables, activeSkippedItems: resolvedBasis.activeSkippedItems }
              : undefined,
          );
        }
        const { sheets, framingSheets, sheetFraming } = note.sheets();
        if (!peek && sheets.length > 0 && sentences.length > 0) workbookTasks.add(task);
        const frames: CheckFrame[] = [];
        const frameIds = new Map<string, number>();
        const carried = peek ? marksCarried(blocks) : null;
        const resultOf = (sentence: Line) => {
          const result = carried?.(sentence).find(({ check }) => isSettled(check))?.check.id;
          return result === undefined ? {} : { result };
        };
        const workbookCells = perCellWorkbook ? workbookCellsOf(verification) : undefined;
        const givenSentences = sentences.map((sentence, index) => {
          const ctx = sentenceContexts[index];
          let frame: number | undefined;
          if (ctx?.frame) {
            const key = frameKeyOf(ctx.frame);
            const existing = frameIds.get(key);
            if (existing !== undefined) {
              frame = existing;
            } else {
              frame = frames.length + 1;
              frameIds.set(key, frame);
              frames.push({ id: frame, ...ctx.frame });
            }
          }
          const kept = perCellWorkbook
            ? resolvedBasis?.items.get(
                workbookItemKey(sentence.blockId, sentence.occurrence, sentence.text),
              )?.rowText
            : undefined;
          const rowText = kept && rowTextAsGiven(kept, ctx?.cell);
          const text = perCellWorkbook ? sentence.text : sentence.said;
          // Only cells stored by the workbook as numbers are grouped; text cells (postcodes,
          // account/phone numbers, date codes) and Note markdown tables have no numeric type (#4038).
          const isNumericWorkbookCell =
            workbookCells !== undefined &&
            (workbookCells.typed?.has(sentence.blockId) === true ||
              workbookCells.formulas.has(sentence.blockId));
          const grouped = isNumericWorkbookCell ? groupedWorkbookFigure(text) : null;
          return {
            n: numbers[index] ?? index + 1,
            text,
            ...(grouped !== null && { grouped }),
            id: lineId(sentence),
            ...(frame !== undefined && { frame }),
            ...(ctx?.cell !== undefined && { cell: ctx.cell }),
            ...(ctx?.row !== undefined && { row: ctx.row }),
            ...(ctx?.column !== undefined && { column: ctx.column }),
            ...(rowText && { rowText }),
            ...resultOf(sentence),
          };
        });
        const framed =
          frames.length > 0 ||
          (draw !== undefined &&
            !perCellWorkbook &&
            !verification?.sheets &&
            open.some((sentence) => contextOf(sentence.element).frame !== undefined));
        return {
          ok: true,
          value: {
            task,
            ...(frames.length > 0 && { frames }),
            sentences: givenSentences,
            ...(peek && {
              skippedIds: lines
                .filter((line) => isLineSkipped(line, skipped, resolvedBasis))
                .map(lineId),
            }),
            ...(framed && { framed: true }),
            ...(ask && { references: ask.map(({ b, text }) => ({ b, text })) }),
            ...(sheets.length > 0 && { sheets }),
            ...(framingSheets.length > 0 && { framingSheets }),
            ...(sheetFraming.length > 0 && { sheetFraming }),
            ...(draw && {
              drawn: {
                cited: sentences.map((sentence) => sentence.cited),
                documentIds: [...scope.documentIds],
              },
            }),
          },
        };
      });
    },

    /** Reads a workbook Note's resolved sheets and framing rows without drawing or altering tasks (#3974). */
    sheetsOf(
      mindId: string,
      reach: ReadonlySet<string>,
      agentLibraryVersion?: string | null,
    ): Judged<{
      sheets: string[];
      framingSheets: string[];
      sheetFraming: WorkbookSheetFraming[];
    }> {
      options.requireMind(mindId);
      const scope = scopeWithin(mindId, reach, agentLibraryVersion);
      if (!scope.ok) return scope;
      return content.read(mindId, (blocks) => {
        const verification = blocks.doc ? verificationOf(blocks.doc) : null;
        const handoutTables =
          verification && isPerCellWorkbook(verification)
            ? workbookTablesFromBlocks(blocks, verification)
            : undefined;
        return { ok: true, value: workbookSheetsOf(blocks, verification, handoutTables) };
      });
    },

    /**
     * About how many of the Note's sentences hold no result yet, before an agent's check reads it:
     * how many runs to start for it at once (#3946).
     */
    toJudge(mindId: string): number {
      options.requireMind(mindId);
      const skipped = skippedOf(mindId);
      return content.read(mindId, (blocks) => {
        const note = noteReadOf(blocks);
        const { lines } = note;
        const resolvedBasis = resolvedIn(note, skipped);
        // A reference list's Blocks wait for the model to say what they are (#4244).
        const proposed = note.references()?.proposed;
        return pending(blocks, lines, skipped, null, resolvedBasis).filter(
          (line) => !proposed?.has(line.blockId),
        ).length;
      });
    },

    /**
     * Gives back the sentences a drawn task still holds with no result, for another draw (#3946);
     * sentences another task holds since stay with it.
     */
    giveBack(task: string, share: CheckShare, redoIds?: ReadonlySet<string>): void {
      const entry = share.tasks.get(task);
      if (!entry || entry.givenBack) return;
      entry.givenBack = true;
      const asked = share.references?.byTask.get(task);
      if (asked) {
        share.references?.byTask.delete(task);
        for (const each of asked) share.references?.asked.delete(each.blockId);
      }
      if (redoIds && redoIds.size > 0) {
        for (const id of redoIds) {
          if (share.refused.has(id)) continue;
          if (share.held.get(id) !== task && !entry.lines.includes(id)) continue;
          share.landed.delete(id);
          share.landedResults.delete(id);
          if (share.held.get(id) === task) {
            share.held.delete(id);
            share.left += 1;
          }
        }
      }
      for (const [line, holder] of share.held) {
        if (holder !== task || share.landed.has(line) || share.refused.has(line)) continue;
        share.held.delete(line);
        share.left += 1;
      }
    },

    /**
     * Takes the model's answer to the reference-list Blocks `task`'s page asked about (#4244): the
     * sentences of the Blocks code confirms make no claim, and the check counts their entries;
     * the rest are given back, to be checked as sentences.
     */
    answerReferences(mindId: string, share: CheckShare, task: string, answer: unknown): void {
      const ask = share.references?.byTask.get(task);
      if (!ask) return;
      share.references?.byTask.delete(task);
      const asked = new Set(ask.map((each) => each.blockId));
      const named = namedOf(ask, answer);
      const { lines, proposal } = content.read(mindId, (blocks) => {
        const note = noteReadOf(blocks);
        return { lines: note.lines, proposal: note.references() };
      });
      const leaves = (line: Line) =>
        named.has(line.blockId) && proposal?.proposed.has(line.blockId) === true;
      let recorded = false;
      if (proposal && lines.some(leaves)) {
        content.editSettings(mindId, (settings) => {
          const run = readMindCheck(settings);
          if (!run) return;
          // Each line by its Block, never by its words alone: the same words elsewhere in the
          // file, in the body or in another entry, stay to check.
          const skipped = new Set([
            ...run.skipped,
            ...lines.filter(leaves).map((line) => blockLineKey(line.blockId, line.key)),
          ]);
          const out = (blockId: string) => {
            const ofBlock = lines.filter((line) => line.blockId === blockId);
            return (
              ofBlock.length > 0 &&
              ofBlock.every((line) => skipped.has(blockLineKey(blockId, line.key)))
            );
          };
          writeMindCheck(settings, {
            ...run,
            skipped: [...skipped],
            referenceEntries: entriesOut(proposal, out),
          });
          recorded = true;
        });
      }
      for (const line of lines) {
        const id = lineId(line);
        if (!asked.has(line.blockId) || share.held.get(id) !== task) continue;
        share.held.delete(id);
        if (recorded && leaves(line)) share.all.delete(id);
        else share.left += 1;
      }
    },

    /** Keeps a drawn task's first `kept` sentences and gives the rest back, unseen (#3946). */
    trim(task: string, share: CheckShare, mindId: string, kept: number): void {
      const entry = share.tasks.get(task);
      const known = given.get(task);
      if (!entry || known?.mindId !== mindId) return;
      for (const each of known.sentences.slice(kept)) {
        const line = lineId(each);
        if (share.held.get(line) !== task) continue;
        share.held.delete(line);
        share.left += 1;
      }
      entry.numbers = entry.numbers.slice(0, kept);
      entry.lines = entry.lines.slice(0, kept);
      given.set(task, {
        ...known,
        sentences: known.sentences.slice(0, kept),
        numbers: known.numbers.slice(0, kept),
      });
    },

    /** Keeps only the sentences of `task` whose numbers are in `ns` (for bounded pages, #3941). */
    keepOnly(mindId: string, task: string, ns: readonly number[]): void {
      const known = given.get(task);
      if (known?.mindId !== mindId) return;
      const keepSet = new Set(ns);
      const nextSentences: GivenSentence[] = [];
      const nextNumbers: number[] = [];
      for (const [index, number] of known.numbers.entries()) {
        const sentence = known.sentences[index];
        if (!sentence || !keepSet.has(number)) continue;
        nextSentences.push(sentence);
        nextNumbers.push(number);
      }
      given.set(task, { ...known, sentences: nextSentences, numbers: nextNumbers });
    },

    /**
     * Marks sentences that exceed one bounded check result as Not checked ("too-long") and removes
     * them from `task`, so no cut sentence is ever handed to a model or given a verdict (#3941).
     */
    markTooLong(
      mindId: string,
      reach: ReadonlySet<string>,
      agent: string,
      task: string,
      ns: readonly number[],
      agentLibraryVersion?: string | null,
      share?: CheckShare,
    ): Judged<number> {
      if (ns.length === 0) return { ok: true, value: 0 };
      options.requireMind(mindId);
      const scope = scopeWithin(mindId, reach, agentLibraryVersion);
      if (!scope.ok) return scope;
      const skipped = skippedOf(mindId);
      const at = options.now().toISOString();
      const request = randomUUID();
      const targetSet = new Set(ns);
      const result: ClaimCheckResult = {
        verdict: "not-checked",
        reason: "too-long",
        detail: null,
        versions: [],
        excluded: [],
      };
      const marked = content.edit(mindId, (blocks): Judged<number> => {
        const note = noteReadOf(blocks);
        const { verification, lines, tableCache } = note;
        const resolvedBasis = resolvedIn(note, skipped);
        if (share) unlandMoved(share, blocks, note, skipped, scope.reader, resolvedBasis);
        const contextOf = contextReader(verification, tableCache, options.titleOf?.(mindId) ?? "");
        const taskLines = sentencesOf(
          task,
          mindId,
          note.byId(),
          () => pending(blocks, lines, skipped, scope.reader, resolvedBasis),
          resolvedBasis,
          (sentence) => contextKeyOf(contextOf(sentence.element)),
        );
        if (typeof taskLines === "string") return { ok: false, reason: taskLines };
        const kept = given.get(task);
        let count = 0;
        for (const { sentence, n } of taskLines.matches) {
          if (!targetSet.has(n)) continue;
          if (share && share.held.get(lineId(sentence)) !== task) continue;
          const mark = outsidePendingMark({
            id: randomUUID(),
            request,
            agent,
            text: sentence.text,
            scope: scope.check.marked,
            checkedAt: at,
            ...(verification && {
              judgedWith: {
                file: judgedWithOf(sentence, verification, skipped, resolvedBasis, tableCache),
              },
            }),
          });
          const markedMark = options.withResult(mark, result, at, blocks, mindId, sentence.said);
          markSentence(sentence.element, sentence.from, sentence.to, markedMark);
          if (share) {
            const id = lineId(sentence);
            share.landed.add(id);
            share.landedResults.set(id, markedMark.id);
          }
          count++;
        }
        if (kept?.mindId === mindId) {
          const restSentences: GivenSentence[] = [];
          const restNumbers: number[] = [];
          for (const [index, n] of kept.numbers.entries()) {
            const s = kept.sentences[index];
            if (!s || targetSet.has(n)) continue;
            restSentences.push(s);
            restNumbers.push(n);
          }
          given.set(task, { ...kept, sentences: restSentences, numbers: restNumbers });
        }
        if (share) {
          const entry = share.tasks.get(task);
          if (entry) {
            const keptNumbers: number[] = [];
            const keptLines: string[] = [];
            for (const [index, n] of entry.numbers.entries()) {
              if (targetSet.has(n)) continue;
              keptNumbers.push(n);
              const line = entry.lines[index];
              if (line !== undefined) keptLines.push(line);
            }
            entry.numbers = keptNumbers;
            entry.lines = keptLines;
          }
        }
        return { ok: true, value: count };
      });
      if (marked.ok && marked.value > 0) options.retainEvidence(mindId);
      return marked;
    },

    /**
     * How far a shared check has come on the Note as it is now (#3946): of its sentences still in
     * the Note, how many carry a result it landed.
     */
    progress(mindId: string, share: CheckShare): { done: number; total: number; pending: number } {
      options.requireMind(mindId);
      const skipped = skippedOf(mindId);
      return content.read(mindId, (blocks) => {
        let done = 0;
        let total = 0;
        let pending = 0;
        const note = noteReadOf(blocks);
        const { lines } = note;
        const resolvedBasis = resolvedIn(note, skipped);
        unlandMoved(share, blocks, note, skipped, null, resolvedBasis);
        // A reference-list Block a page asked about counts once the model says what it is (#4244).
        const asking = new Map(
          [...(share.references?.byTask ?? [])].map(([task, ask]) => [
            task,
            new Set(ask.map((each) => each.blockId)),
          ]),
        );
        for (const line of lines) {
          const id = lineId(line);
          if (!share.all.has(id)) continue;
          const holder = share.held.get(id);
          if (holder !== undefined && asking.get(holder)?.has(line.blockId)) continue;
          total += 1;
          if (share.landed.has(id)) done += 1;
          else if (!share.refused.has(id) && !share.held.has(id)) pending += 1;
        }
        return { done, total, pending };
      });
    },

    /** Marks the task's sentences with `judged`, naming the agent and optional model that judged. */
    land(
      mindId: string,
      reach: ReadonlySet<string>,
      agent: string,
      task: string,
      judged: readonly JudgedSentence[],
      agentLibraryVersion?: string | null,
      share?: CheckShare,
      runKey?: string,
      sessionReadIds?: readonly string[] | null,
      narrow?: SingleSentenceCheckScope,
      reportedModel?: string | null,
    ): Judged<LandedCheck> {
      options.requireMind(mindId);
      const scope = scopeWithin(mindId, reach, agentLibraryVersion, narrow?.allDocuments);
      if (!scope.ok) return scope;
      const effectiveRunKey = runKey ?? mindId;
      const userLibraryVersion = options.libraryLists
        ? libraryVersion(options.libraryLists(mindId))
        : null;
      const libraryVersions: CheckedVersion[] = [
        ...(userLibraryVersion !== null
          ? [{ documentId: LIBRARY_FACTS, contentHash: userLibraryVersion }]
          : agentLibraryVersion != null
            ? [{ documentId: LIBRARY_FACTS, contentHash: agentLibraryVersion }]
            : []),
        ...(agentLibraryVersion != null
          ? [{ documentId: GRANT_LIBRARY_FACTS, contentHash: agentLibraryVersion }]
          : []),
      ];
      const skipped = skippedOf(mindId);
      const at = options.now().toISOString();
      const request = randomUUID();
      let fileCheck = false;
      const taskSentenceIds = new Set<string>();
      const landedSentenceIds = new Set<string>();
      const taskBlockIds = new Set<string>();
      // What the edit read of the Note: marks change none of it, so what is left after them is
      // worked out from it, never from the whole Note read again (#3948).
      let read: NoteRead | undefined;
      let drawn: readonly Line[] = [];
      const inBatch = <T>(run: () => T): T => (content.batch ? content.batch(mindId, run) : run());
      const result = inBatch((): Judged<LandedCheck> => {
        const landed = content.edit(mindId, (blocks): Judged<LandedCheck> => {
          const note = noteReadOf(blocks);
          read = note;
          const { verification, lines, tableCache, importedPages } = note;
          const perCellWorkbook = isPerCellWorkbook(verification);
          const liveTables = note.tables();
          const liveBases = note.bases();
          const liveResolved = note.resolveBasis(skipped);
          const verified = share
            ? unlandMoved(share, blocks, note, skipped, scope.reader, liveResolved)
            : null;
          const isOpen = isPending(blocks, skipped, scope.reader, liveResolved, verified);
          const title = options.titleOf?.(mindId) ?? "";
          const contextOf = contextReader(verification, tableCache, title);
          const framing = framingReader(title);
          const kept = given.get(task);
          const taskLines = sentencesOf(
            task,
            mindId,
            note.byId(),
            () => (narrow ? narrowLinesOf(lines, narrow) : lines.filter(isOpen)),
            liveResolved,
            (sentence) => contextKeyOf(contextOf(sentence.element)),
            share !== undefined && kept?.conversation === true && verification === null,
          );
          if (typeof taskLines === "string") return { ok: false, reason: taskLines };
          const { matches, missing } = taskLines;
          const sentences = matches.map(({ sentence }) => sentence);
          const numbers = matches.map(({ n }) => n);
          const numberOf = (index: number) => numbers[index] ?? index + 1;
          const missingNumbers = new Set(missing.map(({ n }) => n));
          if (share) {
            for (const { id } of missing) {
              if (share.held.get(id) === task) share.held.delete(id);
            }
          }
          drawn = sentences;
          // Before any mark is written: a sentence left out of the report is told back as unreported
          // only when it was open before this report.
          const openIds = new Set(sentences.filter(isOpen).map(lineId));
          // Framing edits refuse only the sentences whose own framing changed, never the whole task (#3973).
          const framingChanged = new Set<number>();
          if (kept?.mindId === mindId) {
            for (const { sentence, n, contextKey } of matches) {
              if (contextKey !== contextKeyOf(contextOf(sentence.element))) {
                framingChanged.add(n);
              }
            }
          }
          let handoutEval: ResolvedWorkbookBasis | undefined;
          if (perCellWorkbook && verification && liveTables && liveBases && liveResolved) {
            const batchNewSkips = new Set<string>();
            const batchVerdictItems = new Set<string>();
            const seenCheck = new Set<number>();
            const reportedCellItems: string[] = [];
            for (const each of judged) {
              const sentence = sentences[numbers.indexOf(each.n)];
              if (!sentence || seenCheck.has(each.n)) continue;
              // In a shared check a sentence lands from the one task that holds it (#3946).
              if (share && share.held.get(lineId(sentence)) !== task) continue;
              seenCheck.add(each.n);
              const { worked } = each;
              if (
                worked === null ||
                (worked?.ok && !worked.backing.documentIds.every((id) => scope.documentIds.has(id)))
              ) {
                continue;
              }
              if (!sentence.inWorkbookCell) continue;
              const itemKey = workbookItemKey(sentence.blockId, sentence.occurrence, sentence.text);
              reportedCellItems.push(itemKey);
              if (each.verdict === "nothing-to-check") {
                if (!sentence.always) batchNewSkips.add(itemKey);
              } else {
                batchVerdictItems.add(itemKey);
              }
            }
            const effectiveSkipped = new Set<string>(kept?.workbook?.activeSkippedItems ?? []);
            for (const key of liveResolved.activeSkippedItems) effectiveSkipped.add(key);
            for (const key of batchNewSkips) effectiveSkipped.add(key);
            for (const key of batchVerdictItems) effectiveSkipped.delete(key);
            const liveEval =
              note.resolveActiveBasis(effectiveSkipped) ??
              resolveBasesWithActiveSkips(liveBases, effectiveSkipped);
            handoutEval =
              kept?.workbook && kept.workbook.tables !== liveTables
                ? resolveBasesWithActiveSkips(
                    workbookBases(kept.workbook.tables, verification.sheets, importedPages),
                    effectiveSkipped,
                  )
                : liveEval;
            for (const itemKey of reportedCellItems) {
              const hItem = handoutEval.items.get(itemKey);
              const lItem = liveEval.items.get(itemKey);
              if (!hItem || !lItem || hItem.basisHash !== lItem.basisHash) {
                return { ok: false, reason: "changed" };
              }
            }
            if (
              kept?.workbook &&
              kept.workbook.tables !== liveTables &&
              reportedCellItems.length > 0
            ) {
              const markedBlockIds = new Set<string>();
              for (const mark of markedSentences(blocks)) {
                const id = mark.element.getAttribute(BLOCK_ID_ATTRIBUTE);
                if (typeof id === "string") markedBlockIds.add(id);
              }
              if (
                unmarkedRowAboveChanged(
                  kept.workbook.tables,
                  liveTables,
                  reportedCellItems,
                  markedBlockIds,
                )
              ) {
                return { ok: false, reason: "changed" };
              }
            }
          }
          let skipsByCell: Map<string, Set<string>> | undefined;
          const cellOf = (entry: string) => {
            const parsed = parseWorkbookSkipKey(entry);
            return parsed && `${parsed.blockId}\u0000${parsed.sentenceIndex}`;
          };
          const addSkip = (entry: string) => {
            skipped.add(entry);
            const cell = skipsByCell && cellOf(entry);
            if (skipsByCell && cell)
              skipsByCell.set(cell, (skipsByCell.get(cell) ?? new Set()).add(entry));
          };
          const deleteCellSkips = (blockId: string, sentenceIndex: number) => {
            if (!skipsByCell) {
              skipsByCell = new Map();
              for (const entry of skipped) {
                const cell = cellOf(entry);
                if (cell) skipsByCell.set(cell, (skipsByCell.get(cell) ?? new Set()).add(entry));
              }
            }
            const cell = `${blockId}\u0000${sentenceIndex}`;
            for (const entry of skipsByCell.get(cell) ?? []) skipped.delete(entry);
            skipsByCell.delete(cell);
          };
          const language = explainedLanguageOf(blocks);
          // Each result lands as it is given, so a check that ends here leaves no sentence without
          // its mark; an explanation in another language is asked for again once in a check (#3886).
          const explainAsked = kept?.mindId === mindId ? kept.explainAsked : null;
          const unconfirmed: number[] = [];
          const checkAnywayRefused: number[] = [];
          const changed: number[] = [...missingNumbers];
          const unknownCitesSet = new Set<number>();
          const changedCitesSet = new Set<number>();
          const unknownSet = new Set<number>();
          const explainAgain: number[] = [];
          const explainAgainTexts: { n: number; text: string }[] = [];
          const changesNotKept: LandedCheck["changesNotKept"] = [];
          const rowsNotGiven = new Set<string>();
          const rowsNotListed = new Set<string>();
          const rowsNotAnswered = new Set<string>();
          let applying: ReturnType<typeof workbookRowsApplying> | undefined;
          let rowExample: string | undefined;
          const readByOf = (
            said: Readonly<Record<string, unknown>>,
            cellRef: string,
            by: ResolvedWorkbookBasis,
          ) => {
            applying ??= workbookRowsApplying(by.rowKinds());
            rowExample ??= by.rowKinds().withFigures[0];
            return applying(said, cellRef);
          };
          const evidenceUnkept: EvidenceUnkeptResult[] = [];
          const heldTextOf = (sentence: Line): string =>
            sentence.inWorkbookCell ? sentence.text : sentence.said;
          const reported = new Set<number>();
          const landedResult = new Set<number>();
          const results = new Map<string, string>();
          let runPrevInvalid = prevInvalidByRun.get(effectiveRunKey);
          let unrepaired = unrepairedByRun.get(effectiveRunKey);
          let unkeptRun = unkeptByRun.get(effectiveRunKey);
          let marksBefore: ReturnType<typeof markedSentences> | null = null;
          const priorMarksOf = (sentence: Line): ReadonlyMap<string, string> => {
            marksBefore ??= markedSentences(blocks);
            return new Map(
              marksBefore
                .filter(
                  ({ element, from, to }) =>
                    element === sentence.element && from < sentence.to && to > sentence.from,
                )
                .map(({ check }) => [check.id, revisionOf(check)]),
            );
          };
          // A sentence one run repaired is a first refusal again in every other run: its count
          // goes with the marks it was counted against (#3961).
          const clearUnrepaired = (sentenceId: string) => {
            for (const [key, map] of unrepairedByRun) {
              if (map.get(sentenceId)?.mindId === mindId) {
                map.delete(sentenceId);
                if (map.size === 0) unrepairedByRun.delete(key);
                prevInvalidByRun.get(key)?.delete(sentenceId);
              }
            }
            unrepaired = unrepairedByRun.get(effectiveRunKey);
          };
          let readingBefore: ReturnType<typeof readingOf> | null = null;
          /**
           * A verdict that landed on the sentence since this run's first refusal of its evidence ends
           * the refusal: "stands" when it stands for the agent's reader, and lands; "stale" when it
           * needs a re-check for that reader, and stays on the Note while the sentence is asked for
           * again (#3961).
           */
          const newerVerdict = (
            id: string,
            sentence: Line,
            n: number,
          ): "stands" | "stale" | null => {
            const prior = unrepaired?.get(id);
            if (!prior) return null;
            marksBefore ??= markedSentences(blocks);
            if (!hasNewerSettledMark(marksBefore, sentence, prior.priorMarks)) return null;
            clearUnrepaired(id);
            runPrevInvalid?.delete(id);
            readingBefore ??= readingOf(blocks, scope.reader, skipped);
            const reading = readingBefore;
            const stands = hasNewerSettledMark(
              marksBefore,
              sentence,
              prior.priorMarks,
              (check) => reading.ofSentence(sentence, check).state !== "needs-recheck",
            );
            if (!stands) return "stale";
            landedResult.add(n);
            return "stands";
          };
          let marked = 0;
          const verdicts: CheckVerdictEntry[] = [];
          const writeUnkeptMark = (
            n: number,
            sentence: Line,
            id: string,
            mark: ClaimCheckAttributes,
            workbookItem: { sentenceIndex: number } | undefined,
            cite: EvidenceUnkeptResult["cite"],
            reason: string,
          ) => {
            const notCheckedMark = options.withResult(
              mark,
              {
                verdict: "not-checked",
                reason: "evidence-unkept",
                detail: null,
                versions: [],
                excluded: [],
              },
              at,
              blocks,
              mindId,
              sentence.said,
            );
            if (workbookItem) deleteCellSkips(sentence.blockId, workbookItem.sentenceIndex);
            markSentence(sentence.element, sentence.from, sentence.to, notCheckedMark);
            verdicts.push({ id, verdict: "not_checked" });
            marked++;
            landedResult.add(n);
            results.set(id, notCheckedMark.id);
            clearUnrepaired(id);
            runPrevInvalid?.delete(id);
            share?.unkept.add(id);
            if (!unkeptRun) {
              unkeptRun = { mindId, ids: new Set() };
              unkeptByRun.set(effectiveRunKey, unkeptRun);
              capMap(unkeptByRun);
            }
            unkeptRun.ids.add(id);
            evidenceUnkept.push({ n, cite, reason, ended: true });
          };

          type PlannedAction =
            | {
                kind: "unmark";
                each: JudgedSentence;
                sentence: Line;
                id: string;
              }
            | {
                kind: "unkept";
                each: JudgedSentence;
                sentence: Line;
                id: string;
                mark: ClaimCheckAttributes;
                workbookItem: { sentenceIndex: number } | undefined;
                cite: EvidenceUnkeptResult["cite"];
                reason: string;
              }
            | {
                kind: "mark";
                each: JudgedSentence;
                sentence: Line;
                id: string;
                mark: ClaimCheckAttributes;
                fullMark: ClaimCheckAttributes;
                result: ClaimCheckResult;
                workbookItem: { sentenceIndex: number } | undefined;
                givenChangeVal: ReturnType<typeof changeOf>;
                versions: RetainVersion[];
              };
          const planned: PlannedAction[] = [];

          for (const each of judged) {
            const index = numbers.indexOf(each.n);
            const sentence = index >= 0 ? sentences[index] : undefined;
            if (!sentence) {
              if (!missingNumbers.has(each.n)) unknownSet.add(each.n);
              continue;
            }
            if (reported.has(each.n)) continue;
            // In a shared check a sentence lands from the one task that holds it (#3946).
            if (share && share.held.get(lineId(sentence)) !== task) continue;
            const id = lineId(sentence);
            if (framingChanged.has(each.n)) {
              reported.add(each.n);
              changed.push(each.n);
              if (share && share.held.get(id) === task && share.held.delete(id)) share.left += 1;
              continue;
            }
            // A Supported or Contradicted result whose cites are unknown or point to a changed
            // Passage is never marked: it stays open so the agent can fetch fresh handles (#4040).
            if (
              each.evidenceProblem === "unknown-cite" ||
              each.evidenceProblem === "changed-cite"
            ) {
              if (each.evidenceProblem === "changed-cite") changedCitesSet.add(each.n);
              else unknownCitesSet.add(each.n);
              continue;
            }
            reported.add(each.n);
            unknownCitesSet.delete(each.n);
            changedCitesSet.delete(each.n);
            const { worked } = each;
            if (
              worked === null ||
              (worked?.ok &&
                !worked.backing.documentIds.every((docId) => scope.documentIds.has(docId)))
            ) {
              unconfirmed.push(each.n);
              runPrevInvalid?.delete(id);
              continue;
            }
            const decision = checkAnywayTracker.classify(
              effectiveRunKey,
              id,
              each,
              sentence.always,
              narrow,
              language,
            );
            if (decision.kind !== "judge") {
              if (decision.kind === "unmark") planned.push({ kind: "unmark", each, sentence, id });
              else {
                unconfirmed.push(each.n);
                if (decision.checkAnyway) checkAnywayRefused.push(each.n);
                runPrevInvalid?.delete(id);
              }
              continue;
            }
            const item = decision.entry;
            // A file cited by path is evidence for the sentence that cites it alone (#3509).
            const citesItself = new Set(sentence.cited.map((quote) => quote.documentId));
            const evidence = item.evidence.filter(
              (citation) =>
                scope.documentIds.has(citation.documentId) ||
                (citesItself.has(citation.documentId) && options.citedOutside(citation.documentId)),
            );
            const { item: confirmedItem, confirmedOtherwise } = confirmOutsideVerdict(
              item,
              each.otherwise,
              evidence,
            );
            const values =
              sentence.element.nodeName === CHART_NODE ? (sentence.figures ?? []) : null;
            const result = worked
              ? workedResult(
                  confirmedItem,
                  worked,
                  evidence,
                  sentence.said.length,
                  values,
                  libraryVersions,
                )
              : reportedResult(
                  confirmedItem,
                  evidence,
                  sentence.said.length,
                  values,
                  libraryVersions,
                );
            const workbookItem =
              sentence.inWorkbookCell && handoutEval
                ? handoutEval.items.get(
                    workbookItemKey(sentence.blockId, sentence.occurrence, sentence.text),
                  )
                : undefined;
            const workbookBasisHash = workbookItem?.basisHash;
            const readBy =
              workbookItem?.cellRef !== undefined && handoutEval && each.rowsApply
                ? readByOf(each.rowsApply, workbookItem.cellRef, handoutEval)
                : undefined;
            for (const row of readBy?.notGiven ?? []) rowsNotGiven.add(row);
            for (const row of readBy?.notListed ?? []) rowsNotListed.add(row);
            for (const row of readBy?.notAnswered ?? []) rowsNotAnswered.add(row);
            const mark = outsidePendingMark({
              id: narrowPendingId(sentence, narrow),
              request,
              agent,
              modelId: reportedModel,
              text: sentence.text,
              scope: scope.check.marked,
              checkedAt: at,
              judgedWith: verification
                ? {
                    file:
                      workbookBasisHash ??
                      judgedWithOf(sentence, verification, skipped, handoutEval, tableCache),
                    ...(workbookItem &&
                      handoutEval &&
                      readBy && {
                        rows: workbookReadBy(
                          workbookItem,
                          readBy.rows,
                          handoutEval.sheetRows(),
                          handoutEval.rowKinds(),
                        ),
                      }),
                  }
                : { framing: framing(sentence.element) },
            });
            const givenChangeVal = changeOf(confirmedItem, result, sentence.text, values !== null);
            const change =
              givenChangeVal && "change" in givenChangeVal ? givenChangeVal.change : null;
            const otherwise = otherwiseQuotesOf(result, confirmedOtherwise);
            const fullMark: ClaimCheckAttributes = {
              ...options.withResult(mark, result, at, blocks, mindId, sentence.said),
              ...(change && { change }),
              ...(otherwise.length > 0 && { otherwise }),
            };
            // Validate each result before ITS mark is written: one bad cite never blocks the rest (#3961).
            const badEvidence = rawEvidenceProblem(fullMark);
            if (badEvidence) {
              const repeated = runPrevInvalid?.get(id) === badEvidence.reason;
              const newer = repeated ? newerVerdict(id, sentence, each.n) : null;
              if (newer === "stands") continue;
              // After a verdict that needs a re-check for this reader, the refusal counts again
              // from the marks as they are now.
              if (repeated && newer === null) {
                planned.push({
                  kind: "unkept",
                  each,
                  sentence,
                  id,
                  mark,
                  workbookItem,
                  cite: badEvidence.cite,
                  reason: badEvidence.reason,
                });
              } else {
                if (!runPrevInvalid) {
                  runPrevInvalid = new Map();
                  prevInvalidByRun.set(effectiveRunKey, runPrevInvalid);
                  capMap(prevInvalidByRun);
                }
                runPrevInvalid.set(id, badEvidence.reason);
                if (!unrepaired) {
                  unrepaired = new Map();
                  unrepairedByRun.set(effectiveRunKey, unrepaired);
                  capMap(unrepairedByRun);
                }
                // A new reason restarts the count, not the marks a newer verdict is measured
                // against: those are the first unrepaired refusal's (#3961).
                unrepaired.set(id, {
                  mindId,
                  sentence: {
                    blockId: sentence.blockId,
                    occurrence: sentence.occurrence,
                    text: sentence.text,
                    said: sentence.said,
                  },
                  agent,
                  ...(reportedModel ? { modelId: reportedModel } : {}),
                  scope: scope.check.marked,
                  priorMarks: unrepaired.get(id)?.priorMarks ?? priorMarksOf(sentence),
                });
                unconfirmed.push(each.n);
                evidenceUnkept.push({
                  n: each.n,
                  cite: badEvidence.cite,
                  reason: badEvidence.reason,
                  ended: false,
                  text: heldTextOf(sentence),
                });
              }
              continue;
            }
            planned.push({
              kind: "mark",
              each,
              sentence,
              id,
              mark,
              fullMark,
              result,
              workbookItem,
              givenChangeVal,
              versions: retainedEvidenceOf(fullMark),
            });
          }

          // Keep evidence BEFORE writing any mark referencing it; if the combined retain fails,
          // keep per result so one failure lands only that sentence not-checked (#3961).
          const allVersions = planned.flatMap((item) =>
            item.kind === "mark" ? item.versions : [],
          );
          const batchKept =
            !options.keepEvidence || allVersions.length === 0
              ? true
              : options.keepEvidence(mindId, allVersions).ok;

          for (const item of planned) {
            if (item.kind === "unmark") {
              if (item.sentence.inWorkbookCell && handoutEval) {
                const basis = handoutEval.items.get(
                  workbookItemKey(
                    item.sentence.blockId,
                    item.sentence.occurrence,
                    item.sentence.text,
                  ),
                );
                if (basis) {
                  deleteCellSkips(item.sentence.blockId, basis.sentenceIndex);
                  addSkip(basis.skipKey);
                  const readBy =
                    basis.cellRef !== undefined && item.each.rowsApply
                      ? readByOf(item.each.rowsApply, basis.cellRef, handoutEval)
                      : undefined;
                  for (const row of readBy?.notGiven ?? []) rowsNotGiven.add(row);
                  for (const row of readBy?.notListed ?? []) rowsNotListed.add(row);
                  for (const row of readBy?.notAnswered ?? []) rowsNotAnswered.add(row);
                  if (readBy)
                    addSkip(
                      workbookSkipKey(
                        item.sentence.blockId,
                        basis.sentenceIndex,
                        workbookReadBy(
                          basis,
                          readBy.rows,
                          handoutEval.sheetRows(),
                          handoutEval.rowKinds(),
                        ),
                      ),
                    );
                }
              } else {
                addSkip(item.sentence.key);
              }
              unmarkSentence(
                item.sentence.element,
                item.sentence.from,
                item.sentence.to,
                "check-against-documents",
              );
              clearUnrepaired(item.id);
              runPrevInvalid?.delete(item.id);
              landedResult.add(item.each.n);
              verdicts.push({ id: item.id, verdict: "nothing_to_check" });
              continue;
            }
            if (item.kind === "unkept") {
              writeUnkeptMark(
                item.each.n,
                item.sentence,
                item.id,
                item.mark,
                item.workbookItem,
                item.cite,
                item.reason,
              );
              continue;
            }
            if (!batchKept && options.keepEvidence && item.versions.length > 0) {
              const keptOne = options.keepEvidence(mindId, item.versions);
              if (!keptOne.ok) {
                const newer = newerVerdict(item.id, item.sentence, item.each.n);
                if (newer === "stands") continue;
                if (newer === "stale") {
                  unconfirmed.push(item.each.n);
                  evidenceUnkept.push({
                    n: item.each.n,
                    cite: firstCiteOf(item.fullMark),
                    reason: keptOne.reason,
                    ended: false,
                    text: heldTextOf(item.sentence),
                  });
                  continue;
                }
                writeUnkeptMark(
                  item.each.n,
                  item.sentence,
                  item.id,
                  item.mark,
                  item.workbookItem,
                  firstCiteOf(item.fullMark),
                  keptOne.reason,
                );
                continue;
              }
            }
            if (
              item.result.verdict === "not-checked" &&
              item.result.reason !== "library-unsettled" &&
              item.result.reason !== "rows-cut"
            ) {
              unconfirmed.push(item.each.n);
            }
            if (
              explainAsked &&
              !explainAsked.has(item.id) &&
              item.result.verdict !== "not-checked" &&
              inOtherLanguage(item.each.explanation, language)
            ) {
              explainAsked.add(item.id);
              explainAgain.push(item.each.n);
              explainAgainTexts.push({ n: item.each.n, text: heldTextOf(item.sentence) });
            }
            if (item.givenChangeVal && "notKept" in item.givenChangeVal) {
              changesNotKept.push({
                n: item.each.n,
                why: item.givenChangeVal.notKept,
                text: heldTextOf(item.sentence),
              });
            }
            if (item.workbookItem)
              deleteCellSkips(item.sentence.blockId, item.workbookItem.sentenceIndex);
            markSentence(
              item.sentence.element,
              item.sentence.from,
              item.sentence.to,
              item.fullMark,
            );
            marked++;
            verdicts.push({ id: item.id, verdict: verdictKindOf(item.result) });
            landedResult.add(item.each.n);
            results.set(item.id, item.fullMark.id);
            clearUnrepaired(item.id);
            runPrevInvalid?.delete(item.id);
          }

          if (marked > 0)
            recordOutsideMeta(
              blocks,
              request,
              sessionReadIds,
              options.unread?.(scope.check.wanted),
            );

          if (runPrevInvalid && runPrevInvalid.size === 0) prevInvalidByRun.delete(effectiveRunKey);
          if (unrepaired && unrepaired.size === 0) unrepairedByRun.delete(effectiveRunKey);
          if (kept?.mindId === mindId) {
            for (const n of landedResult) kept.landedNs.add(n);
          }
          const unreported = sentences.flatMap((sentence, index) => {
            const n = numberOf(index);
            if (reported.has(n) || (share && share.held.get(lineId(sentence)) !== task)) return [];
            if (kept?.mindId === mindId && kept.every) return kept.landedNs.has(n) ? [] : [n];
            return openIds.has(lineId(sentence)) ? [n] : [];
          });
          const unknown = [...unknownSet].sort((a, b) => a - b);
          const unknownCites = [...unknownCitesSet].sort((a, b) => a - b);
          const changedCites = [...changedCitesSet].sort((a, b) => a - b);
          const notStanding = new Set<number>([
            ...unconfirmed,
            ...changed,
            ...explainAgain,
            ...evidenceUnkept.filter((each) => !each.ended).map((each) => each.n),
          ]);
          for (const [index, sentence] of sentences.entries()) {
            if (!share) continue;
            const n = numberOf(index);
            const id = lineId(sentence);
            if (landedResult.has(n)) {
              share.landed.add(id);
              if (!notStanding.has(n)) share.landedResults.set(id, results.get(id) ?? null);
            } else if (
              framingChanged.has(n) &&
              share.held.get(id) === task &&
              share.held.delete(id)
            ) {
              share.left += 1;
            }
          }
          fileCheck = verification !== null;
          if (!fileCheck) {
            // A shared check's record is the check's, not one report's: each of its sentences with no
            // result yet is still to check, held by another run, given back or never drawn (#3946).
            const ofCheck = share
              ? lines.flatMap((sentence) =>
                  share.all.has(lineId(sentence))
                    ? [{ sentence, done: share.landed.has(lineId(sentence)) }]
                    : [],
                )
              : sentences.map((sentence, index) => ({
                  sentence,
                  done: landedResult.has(numberOf(index)),
                }));
            for (const { sentence, done } of ofCheck) {
              const id = lineId(sentence);
              taskSentenceIds.add(id);
              if (done) landedSentenceIds.add(id);
              for (const blockId of blockIdsOf(sentence.element)) taskBlockIds.add(blockId);
            }
          }
          return {
            ok: true,
            value: {
              marked,
              request,
              verdicts,
              unconfirmed,
              ...(checkAnywayRefused.length > 0 && { checkAnywayRefused }),
              unreported,
              changed,
              ...(unknownCites.length > 0 && { unknownCites }),
              ...(changedCites.length > 0 && { changedCites }),
              unknown,
              changesNotKept,
              rowsNotGiven: [...rowsNotGiven],
              rowsNotListed: [...rowsNotListed],
              rowsNotAnswered: [...rowsNotAnswered],
              ...(rowsNotGiven.size > 0 && rowExample !== undefined && { rowExample }),
              explainIn:
                language !== null && explainAgain.length > 0
                  ? { language, sentences: explainAgain, texts: explainAgainTexts }
                  : null,
              evidenceUnkept,
              results,
              ...(kept?.mindId === mindId && kept.every && { again: true }),
            },
          };
        });
        if (!landed.ok) return landed;
        if (!read) return landed;
        const { verification, lines } = read;
        const resolvedAfter = read.resolveBasis(skipped);
        const keys =
          resolvedAfter && resolvedAfter.validSkipKeys.size > 0
            ? new Set([...read.staticKeys(), ...resolvedAfter.validSkipKeys])
            : read.staticKeys();
        const {
          sentences,
          pendingUnmarkedKeys,
          unsettledTaskKeys,
          unsettledTaskBlockIds,
          uncoveredAiBlockIds,
          uncoveredAiOwnBlockIds,
          remainingUnmarkedBlockIds,
        } = content.read(mindId, (blocks) => {
          const marksAfter = markedSentences(blocks);
          const pendingKeys = new Set<string>();
          const unsettledKeys = new Set<string>();
          const unsettledBlocks = new Set<string>();
          const uncoveredAiBlocks = new Set<string>();
          const uncoveredAiOwnBlocks = new Set<string>();
          const remainingIds = new Set<string>();
          if (verification === null) {
            const marksByEl = new Map<Y.XmlElement, typeof marksAfter>();
            for (const mark of marksAfter) {
              const list = marksByEl.get(mark.element);
              if (list) list.push(mark);
              else marksByEl.set(mark.element, [mark]);
            }
            const readingAfter = readingOf(blocks, scope.reader);
            const outsideNotChecked = (sentence: Line) =>
              (marksByEl.get(sentence.element) ?? []).some(
                ({ from, to, check }) =>
                  from < sentence.to &&
                  to > sentence.from &&
                  check.text === sentence.text &&
                  check.outside === true &&
                  check.state === "not-checked" &&
                  readingAfter.ofSentence(sentence, check).state !== "needs-recheck",
              );
            const verifiedAfter = share
              ? shareStanding.verifiedFor(share, blocks, skipped, scope.reader)
              : null;
            for (const sentence of pending(
              blocks,
              lines,
              skipped,
              scope.reader,
              undefined,
              verifiedAfter,
            )) {
              if (!needsCheck(sentence, sentence.always) || outsideNotChecked(sentence)) continue;
              pendingKeys.add(sentence.key);
              const blockIds = blockIdsOf(sentence.element);
              for (const id of blockIds) remainingIds.add(id);
              const id = lineId(sentence);
              if (taskSentenceIds.has(id)) {
                if (!landedSentenceIds.has(id)) {
                  unsettledKeys.add(sentence.key);
                  for (const blockId of blockIds) unsettledBlocks.add(blockId);
                }
              } else if (hasAiText(blocks, sentence)) {
                for (const blockId of blockIds) uncoveredAiBlocks.add(blockId);
                if (!inAnswerBlock(sentence.element) && sentence.blockId !== "") {
                  uncoveredAiOwnBlocks.add(sentence.blockId);
                }
              }
            }
          }
          return {
            sentences: marksAfter.length,
            pendingUnmarkedKeys: pendingKeys,
            unsettledTaskKeys: [...unsettledKeys],
            unsettledTaskBlockIds: unsettledBlocks,
            uncoveredAiBlockIds: uncoveredAiBlocks,
            uncoveredAiOwnBlockIds: uncoveredAiOwnBlocks,
            remainingUnmarkedBlockIds: remainingIds,
          };
        });
        content.editSettings(mindId, (settings) =>
          updateOutsideMindCheck(settings, {
            narrow,
            ...(narrow && { taskKeys: new Set(drawn.map((each) => each.key)) }),
            fileCheck,
            at,
            sentences,
            skipped,
            keys,
            pendingUnmarkedKeys,
            unsettledTaskKeys,
            taskBlockIds,
            unsettledTaskBlockIds,
            uncoveredAiBlockIds,
            remainingUnmarkedBlockIds,
            uncoveredAiOwnBlockIds,
          }),
        );
        // As `task` would read the Note next: with the skips just written, and without what this
        // run ended unkept.
        const skippedNow = new Set([...skipped].filter((key) => keys.has(key)));
        const resolvedNow =
          skippedNow.size !== skipped.size ? read.resolveBasis(skippedNow) : resolvedAfter;
        const notEnded = (each: Line) => {
          const ended = runKey !== undefined ? unkeptByRun.get(runKey) : undefined;
          return !(ended?.mindId === mindId && ended.ids.has(lineId(each)));
        };
        return {
          ok: true,
          value: {
            ...landed.value,
            left: {
              pending: () =>
                content.read(mindId, (blocks) => {
                  const verifiedNow = share
                    ? shareStanding.verifiedFor(share, blocks, skippedNow, scope.reader)
                    : null;
                  const open = isPending(
                    blocks,
                    skippedNow,
                    scope.reader,
                    resolvedNow,
                    verifiedNow,
                  );
                  const left = (each: Line) =>
                    isNarrowLine(each, narrow) && open(each) && notEnded(each);
                  // Sentences are drawn in the Note's order: what is left is most likely after these.
                  const last = drawn.at(-1);
                  const after = last ? lines.indexOf(last) + 1 : 0;
                  return lines.slice(after).some(left) || lines.slice(0, after).some(left);
                }),
              unskipped: () =>
                lines
                  .filter((e) => !isLineSkipped(e, skippedNow, resolvedNow, narrow) && notEnded(e))
                  .map(lineId),
            },
          },
        };
      });
      if (result.ok) {
        try {
          options.retainEvidence(mindId);
        } catch (error) {
          options.onRetainError?.(mindId, error);
        }
      }
      return result;
    },

    /**
     * Marks any sentences still awaiting repair from unretainable evidence as not checked when a
     * check ends, and returns how many sentences ended with unkept evidence in this check (#3961).
     */
    finalizeUnkept(mindId: string, share?: CheckShare, runKey?: string): number {
      const isPrefix = runKey?.endsWith(":") ?? false;
      const allRunKeys = () => [
        ...new Set([...unrepairedByRun.keys(), ...unkeptByRun.keys(), ...prevInvalidByRun.keys()]),
      ];
      const keys =
        runKey === undefined
          ? allRunKeys()
          : isPrefix
            ? allRunKeys().filter((key) => key.startsWith(runKey))
            : [runKey];
      const pendingEntries: PendingUnkept[] = [];
      const seenIds = new Set<string>();
      for (const key of keys) {
        const entries = unrepairedByRun.get(key);
        let touched = false;
        if (entries) {
          for (const [id, entry] of entries) {
            if (entry.mindId !== mindId) continue;
            touched = true;
            entries.delete(id);
            if (!seenIds.has(id) && !share?.landed.has(id)) {
              seenIds.add(id);
              pendingEntries.push(entry);
            }
          }
          if (entries.size === 0) unrepairedByRun.delete(key);
        }
        if (touched || runKey !== undefined) prevInvalidByRun.delete(key);
      }
      const partyUnkept = new Set<string>();
      for (const key of keys) {
        const ended = unkeptByRun.get(key);
        if (!ended || ended.mindId !== mindId) continue;
        for (const id of ended.ids) partyUnkept.add(id);
        unkeptByRun.delete(key);
      }
      if (pendingEntries.length === 0) return partyUnkept.size;
      const at = options.now().toISOString();
      const request = randomUUID();
      let newlyMarked = 0;
      const skipped = skippedOf(mindId);
      content.edit(mindId, (blocks) => {
        const note = noteReadOf(blocks);
        const { verification, lines, tableCache } = note;
        const existingMarks = markedSentences(blocks);
        const resolvedBasis = resolvedIn(note, skipped);
        for (const entry of pendingEntries) {
          const sentence = lines.find(
            (candidate) =>
              candidate.blockId === entry.sentence.blockId &&
              candidate.occurrence === entry.sentence.occurrence &&
              candidate.text === entry.sentence.text &&
              candidate.said === entry.sentence.said,
          );
          if (!sentence) continue;
          if (hasNewerSettledMark(existingMarks, sentence, entry.priorMarks)) continue;
          const id = lineId(sentence);
          const mark = outsidePendingMark({
            id: randomUUID(),
            request,
            agent: entry.agent,
            modelId: entry.modelId,
            text: sentence.text,
            scope: entry.scope,
            checkedAt: at,
            ...(verification && {
              judgedWith: {
                file: judgedWithOf(sentence, verification, skipped, resolvedBasis, tableCache),
              },
            }),
          });
          const full = options.withResult(
            mark,
            {
              verdict: "not-checked",
              reason: "evidence-unkept",
              detail: null,
              versions: [],
              excluded: [],
            },
            at,
            blocks,
            mindId,
            sentence.said,
          );
          markSentence(sentence.element, sentence.from, sentence.to, full);
          share?.landed.add(id);
          share?.landedResults.set(id, full.id);
          share?.unkept.add(id);
          partyUnkept.add(id);
          newlyMarked++;
        }
      });
      if (newlyMarked > 0) {
        try {
          options.retainEvidence(mindId);
        } catch (error) {
          options.onRetainError?.(mindId, error);
        }
      }
      return partyUnkept.size;
    },

    /** Clears refusal history for an ended or abandoned run so it never counts against a later one. */
    clearRun(runKey: string): void {
      prevInvalidByRun.delete(runKey);
      unrepairedByRun.delete(runKey);
      unkeptByRun.delete(runKey);
    },
  };
}
