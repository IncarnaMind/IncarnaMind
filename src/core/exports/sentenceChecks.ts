import * as Y from "yjs";
import { doesntAddUp } from "../../shared/checkedSums";
import { readClaimChange } from "../../shared/claimChange";
import { claimMarkState, coveredPart, saysNotFound } from "../../shared/claimChecks";
import { restsOnPassage } from "../../shared/claimParts";
import { headUnsupportedWord } from "../../shared/claimReason";
import type { SourceDocument } from "../../shared/sources";
import { verificationOf } from "../../shared/verification";
import { isFootnote } from "../answers/checks/footnotes";
import { checkedSentences } from "../answers/checks/sentences";
import { readingOf } from "../answers/checks/standing";
import { inTextBox } from "../answers/checks/textBox";
import {
  CITATION_NODE,
  type CitationAttributes,
  type ExportMindOptions,
  type RecordCiteResult,
  type SearchScope,
} from "../api";

/** Parsed export options: every choice filled in except optional comment overrides. */
export type ParsedExportOptions = Required<
  Omit<ExportMindOptions, "includeMyComments" | "checkComments">
> & { includeMyComments?: boolean };

import { enclosingWalledAnalysisTable, walledDetailOfSpan } from "../checkRecord/analysisWall";
import {
  canShowPassage,
  evaluateSentenceMarkWall,
  gateRecordCite,
  soleCandidates,
  type WallGate,
} from "../checkRecord/wallGate";
import { noteFooting } from "../figureSchedule";
import type { FailedSentence, RecordCiteComment } from "../mindText";
import { withoutSources } from "./commentsTell";

/** What the checks of a Mind's sentences are compared with, and how an export names things. */
export interface SentenceCheckContext {
  versions: ReadonlyMap<string, string>;
  documents: readonly SourceDocument[];
  gate: WallGate;
  folderId: string | null;
  /** The Search scope the User set for the Mind; null for none. */
  scope: SearchScope | null;
  /** The Mind's own title (`TITLE_FRAMES`). */
  title: string;
  /** A Passage's Document and Location, as a footnote says it. */
  sourceOf(passage: Partial<CitationAttributes>): string;
  /** The name of the Document `sourceOf` names; null for one it withholds and for the Library. */
  nameOf(passage: Partial<CitationAttributes>): string | null;
  /** What a Citation quotes, in the export's words when it is a file's property (#2458). */
  quoteOf(passage: Partial<CitationAttributes>): string;
  /** Whether an export leaves a footnote's words out, as they come from behind a wall. */
  withholdsNote?(footnote: Y.XmlElement): boolean;
}

function recordCiteComments(
  cites: readonly RecordCiteResult[],
  context: Pick<SentenceCheckContext, "gate" | "documents" | "sourceOf">,
): RecordCiteComment[] {
  const sourceOf = (cite: Partial<CitationAttributes>) =>
    context.sourceOf({ ...cite, contentHash: undefined });
  return cites.map((cite) => {
    const gated = gateRecordCite(cite, context.gate, context.documents);
    const candidates = gated.candidates.map((candidate) => candidate.name);
    if (gated.withheld) {
      return {
        raw: cite.raw,
        outcome: cite.outcome,
        source: null,
        passage: null,
        covered: null,
        uncovered: null,
        candidates,
        nearby: null,
      };
    }
    const sourced =
      cite.documentId !== undefined ||
      cite.documentName !== undefined ||
      cite.location !== undefined ||
      cite.passage !== undefined;
    return {
      raw: cite.raw,
      outcome: cite.outcome,
      source: sourced ? sourceOf(cite) : null,
      passage: cite.passage ?? null,
      covered: cite.covered ?? null,
      uncovered: cite.uncovered ?? null,
      candidates,
      nearby: cite.nearby
        ? {
            source: sourceOf({ ...cite, ...cite.nearby }),
            passage: cite.nearby.passage,
          }
        : null,
    };
  });
}

/** The checks of the Mind's sentences that aren't good, by check id: as they show now, not as they were made. */
export function failedSentences(
  fragment: Y.XmlFragment,
  context: SentenceCheckContext,
): Map<string, FailedSentence> {
  const failed = new Map<string, FailedSentence>();
  const footing = noteFooting(fragment, context);
  const reading = readingOf(fragment, {
    versions: context.versions,
    folderId: context.folderId,
    scope: context.scope,
    reach: null,
    footing,
    title: context.title,
  });
  // A verified document's table row is one claim, marked on its first cell's words (#1368).
  const rowClaims = fragment.doc !== null && verificationOf(fragment.doc) !== null;
  for (const marked of checkedSentences(fragment)) {
    const ofFootnote = isFootnote(marked.element);
    const ofEndnote =
      ofFootnote && (marked.element.getAttributes() as Record<string, unknown>).endnote === true;
    if (ofFootnote && context.withholdsNote?.(marked.element)) continue;
    if (enclosingWalledAnalysisTable(marked.element, context.gate)) continue;
    const { cited } = marked;
    const isRow = rowClaims && inTableCell(marked.element) && !inTextBox(marked.element);
    const cell = marked.element.parent;
    const row = isRow && cell instanceof Y.XmlElement ? cell.parent : null;
    const sentenceWalled =
      !context.gate.seesAllDocuments &&
      (walledDetailOfSpan(
        marked.element,
        marked.sentences.from,
        marked.sentences.to,
        context.gate,
      ) !== null ||
        marked.citations.some((cite) => !canShowPassage(cite, context.gate)) ||
        (row instanceof Y.XmlElement && rowHasWalledContent(row, context.gate)));
    const check = reading.asNow(marked.check);
    const { id } = check;
    const shown = reading.ofMarked(marked, check);
    const names = new Set<string>();
    const sourceOf = (passage: Partial<CitationAttributes>) => {
      const name = context.nameOf(passage);
      if (name !== null) names.add(name);
      return context.sourceOf(passage);
    };
    if (shown.state === "contradicted") {
      const { calculation, evidence } = check;
      const markWall = evaluateSentenceMarkWall(fragment.doc, check, context.gate);
      const showEvidence =
        evidence != null &&
        (!context.gate.hasWall ||
          (canShowPassage(evidence, context.gate) && !markWall.candidatesBlocked));
      failed.set(id, {
        id,
        check: "contradicted",
        says: markWall.withholdReason ? null : check.says,
        worked:
          !markWall.withholdReason && calculation && !calculation.agrees
            ? {
                shown: calculation.figure.shown,
                stated: calculation.stated,
                ...(calculation.relation && { relation: calculation.relation }),
              }
            : null,
        quoted:
          showEvidence && evidence.quote
            ? {
                quote: restsOnPassage(check) ? null : context.quoteOf(evidence),
                source: sourceOf(evidence),
              }
            : null,
      });
    } else if (shown.state === "unsupported" && check.citedCaseUnchecked) {
      failed.set(id, { id, check: "cited-case-unchecked", unsupported: true });
    } else if (
      shown.state === "unsupported" &&
      check.excluded.some((left) => left.reason === "own-workings")
    ) {
      failed.set(id, { id, check: "own-workings" });
    } else if (shown.state === "unsupported") {
      const { evidence } = check;
      const markWall = evaluateSentenceMarkWall(fragment.doc, check, context.gate);
      const showEvidence =
        evidence != null &&
        (!context.gate.hasWall ||
          (canShowPassage(evidence, context.gate) && !markWall.candidatesBlocked));
      const covers = evidence ? null : coveredPart(check.unsupported);
      const why = check.unsupported;
      const word = headUnsupportedWord(shown, check, cited.length);
      const [judgedOn] = markWall.candidatesBlocked
        ? []
        : soleCandidates(check, markWall.solePart).filter(({ citation }) =>
            canShowPassage(citation, context.gate),
          );
      failed.set(id, {
        id,
        check: "unsupported",
        named: word && { word, why: markWall.withholdReason ? null : (why ?? null) },
        quoted: judgedOn
          ? {
              quote:
                judgedOn.wholePassage || !judgedOn.citation.quote
                  ? null
                  : context.quoteOf(judgedOn.citation),
              source: sourceOf(judgedOn.citation),
            }
          : null,
        citations:
          !markWall.withholdReason && !evidence && cited.length > 0 && why?.covered && why.uncovered
            ? { count: cited.length, covered: why.covered, uncovered: why.uncovered }
            : null,
        nearest:
          showEvidence && evidence.quote
            ? { quote: context.quoteOf(evidence), source: sourceOf(evidence) }
            : null,
        covers:
          !markWall.withholdReason && covers
            ? {
                covered: covers.covered,
                uncovered: covers.uncovered,
                quote: context.quoteOf(covers.quoted),
                source: sourceOf(covers.quoted),
              }
            : null,
        notFound: saysNotFound(shown, check, cited.length),
        reason: markWall.withholdReason ? null : (why?.reason ?? null),
        unconfirmed: why?.unconfirmed === true,
      });
    } else if (shown.state === "needs-recheck") {
      failed.set(id, { id, check: "needs-recheck", why: shown.why });
    } else if (shown.state === "supported" && check.citedCaseUnchecked) {
      failed.set(id, { id, check: "cited-case-unchecked", unsupported: false });
    }
    const recordCites = recordCiteComments(check.recordCites ?? [], { ...context, sourceOf });
    for (const { candidates } of recordCites) for (const name of candidates) names.add(name);
    if (recordCites.length > 0) {
      const existing = failed.get(id);
      if (existing) failed.set(id, { ...existing, recordCites });
      else failed.set(id, { id, check: "record-cites", recordCites });
    }
    const mark = claimMarkState(shown.state, check);
    if ((mark === "unsupported" || mark === "contradicted") && doesntAddUp(check)) {
      const { sums } = check;
      failed.set(id, { ...(failed.get(id) ?? { id, check: "sums" }), sums });
    }
    const change =
      (mark === "unsupported" || mark === "contradicted") &&
      !doesntAddUp(check) &&
      !evaluateSentenceMarkWall(fragment.doc, check, context.gate).withholdReason
        ? readClaimChange(check.change)
        : null;
    const kept = failed.get(id);
    if (kept) {
      failed.set(id, {
        ...kept,
        // A row's change may be of any of its cells, which the comment on it stands beside.
        ...(change && { change: { sentence: isRow ? "" : marked.sentence, change } }),
        ...(names.size > 0 && { names: [...names] }),
      });
    }
    const found = failed.get(id);
    if (found && isRow) failed.set(id, { ...found, row: true });
    else if (found && ofFootnote) {
      failed.set(id, {
        ...found,
        inNote: marked.sentence.trim(),
        ...(ofEndnote && { inEndnote: true }),
      });
    }
    const result = failed.get(id);
    if (sentenceWalled && result) {
      const {
        change: _change,
        sums: _sums,
        recordCites: _cites,
        inNote: _note,
        inEndnote: _endnote,
        names: _names,
        ...bare
      } = result;
      failed.set(id, withoutSources(bare));
    }
  }
  return failed;
}

const inTableCell = (element: Y.XmlElement): boolean =>
  element.parent instanceof Y.XmlElement &&
  (element.parent.nodeName === "tableCell" || element.parent.nodeName === "tableHeader");

function rowHasWalledContent(element: Y.XmlElement, gate: WallGate): boolean {
  if (walledDetailOfSpan(element, 0, Number.POSITIVE_INFINITY, gate) !== null) return true;
  if (element.nodeName === CITATION_NODE && !canShowPassage(element.getAttributes(), gate))
    return true;
  return element
    .toArray()
    .some((child) => child instanceof Y.XmlElement && rowHasWalledContent(child, gate));
}
