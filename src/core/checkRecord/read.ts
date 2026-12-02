/**
 * What a Mind's checks left on it, read for the check record (#738): each
 * checked sentence, Citation and record cite with its result, the Document version it
 * rests on, who checked it and when, and whose text it is. What the Mind's own
 * marks and Citations and the Documents as they are now don't hold is left
 * empty, never guessed.
 */
import * as Y from "yjs";
import { tableShownIn } from "../../shared/analysisTables";
import { checkReadOf } from "../../shared/checkRead";
import {
  citationAttributesOf,
  citationState,
  citedLocation,
  citedName,
  liveDocumentOf,
  shownDocumentName,
} from "../../shared/citations";
import { partToCite } from "../../shared/citedNow";
import {
  type ClaimCheckShown,
  checkedSentence,
  checkJudges,
  isUserLibraryCheck,
  type SentenceResult,
  sentenceResultOf,
  workedOutOf,
} from "../../shared/claimChecks";
import { partCitations, restsOnPassage } from "../../shared/claimParts";
import {
  type HeadVerdictWord,
  headUnsupportedWord,
  type PartVerdictWord,
  partQuotes,
  partReasonText,
  partVerdictKey,
  partVerdictWord,
  sentencePartRows,
  sentenceReasonText,
  unsupportedReasonText,
} from "../../shared/claimReason";
import { keptBinding } from "../../shared/figureRuns";
import type { MessageKey } from "../../shared/i18n";
import { withoutInertBrackets } from "../../shared/inertBrackets";
import { isLibraryDocumentId, versionsWithLibrary } from "../../shared/libraryFacts";
import type { Translate } from "../../shared/locations";
import { mindCheckOf, sentenceKey } from "../../shared/mindCheck";
import { mindScopeOf } from "../../shared/mindScope";
import {
  type CheckRow,
  checkRowOf,
  checkRows,
  countSentence,
  countTable,
  emptyHealth,
} from "../../shared/noteHealth";
import { readOpinionSentences, resolveOpinions } from "../../shared/opinions";
import { workingAddsUp } from "../../shared/plainFigures";
import { comparableSentence, INLINE_NODE, sentenceSpans } from "../../shared/sentences";
import {
  citationSignOffBasis,
  signOffNow,
  signOffOn,
  signOffShown,
  signOffsOf,
} from "../../shared/signOffs";
import { textOriginOf } from "../../shared/textOrigins";
import { verificationOf } from "../../shared/verification";
import { groupsOf, isProposed } from "../aiUseStatement/figures";
import { nodeOf } from "../answers/blocks";
import { inValueCell } from "../answers/checks/figureOccurrences";
import {
  checkedSentences,
  citationSentences,
  everySentence,
  type SelectedSentence,
} from "../answers/checks/sentences";
import {
  isPerCellWorkbook,
  readingOf,
  resolveWorkbookBasisFromBlocks,
  workbookCellsOf,
} from "../answers/checks/standing";
import { createTableCache, tableClaim } from "../answers/checks/verifyTables";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  type CheckedVersion,
  type CitationAttributes,
  type CitationCheck,
  type ClaimCheckAttributes,
  type ClaimCheckFailure,
  type ClaimCheckPart,
  type ClaimCheckScope,
  type Document,
  GENERATED_MARK,
  type KeptCitationText,
  QUESTION_BLOCK,
  type RecordCiteResult,
  type SignOffNow,
} from "../api";
import type { ModelDescription } from "../chatModelNames";
import { noteFooting } from "../figureSchedule";
import type { Language } from "../language";
import { type Footnote, type Inline, readBlock, reviewReading } from "../mindText";
import { layout } from "../proposals/write";

export type TextOrigin = "user" | "ai" | "other";

export interface RecordDocument {
  name: string;
  /** The file's name where it is kept, or a web page's address; null once the Document is gone. */
  file: string | null;
  deleted: boolean;
  /** In bytes, when this version is the file as it is now. */
  size: number | null;
  /** The SHA-256 of the file's bytes, in hex. */
  sha256: string | null;
  location: string | null;
  quote: string | null;
}

interface RecordItemFields {
  text: string;
  origin: TextOrigin;
  says: string | null;
  /** Null when no Document backs it: an unsupported sentence. */
  evidence: RecordDocument | null;
}

export interface SentenceCheck {
  model: ModelDescription | null;
  at: string | null;
  scope: ClaimCheckScope;
  /** Each model and time that judged a part of it, oldest first, when they differ (#1667). */
  parts?: { model: ModelDescription | null; at: string }[];
}

export interface PartCheck {
  model: ModelDescription | null;
  at: string | null;
}

/** One checked part row under a multi-part sentence, matching the Note's card (`ClaimPartRows`). */
export interface SentencePartItem {
  text: string;
  resultKey: MessageKey;
  word: PartVerdictWord;
  supported: boolean;
  says: string | null;
  evidence: RecordDocument | null;
  moreEvidence?: RecordDocument[];
  judgedOn: Partial<CitationAttributes> | null;
  check: PartCheck | null;
}

export type SentenceItem = RecordItemFields & {
  kind: "sentence";
  result: SentenceResult;
  /** The check's specific head verdict word when the card names one ("overstated", "partly-supported", or "units-may-differ"). */
  verdictWord?: HeadVerdictWord;
  /** Why no verdict shows, for a sentence that is Not checked. */
  reason: ClaimCheckFailure | null;
  /** The row of the Note's check card that counts it (#3453), by the rule its page counts by; null when none does. */
  row: CheckRow | null;
  /** The Passage the check judged it on, as the mark keeps it; null when none backs it. */
  judgedOn: Partial<CitationAttributes> | null;
  /** Further Passages the check rested on beyond `evidence`, each gated by reach and walling. */
  moreEvidence?: RecordDocument[];
  /** Per-part rows when the card lists the sentence in parts; omitted for single-row sentences and stale checks. */
  parts?: SentencePartItem[];
  /** Null when no check ran: the model refused or couldn't be reached. */
  check: SentenceCheck | null;
  /**
   * For a sentence that can be cited: the Passage an Add cites first, none of its Citations on it
   * yet, with what its part says (#3453). Null for any other, or when a Citation overlaps it.
   */
  toCite:
    | (Pick<RecordItemFields, "says" | "evidence"> & { judgedOn: Partial<CitationAttributes> })
    | null;
  /** Where the check that marked it searched: kept for a sentence that reads Not checked too, which has no `check` (#3453). */
  scope: ClaimCheckScope;
  /** Whether the mark rests on the User's own Library lists (whole-Library or walled count), never an outside grant's (#2525). */
  userLibrary?: true;
  /** Whether a Not checked sentence's reason was withheld because the mark rests on a walled Passage. */
  walledReason?: true;
};

/**
 * IncarnaMind checks a Citation's quote against the Document's text without a model, and keeps no
 * time. `signOff` is a person's own check of it (#1933), which isn't IncarnaMind's.
 */
export type CitationItem =
  | (RecordItemFields & {
      kind: "citation";
      result: CitationCheck;
      signOff: SignOffNow | null;
    })
  | {
      /** A person's check of a Citation the Note doesn't hold now, kept as a row (#1933). */
      kind: "citation";
      result: "gone";
      text: "";
      origin: null;
      says: null;
      evidence: null;
      signOff: SignOffNow;
    };

export type RecordItem = SentenceItem | CitationItem;

export interface RecordCiteItem {
  kind: "record-cite";
  sentence: string;
  raw: string;
  from: number | null;
  to: number | null;
  outcome: RecordCiteResult["outcome"];
  origin: TextOrigin;
  evidence: RecordDocument | null;
  covered: string | null;
  uncovered: string | null;
  candidates: { id: string; name: string }[];
  nearby: { location: string | null; passage: string } | null;
  check: SentenceCheck | null;
}

export interface RecordSources {
  fragment: Y.XmlFragment;
  /** The interface language, for a snapshot's "Your note: …, 12 Oct". */
  language: Language;
  documents: readonly Document[];
  kept: readonly KeptCitationText[];
  folderId: string | null;
  /** The Mind's own title (`TITLE_FRAMES`). */
  title: string;
  t: Translate;
  model(providerId: string | null, modelId: string | null): ModelDescription | null;
  readQuote(attributes: Partial<CitationAttributes>): string | null;
  /** The User, whose own check marks are theirs (#1933); null before they make one. */
  personId: string | null;
  /** The Documents whoever the record is for reaches: an outside agent's; null for the User. */
  reach?: ReadonlySet<string> | null;
  /** The version of the Library lists whoever the record is for reaches (#2525); null when none. */
  libraryVersion?: string | null;
  /** The walled Folder that keeps a Document inside it, seen from the Mind; null when it may read it. */
  keptInside?: ((documentId: string) => string | null) | null;
  /** Whether any kept-inside Folder exists outside this Mind, even if currently empty (#4050). */
  hasWall?: boolean;
}

interface Run {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

const fileNameOf = (path: string) => path.split(/[\\/]/).at(-1) ?? path;

function documentOf(
  attributes: Partial<CitationAttributes>,
  {
    language,
    documents,
    t,
    readQuote,
  }: Pick<RecordSources, "language" | "documents" | "t" | "readQuote">,
): RecordDocument {
  const found = liveDocumentOf(attributes, documents);
  const live = found && documents.find((each) => each.id === found.id);
  const sha256 = attributes.contentHash ? attributes.contentHash : null;
  return {
    name: citedName(
      {
        ...attributes,
        documentName: shownDocumentName(attributes, documents) || t("export.unnamedDocument"),
      },
      t,
      language,
    ),
    file: live ? (live.web?.address ?? fileNameOf(live.path)) : null,
    deleted: found === undefined,
    size: live && sha256 !== null && live.contentHash === sha256 ? live.size : null,
    sha256,
    location: citedLocation(attributes, t, documents),
    quote: readQuote(attributes),
  };
}

const passageKey = (citation: Partial<CitationAttributes>): string =>
  JSON.stringify([
    citation.documentId ?? null,
    citation.contentHash ?? null,
    citation.passageId ?? null,
    citation.pageFrom ?? null,
    citation.pageTo ?? null,
    citation.location ?? null,
    citation.quote ?? null,
  ]);

/** Fixed `not-checked` reasons that involve no Document or Passage reading (#4050). */
const NO_READING_REASONS: ReadonlySet<ClaimCheckFailure> = new Set([
  "too-long",
  "consent-revoked",
  "local-mode",
  "consent-widened",
  "cost-cap",
  "plan-limit",
  "out-of-credit",
  "rate-limit",
  "stopped",
  "answer-failed",
  "too-many",
  "working-not-sent",
  "sentence-figures-not-read",
]);

interface ExtraReadRef {
  id: string;
  contentHash?: string;
}

interface WallCheckOutcome {
  walledFolder: string | null;
  outsideReach: boolean;
  goneUnderWall: boolean;
}

interface WallGate {
  readonly hasWall: boolean;
  readonly seesAllDocuments: boolean;
  keptInside(id: string): string | null;
  checkId(id: string, contentHash?: string): WallCheckOutcome;
  checkCitation(citation: Partial<CitationAttributes>): WallCheckOutcome & { hasIdentity: boolean };
}

function createWallGate(sources: RecordSources): WallGate {
  const cache = new Map<string, string | null>();
  const rawKeptInside = sources.keptInside ?? null;
  const keptInside = (id: string): string | null => {
    if (!rawKeptInside || id === "" || isLibraryDocumentId(id)) return null;
    if (cache.has(id)) return cache.get(id) ?? null;
    const folder = rawKeptInside(id);
    cache.set(id, folder);
    return folder;
  };
  let anyDocWalled = false;
  let anyDocOutsideReach = false;
  for (const doc of sources.documents) {
    if (!anyDocWalled && keptInside(doc.id) !== null) anyDocWalled = true;
    if (!anyDocOutsideReach && sources.reach != null && !sources.reach.has(doc.id)) {
      anyDocOutsideReach = true;
    }
    if (anyDocWalled && (sources.reach == null || anyDocOutsideReach)) break;
  }
  const hasWall = sources.reach != null || sources.hasWall === true || anyDocWalled;
  const seesAllDocuments = !anyDocWalled && !anyDocOutsideReach && sources.hasWall !== true;

  const checkId = (id: string, contentHash?: string): WallCheckOutcome => {
    if (id === "" || isLibraryDocumentId(id)) {
      return { walledFolder: null, outsideReach: false, goneUnderWall: false };
    }
    const live = liveDocumentOf(
      { documentId: id, ...(contentHash ? { contentHash } : {}) },
      sources.documents,
    );
    if (live) {
      const folder = keptInside(live.id) ?? (live.id !== id ? keptInside(id) : null);
      const outsideReach = sources.reach != null && !sources.reach.has(live.id);
      return { walledFolder: folder, outsideReach, goneUnderWall: false };
    }
    const folder = keptInside(id);
    const outsideReach = sources.reach != null && !sources.reach.has(id);
    return { walledFolder: folder, outsideReach, goneUnderWall: hasWall };
  };

  const checkCitation = (
    citation: Partial<CitationAttributes>,
  ): WallCheckOutcome & { hasIdentity: boolean } => {
    const rawId = typeof citation.documentId === "string" ? citation.documentId : "";
    if (rawId !== "" && isLibraryDocumentId(rawId)) {
      return { walledFolder: null, outsideReach: false, goneUnderWall: false, hasIdentity: true };
    }
    const live = liveDocumentOf(citation, sources.documents);
    if (live) {
      const folder =
        keptInside(live.id) ?? (rawId !== "" && live.id !== rawId ? keptInside(rawId) : null);
      const outsideReach = sources.reach != null && !sources.reach.has(live.id);
      return { walledFolder: folder, outsideReach, goneUnderWall: false, hasIdentity: true };
    }
    const folder = rawId !== "" ? keptInside(rawId) : null;
    const outsideReach = sources.reach != null && (rawId === "" || !sources.reach.has(rawId));
    const hasIdentity =
      rawId !== "" || (typeof citation.documentName === "string" && citation.documentName !== "");
    return {
      walledFolder: folder,
      outsideReach,
      goneUnderWall: hasWall,
      hasIdentity,
    };
  };

  return { hasWall, seesAllDocuments, keptInside, checkId, checkCitation };
}

function canShowPassage(
  citation: Partial<CitationAttributes>,
  gate: WallGate,
  staleForReach: boolean,
): boolean {
  if (staleForReach) return false;
  const checked = gate.checkCitation(citation);
  if (checked.walledFolder !== null || checked.outsideReach || checked.goneUnderWall) {
    return false;
  }
  return checked.hasIdentity;
}

interface PassageCandidate {
  citation: Partial<CitationAttributes>;
  wholePassage: boolean;
}

function addRef(refs: Map<string, ExtraReadRef>, id: string | undefined, contentHash?: string) {
  if (typeof id !== "string" || id === "" || isLibraryDocumentId(id)) return;
  const key = `${id}\u0000${contentHash ?? ""}`;
  if (!refs.has(key)) refs.set(key, contentHash ? { id, contentHash } : { id });
}

function extraReadRefs(part: ClaimCheckPart): ExtraReadRef[] {
  const refs = new Map<string, ExtraReadRef>();
  const addVersions = (versions: readonly CheckedVersion[] | undefined) => {
    for (const version of versions ?? []) addRef(refs, version.documentId, version.contentHash);
  };
  addVersions(part.versions);
  for (const id of part.readBeyondEvidence ?? []) addRef(refs, id);
  for (const read of part.readDocuments ?? []) addRef(refs, read.documentId);
  for (const row of part.working?.rows ?? []) {
    addRef(refs, row.citation.documentId, row.citation.contentHash);
  }
  for (const figure of part.figures ?? []) {
    const result = figure.result;
    addVersions(result.versions);
    if ("readBeyondEvidence" in result && result.readBeyondEvidence) {
      for (const id of result.readBeyondEvidence) addRef(refs, id);
    }
    if ("readDocuments" in result && result.readDocuments) {
      for (const read of result.readDocuments) addRef(refs, read.documentId);
    }
    if ("working" in result && result.working) {
      for (const row of result.working.rows) {
        addRef(refs, row.citation.documentId, row.citation.contentHash);
      }
    }
  }
  if (part.remainder) {
    const remainder = part.remainder;
    addVersions(remainder.versions);
    if ("readBeyondEvidence" in remainder && remainder.readBeyondEvidence) {
      for (const id of remainder.readBeyondEvidence) addRef(refs, id);
    }
    if ("readDocuments" in remainder && remainder.readDocuments) {
      for (const read of remainder.readDocuments) addRef(refs, read.documentId);
    }
    if ("working" in remainder && remainder.working) {
      for (const row of remainder.working.rows) {
        addRef(refs, row.citation.documentId, row.citation.contentHash);
      }
    }
  }
  return [...refs.values()];
}

function checkLevelReadRefs(check: ClaimCheckAttributes): ExtraReadRef[] {
  const refs = new Map<string, ExtraReadRef>();
  for (const version of check.versions) addRef(refs, version.documentId, version.contentHash);
  for (const id of check.readBeyondEvidence ?? []) addRef(refs, id);
  for (const read of check.readDocuments ?? []) addRef(refs, read.documentId);
  return [...refs.values()];
}

const isReportedOutside = (check: ClaimCheckAttributes): boolean =>
  check.outside === true && check.providerId === null;

function evaluateWall(
  candidates: readonly PassageCandidate[],
  gate: WallGate,
  extraRefs: readonly ExtraReadRef[] = [],
): {
  walledFolders: Set<string>;
  candidatesBlocked: boolean;
  hasOutsideReach: boolean;
  hasGoneUnderWall: boolean;
} {
  const walledFolders = new Set<string>();
  let candidatesBlocked = false;
  let hasOutsideReach = false;
  let hasGoneUnderWall = false;
  for (const candidate of candidates) {
    const outcome = gate.checkCitation(candidate.citation);
    if (outcome.walledFolder !== null) {
      walledFolders.add(outcome.walledFolder.trim());
      candidatesBlocked = true;
    }
    if (outcome.outsideReach) {
      hasOutsideReach = true;
      candidatesBlocked = true;
    }
    if (outcome.goneUnderWall) {
      hasGoneUnderWall = true;
      candidatesBlocked = true;
    }
  }
  for (const ref of extraRefs) {
    const outcome = gate.checkId(ref.id, ref.contentHash);
    if (outcome.walledFolder !== null) walledFolders.add(outcome.walledFolder.trim());
    if (outcome.outsideReach) hasOutsideReach = true;
    if (outcome.goneUnderWall) hasGoneUnderWall = true;
  }
  return { walledFolders, candidatesBlocked, hasOutsideReach, hasGoneUnderWall };
}

const withheldDocument = (folder: string, t: RecordSources["t"]): RecordDocument => ({
  name:
    folder.trim() !== ""
      ? t("citation.reason.kept-inside", { folder })
      : t("checkRecord.keptInsideUnnamed"),
  file: null,
  deleted: false,
  size: null,
  sha256: null,
  location: null,
  quote: null,
});

function resolvePassages(
  candidates: readonly PassageCandidate[],
  sources: RecordSources,
  gate: WallGate,
  staleForReach: boolean,
  extraRefs: readonly ExtraReadRef[] = [],
): {
  evidence: RecordDocument | null;
  judgedOn: Partial<CitationAttributes> | null;
  moreEvidence: RecordDocument[];
  candidatesBlocked: boolean;
  hasWalled: boolean;
  hasOutsideReach: boolean;
  hasGoneUnderWall: boolean;
  walledFolders: Set<string>;
} {
  if (staleForReach) {
    return {
      evidence: null,
      judgedOn: null,
      moreEvidence: [],
      candidatesBlocked: false,
      hasWalled: false,
      hasOutsideReach: false,
      hasGoneUnderWall: false,
      walledFolders: new Set(),
    };
  }
  const seen = new Set<string>();
  const kept: PassageCandidate[] = [];
  const walledFolders = new Set<string>();
  let hasOutsideReach = false;
  let hasGoneUnderWall = false;
  let candidatesBlocked = false;
  for (const candidate of candidates) {
    const key = passageKey(candidate.citation);
    if (seen.has(key)) continue;
    seen.add(key);
    const outcome = gate.checkCitation(candidate.citation);
    if (
      outcome.walledFolder !== null ||
      outcome.outsideReach ||
      outcome.goneUnderWall ||
      !outcome.hasIdentity
    ) {
      if (outcome.walledFolder !== null) {
        walledFolders.add(outcome.walledFolder.trim());
        candidatesBlocked = true;
      }
      if (outcome.outsideReach) {
        hasOutsideReach = true;
        candidatesBlocked = true;
      }
      if (outcome.goneUnderWall) {
        hasGoneUnderWall = true;
        candidatesBlocked = true;
      }
      continue;
    }
    kept.push(candidate);
  }
  for (const ref of extraRefs) {
    const outcome = gate.checkId(ref.id, ref.contentHash);
    if (outcome.walledFolder !== null) walledFolders.add(outcome.walledFolder.trim());
    if (outcome.outsideReach) hasOutsideReach = true;
    if (outcome.goneUnderWall) hasGoneUnderWall = true;
  }
  const hasWalled = walledFolders.size > 0;
  const withheldDocs =
    sources.reach == null
      ? [...walledFolders].map((folder) => withheldDocument(folder, sources.t))
      : [];
  const [first, ...rest] = kept;
  if (!first) {
    return {
      evidence: withheldDocs[0] ?? null,
      judgedOn: null,
      moreEvidence: withheldDocs.slice(1),
      candidatesBlocked,
      hasWalled,
      hasOutsideReach,
      hasGoneUnderWall,
      walledFolders,
    };
  }
  const toRecord = ({ citation, wholePassage }: PassageCandidate): RecordDocument => ({
    ...documentOf(citation, sources),
    ...(wholePassage && { quote: null }),
  });
  return {
    evidence: toRecord(first),
    judgedOn: first.citation,
    moreEvidence: [...rest.map(toRecord), ...withheldDocs],
    candidatesBlocked,
    hasWalled,
    hasOutsideReach,
    hasGoneUnderWall,
    walledFolders,
  };
}

function candidatesOfPart(part: ClaimCheckPart): PassageCandidate[] {
  const wholePassage = part.restsOnPassage === true;
  const candidates: PassageCandidate[] = [];
  for (const citation of partQuotes(part)) candidates.push({ citation, wholePassage });
  if (part.unsupported?.quoted) {
    candidates.push({ citation: part.unsupported.quoted, wholePassage });
  }
  for (const citation of partCitations(part)) {
    candidates.push({ citation, wholePassage: false });
  }
  for (const choice of part.correction?.choices ?? []) {
    candidates.push({ citation: choice.evidence, wholePassage: false });
  }
  return candidates;
}

function soleCandidates(
  check: ClaimCheckAttributes,
  solePart: ClaimCheckPart | null,
): PassageCandidate[] {
  const wholePassage = restsOnPassage(check) || solePart?.restsOnPassage === true;
  const candidates: PassageCandidate[] = [];
  if (check.evidence) candidates.push({ citation: check.evidence, wholePassage });
  if (check.unsupported?.quoted) {
    candidates.push({ citation: check.unsupported.quoted, wholePassage });
  }
  if (solePart) candidates.push(...candidatesOfPart(solePart));
  for (const choice of check.correction?.choices ?? []) {
    candidates.push({ citation: choice.evidence, wholePassage: false });
  }
  for (const input of check.calculation?.figure.inputs ?? []) {
    candidates.push({ citation: input.citation, wholePassage: false });
    if (input.unitStatement) {
      candidates.push({ citation: input.unitStatement.citation, wholePassage: false });
    }
  }
  return candidates;
}

function partCheckOf(
  part: ClaimCheckPart,
  check: ClaimCheckAttributes,
  model: RecordSources["model"],
): PartCheck | null {
  if (part.verdict === null || part.verdict === "not-checked" || part.verdict === "checking") {
    return null;
  }
  const providerId = part.providerId !== undefined ? part.providerId : check.providerId;
  const modelId = part.modelId !== undefined ? part.modelId : check.modelId;
  const at = part.checkedAt ?? (check.checkedAt === "" ? null : check.checkedAt);
  return { model: model(providerId, modelId), at };
}

/**
 * A Part's working line is shown in the record only when its arithmetic adds up over the quotes
 * of the Passages the record shows for that Part; otherwise it is withheld so figures from an
 * unstored walled Passage cannot enter the record (#3973).
 */
function shownWorkedOut(
  part: ClaimCheckPart,
  evidence: RecordDocument | null,
  moreEvidence: readonly RecordDocument[],
): string | null {
  const worked = workedOutOf(part);
  if (worked === null) return null;
  const quotes = [evidence, ...moreEvidence].flatMap((doc) => (doc?.quote ? [doc.quote] : []));
  return workingAddsUp(worked, quotes) === true ? worked : null;
}

/**
 * Under a wall, a Contradicted mark whose shown evidence is visible says only what that visible
 * Passage says (its verbatim quote), with no judge free text and no correction wording (#4050).
 */
function visibleQuoteFallback(evidence: RecordDocument | null): string | null {
  const quote = evidence?.quote?.trim() ?? "";
  return quote !== "" ? quote : null;
}

function buildPartItem(
  part: ClaimCheckPart,
  label: string | null,
  check: ClaimCheckAttributes,
  sources: RecordSources,
  gate: WallGate,
  staleForReach: boolean,
  extraRefs: readonly ExtraReadRef[],
  markWithhold: boolean,
  canFallbackContradicted: boolean,
): {
  item: SentencePartItem;
  hasWalled: boolean;
  hasOutsideReach: boolean;
  hasGoneUnderWall: boolean;
} {
  const {
    evidence,
    judgedOn,
    moreEvidence,
    candidatesBlocked,
    hasWalled,
    hasOutsideReach,
    hasGoneUnderWall,
  } = resolvePassages(candidatesOfPart(part), sources, gate, staleForReach, [
    ...extraReadRefs(part),
    ...extraRefs,
  ]);
  const supported = part.verdict === "supported";
  let says: string | null;
  if (staleForReach || supported || part.verdict === null) {
    says = null;
  } else if (markWithhold || hasWalled || hasOutsideReach || hasGoneUnderWall) {
    says =
      part.verdict === "contradicted" &&
      canFallbackContradicted &&
      !candidatesBlocked &&
      judgedOn !== null
        ? visibleQuoteFallback(evidence)
        : null;
  } else {
    says =
      part.verdict === "contradicted"
        ? (partReasonText(sources.t, sources.language, part) ??
          shownWorkedOut(part, evidence, moreEvidence))
        : partReasonText(sources.t, sources.language, part);
  }
  return {
    hasWalled,
    hasOutsideReach,
    hasGoneUnderWall,
    item: {
      text: label ?? recordSentence(check.text.slice(part.span.start, part.span.end)),
      resultKey: partVerdictKey(part),
      word: partVerdictWord(part),
      supported,
      says,
      evidence,
      ...(moreEvidence.length > 0 && { moreEvidence }),
      judgedOn,
      check: partCheckOf(part, check, sources.model),
    },
  };
}

function soleSentenceSays(
  check: ClaimCheckAttributes,
  shown: ClaimCheckShown,
  result: SentenceResult,
  solePart: ClaimCheckPart | null,
  hasStoredPassages: boolean,
  evidence: RecordDocument | null,
  moreEvidence: readonly RecordDocument[],
  sources: Pick<RecordSources, "t" | "language">,
): string | null {
  if (shown.state === "not-checked") {
    return sentenceReasonText(sources.t, sources.language, shown, check);
  }
  if (result === "supported") return check.says;
  if (result === "contradicted") {
    return (
      check.says ??
      (solePart
        ? (partReasonText(sources.t, sources.language, solePart) ??
          shownWorkedOut(solePart, evidence, moreEvidence))
        : null)
    );
  }
  if (result === "unsupported" || result === "notFound" || result === "ownView") {
    const fromPart =
      solePart && solePart.verdict === "unsupported"
        ? partReasonText(sources.t, sources.language, solePart)
        : null;
    return (
      fromPart ??
      unsupportedReasonText(
        sources.t,
        sources.language,
        check.unsupported,
        result === "ownView",
        hasStoredPassages,
      ) ??
      check.says
    );
  }
  return check.says;
}

/**
 * A sentence as the record lists it: the record is a file that leaves the app, so an outside
 * agent's brackets read as written (#352).
 */
const recordSentence = (sentence: string): string =>
  withoutInertBrackets(comparableSentence(sentence));

/** A record cite's resolved source is its stable id, never a same-content replacement. */
function recordCiteDocumentOf(
  cite: RecordCiteResult,
  { documents, t }: Pick<RecordSources, "documents" | "t">,
): RecordDocument | null {
  const hasEvidence =
    cite.documentId !== undefined ||
    cite.documentName !== undefined ||
    cite.contentHash !== undefined ||
    cite.location !== undefined ||
    cite.pageFrom !== undefined ||
    cite.passage !== undefined;
  if (!hasEvidence) return null;
  const live = documents.find((each) => each.id === cite.documentId);
  const hasDocument = cite.documentId !== undefined || cite.documentName !== undefined;
  const sha256 = cite.contentHash ?? null;
  return {
    name: live?.name ?? cite.documentName ?? (hasDocument ? t("export.unnamedDocument") : ""),
    file: live ? (live.web?.address ?? fileNameOf(live.path)) : null,
    deleted: cite.documentId !== undefined && live === undefined,
    size: live && sha256 !== null && live.contentHash === sha256 ? live.size : null,
    sha256,
    location: citedLocation(cite, t, documents),
    quote: cite.passage ?? null,
  };
}

function topOf(fragment: Y.XmlFragment, element: Y.XmlElement): Y.XmlElement {
  let top = element;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  return top.parent === fragment ? top : element;
}

const idOf = (element: Y.XmlElement): string | null => {
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" && id !== "" ? id : null;
};

function blockOrigin(fragment: Y.XmlFragment, top: Y.XmlElement): TextOrigin | null {
  const id = idOf(top);
  if (fragment.doc && id !== null && textOriginOf(fragment.doc, id) !== null) return "other";
  return top.nodeName === ANSWER_BLOCK ? "ai" : null;
}

function holdsAiText(element: Y.XmlElement, from: number, to: number): boolean {
  for (const { node, start } of layout(element)) {
    if (!(node instanceof Y.XmlText)) continue;
    let offset = start;
    const runs: Run[] = node.toDelta();
    for (const run of runs) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      if (run.attributes?.[GENERATED_MARK] && offset < to && offset + length > from) return true;
      offset += length;
    }
  }
  return false;
}

export function readRecord(sources: RecordSources): {
  sentences: SentenceItem[];
  citations: CitationItem[];
  recordCites: RecordCiteItem[];
  /** The requests the sentences were checked with: what each check's unread files are kept by. */
  requests: string[];
  /** How many unmarked claims and Analysis table columns not recalculated the page counts as not checked (#3460). */
  notChecked: number;
} {
  const { fragment, documents, folderId, model } = sources;
  const gate = createWallGate(sources);
  const scope = fragment.doc ? mindScopeOf(fragment.doc) : null;
  const versions = versionsWithLibrary(documents, sources.libraryVersion);
  const footing = noteFooting(fragment, { versions, folderId, scope });
  const reading = readingOf(fragment, {
    versions,
    folderId,
    scope,
    reach: sources.reach ?? null,
    footing,
    title: sources.title,
  });

  const sentences: SentenceItem[] = [];
  const recordCites: RecordCiteItem[] = [];
  const requests: string[] = [];
  const checked = checkedSentences(fragment);
  for (const { element, from, to, check, sentence, cited, citations, place, noteText } of checked) {
    requests.push(check.request);
    const shown = reading.ofMarked(
      {
        sentence,
        citations,
        place,
        ...(noteText !== undefined && { noteText }),
      },
      check,
    );
    const result = sentenceResultOf(shown, check, cited.length);
    if (!result) continue;
    const chart = element.nodeName === CHART_NODE ? ({ kind: "chart" } as const) : {};
    const origin =
      blockOrigin(fragment, topOf(fragment, element)) ??
      (holdsAiText(element, from, to) ? "ai" : "user");
    const checked = {
      model: model(check.providerId, check.modelId),
      at: check.checkedAt === "" ? null : check.checkedAt,
      scope: check.scope,
    };
    const judges = [
      ...new Map(
        checkJudges(check).map((judge) => [
          `${judge.providerId}\u0000${judge.modelId}\u0000${judge.checkedAt}`,
          judge,
        ]),
      ).values(),
    ];
    const row = checkRowOf({
      from: sentences.length,
      text: sentence,
      ...chart,
      claim: { shown, check, ...chart },
      citations: citations.map((attributes, pos) => ({
        attributes,
        pos,
        check: citationState(attributes, documents, sources.kept).check,
      })),
      inTable: false,
      state: checkedSentence({ text: sentence, check: shown, skipped: false, kept: false }),
    });
    const toCite = row === "notYetCited" ? partToCite(check, citations) : null;
    const staleForReach = sources.reach != null && shown.state === "needs-recheck";
    const staleResult = result === "needsRecheck" || result === "changed";
    const verdictWord =
      staleForReach || staleResult
        ? undefined
        : (headUnsupportedWord(shown, check, cited.length) ?? undefined);
    const partRows = staleForReach || staleResult ? null : sentencePartRows(check);
    const solePart = check.parts?.length === 1 ? (check.parts[0] ?? null) : null;
    const fixedNoReading = shown.state === "not-checked" && NO_READING_REASONS.has(shown.reason);
    const reportedOutside = isReportedOutside(check);
    const reportedReadIds =
      reportedOutside && !fixedNoReading ? checkReadOf(fragment.doc, check.request) : null;
    const outsideReadRefs: ExtraReadRef[] =
      reportedReadIds !== null ? reportedReadIds.map((id) => ({ id })) : [];
    const outsideUnproven =
      reportedOutside && !fixedNoReading && reportedReadIds === null && !gate.seesAllDocuments;
    const fromAnswerUnproven =
      check.fromAnswer !== undefined &&
      check.readBeyondEvidence === undefined &&
      !gate.seesAllDocuments;
    const unproven = outsideUnproven || fromAnswerUnproven;
    const checkLevelExtraRefs: ExtraReadRef[] = [...checkLevelReadRefs(check), ...outsideReadRefs];
    const markExtraRefs: ExtraReadRef[] = [
      ...(check.parts ?? []).flatMap((part) => extraReadRefs(part)),
      ...checkLevelExtraRefs,
    ];
    const allMarkCandidates = [
      ...soleCandidates(check, solePart),
      ...(check.parts ?? []).flatMap(candidatesOfPart),
    ];
    const markWall = evaluateWall(allMarkCandidates, gate, markExtraRefs);
    let evidence: RecordDocument | null = null;
    let judgedOn: Partial<CitationAttributes> | null = null;
    let moreEvidence: RecordDocument[] = [];
    let says: string | null = null;
    let parts: SentencePartItem[] | undefined;
    let hasWalled = markWall.walledFolders.size > 0;
    let hasOutsideReach = !staleForReach && markWall.hasOutsideReach;
    let hasGoneUnderWall = !staleForReach && markWall.hasGoneUnderWall;
    if (staleResult) {
      // Needs re-check and Edited since check stay on check.evidence and check.says only, with no fallback.
      const resolved = resolvePassages(
        check.evidence ? [{ citation: check.evidence, wholePassage: restsOnPassage(check) }] : [],
        sources,
        gate,
        staleForReach,
      );
      const allWalled = staleForReach ? new Set<string>() : markWall.walledFolders;
      hasWalled = hasWalled || resolved.hasWalled;
      hasOutsideReach = hasOutsideReach || resolved.hasOutsideReach;
      hasGoneUnderWall = hasGoneUnderWall || resolved.hasGoneUnderWall;
      evidence = resolved.evidence;
      judgedOn = resolved.judgedOn;
      moreEvidence = [...resolved.moreEvidence];
      if (sources.reach == null && !staleForReach && allWalled.size > 0) {
        const extra = [...allWalled]
          .filter((folder) => !resolved.walledFolders.has(folder))
          .map((folder) => withheldDocument(folder, sources.t));
        if (evidence === null && extra.length > 0) {
          evidence = extra[0] ?? null;
          moreEvidence.push(...extra.slice(1));
        } else {
          moreEvidence.push(...extra);
        }
      }
      says =
        staleForReach || hasWalled || hasOutsideReach || hasGoneUnderWall || unproven
          ? null
          : check.says;
    } else if (partRows !== null) {
      const head = check.evidence
        ? resolvePassages(
            [{ citation: check.evidence, wholePassage: restsOnPassage(check) }],
            sources,
            gate,
            staleForReach,
          )
        : null;
      const markWithhold =
        hasWalled ||
        hasOutsideReach ||
        hasGoneUnderWall ||
        unproven ||
        (head?.hasWalled ?? false) ||
        (head?.hasOutsideReach ?? false) ||
        (head?.hasGoneUnderWall ?? false);
      const canFallbackContradicted =
        !markWall.candidatesBlocked && !(head?.candidatesBlocked ?? false);
      const builtParts = partRows.map(({ part, label }) =>
        buildPartItem(
          part,
          label,
          check,
          sources,
          gate,
          staleForReach,
          checkLevelExtraRefs,
          markWithhold,
          canFallbackContradicted,
        ),
      );
      hasWalled =
        hasWalled || (head?.hasWalled ?? false) || builtParts.some((each) => each.hasWalled);
      hasOutsideReach =
        hasOutsideReach ||
        (head?.hasOutsideReach ?? false) ||
        builtParts.some((each) => each.hasOutsideReach);
      hasGoneUnderWall =
        hasGoneUnderWall ||
        (head?.hasGoneUnderWall ?? false) ||
        builtParts.some((each) => each.hasGoneUnderWall);
      const withholdReason = hasWalled || hasOutsideReach || hasGoneUnderWall || unproven;
      evidence = head?.evidence ?? null;
      judgedOn = head?.judgedOn ?? null;
      parts = builtParts.map((each) => each.item);
      says =
        !staleForReach && (fixedNoReading || !withholdReason) && shown.state === "not-checked"
          ? sentenceReasonText(sources.t, sources.language, shown, check)
          : null;
    } else {
      const candidates = soleCandidates(check, solePart);
      const resolved = resolvePassages(candidates, sources, gate, staleForReach, markExtraRefs);
      evidence = resolved.evidence;
      judgedOn = resolved.judgedOn;
      moreEvidence = resolved.moreEvidence;
      hasWalled = hasWalled || resolved.hasWalled;
      hasOutsideReach = hasOutsideReach || resolved.hasOutsideReach;
      hasGoneUnderWall = hasGoneUnderWall || resolved.hasGoneUnderWall;
      if (staleForReach) {
        says = null;
      } else if (fixedNoReading && shown.state === "not-checked") {
        says = sentenceReasonText(sources.t, sources.language, shown, check);
      } else if (hasWalled || hasOutsideReach || hasGoneUnderWall || unproven) {
        says =
          result === "contradicted" && !resolved.candidatesBlocked && resolved.judgedOn !== null
            ? visibleQuoteFallback(evidence)
            : null;
      } else {
        says = soleSentenceSays(
          check,
          shown,
          result,
          solePart,
          candidates.length > 0,
          evidence,
          moreEvidence,
          sources,
        );
      }
    }
    const walledReason =
      !fixedNoReading &&
      ((hasWalled &&
        ((shown.state === "not-checked" && result === "notChecked") ||
          (sources.reach != null &&
            shown.state === "needs-recheck" &&
            shown.why === "reach" &&
            check.state === "not-checked"))) ||
        (sources.reach != null && shown.state === "not-checked" && shown.reason === "kept-inside"));
    if (walledReason && sources.reach != null) {
      says = sources.t("agents.check.reasonKeptInside");
    }
    const canShowToCite =
      !staleForReach && toCite !== null && canShowPassage(toCite.passage, gate, staleForReach);
    const toCiteOutcome = toCite !== null ? gate.checkCitation(toCite.passage) : null;
    const toCiteWalled =
      hasWalled ||
      hasOutsideReach ||
      hasGoneUnderWall ||
      unproven ||
      (toCiteOutcome !== null &&
        (toCiteOutcome.walledFolder !== null ||
          toCiteOutcome.outsideReach ||
          toCiteOutcome.goneUnderWall));
    sentences.push({
      kind: "sentence",
      text: recordSentence(sentence),
      result,
      ...(verdictWord && { verdictWord }),
      reason: shown.state === "not-checked" ? shown.reason : null,
      scope: check.scope,
      ...(isUserLibraryCheck(check) && { userLibrary: true as const }),
      ...(walledReason && { walledReason: true as const }),
      row,
      toCite: canShowToCite
        ? {
            says: toCiteWalled ? null : toCite.part.says,
            evidence: documentOf(toCite.passage, sources),
            judgedOn: toCite.passage,
          }
        : null,
      origin,
      says,
      evidence,
      ...(moreEvidence.length > 0 && { moreEvidence }),
      ...(parts && { parts }),
      judgedOn,
      check:
        result === "notChecked"
          ? null
          : judges.length > 1
            ? {
                ...checked,
                parts: judges.map((judge) => ({
                  model: model(judge.providerId, judge.modelId),
                  at: judge.checkedAt,
                })),
              }
            : checked,
    });
    for (const cite of check.recordCites ?? []) {
      const citeId =
        typeof cite.documentId === "string" &&
        cite.documentId !== "" &&
        !isLibraryDocumentId(cite.documentId)
          ? cite.documentId
          : null;
      const citeOutcome = citeId !== null ? gate.checkId(citeId) : null;
      const citeWalled = citeOutcome?.walledFolder ?? null;
      const citeWithheld =
        citeOutcome !== null &&
        (citeOutcome.walledFolder !== null ||
          citeOutcome.outsideReach ||
          citeOutcome.goneUnderWall);
      const visibleCandidates = (cite.candidates ?? [])
        .filter((candidate) => {
          if (isLibraryDocumentId(candidate.id)) return true;
          const outcome = gate.checkId(candidate.id);
          return outcome.walledFolder === null && !outcome.outsideReach && !outcome.goneUnderWall;
        })
        .map((candidate) => ({
          id: candidate.id,
          name: documents.find((each) => each.id === candidate.id)?.name ?? candidate.name,
        }));
      recordCites.push({
        kind: "record-cite",
        sentence: recordSentence(sentence),
        raw: cite.raw,
        from: cite.from ?? null,
        to: cite.to ?? null,
        outcome: cite.outcome,
        origin,
        evidence: citeWithheld
          ? citeWalled !== null && sources.reach == null
            ? withheldDocument(citeWalled, sources.t)
            : null
          : recordCiteDocumentOf(cite, sources),
        covered: citeWithheld ? null : (cite.covered ?? null),
        uncovered: citeWithheld ? null : (cite.uncovered ?? null),
        candidates: visibleCandidates,
        nearby:
          citeWithheld || !cite.nearby
            ? null
            : {
                location: citedLocation(cite.nearby, sources.t, documents),
                passage: cite.nearby.passage,
              },
        check: checked,
      });
    }
  }

  const doc = fragment.doc;
  const verification = doc ? verificationOf(doc) : null;
  const perCellWorkbook = isPerCellWorkbook(verification);
  const tableCache = createTableCache();
  const workbookCells = workbookCellsOf(verification, tableCache);
  const skipped = new Set((doc ? mindCheckOf(doc)?.skipped : undefined) ?? []);
  const resolvedBasis =
    verification && perCellWorkbook
      ? resolveWorkbookBasisFromBlocks(fragment, verification, skipped)
      : null;
  const every = everySentence(fragment);
  const opinions = doc ? resolveOpinions(every, readOpinionSentences(doc)) : [];
  const leftOut = (sentence: SelectedSentence, workbookClaim?: string) =>
    (workbookCells
      ? workbookClaim !== undefined
        ? resolvedBasis
          ? resolvedBasis.isSkipped(sentence.blockId, sentence.occurrence, sentence.text)
          : skipped.has(sentenceKey(workbookClaim))
        : skipped.has(sentenceKey(sentence.text))
      : skipped.has(sentenceKey(sentence.text)) && !inValueCell(sentence.figures)) ||
    opinions.some(
      (each) =>
        each.blockId === sentence.blockId &&
        each.text === sentence.text &&
        each.occurrence === sentence.occurrence,
    );
  const uncounted = emptyHealth();
  let place = 0;
  for (const sentence of every) {
    if (
      checked.some(
        (mark) =>
          mark.element === sentence.element && mark.from < sentence.to && mark.to > sentence.from,
      )
    )
      continue;
    let workbookClaim: string | undefined;
    if (workbookCells) {
      const cellClaim = tableClaim(sentence, workbookCells, tableCache);
      if (cellClaim === "not-a-claim") continue;
      if (cellClaim !== null) workbookClaim = cellClaim.claim;
    }
    const chart = sentence.element.nodeName === CHART_NODE;
    countSentence(uncounted, {
      from: place++,
      text: sentence.text,
      ...(chart && { kind: "chart" as const }),
      claim: null,
      citations: sentence.citations.map((attributes, pos) => ({
        attributes,
        pos,
        check: citationState(attributes, documents, sources.kept).check,
      })),
      inTable: false,
      state: checkedSentence({
        text: perCellWorkbook && workbookClaim !== undefined ? workbookClaim : sentence.text,
        hasFigures:
          chart ||
          (sentence.figures?.length ?? 0) > 0 ||
          (perCellWorkbook && workbookClaim !== undefined),
        check: null,
        skipped: leftOut(sentence, workbookClaim),
        kept: false,
      }),
    });
  }
  if (doc) {
    for (const block of fragment.toArray()) {
      if (!(block instanceof Y.XmlElement) || isProposed(block) || block.nodeName !== "table")
        continue;
      if (!keptBinding(doc, block.getAttribute(ANALYSIS_TABLE_ATTRIBUTE))) continue;
      countTable(
        uncounted,
        place++,
        tableShownIn(
          doc,
          nodeOf(block),
          "en",
          versions,
          sources.keptInside ? gate.keptInside : null,
        ),
      );
    }
  }
  const notChecked = checkRows(uncounted)
    .filter(({ row }) => row === "toCheck" || row === "cantCheck")
    .reduce((sum, { places }) => sum + places.length, 0);

  const attributesOf = new Map<Footnote, Partial<CitationAttributes>>();
  const idOf = new Map<Footnote, string>();
  const readOptions = {
    includeQuestions: false,
    footnote: (attributes: Record<string, unknown>): Footnote => {
      const note: Footnote = { source: "", unverified: false };
      attributesOf.set(note, citationAttributesOf(attributes));
      const id = attributes[BLOCK_ID_ATTRIBUTE];
      if (typeof id === "string") idOf.set(note, id);
      return note;
    },
    trimBeforeCitation: false,
    review: reviewReading(fragment),
    leavesApp: true,
  };
  const marks = fragment.doc ? signOffsOf(fragment.doc) : [];
  const signedOff = citationSentences(fragment);
  const signOffOfCitation = (
    id: string | undefined,
    attributes: Partial<CitationAttributes> | undefined,
  ): SignOffNow | null => {
    const sentence = id === undefined ? undefined : signedOff.get(id)?.sentence;
    const mark =
      id === undefined ? null : signOffOn(marks, { kind: "citation", id }, sources.personId);
    if (!mark || !attributes || sentence === undefined) return null;
    const cited = {
      documentId: attributes.documentId ?? null,
      contentHash: attributes.contentHash ?? null,
      quote: attributes.quote ?? null,
    };
    return signOffNow(
      signOffShown(mark, citationSignOffBasis(sentence, cited), [cited], versions),
      sources.personId,
    );
  };
  const signOffOf = (note: Footnote) => signOffOfCitation(idOf.get(note), attributesOf.get(note));
  const citations: CitationItem[] = [];
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.nodeName === QUESTION_BLOCK) continue;
    if (isProposed(child)) continue;
    const origin = blockOrigin(fragment, child);
    for (const group of groupsOf(readBlock(child, readOptions))) {
      citations.push(...citationsIn(group, { attributesOf, origin, sources, gate, signOffOf }));
    }
  }
  const inlineIds = new Set(idOf.values());
  for (const [id, { sentence, citation, element }] of signedOff) {
    if (inlineIds.has(id) || isProposed(topOf(fragment, element))) continue;
    const { says, evidence } = citationRecordFields(citation, sources, gate);
    citations.push({
      kind: "citation",
      text: recordSentence(sentence),
      result: citationState(citation, sources.documents, sources.kept).check,
      origin: blockOrigin(fragment, element) ?? "user",
      says,
      evidence,
      signOff: signOffOfCitation(id, citation),
    });
  }
  for (const mark of marks) {
    if (mark.target.kind !== "citation" || signedOff.has(mark.target.id)) continue;
    citations.push({
      kind: "citation",
      result: "gone",
      text: "",
      origin: null,
      says: null,
      evidence: null,
      signOff: signOffNow({ state: "checked", record: mark }, sources.personId),
    });
  }
  return { sentences, citations, recordCites, requests, notChecked };
}

function citationRecordFields(
  citation: Partial<CitationAttributes>,
  sources: RecordSources,
  gate: WallGate,
): { evidence: RecordDocument | null; says: string | null } {
  const own = gate.checkCitation(citation);
  if (own.walledFolder !== null || own.outsideReach || own.goneUnderWall) {
    return {
      evidence:
        own.walledFolder !== null && sources.reach == null
          ? withheldDocument(own.walledFolder, sources.t)
          : null,
      says: null,
    };
  }
  const evidence = documentOf(citation, sources);
  const verdict = citation.verdict ?? null;
  if (verdict === null) return { evidence, says: null };
  const batchDocs = citation.verdictDocuments;
  if (batchDocs && batchDocs.length > 0) {
    const blocked = batchDocs.some((id) => {
      const outcome = gate.checkId(id);
      return outcome.walledFolder !== null || outcome.outsideReach || outcome.goneUnderWall;
    });
    return { evidence, says: blocked ? null : verdict };
  }
  return { evidence, says: gate.seesAllDocuments ? verdict : null };
}

function citationsIn(
  group: readonly Inline[],
  context: {
    attributesOf: ReadonlyMap<Footnote, Partial<CitationAttributes>>;
    origin: TextOrigin | null;
    sources: RecordSources;
    gate: WallGate;
    signOffOf(note: Footnote): SignOffNow | null;
  },
): CitationItem[] {
  const { attributesOf, origin, sources, gate, signOffOf } = context;
  let plain = "";
  const aiAt: boolean[] = [];
  const placed: {
    offset: number;
    attributes: Partial<CitationAttributes>;
    signOff: SignOffNow | null;
  }[] = [];
  const add = (text: string, ai: boolean) => {
    for (const character of text) {
      plain += character;
      aiAt.push(ai);
    }
  };
  for (const inline of group) {
    if (inline.inserted) continue;
    if (inline.kind === "text") {
      add(inline.text, inline.ai === true);
    } else if (inline.kind === "figure") {
      add(inline.figure.shown, false);
    } else if (inline.kind === "citation") {
      const attributes = attributesOf.get(inline.footnote);
      if (attributes)
        placed.push({ offset: aiAt.length, attributes, signOff: signOffOf(inline.footnote) });
      add(INLINE_NODE, false);
    } else if (inline.kind === "break") {
      add("\n", false);
    }
  }
  const spans = sentenceSpans(plain);
  return placed.map(({ offset, attributes, signOff }): CitationItem => {
    const span = spans.find((each) => each.from <= offset && offset < each.to) ??
      spans.filter((each) => each.from <= offset).at(-1) ?? { from: 0, to: aiAt.length };
    const { says, evidence } = citationRecordFields(attributes, sources, gate);
    return {
      kind: "citation",
      text: comparableSentence(plain.slice(span.from, span.to)),
      result: citationState(attributes, sources.documents, sources.kept).check,
      origin: origin ?? (aiAt.slice(span.from, span.to).some(Boolean) ? "ai" : "user"),
      says,
      evidence,
      signOff,
    };
  });
}
