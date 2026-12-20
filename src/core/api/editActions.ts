import type { ClaimCheckFailure } from "../answers/checks/claimFailureTypes";
import type { ChatModelChoice, ChatReadiness } from "./accounts";
import type { CitationAttributes, LeftOutPart } from "./citationRecords";
import type { CitationLocation } from "./citations";
import type { SearchScope } from "./comparison";
import type { ProviderError } from "./consent";
import type { CheckedDocument, EvidenceExclusion } from "./documents";
import type { ExternalService } from "./providers";
import type { Document } from "./references";

export interface SearchEvidenceOptions {
  /** The check's Search scope. None: every Document. */
  scope?: SearchScope;
  /** The Mind whose own snapshot is never its evidence (#335). None: no Mind. */
  mindId?: string;
  checked?: CheckedDocument;
}

export interface AskQuestionInput {
  mindId: string;
  /** The Question Block's id. */
  questionId: string;
}

export interface RegenerateAnswerInput {
  mindId: string;
  answerId: string;
}

export interface StopAnswerInput {
  mindId: string;
  answerId: string;
}

/** Where the User paused writing, for a suggestion of how their paragraph goes on (#282). */
export interface SuggestionRequest {
  /** Chosen by the caller, so it can cancel the request (`cancelSuggestion`). */
  requestId: string;
  mindId: string;
  /** The paragraph's text, up to the caret at its end. */
  paragraph: string;
  /** What the Mind's next Question would search: the composer's Search scope. */
  scope: SearchScope;
}

/** Suggestions on this device: today's counts, and why they can't be made now. */
export interface SuggestionStatus {
  /** Today (the computer's day): suggestions shown, and those accepted. Counted here only. */
  today: { shown: number; accepted: number };
  /**
   * Why suggestions that are on can't be made now, or null: no chat model;
   * the "suggestions" flow to its service isn't allowed (turning suggestions
   * on again asks); or local mode, with a model that isn't on this computer.
   */
  paused:
    | { reason: "no-model" }
    | { reason: "consent"; service: ExternalService }
    | { reason: "local-mode" }
    | null;
}

/**
 * A place in a Mind's text: a paragraph or a heading, by its Block id, and a
 * character offset into its text, where an inline node (a Citation, a
 * formula, a line break, a footnote with all its text) counts as one
 * character.
 */
export interface TextPlace {
  blockId: string;
  offset: number;
}

/**
 * What Edit with AI does with the selected text (#93): improve the writing,
 * shorten it, translate it, explain it in a new paragraph under it, what the
 * User asked for in their own words, or take out the part of a cited sentence
 * its Citations don't support (#1111), or make the sentence agree with the words its Citations
 * now quote in a new version of their Document (#99), or rewrite a sentence its check found the
 * Documents say otherwise to what the quote it found says (#3383).
 */
export const editActions = [
  "improve",
  "shorten",
  "translate",
  "explain",
  "instruction",
  "cut-unsupported",
  "follow-citation",
  "fix-sentence",
] as const;

export type EditAction = (typeof editActions)[number];

export interface EditWithAiInput {
  /** Chosen by the caller, so it can stop the request (`cancelEdit`). */
  requestId: string;
  mindId: string;
  /** Where the selection starts, and where it ends, after it. */
  from: TextPlace;
  to: TextPlace;
  /**
   * The selected text as the editor read it: an inline node as U+FFFC, and
   * each paragraph on a line of its own. The core edits it only while the
   * Mind still holds it.
   */
  text: string;
  action: EditAction;
  /**
   * For "translate", the language to translate into, as the User would name
   * it ("English", "简体中文"); for "instruction", what the User asked for;
   * for "cut-unsupported", the part the check found unsupported
   * (`UnsupportedReason.uncovered`); for "fix-sentence", the quote the check found and what it
   * said of the sentence.
   */
  instruction?: string;
  /** The model to use: the Mind's own; none, or null, the default chat model. */
  model?: ChatModelChoice | null;
}

/**
 * Regenerate of a change from Edit with AI (#94), usually one out of date:
 * the same request is made again from the text the change covers as it is
 * now, and its new changes replace it.
 */
export interface RegenerateProposalInput {
  /** Chosen by the caller, so it can stop the request (`cancelEdit`). */
  requestId: string;
  mindId: string;
  /** The Proposal to make again (`ProposalRef.id`). */
  proposalId: string;
  /** The model to use: the Mind's own; none, or null, the default chat model. */
  model?: ChatModelChoice | null;
}

/**
 * Why a model's change to a Note was refused, whichever feature wrote it (#2796), in the order
 * they are checked: nothing of the change stays in the Note.
 * - "not-placed": it would hold a Citation, footnote or figure its text didn't place, or change
 *   one that was there (#2424).
 * - "misnamed": it named a paragraph the passage hasn't, named one twice, or named one and wrote
 *   no words for it, so which paragraph it replaces can't be told (#2356).
 * - "typed-tag": it rewrote a paragraph without a <removed> tag the User typed there, which would
 *   take their words out (#2356).
 * - "missing-number": it took out the mark where a figure couldn't be calculated, with no
 *   calculated figure in its place (#2577).
 * - "no-table": it wrote lines that read as a table's rows but make no table (#961).
 * - "unplaced": it marked text to take out that isn't there word for word in one place (#2180).
 */
export const changeRefusals = [
  "not-placed",
  "misnamed",
  "typed-tag",
  "missing-number",
  "no-table",
  "unplaced",
] as const;

export type ChangeRefusalKind = (typeof changeRefusals)[number];

/** What Edit with AI did. */
export type EditWithAiResult =
  /**
   * The changes are in the Mind as Proposals: `proposals` of them, all from
   * `request`. `droppedCitations`: how many Citations they would remove.
   * `outOfDate`: how many were out of date as they arrived, because the User
   * edited their text while the model worked.
   */
  | {
      kind: "proposed";
      request: string;
      proposals: number;
      /** The parts a selection too long for the model was edited in, one after another (#2348). Absent: one. */
      parts?: number;
      droppedCitations: number;
      outOfDate: number;
      /** Markers the text had for none of the passage's Citations, left out. Absent: none. */
      unmatchedMarkers?: number;
      /** Sources in a table's cells written as a name in brackets that matched none of its Citations, kept as text (#961). Absent: none. */
      unlinkedSources?: number;
      /** Cells beyond a table's columns, their text kept in their row's last cell. Absent: none. */
      extraCells?: number;
      /** An edit the User asked for that waits for them instead of applying (#880). */
      held?: true;
      /**
       * The edit stopped partway because the User typed in a later part while it ran: what the
       * earlier parts wrote stays, and the rest was not asked (#2348).
       */
      stopped?: "changed";
      /** What its new text left out of the selection, kept; absent when nothing. */
      leftOut?: LeftOutPart[];
      /** The paragraphs of the selection a reply by names didn't name, as they were (#2356). Absent: none. */
      unnamed?: LeftOutPart[];
      /**
       * The Mind's Yjs state vector once the Proposals were written. This reply can reach a
       * window before the last `"mind.update"` that wrote them, so a window waits until its
       * copy has all of this before it applies or holds them.
       */
      stateVector: Uint8Array;
    }
  /**
   * The model gave the text back as it was: there is nothing to propose. `said`: what it wrote
   * instead, when it named no paragraph and changed none ("I found no typos"), or its reason when
   * its whole reply was `<why>`, which never goes into the Mind (#2356, #2589).
   */
  | { kind: "unchanged"; said?: string }
  /** Nothing was sent: the model can't be used now, and `readiness` says why. */
  | { kind: "not-ready"; readiness: Extract<ChatReadiness, { ready: false }> }
  /** Nothing was sent: local mode is on, and the model isn't on this computer. */
  | { kind: "local-mode" }
  /**
   * The selected text isn't in the Mind any more (its paragraphs were deleted
   * meanwhile), or the change to regenerate has gone: nothing was written.
   */
  | { kind: "changed" }
  /** Nothing was sent: the selection holds Proposals that are still waiting. */
  | { kind: "has-proposals" }
  /** Nothing was sent: the selected text is more than the model can take at once. */
  | { kind: "too-long" }
  /**
   * Nothing was sent: one Block of the selection is more than the model takes at once, and a
   * Block can't be edited in parts (#2348). `cause`: "cap" is the app's own limit, which no
   * model changes (12,000 characters, or a reply past an edit's 16,000 tokens); "model" is this
   * model's window, which a larger one may take.
   */
  | { kind: "block-too-long"; cause: "cap" | "model" }
  /** The User stopped it (`cancelEdit`). */
  | { kind: "cancelled" }
  /** The change was refused (`changeRefusals`): nothing was written. */
  | { kind: Exclude<ChangeRefusalKind, "no-table" | "unplaced"> }
  /** `text`: the passage's new text, as the model wrote it. */
  | { kind: "no-table"; text: string }
  /** `quotes`: the text it marked to take out, as it wrote it. */
  | { kind: "unplaced"; quotes: string[] }
  /** The model failed, or gave nothing back. */
  | { kind: "failed"; error: ProviderError };

/**
 * The checks of the User's own sentences (#96). Check against Documents
 * checks a sentence's claim against the Documents, telling the model what
 * the sentence already cites, so the claim is checked and not only the
 * quote. "find-support" is that check as an older version named it, and
 * "check-against-document" a read of a Document the User picked (#1554),
 * which no longer runs: each is checked again as Check against Documents
 * does. Contradiction watch (#112) checks a
 * cited sentence against the other Documents in its Mind's Folder, the ones
 * it cites left out, and keeps a mark only where one contradicts it.
 */
export const claimCheckActions = [
  "find-support",
  "check-against-documents",
  "contradiction-watch",
  "check-against-document",
] as const;

export type ClaimCheckAction = (typeof claimCheckActions)[number];

/** A list the Library keeps of itself, which a check's code may count (#2525). */
export type LibraryListName = "documents" | "folders" | "notes";

/** What a claim check found (CONTEXT.md: supported, unsupported, contradicted). */
export type ClaimVerdict = "supported" | "unsupported" | "contradicted";

/** What a check in an Answer's scope found the Documents don't state of a sentence (#2809). */
export interface UnstatedParts {
  covered: string | null;
  uncovered: string | null;
  /** The sentence's own words for each part no Passage states. */
  missing: string[];
}

/** Why a sentence was found unsupported, as the check gave it. */
export interface UnsupportedReason {
  /**
   * "analysis-name": the sentence doesn't name an Analysis's figure as its label does (#2378).
   * "units": a figure written as bare digits differs from its source only by a unit (#2864), or
   * Supported was lowered because the judge's own Units word said "unstated" or "another" (#3806).
   * "sign": Supported was lowered because the judge's own Sign word said "differs" (#2578).
   */
  kind?: "forecast-certainty" | "unbacked-cause" | "analysis-name" | "units" | "sign";
  /** Which Units mismatch lowered Supported (#3806), so the card translates when the interface language switches. */
  units?: "another" | "unstated";
  /**
   * Which way the check's model said the sentence goes unsupported: the Documents say less than
   * it does, state only some of it, or don't state it; or the sentence is only its writer's own
   * view (advice, a plan, a judgement, a forecast), which the check doesn't rule on: `reason` says
   * what the Documents hold for and against it, and `quoted` and the result's `more` are the
   * quotes of those facts (#3322). Absent when it gave only "unsupported", and on checks made
   * before it was asked.
   */
  word?: "overstated" | "partly-supported" | "not-found" | "own-view";
  /**
   * The check read a contradiction its confirmation didn't uphold (#2184): `reason` is the check's
   * own explanation, and `quoted` the quote it rested on.
   */
  unconfirmed?: true;
  /** One plain sentence on what no Passage states; null when the reply gave none. */
  reason: string | null;
  /** A short phrase for what the Passages do state of the sentence ("the speed comparison"); null when none. */
  covered: string | null;
  /** A short phrase for what they don't ("memory and robustness"); null when none. */
  uncovered: string | null;
  /**
   * True when the check found a Passage about the sentence that doesn't back it: its card says
   * Unsupported, never Not found (#1608). Absent when nothing in its scope was about it, and on
   * checks made before it was kept.
   */
  found?: true;
  /**
   * The Passage the check quoted for what is covered, as a Citation whose quote the
   * Citation check found; absent when it quoted none.
   */
  quoted?: CitationAttributes;
  /**
   * The sentence's own words for each part no Passage in its scope states (#2809): its card names
   * them. Absent when the check named no parts.
   */
  missing?: string[];
}

/** A Document an absence check read whole, with every Location read. */
export interface ClaimReadDocument {
  documentId: string;
  documentName: string;
  contentHash: string;
  locations: readonly CitationLocation[];
}

/** A Document version a check read, which it no longer holds for once the Document changes. */
export interface CheckedVersion {
  documentId: string;
  contentHash: string;
}

/** A Document left out of a check's evidence that matched (#80): the result names it, with Count it. */
export interface LeftOutDocument {
  documentId: string;
  documentName: string;
  reason: EvidenceExclusion;
}

/** How a sentence's number bounds a figure: it is a limit the figure stays within, or above. */
export type LimitRelation = "at most" | "at least";

/** UTF-16 offsets into the checked sentence; end is exclusive. */
export interface ClaimPartSpan {
  start: number;
  end: number;
}

export interface ClaimPartPlan {
  span: ClaimPartSpan;
  kind: "fact" | "opinion";
  /**
   * An "opinion" part that is about the note or Answer it is in, not the Documents ("listed
   * below", #2525): set aside as an opinion is, and never called one.
   */
  itself?: true;
}

export interface ClaimPartCoverageMember {
  label: string;
  verdict: ClaimVerdict | "not-checked";
  evidence: CitationAttributes[];
}

export interface ClaimPartCoverage {
  unit: string;
  quantifier: "all" | "most";
  complete: boolean;
  members: ClaimPartCoverageMember[];
  domainEvidence: CitationAttributes[];
}

/**
 * A decision model's first reading of a sentence (#3118): what it leans to, shown while the AI
 * model's check confirms or changes it.
 */
export interface ClaimFirstReading {
  verdict: "supported" | "contradicted";
  providerId: string | null;
  modelId: string;
}

/** A password-protected PDF Document, and the password to open it with (#763). */
export interface UnlockDocumentInput {
  documentId: string;
  password: string;
}

/** What unlocking a locked PDF did (#763). */
export type UnlockDocumentResult =
  | { kind: "unlocked"; document: Document }
  | { kind: "wrong-password" };

/** One record cite's own result inside a sentence's check (#1709). */
export interface RecordCiteResult {
  /**
   * The cite as written and its UTF-16 span, when it has one, in the sentence as the Note holds it:
   * each Citation there is one U+FFFC, which the mark's `text` leaves out.
   */
  raw: string;
  from?: number;
  to?: number;
  outcome: "supported" | "partly" | "unsupported" | "choose" | "not-found" | "not-checked";
  /** For "not-checked": why this cite's auxiliary judgement could not be read. */
  reason?: ClaimCheckFailure;
  detail?: string | null;
  documentId?: string;
  documentName?: string;
  contentHash?: string;
  location?: CitationLocation;
  /** The physical PDF Units the passage and viewer open, when it is one. */
  pageFrom?: number;
  pageTo?: number;
  passage?: string;
  /** For "partly": the parts the cited Location does and does not cover. */
  covered?: string;
  uncovered?: string;
  /** Documents the User must choose between; never a silent first match. */
  candidates?: { id: string; name: string }[];
  /**
   * For an `Id.` or `supra`: what its reading rests on, as written: the nearest cite before it that
   * names a place, when it names none itself, then the record cite its chain ends at; empty when it
   * referred to none. When they read otherwise now, the sentence needs re-check.
   */
  via?: string[];
  nearby?: {
    location: CitationLocation;
    pageFrom: number;
    pageTo: number;
    passage: string;
  };
}

/**
 * What a sentence already cites: a Citation's quote, and its Document as it was cited. With
 * `documentId` (or `contentHash`) the check names the Document as it is named now; with
 * `passageId`, of the version it quotes, the check reads that Passage itself (#1459).
 */
export interface CitedQuote {
  documentName: string;
  quote: string;
  documentId?: string;
  contentHash?: string;
  passageId?: string;
}

export interface ChooseRecordCiteSourceInput {
  mindId: string;
  /** The sentence check whose one record cite is resolved again. */
  checkId: string;
  raw: string;
  from?: number;
  to?: number;
  documentId: string;
}
