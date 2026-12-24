import type { AnalysisFigureRows } from "../../shared/analysis";
import type { AnalysisTableColumn } from "../../shared/analysisTables";
import type { ClaimCheckShown } from "../../shared/claimChecks";
import type { FigureFooting } from "../../shared/figureFooting";
import type { Figure } from "../../shared/figures";
import type { ClaimCheckFailure } from "../answers/checks/claimFailureTypes";
import type { ClaimChange, ClaimCorrection, GivenVerdict } from "../answers/checks/verdictWords";
import type {
  ClaimPartJudgmentKey,
  FigureScheduleModel,
  FigureScheduleReason,
} from "../chatModelNames";
import type { CitationAttributes } from "./citationRecords";
import type {
  CheckedVersion,
  ClaimCheckAction,
  ClaimFirstReading,
  ClaimPartCoverage,
  ClaimPartPlan,
  ClaimReadDocument,
  ClaimVerdict,
  LeftOutDocument,
  RecordCiteResult,
  UnsupportedReason,
} from "./editActions";
import type { CalculatedFigureAttributes, Citation, FigureInput } from "./figures";
import type {
  CheckWorking,
  ClaimCalculation,
  ClaimCheckScope,
  FigureSourceFooting,
  JudgedWith,
  TextStretch,
  WholeRead,
} from "./mindChecks";
import type { SignOffNow } from "./minds";
import type { RetainedFigureAnalysis } from "./mindToolCalls";

export type FigureLocator =
  | ({ kind: "text" } & TextStretch)
  | { kind: "chart"; blockId: string; row: number; series: number };

export interface CheckFigure {
  id: string;
  locator: FigureLocator;
  reading: Figure;
  calculated: CalculatedFigureAttributes | null;
  context?: string;
  label?: string;
  /**
   * Every line of the Note that states a scale, currency or percent its digits may be in, each
   * whole (#2864): its section's, above and below it, the headings it is under and the Note's
   * opening lines. Sent with a check, never kept with its result.
   */
  unitLines?: string;
  /**
   * An Analysis's figure, as the Note keeps its run (#2378): whether IncarnaMind worked it out
   * again to the same number, and what the Analysis read. A check decides it from this alone.
   */
  analysisRecord?: {
    recalculated: boolean;
    citations: Citation[];
    /** What the Analysis called it, and the rows of the input it was worked out from. */
    label?: string;
    of?: AnalysisFigureRows | null;
    /** The Analysis's own words for its input, its columns and the figure's unit. */
    vocabulary?: string[];
    /** The figure's own unit as the Analysis gave it; null for a plain number. */
    unit?: string | null;
    /** The heading above the sentence, which may state a scale or unit for its numbers. */
    heading?: string;
    /**
     * The lines above the sentence in its section and every heading it is under, nearest first,
     * that state a scale, currency or percent, which a reader takes for its numbers too (#2544).
     */
    above?: string;
  };
}

export interface FigureFinding extends CheckFigure {
  /** An Analysis's figure the claim judge read its sentence as naming, as its label and rule say (#2378). */
  named?: true;
  /**
   * The unit its source's Document states, as the Document writes it ("GBP million"), that a
   * figure written as bare digits was read in (#2864); absent when it wasn't.
   */
  statedUnit?: string;
  sourceInput: FigureInput | null;
  source?: Citation | null;
  roundedFrom: number | null;
  /** Note minus Source, in base units. */
  difference: number | null;
  footing: (FigureFooting & { axis: "row" | "column" })[];
  sourceFooting?: FigureSourceFooting[];
}

/** A part keeps the model and time that judged it: checking another part again changes neither (#1667). */
export interface ClaimCheckPart
  extends ClaimPartPlan,
    Partial<Pick<ClaimCheckBasis, "checkedAt" | "providerId" | "modelId" | "agent">> {
  verdict: ClaimVerdict | "not-checked" | "checking" | null;
  kept?: true;
  /**
   * An opinion part left out of a sentence the assistant wrote, as the Note held it when its check
   * landed (#3019): it counts as not checked, so the sentence never reads Supported. Its own row
   * still reads left out, and Check anyway judges it as any part.
   */
  byAssistant?: true;
  /**
   * The decision model's first reading of the part (#3118). It stays once the AI model has
   * judged the part, as the record of what was read first, and on a part whose check never ended.
   */
  firstReading?: ClaimFirstReading;
  /**
   * A decision model's verdict that rests on the Passage its deciding Citation is in, not on that
   * Citation's line (#3118): the line, asked about alone, doesn't pass what a Passage alone must,
   * or is longer than a check stores. The line only places the Passage in its Document; it isn't
   * shown as a quote, and the part says nothing in `says`.
   */
  restsOnPassage?: true;
  /**
   * A verdict that rests on every one of its quotes, none of them deciding it before another: an
   * outside agent's, which names its quotes and not which one decides (#3587). Its card shows them
   * all.
   */
  restsOnEveryQuote?: true;
  figures?: ClaimPartFigure[];
  remainder?: ClaimPartJudgment | null;
  evidence: CitationAttributes[];
  decidingEvidence?: number | null;
  says: string | null;
  unsupported: UnsupportedReason | null;
  calculation: ClaimCalculation | null;
  /** The working its verdict rests on, where the check worked its figure out over a data file's rows. */
  working?: CheckWorking;
  reason: ClaimCheckFailure | null;
  detail: string | null;
  /** Document id behind an `outside-scope` detail name, so exports can gate it under a wall (#4050). */
  detailDocumentId?: string;
  versions: CheckedVersion[];
  excluded: LeftOutDocument[];
  citedCaseUnchecked: boolean;
  citedCaseFound: boolean;
  coverage?: ClaimPartCoverage;
  /** The Documents read whole to decide this part's absence (#1443): what backs it in place of a quote. */
  readDocuments?: readonly ClaimReadDocument[];
  /**
   * Document ids of Passages the check read and found for this Part beyond those stored on its
   * evidence (ids only, no text, #4050). Absent on older marks or when every read Document is
   * already stored on the Part's evidence.
   */
  readBeyondEvidence?: readonly string[];
  /**
   * For "supported": the Document's own line that says which currency a bare "$" in the part is,
   * and where it is (#2226).
   */
  currencyClause?: string;
  /**
   * For "contradicted": the Document's wording for the part, `from` occurring exactly once in the
   * part's own words.
   */
  correction?: ClaimCorrection;
  /**
   * For "supported" and "contradicted": the check's one line of working, where no Passage states
   * the part as it stands and it follows from what they state (#3322). Absent when one states it.
   */
  workedOut?: string;
}

export type ClaimPartJudgment = (
  | ClaimJudgment
  | {
      verdict: "checking";
      versions: CheckedVersion[];
      excluded: LeftOutDocument[];
      kept?: true;
    }
) &
  Partial<Pick<ClaimCheckBasis, ClaimPartJudgmentKey>>;

export type ClaimPartFigure = FigureFinding & { result: ClaimPartJudgment };

/** What one claim check found: the claim-check function's result (`checkClaim`). */
export type ClaimJudgment =
  | {
      verdict: ClaimVerdict;
      kept?: true;
      parts?: ClaimCheckPart[];
      /**
       * For "supported" and "contradicted": the Passage that decides it, as a
       * Citation whose quote the Citation check found; for a figure worked out,
       * its first input's. For "unsupported": null, or the nearest line when it
       * states another value for the very thing the sentence says: "the
       * Documents say something different" (#770).
       */
      evidence: Citation | null;
      /** A finally confirmed contradiction's exact replacement choices; absent for every other result. */
      correction?: ClaimCorrection;
      /** For "supported" and "contradicted": what the Document says, in one plain sentence. */
      says: string | null;
      /** For "unsupported": why. Null for the other verdicts. */
      unsupported: UnsupportedReason | null;
      /** A figure worked out that decided it; null when a Passage did. */
      calculation: ClaimCalculation | null;
      /** The working it rests on, where the check worked its figure out over a data file's rows. */
      working?: CheckWorking;
      /**
       * For "supported" and "contradicted": the check's one line of working, where no Passage
       * states the sentence as it stands and it follows from what they state (a sum, a comparison,
       * a step of plain logic). Absent when a Passage states it (#3322).
       */
      workedOut?: string;
      /**
       * The sentence cites a court decision that none of the Documents holds: the citation itself
       * isn't checked, whatever else backs the sentence.
       */
      citedCaseUnchecked: boolean;
      /** The Passage that decides it is in the opinion of the court decision it cites, among the Documents. */
      citedCaseFound: boolean;
      /** The versions of the Documents it read, each once. */
      versions: CheckedVersion[];
      excluded: LeftOutDocument[];
      recordCites?: RecordCiteResult[];
      /** Documents read whole to decide an absence sentence, with every Location read. */
      readDocuments?: readonly ClaimReadDocument[];
      /** Document ids of Passages read and found for this judgment beyond its stored evidence (#4050). */
      readBeyondEvidence?: readonly string[];
      /** Quotes it also gave that its scan was unsure of a word of, shown beside it (#4346). */
      scanQuotes?: CitationAttributes[];
    }
  | {
      verdict: "not-checked";
      kept?: true;
      parts?: ClaimCheckPart[];
      reason: ClaimCheckFailure;
      /** "failed": the provider's message. */
      detail: string | null;
      /** Document id behind an `outside-scope` detail name, so exports can gate it under a wall (#4050). */
      detailDocumentId?: string;
      /** Located quote or page for an `unsure-word` or `no-text` check (#4346). */
      evidence?: Citation | null;
      /** `unsure-word`: the verdict given on the quotes, shown once the User confirms the page. */
      given?: GivenVerdict;
      /** `unsure-word`: the other quotes the scan was unsure of a word of, beside `evidence`. */
      scanQuotes?: CitationAttributes[];
      versions: CheckedVersion[];
      excluded: LeftOutDocument[];
      recordCites?: RecordCiteResult[];
      /** Documents read whole before the outcome, when an absence check needed them. */
      readDocuments?: readonly ClaimReadDocument[];
      /** Document ids of Passages read and found for this judgment beyond its stored evidence (#4050). */
      readBeyondEvidence?: readonly string[];
    };

/**
 * A figure as written, and what the figures it is made of come to, written alike: the rows above a
 * total (#2994), a quantity and a price, or a tax's rate and the total it is on (#5150).
 */
export interface CheckedSum {
  column: string;
  says: string;
  adds: string;
  /** They differ, and the User's own AI said the figure is meant to be exactly that. */
  differs?: true;
  /** How it is worked out, "30 × 64.00"; absent for a total of the rows above it. */
  of?: string;
  /** `says` is an amount in words, in figures; `adds` is the total it is of. */
  words?: true;
  /**
   * They agree, the User's own AI said the figure is meant to be exactly that, and the line says
   * nothing else, so it needs no source.
   */
  meant?: true;
}

/**
 * A sentence's check, as its `CLAIM_CHECK_MARK` stores it in the Mind: the
 * result and what it was made from, so it is known to need a re-check once
 * the sentence, a Document it read or the Mind's Folder changes.
 */
export interface ClaimCheckBasis {
  /** The result's random UUID: checking the sentence again gives it a new one. */
  id: string;
  /** The `checkSentences` request that made it. A "checking" mark of a request that ended was stopped. */
  request: string;
  action: ClaimCheckAction;
  state: "checking" | ClaimVerdict | "not-checked";
  parts?: ClaimCheckPart[];
  /** "not-checked": why. */
  reason: ClaimCheckFailure | null;
  /** "failed": the provider's message. */
  detail: string | null;
  /** Document id behind an `outside-scope` detail name, so exports can gate it under a wall (#4050). */
  detailDocumentId?: string;
  /** The model that checked it; null on a mark made before it was kept. */
  providerId: string | null;
  modelId: string | null;
  /** The User's own AI program that checked it (e.g. "Claude Code"); absent on older marks (#4303). */
  agent?: string | null;
  /** The sentence as checked; part ranges index this exact text. */
  text: string;
  /**
   * `text` with its raised and lowered digits as such, as the check was asked it, where it has any
   * (#5040): 10² is "102" in `text`. A result without it was asked about the plain digits.
   */
  raised?: string;
  /** "supported" and "contradicted": the Passage that decides it, as a Citation found. */
  evidence: CitationAttributes | null;
  /** A confirmed contradiction's correction; absent for every other result. */
  correction?: ClaimCorrection;
  /**
   * The change the User's own AI gave with a verdict that needs a look (#3715): its words in place
   * of `replace`, which occurs exactly once in the sentence as asked (`raised`, else `text`).
   * Absent for every other result.
   */
  change?: ClaimChange;
  /**
   * The quotes of its Citations that the User's own AI said say otherwise than the sentence, as
   * the Citations hold them (#3715); the others say so. Absent where it named none.
   */
  otherwise?: string[];
  /**
   * Confirmed older-Document quotes that a newer dated Document replaced on a supported mark
   * (#4376). Absent where none were confirmed.
   */
  replaced?: CitationAttributes[];
  /** "not-checked" for `unsure-word`: the verdict given, shown once the User confirms the page (#4346). */
  given?: GivenVerdict;
  /**
   * Quotes the scan was unsure of a word of (#4346): beside `evidence` on an `unsure-word` mark,
   * and beside the quotes a verdict stands on when those back it alone.
   */
  scanQuotes?: CitationAttributes[];
  /** What the rows above its totals add to, as the check found them (#2994). */
  sums?: CheckedSum[];
  /** "supported" and "contradicted": what the Document says, in one plain sentence. */
  says: string | null;
  /** "unsupported": why. */
  unsupported: UnsupportedReason | null;
  /** A figure worked out that decided it; null when a Passage did. */
  calculation: ClaimCalculation | null;
  citedCaseUnchecked: boolean;
  citedCaseFound: boolean;
  scope: ClaimCheckScope;
  versions: CheckedVersion[];
  excluded: LeftOutDocument[];
  /** The individual record cites checked in this sentence, when it has any. */
  recordCites?: RecordCiteResult[];
  /** Documents read whole to decide an absence sentence, with every Location read. */
  readDocuments?: readonly ClaimReadDocument[];
  /** When it was checked, or started. ISO 8601, UTC. */
  checkedAt: string;
  /**
   * The User keeps the sentence as their own view (#1111): while its words
   * stay as they were checked, it isn't shown, counted or checked again.
   */
  kept?: true;
  /** "check-against-document": how much of the picked Document or Folder was read. */
  read?: WholeRead;
  /** The Answer a carried check came from (#2313); absent for a check the Note ran itself. */
  fromAnswer?: string;
  /**
   * Extra Document ids read when a carried check (`fromAnswer`) wrote its verdict, beyond
   * `versions` (#4050). An empty array confirms the batch read set was tracked with no extra ids;
   * absent on older carried marks written before batch read tracking.
   */
  readBeyondEvidence?: string[];
  /**
   * A carried check whose judgement read only the sentence's Citations (#2809): its card names
   * them, never a scope the check didn't search.
   */
  citedOnly?: true;
  /** Checked by an outside agent (`check_mind`) under its scoped grant (#2525). */
  outside?: true;
  /**
   * What the result was judged with beyond the sentence's own words, by kind (`JudgedWith`): read
   * against the line as it is now, a reading that knows it says whether the result still stands
   * there. Absent on a check that kept none, as on one made before #3986, which stands until its
   * next check records it.
   */
  judgedWith?: JudgedWith;
}

export interface OpinionSentence {
  id: string;
  blockId: string;
  text: string;
  occurrence: number;
  parts: ClaimCheckPart[];
}

export interface FigureScheduleRow extends FigureFinding {
  number: number;
  /**
   * An Analysis's own table (#2378), one row however many cells it has: its caption and each column
   * of numbers, which open under the row. Its `reading` is its caption's, which holds no figure.
   */
  analysisTable?: { title: string; columns: AnalysisTableColumn[] };
  sentence: TextStretch | null;
  shown: ClaimCheckShown;
  reason: FigureScheduleReason | null;
  sourceValue: number | null;
  sourceShown: string | null;
  checkedAt: string | null;
  model: FigureScheduleModel | null;
  /** A Citation already follows the figure in the note, so Add as Citation has nothing to add. */
  cited: boolean;
  /** The User's own check of it (#1933), apart from IncarnaMind's. */
  signOff: SignOffNow | null;
  place: {
    heading: string | null;
    paragraph: number;
    table?: { row: number; column: number; rowLabel: string; columnLabel: string };
    chart?: { rowLabel: string; seriesLabel: string };
  };
}

export interface FigureSchedule {
  analyses: RetainedFigureAnalysis[];
  mindId: string;
  name: string;
  /** Fingerprint of the exact Note state used for this projection, including deletions. */
  basis: string;
  rows: FigureScheduleRow[];
  counts: {
    total: number;
    supported: number;
    needsLook: number;
    notChecked: number;
    checking: number;
    kept: number;
    ownViews: number;
    worksOut: number;
  };
  checkedAt: string | null;
  model: FigureScheduleModel | null;
  progress: { done: number; total: number } | null;
}

/**
 * A Figure schedule as a change to one the caller holds (`since`, that one's `token`): its rows
 * `from` to `to` give way to `rows`. With no `since`, `rows` are all of them.
 */
/**
 * What each result of a Note that keeps what it was judged with (`ClaimCheckBasis.judgedWith`)
 * would be judged with now, by the result's id, read at the Note's fingerprint `basis`
 * (`fingerprintOfMind`), of each kind the result recorded. The core works it out from the Note, a
 * deck's slides and a table's headings, and the window reads each result with it, as the core
 * does (#3455).
 */
export interface JudgedWithNow {
  mindId: string;
  basis: string;
  lines: Record<string, JudgedWith>;
}

export interface FigureScheduleChange extends Omit<FigureSchedule, "rows"> {
  /** Names this schedule, for asking for the next as a change to it. */
  token: string;
  since: string | null;
  from: number;
  to: number;
  /** How many paragraphs the rows after `to` moved down; their numbers move with `rows`. */
  shift: number;
  rows: FigureScheduleRow[];
}

export type FigureCheckResult = FigureFinding & { result: ClaimJudgment };
