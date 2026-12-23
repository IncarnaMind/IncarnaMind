/**
 * Shared wall-gating primitives for check records, Word exports, shared pages, `check_mind`,
 * clipboard copies and handed-file checks (#4050, #4059).
 * Memoizes `keptInside` per call and skips scanning live Documents when `hasWall` already settles
 * whether any kept-inside Folder exists outside the Note.
 */

import type * as Y from "yjs";
import { checkReadOf } from "../../shared/checkRead";
import { liveDocumentOf } from "../../shared/citations";
import { partCitations, restsOnPassage } from "../../shared/claimParts";
import { partQuotes } from "../../shared/claimReason";
import { isLibraryDocumentId } from "../../shared/libraryFacts";
import type { SourceDocument } from "../../shared/sources";
import type {
  CheckedVersion,
  CitationAttributes,
  ClaimCheckAttributes,
  ClaimCheckFailure,
  ClaimCheckPart,
  RecordCiteResult,
} from "../api";

/**
 * Fixed `not-checked` reasons that involve no Document or Passage reading and carry no detail
 * slot (other than `{cap}` on `too-many`), so they stay visible even under a wall (#4050).
 */
export const NO_READING_REASONS: ReadonlySet<ClaimCheckFailure> = new Set([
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
  "evidence-unkept",
  "cites-itself",
  "library-unsettled",
]);

export interface ExtraReadRef {
  id: string;
  contentHash?: string;
}

export interface WallCheckOutcome {
  walledFolder: string | null;
  outsideReach: boolean;
  goneUnderWall: boolean;
}

export const isWallBlocked = (outcome: WallCheckOutcome): boolean =>
  outcome.walledFolder !== null || outcome.outsideReach || outcome.goneUnderWall;

export interface PassageCandidate {
  citation: Partial<CitationAttributes>;
  wholePassage: boolean;
}

export interface GatedCitation {
  own: WallCheckOutcome & { hasIdentity: boolean };
  ownBlocked: boolean;
  verdict: string | null;
}

export interface SentenceMarkWall {
  solePart: ClaimCheckPart | null;
  unproven: boolean;
  checkLevelExtraRefs: ExtraReadRef[];
  markExtraRefs: ExtraReadRef[];
  walledFolders: Set<string>;
  candidatesBlocked: boolean;
  hasOutsideReach: boolean;
  hasGoneUnderWall: boolean;
  withholdReason: boolean;
}

export interface GatedRecordCite {
  walledFolder: string | null;
  withheld: boolean;
  candidates: { id: string; name: string }[];
}

export interface WallGate {
  readonly hasWall: boolean;
  readonly seesAllDocuments: boolean;
  /**
   * A reason judged from an unknown set of Documents is withheld: the reader doesn't see every
   * Document, or is limited to some, so one deleted since may have been out of its reach (#4080).
   */
  readonly hidesUnknownReads: boolean;
  keptInside(id: string): string | null;
  checkId(id: string, contentHash?: string): WallCheckOutcome;
  checkCitation(citation: Partial<CitationAttributes>): WallCheckOutcome & { hasIdentity: boolean };
  /** Whether a Document a check read is out of the reader's sight; not a source, so not in `walled`. */
  hidesRead(id: string): boolean;
  /** The walled Documents asked about so far, by id, each with the Folder that keeps it. */
  readonly walled: ReadonlyMap<string, string>;
}

export interface WallGateSources {
  documents: readonly SourceDocument[];
  reach?: ReadonlySet<string> | null;
  keptInside?: ((documentId: string) => string | null) | null;
  hasWall?: boolean;
}

export function createWallGate(sources: WallGateSources): WallGate {
  const cache = new Map<string, string | null>();
  const rawKeptInside = sources.keptInside ?? null;
  const keptInside = (id: string): string | null => {
    if (!rawKeptInside || id === "" || isLibraryDocumentId(id)) return null;
    if (cache.has(id)) return cache.get(id) ?? null;
    const folder = rawKeptInside(id);
    cache.set(id, folder);
    return folder;
  };
  let anyDocOutsideReach = false;
  if (sources.reach != null) {
    for (const doc of sources.documents) {
      if (!sources.reach.has(doc.id)) {
        anyDocOutsideReach = true;
        break;
      }
    }
  }
  // When `hasWall` is explicitly provided (`workWall.hasWallOutside`), skip scanning every live
  // Document through `keptInside`: `true` already settles that a wall exists, and `false` guarantees
  // no kept-inside Folder exists outside the Mind (#4050).
  let anyDocWalled = false;
  if (sources.hasWall === undefined && rawKeptInside) {
    for (const doc of sources.documents) {
      if (keptInside(doc.id) !== null) {
        anyDocWalled = true;
        break;
      }
    }
  }
  const hasWall = sources.reach != null || sources.hasWall === true || anyDocWalled;
  const seesAllDocuments = !anyDocWalled && !anyDocOutsideReach && sources.hasWall !== true;

  const walled = new Map<string, string>();
  const folderOf = (id: string, liveId = id, source = true): string | null => {
    const folder = keptInside(liveId) ?? (liveId === id ? null : keptInside(id));
    if (folder !== null && source) walled.set(liveId, folder);
    return folder;
  };

  const outcomeOf = (id: string, contentHash?: string, source = true): WallCheckOutcome => {
    if (id === "" || isLibraryDocumentId(id)) {
      return { walledFolder: null, outsideReach: false, goneUnderWall: false };
    }
    const live = liveDocumentOf(
      { documentId: id, ...(contentHash ? { contentHash } : {}) },
      sources.documents,
    );
    if (live) {
      const folder = folderOf(id, live.id, source);
      const outsideReach = sources.reach != null && !sources.reach.has(live.id);
      return { walledFolder: folder, outsideReach, goneUnderWall: false };
    }
    const folder = folderOf(id, id, source);
    const outsideReach = sources.reach != null && !sources.reach.has(id);
    return { walledFolder: folder, outsideReach, goneUnderWall: hasWall };
  };

  const checkId = (id: string, contentHash?: string): WallCheckOutcome =>
    outcomeOf(id, contentHash);
  const hidesRead = (id: string): boolean => isWallBlocked(outcomeOf(id, undefined, false));

  const checkCitation = (
    citation: Partial<CitationAttributes>,
  ): WallCheckOutcome & { hasIdentity: boolean } => {
    const rawId = typeof citation.documentId === "string" ? citation.documentId : "";
    if (rawId !== "" && isLibraryDocumentId(rawId)) {
      return { walledFolder: null, outsideReach: false, goneUnderWall: false, hasIdentity: true };
    }
    const live = liveDocumentOf(citation, sources.documents);
    if (live) {
      const folder = folderOf(rawId || live.id, live.id);
      const outsideReach = sources.reach != null && !sources.reach.has(live.id);
      return { walledFolder: folder, outsideReach, goneUnderWall: false, hasIdentity: true };
    }
    const folder = rawId !== "" ? folderOf(rawId) : null;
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

  const hidesUnknownReads = !seesAllDocuments || sources.reach != null;
  return {
    hasWall,
    seesAllDocuments,
    hidesUnknownReads,
    keptInside,
    checkId,
    checkCitation,
    hidesRead,
    walled,
  };
}

export function addRef(
  refs: Map<string, ExtraReadRef>,
  rawId: string | null | undefined,
  contentHash?: string | null,
): void {
  const id = typeof rawId === "string" ? rawId : "";
  const hash = typeof contentHash === "string" && contentHash !== "" ? contentHash : undefined;
  // Kept when named by its bytes alone: a read set resolves it, or counts as unknown (#4080).
  if ((id === "" && !hash) || isLibraryDocumentId(id)) return;
  const key = `${id}\u0000${hash ?? ""}`;
  if (!refs.has(key)) refs.set(key, hash ? { id, contentHash: hash } : { id });
}

export function extraReadRefs(part: ClaimCheckPart): ExtraReadRef[] {
  const refs = new Map<string, ExtraReadRef>();
  const addVersions = (versions: readonly CheckedVersion[] | undefined) => {
    for (const version of versions ?? []) addRef(refs, version.documentId, version.contentHash);
  };
  const addJudgment = (judgment: {
    versions?: readonly CheckedVersion[];
    evidence?: CitationAttributes | readonly CitationAttributes[] | null;
    readBeyondEvidence?: readonly string[];
    readDocuments?: readonly { documentId: string }[];
    working?: { rows: readonly { citation: Partial<CitationAttributes> }[] };
  }) => {
    addVersions(judgment.versions);
    const ev = judgment.evidence;
    if (Array.isArray(ev)) {
      for (const cite of ev) addRef(refs, cite.documentId, cite.contentHash);
    } else if (ev && "documentId" in ev) {
      addRef(refs, ev.documentId, ev.contentHash);
    }
    for (const id of judgment.readBeyondEvidence ?? []) addRef(refs, id);
    for (const read of judgment.readDocuments ?? []) addRef(refs, read.documentId);
    for (const row of judgment.working?.rows ?? []) {
      addRef(refs, row.citation.documentId, row.citation.contentHash);
    }
  };
  addJudgment(part);
  if (part.coverage) {
    for (const cite of part.coverage.domainEvidence) {
      addRef(refs, cite.documentId, cite.contentHash);
    }
    for (const member of part.coverage.members) {
      for (const cite of member.evidence) addRef(refs, cite.documentId, cite.contentHash);
    }
  }
  for (const figure of part.figures ?? []) addJudgment(figure.result);
  if (part.remainder) addJudgment(part.remainder);
  return [...refs.values()];
}

export function checkLevelReadRefs(check: ClaimCheckAttributes): ExtraReadRef[] {
  const refs = new Map<string, ExtraReadRef>();
  const addBasis = (basis: {
    evidence?: Partial<CitationAttributes> | null;
    replaced?: readonly Partial<CitationAttributes>[];
    versions?: readonly CheckedVersion[];
    readBeyondEvidence?: readonly string[];
    readDocuments?: readonly { documentId: string }[];
    working?: { rows: readonly { citation: Partial<CitationAttributes> }[] };
  }) => {
    if (basis.evidence) addRef(refs, basis.evidence.documentId, basis.evidence.contentHash);
    for (const cite of basis.replaced ?? []) addRef(refs, cite.documentId, cite.contentHash);
    for (const version of basis.versions ?? []) {
      addRef(refs, version.documentId, version.contentHash);
    }
    for (const id of basis.readBeyondEvidence ?? []) addRef(refs, id);
    for (const read of basis.readDocuments ?? []) addRef(refs, read.documentId);
    for (const row of basis.working?.rows ?? []) {
      addRef(refs, row.citation.documentId, row.citation.contentHash);
    }
  };
  addBasis(check);
  for (const figure of check.figures ?? []) addBasis(figure);
  if (check.remainder) addBasis(check.remainder);
  return [...refs.values()];
}

export const isReportedOutside = (check: ClaimCheckAttributes): boolean =>
  check.outside === true && check.providerId === null;

export function evaluateWall(
  candidates: readonly { citation: Partial<CitationAttributes> }[],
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

export function canShowPassage(
  citation: Partial<CitationAttributes>,
  gate: WallGate,
  staleForReach = false,
): boolean {
  if (staleForReach) return false;
  const checked = gate.checkCitation(citation);
  if (isWallBlocked(checked)) return false;
  return checked.hasIdentity;
}

export function gateCitation(citation: Partial<CitationAttributes>, gate: WallGate): GatedCitation {
  const own = gate.checkCitation(citation);
  const ownBlocked = isWallBlocked(own);
  if (ownBlocked) return { own, ownBlocked: true, verdict: null };
  const verdict = citation.verdict ?? null;
  if (verdict === null) return { own, ownBlocked: false, verdict: null };
  const batchDocs = citation.verdictDocuments;
  if (batchDocs && batchDocs.length > 0) {
    const blocked = batchDocs.some((id) => gate.hidesRead(id));
    return { own, ownBlocked: false, verdict: blocked ? null : verdict };
  }
  return { own, ownBlocked: false, verdict: gate.seesAllDocuments ? verdict : null };
}

export function candidatesOfPart(part: ClaimCheckPart): PassageCandidate[] {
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

export function soleCandidates(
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

export function evaluateSentenceMarkWall(
  doc: Y.Doc | null | undefined,
  check: ClaimCheckAttributes,
  gate: WallGate,
  fixedNoReading = false,
): SentenceMarkWall {
  const solePart = check.parts?.length === 1 ? (check.parts[0] ?? null) : null;
  const reportedOutside = isReportedOutside(check);
  const reportedReadIds =
    reportedOutside && !fixedNoReading ? checkReadOf(doc, check.request) : null;
  const outsideReadRefs: ExtraReadRef[] =
    reportedReadIds !== null ? reportedReadIds.map((id) => ({ id })) : [];
  const hidden = gate.hidesUnknownReads;
  const outsideUnproven = reportedOutside && !fixedNoReading && reportedReadIds === null && hidden;
  const fromAnswerUnproven = hidden && check.fromAnswer !== undefined && !check.readBeyondEvidence;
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
  const withholdReason =
    markWall.walledFolders.size > 0 ||
    markWall.hasOutsideReach ||
    markWall.hasGoneUnderWall ||
    unproven;
  return {
    solePart,
    unproven,
    checkLevelExtraRefs,
    markExtraRefs,
    ...markWall,
    withholdReason,
  };
}

export function gateRecordCite(
  cite: RecordCiteResult,
  gate: WallGate,
  documents: readonly SourceDocument[],
): GatedRecordCite {
  const citeId =
    typeof cite.documentId === "string" &&
    cite.documentId !== "" &&
    !isLibraryDocumentId(cite.documentId)
      ? cite.documentId
      : null;
  const citeOutcome = citeId !== null ? gate.checkId(citeId) : null;
  const walledFolder = citeOutcome?.walledFolder ?? null;
  const withheld = citeOutcome !== null && isWallBlocked(citeOutcome);
  const candidates = (cite.candidates ?? [])
    .filter((candidate) => {
      if (isLibraryDocumentId(candidate.id)) return true;
      return !isWallBlocked(gate.checkId(candidate.id));
    })
    .map((candidate) => ({
      id: candidate.id,
      name: liveDocumentOf({ documentId: candidate.id }, documents)?.name ?? candidate.name,
    }));
  return { walledFolder, withheld, candidates };
}

/**
 * Under a wall, a Contradicted mark whose shown evidence is visible says only what that visible
 * Passage says (its verbatim quote), with no judge free text and no correction wording (#4050).
 */
export function visibleQuoteFallback(quote: string | null | undefined): string | null {
  const trimmed = quote?.trim() ?? "";
  return trimmed !== "" ? trimmed : null;
}

/**
 * Gates the Document name on an `outside-scope` reason under a wall (#4050): marks storing
 * `detailDocumentId` check that id through `gate`, while older marks with only the name drop
 * the name whenever the reader has any wall.
 */
export function gateOutsideScopeDetail(
  reason: ClaimCheckFailure | null,
  detail: string | null,
  detailDocumentId: string | null | undefined,
  gate: WallGate,
): string | null {
  if (reason !== "outside-scope") return detail;
  if (typeof detailDocumentId === "string" && detailDocumentId !== "") {
    const outcome = gate.checkId(detailDocumentId);
    return outcome.walledFolder !== null || outcome.outsideReach || outcome.goneUnderWall
      ? null
      : detail;
  }
  return gate.hasWall ? null : detail;
}
