import type { Yours } from "../../shared/commands";
import type { ChatModelChoice } from "./accounts";
import type {
  CheckFigure,
  ClaimCheckBasis,
  ClaimJudgment,
  FigureCheckResult,
  FigureFinding,
} from "./claimChecks";
import type { CitationSupport, SearchScope } from "./comparison";
import type { ProviderError } from "./consent";
import type { CheckedDocument } from "./documents";
import type { CitedQuote } from "./editActions";
import type { AnswerAnalysis, Citation, MarkedFigure } from "./figures";
import type { AnswerPhase, AnswerPlace } from "./mindChecks";
import type { AnswerToolCall } from "./mindToolCalls";

export type ClaimCheckResult = ClaimJudgment & {
  figures?: FigureCheckResult[];
  /** Undefined is a missing decomposition; null explicitly means no other assertion. */
  remainder?: ClaimJudgment | null;
  /**
   * For "supported": the Document's own line that says which currency a bare "$" in the claim is,
   * and where it is (#2226).
   */
  currencyClause?: string | null;
};

/** What the claim-check function checks (`checkClaim`). */
export interface CheckClaimInput {
  /** The sentence, or claim, to check: the User's own words. */
  claim: string;
  figures?: CheckFigure[];
  /** The paragraph it is in and what stands above it, for what it is about and what its words refer to. */
  context?: string;
  /** What the sentence already cites, for Check against Documents. */
  cited?: CitedQuote[];
  /** Where to look. None: every Document. */
  scope?: SearchScope | null;
  /**
   * The Mind being checked, whose own snapshot is never its evidence (#335), and whose record of
   * AI use holds the check.
   */
  mindId?: string;
  /** The document being checked, which is never its own evidence (#97). */
  checked?: CheckedDocument;
  /** The model to check with; none, or null, the default chat model. */
  model?: ChatModelChoice | null;
}

export interface FigureCheckAttributes extends ClaimCheckBasis, FigureFinding {}

export interface ClaimCheckAttributes extends ClaimCheckBasis {
  figures?: FigureCheckAttributes[];
  remainder?: ClaimCheckBasis | null;
}

/** An Answer being written moved to another phase. */
export interface AnswerPhaseEvent extends AnswerPlace {
  answerId: string;
  phase: AnswerPhase;
}

/**
 * More of the model's reasoning, as its provider summarized it (#391): only
 * from a provider whose reasoning is a summary (`AnswerSteps.reasoning`),
 * never raw chain of thought.
 */
export interface AnswerReasoning extends AnswerPlace {
  answerId: string;
  text: string;
}

/**
 * How an Answer in a conversation was reached, beside its Tool calls and
 * Citations (#391). Times are ISO 8601, UTC.
 */
/**
 * A sentence of an Answer in the assistant that its model didn't cite, which the Answer's own
 * judgement found the Passages it read don't back (#3410): it is marked where it stands.
 */
export interface UncitedCheck {
  /** The sentence's words, without its Markdown. */
  sentence: string;
  check: "unsupported" | "contradicted";
  /** What the Passages say about it, in one plain sentence. */
  verdict: string | null;
  /** When it was judged (ISO 8601). */
  judgedAt: string;
}

export const SHARED_SCREEN_USES = ["text", "picture", "no-vision", "limit", "budget"] as const;

export type SharedScreenUse = (typeof SHARED_SCREEN_USES)[number];

/**
 * What an Answer covered of the Documents in scope, when not all of them: the
 * main few the Question asked for ("main"), the largest of more than one
 * summary covers well ("largest"), or the one Document it read by a name the
 * Question gives that other Documents' names or titles have too ("named",
 * #1512); by name as they were then. `rest`: the others' ids, which a second
 * Question can be asked from: for "named", the others the name fits.
 */
export interface AnswerCoverage {
  kind: "main" | "largest" | "named";
  used: { id: string; name: string }[];
  rest: string[];
}

/**
 * The changes an Answer's reply can say it made to a Mind: made one,
 * added text to one, changed text in one, or removed or replaced text in one.
 */
export const CLAIMED_CHANGES = ["made", "added", "changed", "removed"] as const;

export type ClaimedChange = (typeof CLAIMED_CHANGES)[number];

/**
 * What an Answer's reply can say it did in the app (#2407): changed one of what only the User
 * changes, named so that it never reads as done, or ran any other command or changed any other
 * setting.
 */
export const CLAIMED_COMMANDS = [
  "privacy",
  "keys",
  "spending",
  "approvals",
  "permanent",
  "wall",
  "signOff",
  "authorship",
  "command",
] as const satisfies readonly (Yours | "command")[];

export type ClaimedCommand = (typeof CLAIMED_COMMANDS)[number];

/** What an Answer's reply can say a Tool did (#1796): calculated or checked a figure, or searched. */
export const CLAIMED_TOOLS = ["calculate", "search"] as const;

export type ClaimedTool = (typeof CLAIMED_TOOLS)[number];

export interface AnswerSteps {
  /** A reply made from this Meeting’s confirmed speech by the User’s chosen agent. */
  meetingHelpAgent?: { meetingId: string; pairingId: string; client: "claude-code" | "codex" };
  /** When its Question went to the model; null when none did (its Search scope had no Documents). */
  sentAt: string | null;
  /** When it ended; null while it is being written. */
  finishedAt: string | null;
  /** What it was doing, and from when, oldest first. */
  phases: { phase: AnswerPhase; at: string }[];
  /**
   * The model's reasoning as its provider summarized it (Anthropic's
   * summarized thinking, the Responses API's reasoning summary), and how long
   * it thought, in ms: from its first reasoning to the Answer's first text.
   * Null when the model gave no summary. Raw chain of thought is never kept.
   */
  reasoning: { summary: string; ms: number } | null;
  /**
   * How much of the Mind it read (`ConversationAnswer.read`) it read, from 0
   * to 1, when that was part of it (#564).
   */
  readShare?: number;
  /**
   * How many of its Citations were added after it was written, by the one request for those its
   * model left out (#760).
   */
  citedAfterChecking?: number;
  /**
   * The Passages it read, by id (#3410): what its judgement reads a sentence its model left
   * uncited against. Absent: it read none, or it was written before this was kept.
   */
  readPassages?: string[];
  /**
   * Its sentences with no Citation that its judgement found the Passages it read don't back
   * (#3410), once that judgement has ended: empty when it marked none. Absent: none was judged.
   */
  uncitedChecks?: UncitedCheck[];
  /**
   * The model was asked once for the Citations its reply left out, and none came of it that
   * could be checked (#1415). Absent: it wasn't asked, or Citations came of it.
   */
  notCitedAfterAsking?: true;
  /**
   * How long, in ms, the Question was with the model before the Answer had
   * words: its text, or a Mind its Tool call began to change. Absent while
   * there are none, and for an Answer written before #899.
   */
  firstWordMs?: number;
  /** It called for working (a calculation or an Analysis), so the steps after ran with the larger thinking budget (#3462). */
  careful?: true;
  /**
   * The changes its reply says it made to a Mind that none of its Tool calls
   * made, even once the model was asked again with what they did.
   * Absent: none.
   */
  unbackedClaims?: ClaimedChange[];
  /**
   * What its reply says it did in the app that none of its calls did, even once the model was
   * asked again with what they did (#2407). Absent: none.
   */
  unbackedCommands?: ClaimedCommand[];
  /**
   * What its reply says a Tool did that none of its calls did (#1796): a figure calculated or
   * checked, or a search. Absent: none.
   */
  unrunTools?: ClaimedTool[];
  /** With `unrunTools`: its model isn't offered the calculation Tool. */
  calculateUnavailable?: true;
  /** Its first reply said so, and the model was asked once more with what its calls did. */
  askedAgainFor?: ClaimedTool[];
  /**
   * Written in advance for the example's ready Question, which earlier versions asked from the
   * first open: no model wrote it, and nothing was searched.
   */
  example?: true;
  /**
   * It covered only some of the Documents in scope, or one of those a name fits, and offers the
   * rest. Absent: all of them.
   */
  coverage?: AnswerCoverage;
  /**
   * Documents in its Search scope were still being read (Queued or Extracting) when it ended, so
   * no search could find their text yet (#1503): how many, and the name when there is one.
   * Absent: none.
   */
  stillReading?: { count: number; name?: string };
  /**
   * A request to write, written from a Search scope that holds `documents` of the User's
   * `total` Documents (#1149). Absent: from all of them, or not a request to write.
   */
  writtenFrom?: { documents: number; total: number };
  /**
   * What its request held besides the Mind it read (`ConversationAnswer.read`), by id: the
   * Documents whose whole text went with the Question, and whether the live transcript of a
   * meeting did. Absent: an Answer written before this was kept, or one that isn't in the assistant.
   */
  sent?: { documents: string[]; transcript?: true; sharedScreen?: SharedScreenUse };
  /**
   * A help button was pressed while its Meeting's live text was behind (#1366): the lines it had,
   * if any, went with the Question, and the reply says so first. Absent: it wasn't behind, or this
   * isn't a help Answer.
   */
  textBehind?: true;
  /**
   * The call help button the Question was asked with (#3005), from the Answer's first save: its
   * kind, as this version or another names it. A later check of the reply reads what the press
   * read, without other calls' Transcripts. Absent: a typed Question, or a reply written before
   * presses were kept.
   */
  pressed?: string;
}

/** A Tool call of an Answer started, or finished (see `call.status`). */
export interface AnswerToolCallEvent extends AnswerPlace {
  answerId: string;
  call: AnswerToolCall;
}

export interface ApplyAskedChangesInput {
  answerId: string;
  mindId: string;
  requests: readonly string[];
}

export interface AskedChangeTransition {
  /** The clocks after Undo or Redo, for matching updates still arriving. */
  vector: Uint8Array;
  /** The content after Undo or Redo, which also changes when a deletion advances no clock. */
  fingerprint: string;
  /** The complete Undo or Redo as one Yjs update, for the renderer to apply before judging staleness. */
  update: Uint8Array;
}

export interface AskedChangeApplication {
  /** Identifies this application's in-session Undo in the core. */
  undoId: string;
  /** The original text with the turn's Proposals still marked, to place what the turn changed. */
  reviewBefore: Uint8Array;
  /** The version after acceptance; the changes are placed only while the editor is still at it. */
  afterVector: Uint8Array;
  /** The content after acceptance, including deletions that advance no clock. */
  afterFingerprint: string;
  /** The Proposal ids actually accepted; stale ones were left waiting. */
  accepted: readonly string[];
  requests: readonly string[];
  held: boolean;
}

/**
 * The model gave the record for a Citation marker in the Answer: the marker
 * becomes this Citation, "checking" until the Answer finishes.
 */
export interface AnswerCitationAdded extends AnswerPlace {
  answerId: string;
  /** The number of the marker the model wrote in the text, e.g. 1 for "[^1]". */
  marker: number;
  citation: Citation;
}

/** A Citation record the core couldn't take: its marker and the Passage it named, as given (cut to 200 characters). */
export interface RejectedRecord {
  /** Null when it wasn't a number. */
  marker: number | null;
  passage: string;
  /** "marker": invalid marker. "passage": unknown Passage. "quote-context": more than one place in its cited Units. */
  reason: "marker" | "passage" | "quote-context";
}

/**
 * The tokens an Answer's model calls used, added up. `inputTokens` counts all
 * input, the cached tokens too, so the share served from the provider's prompt
 * cache is `cachedInputTokens / inputTokens`; the estimate of cost (#83) prices
 * the cached and the written tokens at their own rates. All 0 for a provider
 * that reports no counts (a local model).
 */
export interface AnswerUsage {
  inputTokens: number;
  outputTokens: number;
  /** Of the input, the tokens read from the provider's prompt cache. */
  cachedInputTokens: number;
  /** Of the input, the tokens written to it (Anthropic bills these above the base price). */
  cacheWriteTokens: number;
}

/** What an Answer's one request for exact quotes did (see `AnswerFinished.quoteRetry`). */
export interface QuoteRetry {
  /** The records whose quotes it asked for again. */
  records: number;
  /** Those whose new quote the check found on the pages it cites: it replaced theirs. */
  recovered: number;
  /** How long it took, in milliseconds, from the request to the records taken. */
  durationMs: number;
}

/** What an Answer's one request to fix its figures did (see `AnswerFinished.figureRetry`). */
export interface FigureRetry {
  /** The figures it asked about. */
  figures: number;
  /** Those it then worked out. */
  recovered: number;
  /** How long it took, in milliseconds. */
  durationMs: number;
}

/** An Answer is complete ("done") or the User stopped it ("stopped"), keeping what was written. */
export interface AnswerFinished extends AnswerPlace {
  answerId: string;
  status: "done" | "stopped";
  /** The Answer's Citations, checked, in the order of their markers in the text, each once. */
  citations: Citation[];
  /** Markers the model wrote with no valid record: removed, leaving their sentences uncited. */
  droppedMarkers: number;
  /** Records with an invalid marker, unknown Passage or ambiguous quote: dropped. */
  droppedRecords: number;
  /**
   * The records among those that the core couldn't take, as the model gave
   * them, and why: for looking into how a model cites (the evaluation reports them).
   */
  rejectedRecords: RejectedRecord[];
  /**
   * How many of the Question context's Citations the model wrote as ids in text rather than
   * citing them (#1800), each made that Citation or taken out: the evaluation counts them.
   */
  idsAsText: number;
  /** Markers the model left out of its text for records it gave, which the engine put in. */
  placedMarkers: number;
  /**
   * Citations added for sentences the Answer wrote without markers, matched
   * to the Passages it read (#760), and whether the model was asked once
   * more for its Citations. The evaluation counts these.
   */
  citedAfterChecking: { count: number; asked: boolean };
  /** How the model could give Citations; null when there were no Documents to search. */
  citationSupport: CitationSupport | null;
  /**
   * The one request for exact quotes a local model in structured output gets
   * when the check doesn't find some of its quotes (ADR-0007); null when none
   * was made. The evaluation counts these.
   */
  quoteRetry: QuoteRetry | null;
  /** Its calculated figures (ADR-0021), in the order of their markers in the text, each once. */
  figures: MarkedFigure[];
  analyses: AnswerAnalysis[];
  /** Figure markers in its text that had no figure: left out, so their numbers are missing. */
  uncalculated: number;
  /**
   * The one request a local model in structured output gets to fix the
   * figures it gave that couldn't be worked out; null when none was made.
   */
  figureRetry: FigureRetry | null;
  /** The tokens its model calls counted (#343). */
  usage: AnswerUsage;
}

/** An Answer failed; the Answer shows the error by kind. */
export interface AnswerFailed extends AnswerPlace {
  answerId: string;
  error: ProviderError;
}
