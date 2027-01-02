/**
 * What a Mind's checks left on it, read for the check record (#738): each
 * checked sentence, Citation and record cite with its result, the Document version it
 * rests on, who checked it and when, and whose text it is. What the Mind's own
 * marks and Citations and the Documents as they are now don't hold is left
 * empty, never guessed.
 */

import * as Y from "yjs";
import { isWorkbookTextFigure } from "../../shared/calculatedFigures";
import { readChart } from "../../shared/charts";
import { doesntAddUp, sumComment } from "../../shared/checkedSums";
import { citationAttributesOf, citationState, citedLocation } from "../../shared/citations";
import { partToCite } from "../../shared/citedNow";
import { readClaimChange } from "../../shared/claimChange";
import {
  checkedSentence,
  checkJudges,
  inheritJudgeIdentity,
  isUserLibraryCheck,
  type SentenceResult,
  sentenceResultOf,
} from "../../shared/claimChecks";
import { restsOnPassage } from "../../shared/claimParts";
import {
  type HeadVerdictWord,
  headUnsupportedWord,
  type PartVerdictWord,
  partReasonText,
  partVerdictKey,
  partVerdictWord,
  sentencePartRows,
} from "../../shared/claimReason";
import { withoutTitles } from "../../shared/deckTitles";
import { emptyHealth } from "../../shared/emptyHealth";
import { keptBinding } from "../../shared/figureRuns";
import type { MessageKey } from "../../shared/i18n";
import { withoutInertBrackets } from "../../shared/inertBrackets";
import { versionsWithLibrary } from "../../shared/libraryFacts";
import type { Translate } from "../../shared/locations";
import { isSkippedLine, sentenceKey } from "../../shared/mindCheck";
import { mindScopeOf } from "../../shared/mindScope";
import { checkRowOf } from "../../shared/noteHealth";
import { isOpinion, readOpinionSentences, resolveOpinions } from "../../shared/opinions";
import { comparableSentence, INLINE_NODE, sentenceSpans, wordsAt } from "../../shared/sentences";
import {
  citationSignOffBasis,
  signOffNow,
  signOffOn,
  signOffShown,
  signOffsOf,
} from "../../shared/signOffs";
import { verificationOf } from "../../shared/verification";
import { createRecordNotFoundTracker, type SentenceRow } from "../../shared/workbookNotFound";
import { groupsOf, isProposed } from "../aiUseStatement/figures";
import { nodeOf } from "../answers/blocks";
import { inValueCell } from "../answers/checks/figureOccurrences";
import { rowCoveredFor, rowKeyOf } from "../answers/checks/rowResults";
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
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  type CitationAttributes,
  type CitationCheck,
  type ClaimChange,
  type ClaimCheckAttributes,
  type ClaimCheckFailure,
  type ClaimCheckPart,
  type ClaimCheckScope,
  type KeptCitationText,
  QUESTION_BLOCK,
  type RecordCiteResult,
  type SignOffNow,
} from "../api";
import type { ModelDescription, ModelLookup } from "../chatModelNames";
import type { CheckRecordDocument } from "../documents/sideTables";
import { noteFooting } from "../figureSchedule";
import type { Language } from "../language";
import { isLeftOut } from "../leftOut";
import { type Footnote, type Inline, readBlock, reviewReading } from "../mindText";
import { skippedIn } from "../referenceChecks/list";
import {
  enclosingWalledAnalysisTable,
  hasWalledWorkbookTextFigureInSpan,
  walledDetailOfSpan,
} from "./analysisWall";
import { asRecorded, foundAgainst } from "./keptSentences";
import { markReadSet } from "./markReadSet";
import { documentOf, recordCiteDocumentOf } from "./recordDocuments";
import { gateReplacedQuotes } from "./replacedWall";
import {
  notCheckedPartReasonText,
  notCheckedReasonText,
  recheckReasonText,
  shownWorkedOut,
  soleSentenceSays,
} from "./says";
import { tableLinesOf } from "./tableLine";
import { createPlaceCounter, type UnlistedPlaces, unlistedCounts } from "./unlistedPlaces";
import {
  candidatesOfPart,
  canShowPassage,
  createWallGate,
  type ExtraReadRef,
  evaluateSentenceMarkWall,
  extraReadRefs,
  gateCitation,
  gateRecordCite,
  NO_READING_REASONS,
  type PassageCandidate,
  soleCandidates,
  visibleQuoteFallback,
  type WallGate,
} from "./wallGate";
import { citationsWalledFolder, figureCitationsOf, isChartBehindWall } from "./wallWording";
import { withheldDocumentLabel } from "./withheldLabel";
import { blockIdOf, blockOrigin, holdsAiText } from "./writtenBy";

export type TextOrigin = "user" | "ai" | "other";

export interface RecordDocument {
  name: string;
  /** The file's name where it is kept, or a web page's address and the day it was saved; null once the Document is gone. */
  file: string | null;
  deleted: boolean;
  /** In bytes, when this version is the file as it is now. */
  size: number | null;
  /** The SHA-256 of the file's bytes, in hex. */
  sha256: string | null;
  /** The file's version now, where it reads the same as the one checked, which the result stands on too. */
  sha256Now?: string;
  location: string | null;
  quote: string | null;
}

interface RecordItemFields {
  text: string;
  /** What its file lists in place of `text`: a table's row, or a cell under its row and column. */
  line?: string;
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
  /** The check's specific head verdict word when the card names one ("overstated", "partly-supported", "units-may-differ" or "doesnt-add-up"). */
  verdictWord?: HeadVerdictWord;
  /** That its total doesn't add up, and how (#2994): said by its own table, not by a Document. */
  gap?: string;
  /** The User kept the sentence as it is against this result (`RecordSources.listKept`). */
  kept?: true;
  /** Why no verdict shows, for a sentence that is Not checked. */
  reason: ClaimCheckFailure | null;
  /** The row of the Note's check card that counts it (#3453), by the rule its page counts by; null when none does. */
  row: SentenceRow | null;
  /** The Block it stands in; null when that has no id. */
  blockId?: string | null;
  /** The User left its Block out of what an AI is given: an AI is told its count, never its words. */
  leftOut?: true;
  /** What its check says to write instead; none where any Document it rests on is kept from the reader. */
  change?: ClaimChange;
  /** The Passage the check judged it on, as the mark keeps it; null when none backs it. */
  judgedOn: Partial<CitationAttributes> | null;
  /** Further Passages the check rested on beyond `evidence`, each gated by reach and walling. */
  moreEvidence?: RecordDocument[];
  /** Confirmed older-Document quotes replaced by a newer dated Document on a supported mark (#4376). */
  replaced?: RecordDocument[];
  /** A cited court decision is not in the Documents, so its holding wasn't checked. */
  citedCaseUnchecked?: true;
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
  /** Non-Library Document ids read to produce this sentence's mark, for second-order tracking (#4050). */
  readDocumentIds?: readonly string[];
  /** True when the mark's own read set is unknown (older outside-AI or older fromAnswer mark, #4050). */
  readSetUnknown?: true;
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
      line?: never;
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
  documents: readonly CheckRecordDocument[];
  kept: readonly KeptCitationText[];
  /** Lists a sentence the User kept against what its check found, as their own export does (#4956). */
  listKept?: boolean;
  folderId: string | null;
  /** The Mind's own title (`TITLE_FRAMES`). */
  title: string;
  t: Translate;
  model: ModelLookup;
  readQuote(attributes: Partial<CitationAttributes>): string | null;
  /** The User, whose own check marks are theirs (#1933); null before they make one. */
  personId: string | null;
  /** The Documents whoever the record is for reaches: an outside agent's; null for the User. */
  reach?: ReadonlySet<string> | null;
  /** The version of the Library lists whoever the record is for reaches (#2525); null when none. */
  libraryVersion?: string | (() => string | null | undefined) | null;
  /** The walled Folder that keeps a Document inside it, seen from the Mind; null when it may read it. */
  keptInside?: ((documentId: string) => string | null) | null;
  /** Whether any kept-inside Folder exists outside this Mind, even if currently empty (#4050). */
  hasWall?: boolean;
  /** Shared `WallGate` created once by `createCheckRecord.build` and reused across all sections (#4050). */
  gate?: WallGate;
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

const withheldDocument = (t: RecordSources["t"]): RecordDocument => ({
  name: withheldDocumentLabel(t),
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
    };
  }
  const seen = new Set<string>();
  const kept: PassageCandidate[] = [];
  let hasWalled = false;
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
        hasWalled = true;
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
    if (outcome.walledFolder !== null) hasWalled = true;
    if (outcome.outsideReach) hasOutsideReach = true;
    if (outcome.goneUnderWall) hasGoneUnderWall = true;
  }
  const withheldDocs = sources.reach == null && hasWalled ? [withheldDocument(sources.t)] : [];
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
  };
}

function partCheckOf(
  part: ClaimCheckPart,
  check: ClaimCheckAttributes,
  model: RecordSources["model"],
): PartCheck | null {
  if (part.verdict === null || part.verdict === "not-checked" || part.verdict === "checking") {
    return null;
  }
  const { providerId = null, modelId = null, agent } = inheritJudgeIdentity(part, check);
  const at = part.checkedAt ?? (check.checkedAt === "" ? null : check.checkedAt);
  return { model: model(providerId, modelId, agent), at };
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
        ? visibleQuoteFallback(evidence?.quote)
        : null;
  } else {
    says =
      part.verdict === "contradicted"
        ? (partReasonText(sources.t, sources.language, part) ??
          shownWorkedOut(part, evidence, moreEvidence))
        : notCheckedPartReasonText(part, sources, gate);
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

/**
 * A sentence as the record lists it: the record is a file that leaves the app, so an outside
 * agent's brackets read as written (#352).
 */
const recordSentence = (sentence: string): string =>
  withoutInertBrackets(comparableSentence(sentence));

function topOf(fragment: Y.XmlFragment, element: Y.XmlElement): Y.XmlElement {
  let top = element;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  return top.parent === fragment ? top : element;
}

export function readRecord(sources: RecordSources): {
  sentences: SentenceItem[];
  citations: CitationItem[];
  recordCites: RecordCiteItem[];
  /** The requests the sentences were checked with: what each check's unread files are kept by. */
  requests: string[];
  /** How many unmarked claims and Analysis table columns not recalculated the page counts as not checked (#3460). */
  notChecked: number;
  unlisted: UnlistedPlaces;
} {
  const { fragment, documents, folderId, model } = sources;
  const gate = sources.gate ?? createWallGate(sources);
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
  const uncounted = emptyHealth();
  const count = createPlaceCounter(uncounted, gate, sources.reach ?? null);
  let place = 0;
  const readNow = (citations: readonly Partial<CitationAttributes>[]) =>
    citations.map((attributes, pos) => ({
      attributes,
      pos,
      check: citationState(attributes, documents, sources.kept).check,
    }));
  const checked = checkedSentences(fragment);
  const lineOf = tableLinesOf(fragment.doc ? verificationOf(fragment.doc) : null);
  const notFound = createRecordNotFoundTracker();
  for (const {
    element,
    from,
    to,
    sentences: sentenceSpan,
    sentence,
    said,
    cited,
    citations,
    place: citedAt,
    noteText,
    ...marked
  } of checked) {
    const at = {
      sentence,
      said,
      citations,
      place: citedAt,
      ...(noteText !== undefined && { noteText }),
    };
    const { check, shown, kept } = asRecorded(
      reading.asNow(marked.check),
      (each) => reading.ofMarked(at, each),
      sources.listKept,
    );
    requests.push(check.request);
    const result = sentenceResultOf(shown, check, cited.length);
    const chart = element.nodeName === CHART_NODE ? ({ kind: "chart" } as const) : {};
    const blockWalled =
      !gate.seesAllDocuments &&
      ((element.nodeName === CHART_NODE &&
        isChartBehindWall(readChart(element.getAttributes()), gate, fragment.doc, fragment)) ||
        enclosingWalledAnalysisTable(element, gate));
    const spanWalled =
      blockWalled ||
      hasWalledWorkbookTextFigureInSpan(element, sentenceSpan.from, sentenceSpan.to, gate) ||
      (sources.reach != null &&
        !gate.seesAllDocuments &&
        walledDetailOfSpan(element, sentenceSpan.from, sentenceSpan.to, gate) !== null);
    const sentenceText = spanWalled ? withheldDocumentLabel(sources.t) : recordSentence(said);
    if (!result || (kept && !foundAgainst(check, result))) {
      if (kept || shown.state === "kept")
        count.sentence({
          from: place++,
          text: spanWalled ? sentenceText : sentence,
          ...chart,
          claim: null,
          citations: readNow(citations),
          inTable: false,
          state: { kind: "kept" },
        });
      continue;
    }
    const origin =
      blockOrigin(fragment, element) ?? (holdsAiText(element, from, to) ? "ai" : "user");
    const checked = {
      model: model(check.providerId, check.modelId, check.agent),
      at: check.checkedAt === "" ? null : check.checkedAt,
      scope: check.scope,
    };
    const judges = [
      ...new Map(
        checkJudges(check).map((judge) => [
          `${judge.providerId}\u0000${judge.agent ?? ""}\u0000${judge.modelId ?? ""}\u0000${judge.checkedAt}`,
          judge,
        ]),
      ).values(),
    ];
    const countedSentence = {
      from: sentences.length,
      text: sentence,
      ...chart,
      claim: { shown, check, ...chart },
      citations: readNow(citations),
      inTable: false,
      noteHeading:
        element.nodeName === "heading" && (!fragment.doc || verificationOf(fragment.doc) === null),
      state: checkedSentence({ text: sentence, check: shown, skipped: false, kept: false }),
    };
    const row = checkRowOf(countedSentence);
    notFound.observe(sentences.length, countedSentence, shown, check);
    const toCite = row === "notYetCited" ? partToCite(check, citations) : null;
    const staleForReach = sources.reach != null && shown.state === "needs-recheck";
    const staleResult = result === "needsRecheck" || result === "changed";
    const verdictWord =
      staleForReach || staleResult
        ? undefined
        : (headUnsupportedWord(shown, check, cited.length) ?? undefined);
    const asSaid = check.text === sentence ? { ...check, text: said } : check;
    const partRows = staleForReach || staleResult ? null : sentencePartRows(asSaid);
    const fixedNoReading = shown.state === "not-checked" && NO_READING_REASONS.has(shown.reason);
    const markWall = evaluateSentenceMarkWall(fragment.doc, check, gate, fixedNoReading);
    const { solePart, unproven, checkLevelExtraRefs, markExtraRefs } = markWall;
    const gatedReplaced =
      result === "supported" && !staleForReach && !staleResult && partRows === null
        ? gateReplacedQuotes(check.replaced, gate)
        : { visible: [], blocked: false };
    const replacedDocs = gatedReplaced.visible.map((cite) => documentOf(cite, sources));
    let evidence: RecordDocument | null = null;
    let judgedOn: Partial<CitationAttributes> | null = null;
    let moreEvidence: RecordDocument[] = [];
    let says: string | null = null;
    let parts: SentencePartItem[] | undefined;
    let hasWalled = markWall.walledFolders.size > 0 || spanWalled;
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
      hasWalled = hasWalled || resolved.hasWalled;
      hasOutsideReach = hasOutsideReach || resolved.hasOutsideReach;
      hasGoneUnderWall = hasGoneUnderWall || resolved.hasGoneUnderWall;
      evidence = resolved.evidence;
      judgedOn = resolved.judgedOn;
      moreEvidence = [...resolved.moreEvidence];
      if (
        sources.reach == null &&
        !staleForReach &&
        !resolved.hasWalled &&
        markWall.walledFolders.size > 0
      ) {
        const extra = withheldDocument(sources.t);
        if (evidence === null) evidence = extra;
        else moreEvidence.push(extra);
      }
      says =
        staleForReach || hasWalled || hasOutsideReach || hasGoneUnderWall || unproven
          ? null
          : result === "needsRecheck" && shown.state === "needs-recheck"
            ? recheckReasonText(shown.why, sources.t)
            : null;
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
          asSaid,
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
      parts = builtParts.map((each) =>
        spanWalled ? { ...each.item, text: sentenceText } : each.item,
      );
      says =
        !staleForReach && (fixedNoReading || !withholdReason) && shown.state === "not-checked"
          ? notCheckedReasonText(shown, check, sources, gate, true)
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
        says = notCheckedReasonText(shown, check, sources, gate, false);
      } else if (
        hasWalled ||
        hasOutsideReach ||
        hasGoneUnderWall ||
        unproven ||
        gatedReplaced.blocked
      ) {
        says =
          result === "contradicted" && !resolved.candidatesBlocked && resolved.judgedOn !== null
            ? visibleQuoteFallback(evidence?.quote)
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
          gate,
          replacedDocs.length > 0,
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
    const gap =
      verdictWord === "doesnt-add-up" || (result === "contradicted" && doesntAddUp(check));
    if (shown.state === "not-checked" && shown.reason === "no-text" && evidence)
      evidence = { ...evidence, quote: null };
    const isWithheld = hasWalled || hasOutsideReach || hasGoneUnderWall || unproven;
    const canShowToCite =
      !staleForReach && toCite !== null && canShowPassage(toCite.passage, gate, staleForReach);
    const toCiteOutcome = toCite !== null ? gate.checkCitation(toCite.passage) : null;
    const toCiteWalled =
      isWithheld ||
      (toCiteOutcome !== null &&
        (toCiteOutcome.walledFolder !== null ||
          toCiteOutcome.outsideReach ||
          toCiteOutcome.goneUnderWall));
    const readSet = markReadSet(fragment.doc, check, documents, fixedNoReading);
    const change = row === "look" && !isWithheld ? readClaimChange(check.change) : null;
    sentences.push({
      kind: "sentence",
      text: sentenceText,
      ...(spanWalled
        ? {}
        : lineOf(element, sentenceText, check.judgedWith?.file !== undefined || undefined)),
      result,
      ...(verdictWord && { verdictWord }),
      ...(kept && { kept: true as const }),
      reason: shown.state === "not-checked" ? shown.reason : null,
      scope: check.scope,
      ...(isUserLibraryCheck(check) && { userLibrary: true as const }),
      ...(walledReason && { walledReason: true as const }),
      ...(readSet.documentIds.length > 0 && { readDocumentIds: readSet.documentIds }),
      ...(readSet.unknown && { readSetUnknown: true as const }),
      row,
      blockId: blockIdOf(element),
      ...(isLeftOut(element) && { leftOut: true as const }),
      ...(change && { change }),
      toCite: canShowToCite
        ? {
            says: toCiteWalled ? null : toCite.part.says,
            evidence: documentOf(toCite.passage, sources),
            judgedOn: toCite.passage,
          }
        : null,
      origin,
      says,
      ...(gap && !spanWalled && { gap: sumComment(sources.t, check) }),
      evidence,
      ...(moreEvidence.length > 0 && { moreEvidence }),
      ...(replacedDocs.length > 0 && { replaced: replacedDocs }),
      ...(check.citedCaseUnchecked &&
        !staleResult &&
        !staleForReach && { citedCaseUnchecked: true as const }),
      ...(parts && { parts }),
      judgedOn,
      check:
        result === "notChecked"
          ? null
          : judges.length > 1
            ? {
                ...checked,
                parts: judges.map((judge) => ({
                  model: model(judge.providerId, judge.modelId, judge.agent),
                  at: judge.checkedAt,
                })),
              }
            : checked,
    });
    for (const cite of check.recordCites ?? []) {
      const {
        walledFolder: citeWalled,
        withheld: citeWithheld,
        candidates: visibleCandidates,
      } = gateRecordCite(cite, gate, documents);
      recordCites.push({
        kind: "record-cite",
        sentence: sentenceText,
        raw: cite.raw,
        from: cite.from ?? null,
        to: cite.to ?? null,
        outcome: cite.outcome,
        origin,
        evidence: citeWithheld
          ? citeWalled !== null && sources.reach == null
            ? withheldDocument(sources.t)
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
  notFound.apply(sentences, verification, documents);
  const perCellWorkbook = isPerCellWorkbook(verification);
  const tableCache = createTableCache();
  const workbookCells = workbookCellsOf(verification);
  const skipped = skippedIn(fragment);
  const resolvedBasis =
    verification && perCellWorkbook
      ? resolveWorkbookBasisFromBlocks(fragment, verification, skipped)
      : null;
  const every = everySentence(fragment, { headings: verification !== null });
  const opinions = doc ? resolveOpinions(every, readOpinionSentences(doc)) : [];
  const leftOut = (sentence: SelectedSentence, workbookClaim?: string) =>
    (workbookCells && workbookClaim !== undefined
      ? resolvedBasis
        ? resolvedBasis.isSkipped(sentence.blockId, sentence.occurrence, sentence.text)
        : skipped.has(sentenceKey(workbookClaim))
      : isSkippedLine(skipped, sentence.blockId, sentenceKey(sentence.text)) &&
        (workbookCells !== undefined || !inValueCell(sentence.figures))) ||
    isOpinion(opinions, sentence);
  const inCheckedRow = rowCoveredFor(fragment, skipped, reading);
  for (const sentence of every) {
    if (
      checked.some(
        (mark) =>
          mark.element === sentence.element && mark.from < sentence.to && mark.to > sentence.from,
      ) ||
      inCheckedRow(sentence.element)
    )
      continue;
    const tableRow = verification ? tableClaim(sentence, workbookCells, tableCache) : null;
    if (tableRow === "not-a-claim") continue;
    if (
      tableRow &&
      !workbookCells &&
      (skipped.has(rowKeyOf(sentence.element) ?? "") ||
        isSkippedLine(skipped, sentence.blockId, sentenceKey(tableRow.claim)))
    )
      continue;
    const workbookClaim = workbookCells && tableRow?.claim;
    const isWorkbookCell = perCellWorkbook && workbookClaim !== undefined;
    const chart = sentence.element.nodeName === CHART_NODE;
    const chartWalled =
      !gate.seesAllDocuments &&
      ((chart &&
        isChartBehindWall(readChart(sentence.element.getAttributes()), gate, doc, fragment)) ||
        enclosingWalledAnalysisTable(sentence.element, gate) ||
        hasWalledWorkbookTextFigureInSpan(sentence.element, sentence.from, sentence.to, gate));
    const parent = sentence.element.parent;
    const inCell = parent instanceof Y.XmlElement && parent.nodeName === "tableCell";
    count.sentence({
      from: place++,
      text: chartWalled ? withheldDocumentLabel(sources.t) : sentence.text,
      ...(chart && { kind: "chart" as const }),
      claim: null,
      citations: readNow(sentence.citations),
      inTable: false,
      heading: sentence.element.nodeName === "heading",
      state: checkedSentence({
        text: isWorkbookCell ? workbookClaim : sentence.text,
        hasFigures: chart || (sentence.figures?.length ?? 0) > 0 || isWorkbookCell,
        check: null,
        skipped: leftOut(sentence, workbookClaim),
        kept: false,
        allLines: verification === null || !(workbookCells && inCell),
      }),
    });
  }
  if (doc) {
    for (const block of fragment.toArray()) {
      if (!(block instanceof Y.XmlElement) || isProposed(block) || block.nodeName !== "table")
        continue;
      if (!keptBinding(doc, block.getAttribute(ANALYSIS_TABLE_ATTRIBUTE))) continue;
      count.table(place++, doc, nodeOf(block), versions);
    }
  }
  const { notChecked, unlisted } = unlistedCounts(
    withoutTitles(uncounted, verification, checked.length),
  );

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
    const sentences = id === undefined ? undefined : signedOff.get(id)?.sentences;
    const mark =
      id === undefined ? null : signOffOn(marks, { kind: "citation", id }, sources.personId);
    if (!mark || !attributes || !sentences) return null;
    const cited = {
      documentId: attributes.documentId ?? null,
      contentHash: attributes.contentHash ?? null,
      quote: attributes.quote ?? null,
      location: attributes.location ?? null,
    };
    return signOffNow(
      signOffShown(
        mark,
        sentences.map((sentence) => citationSignOffBasis(sentence, cited)),
        [cited],
        versions,
      ),
      sources.personId,
    );
  };
  const signOffOf = (note: Footnote) => signOffOfCitation(idOf.get(note), attributesOf.get(note));
  const citations: CitationItem[] = [];
  const isWalledCell = (el: Y.XmlElement | undefined) =>
    !gate.seesAllDocuments && el !== undefined && enclosingWalledAnalysisTable(el, gate);
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.nodeName === QUESTION_BLOCK) continue;
    if (isProposed(child)) continue;
    const elementOf = (note: Footnote) => signedOff.get(idOf.get(note) ?? "")?.element ?? child;
    const originOf = (note: Footnote) => blockOrigin(fragment, elementOf(note));
    const lineOfNote = (note: Footnote, text: string) =>
      isWalledCell(elementOf(note)) ? {} : lineOf(elementOf(note), text);
    for (const group of groupsOf(readBlock(child, readOptions))) {
      citations.push(
        ...citationsIn(group, {
          attributesOf,
          originOf,
          lineOf: lineOfNote,
          walledOf: (note) => isWalledCell(elementOf(note)),
          sources,
          gate,
          signOffOf,
        }),
      );
    }
  }
  const inlineIds = new Set(idOf.values());
  for (const [id, { sentence, citation, element }] of signedOff) {
    if (inlineIds.has(id) || isProposed(topOf(fragment, element))) continue;
    const { says, evidence } = citationRecordFields(citation, sources, gate);
    const cellWalled =
      isWalledCell(element) ||
      hasWalledWorkbookTextFigureInSpan(element, 0, Number.POSITIVE_INFINITY, gate);
    const text = cellWalled ? withheldDocumentLabel(sources.t) : recordSentence(sentence);
    citations.push({
      kind: "citation",
      text,
      ...(cellWalled ? {} : lineOf(element, text)),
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
  return { sentences, citations, recordCites, requests, notChecked, unlisted };
}

function citationRecordFields(
  citation: Partial<CitationAttributes>,
  sources: RecordSources,
  gate: WallGate,
): { evidence: RecordDocument | null; says: string | null } {
  const gated = gateCitation(citation, gate);
  if (gated.ownBlocked) {
    return {
      evidence:
        gated.own.walledFolder !== null && sources.reach == null
          ? withheldDocument(sources.t)
          : null,
      says: null,
    };
  }
  return { evidence: documentOf(citation, sources), says: gated.verdict };
}

function citationsIn(
  group: readonly Inline[],
  context: {
    attributesOf: ReadonlyMap<Footnote, Partial<CitationAttributes>>;
    originOf(note: Footnote): TextOrigin | null;
    lineOf(note: Footnote, text: string): { line?: string };
    walledOf(note: Footnote): boolean;
    sources: RecordSources;
    gate: WallGate;
    signOffOf(note: Footnote): SignOffNow | null;
  },
): CitationItem[] {
  const { attributesOf, originOf, lineOf, walledOf, sources, gate, signOffOf } = context;
  let plain = "";
  const aiAt: boolean[] = [];
  const walledAt: boolean[] = [];
  const placed: {
    offset: number;
    note: Footnote;
    attributes: Partial<CitationAttributes>;
    origin: TextOrigin | null;
    signOff: SignOffNow | null;
  }[] = [];
  const add = (text: string, ai: boolean, walled = false) => {
    plain += text;
    // One entry per UTF-16 unit, as the sentence spans count: an emoji takes two.
    for (let unit = 0; unit < text.length; unit++) {
      aiAt.push(ai);
      walledAt.push(walled);
    }
  };
  for (const inline of group) {
    if (inline.inserted) continue;
    if (inline.kind === "text") {
      add(inline.text, inline.ai === true);
    } else if (inline.kind === "figure") {
      const walled =
        !gate.seesAllDocuments &&
        isWorkbookTextFigure(inline.figure) &&
        (inline.sources === null ||
          citationsWalledFolder(figureCitationsOf(inline.figure, inline.sources), gate) !== null);
      add(inline.figure.shown, false, walled);
    } else if (inline.kind === "citation") {
      const attributes = attributesOf.get(inline.footnote);
      if (attributes)
        placed.push({
          offset: aiAt.length,
          note: inline.footnote,
          attributes,
          origin: originOf(inline.footnote),
          signOff: signOffOf(inline.footnote),
        });
      add(INLINE_NODE, false);
    } else if (inline.kind === "break") {
      add("\n", false);
    }
  }
  const spans = sentenceSpans(plain);
  return placed.map(({ offset, note, attributes, origin, signOff }): CitationItem => {
    const span = spans.find((each) => each.from <= offset && offset < each.to) ??
      spans.filter((each) => each.from <= offset).at(-1) ?? { from: 0, to: aiAt.length };
    const { says, evidence } = citationRecordFields(attributes, sources, gate);
    const spanWalled = walledOf(note) || walledAt.slice(span.from, span.to).some(Boolean);
    const text = spanWalled
      ? withheldDocumentLabel(sources.t)
      : comparableSentence(wordsAt(plain, span));
    return {
      kind: "citation",
      text,
      ...(spanWalled ? {} : lineOf(note, text)),
      result: citationState(attributes, sources.documents, sources.kept).check,
      origin: origin ?? (aiAt.slice(span.from, span.to).some(Boolean) ? "ai" : "user"),
      says,
      evidence,
      signOff,
    };
  });
}
