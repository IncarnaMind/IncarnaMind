/**
 * The User's sentences in a Mind's Yjs document, for their checks (#96):
 * which sentences a selection touches, and the `CLAIM_CHECK_MARK` that
 * holds each one's result on its text. Offsets are `TextPlace` offsets: an
 * inline node counts as one character.
 */
import * as Y from "yjs";
import { INLINE_CODE_MARK } from "../../../shared/aiText";
import { readCalculatedFigureEvidence } from "../../../shared/calculatedFigures";
import { chartCheckText, chartPoints, fromAnalysisOnly, readChart } from "../../../shared/charts";
import { citationAttributesOf } from "../../../shared/citations";
import {
  keptOn,
  readClaimCheck,
  type StoredClaimCheck,
  storedCheck,
} from "../../../shared/claimChecks";
import { partCitations, readClaimParts } from "../../../shared/claimParts";
import {
  checkableSentenceSpans,
  claimSentenceFrame,
  type WaitingProposalRange,
} from "../../../shared/claimSentences";
import { keptBinding } from "../../../shared/figureRuns";
import { countFigureSteps } from "../../../shared/figures";
import {
  type InlineTextPiece,
  type InlineTextProjection,
  inlineSpan,
  projectInlineText,
  sliceInlineText,
} from "../../../shared/inlineText";
import {
  countingCheckOf,
  hasMarkIn,
  isCheckKey,
  keyedFormats,
  markValueOf,
} from "../../../shared/markKeys";
import { perBlock, perBlockText, perElement } from "../../../shared/memo";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { INLINE_NODE, onlyNamesItsTable, sentenceSpans } from "../../../shared/sentences";
import { type CitedSource, onlyNamesItsSource } from "../../../shared/sourceNames";
import { textOriginOf } from "../../../shared/textOrigins";
import { verificationOf, type WorkbookCheck } from "../../../shared/verification";
import {
  labelsItsRow,
  onlyLabelsItsRow,
  type WorkbookRowCell,
} from "../../../shared/workbookTable";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  type CheckFigure,
  CITATION_NODE,
  type CitationAttributes,
  type CitedQuote,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type TextStretch,
  type ThirdPartySource,
  type WaitingSentences,
} from "../../api";
import { layout, textBlocks, textBlocksOf } from "../../proposals/write";
import type { NoteParagraph, RecordCiteNote, RecordCitePlace } from "../../recordCites/referents";
import {
  type FigureOccurrence,
  figuresInMind,
  headingAbove,
  readAbove,
  type TableLayout,
  tableCellContext,
  withAboveNow,
} from "./figureOccurrences";
import type { WorkbookCells } from "./verifyTables";

const BREAK = "hardBreak";

function writeCheck(
  element: Y.XmlElement<Record<string, string | StoredClaimCheck>>,
  check: ClaimCheckAttributes | null,
): void {
  if (check) element.setAttribute(CLAIM_CHECK_MARK, storedCheck(check));
  else element.removeAttribute(CLAIM_CHECK_MARK);
}

type Attributes = Record<string, unknown>;

interface Run {
  insert: unknown;
  attributes?: Attributes;
}

const blank = (run: Run): boolean => typeof run.insert === "string" && run.insert.trim() === "";

/** A sentence the selection touches, to check. */
export interface SelectedSentence {
  element: Y.XmlElement;
  blockId: string;
  occurrence: number;
  from: number;
  to: number;
  /** As checks read it: an inline node as U+FFFC, a line break as "\n". */
  text: string;
  /** Its paragraph's text, for what its words refer to. */
  context: string;
  /** What its Citations quote. */
  cited: CitedQuote[];
  /** Its Citations as the Note holds them: what a ✓ on a Passage its check found is held to (#3019). */
  citations: Partial<CitationAttributes>[];
  figures?: FigureOccurrence[];
  projection?: InlineTextProjection;
}

/** A sentence that only names the Document it cites, which no check reads (#3093), where it stands. */
export interface SourceNameSpan {
  element: Y.XmlElement;
  from: number;
  to: number;
}

/** The sentences a selection asks to check, and the name-only ones it touched, whose earlier marks go. */
export type SelectedSentences =
  | { ok: true; sentences: SelectedSentence[]; waiting: WaitingSentences; named: SourceNameSpan[] }
  | { ok: false; reason: "nothing"; named: SourceNameSpan[] };

/**
 * A sentence as its Note holds it, an inline node as U+FFFC: what its record cites are read in,
 * where its `text` leaves its Citations out (#2002).
 */
export const noteTextOf = (sentence: Pick<SelectedSentence, "element" | "from" | "to">): string =>
  textOf(sentence.element).slice(sentence.from, sentence.to);

/** A Block's text as checks read it. */
export function textOf(element: Y.XmlElement): string {
  if (element.nodeName === CHART_NODE) return chartCheckText(readChart(element.getAttributes()));
  return layout(element)
    .map(({ node }) =>
      node instanceof Y.XmlText
        ? (node.toDelta() as Run[])
            .map((run) => (typeof run.insert === "string" ? run.insert : INLINE_NODE))
            .join("")
        : node.nodeName === BREAK
          ? "\n"
          : INLINE_NODE,
    )
    .join("");
}

export function sentenceSpansIn(element: Y.XmlElement) {
  if (element.nodeName === CHART_NODE) return [{ from: 0, to: 1 }];
  return sentenceSpans(
    textOf(element),
    layout(element).flatMap(({ node, start }) =>
      node instanceof Y.XmlElement && node.nodeName === CALCULATED_FIGURE_NODE ? [start] : [],
    ),
  );
}

function inlinePieces(element: Y.XmlElement): InlineTextPiece[] {
  return layout(element).map(({ node, start, size }): InlineTextPiece => {
    const place = { from: start, to: start + size };
    if (node instanceof Y.XmlText)
      return {
        kind: "text",
        text: (node.toDelta() as Run[])
          .map((run) => (typeof run.insert === "string" ? run.insert : INLINE_NODE))
          .join(""),
        ...place,
      };
    if (node.nodeName === CITATION_NODE) return { kind: "citation", ...place };
    if (node.nodeName === BREAK) return { kind: "break", ...place };
    const figure =
      node.nodeName === CALCULATED_FIGURE_NODE
        ? readCalculatedFigureEvidence(node.getAttributes())
        : null;
    return { kind: "atom", ...place, ...(figure && { shown: figure.figure.shown }) };
  });
}

// A projection is never changed once made, so where its Citations start and end is worked out
// once, and each sentence's words cost no more than its own length (#2523).
const citationEdges = new WeakMap<
  InlineTextProjection,
  { starts: Set<number>; ends: Set<number> }
>();

function projectedRange(
  projection: InlineTextProjection,
  pieces: readonly InlineTextPiece[],
  from: number,
  to: number,
): InlineTextProjection | null {
  let edges = citationEdges.get(projection);
  if (!edges) {
    const starts = new Set<number>();
    const ends = new Set<number>();
    for (const piece of pieces)
      if (piece.kind === "citation") {
        starts.add(piece.from);
        ends.add(piece.to);
      }
    countFigureSteps(pieces.length);
    edges = { starts, ends };
    citationEdges.set(projection, edges);
  }
  while (edges.starts.has(from)) from++;
  while (edges.ends.has(to)) to--;
  const span = inlineSpan(projection, from, to);
  return span ? sliceInlineText(projection, span.start, span.end) : null;
}

export function wordsOf(element: Y.XmlElement, from = 0, to = textOf(element).length): string {
  return wordsReader(element)(from, to);
}

/**
 * The words of any stretch of a Block, its text projected once for them all, so a paragraph of many
 * sentences costs no more than its length (#2512).
 */
export function wordsReader(element: Y.XmlElement): (from: number, to: number) => string {
  if (element.nodeName === CHART_NODE) {
    const text = textOf(element);
    return () => text;
  }
  const pieces = inlinePieces(element);
  const projection = projectInlineText(pieces);
  return (from, to) => projectedRange(projection, pieces, from, to)?.text ?? "";
}

/** A sentence's words as its check judges them: `checkText`'s claim, without the reading around it. */
export const claimTextOf = (sentence: SelectedSentence): string =>
  sentence.projection?.text ?? wordsOf(sentence.element, sentence.from, sentence.to);

/**
 * A sentence as its check reads it: its words; the paragraph it is in, under what stands above it
 * in the Note (its title, the headings it is under, its section so far), which says what a line
 * is about that doesn't say so itself (#3332); that paragraph under its nearest heading alone,
 * which is what a decision model's lines were measured with (#3118); and those of its figures that
 * IncarnaMind worked out itself, which no Passage states.
 */
export function checkText(
  sentence: SelectedSentence,
  layouts?: Map<Y.XmlElement, TableLayout>,
): {
  claim: string;
  projection?: InlineTextProjection;
  context: string;
  near?: string;
  figures?: FigureOccurrence[];
} {
  const worked = (sentence.figures ?? []).filter(
    (figure) => figure.calculated !== null || figure.analysisRecord?.label !== undefined,
  );
  // A table cell's words alone don't say what its figure is; its table's header row and cell labels do (#3825).
  // Charts keep their own figure context so chart prompts stay unchanged.
  const words = wordsOf(sentence.element);
  const around =
    sentence.element.nodeName === CHART_NODE
      ? (sentence.figures?.find((figure) => figure.label)?.context ?? words)
      : (tableCellContext(sentence.element, words, layouts) ?? words);
  return {
    claim: claimTextOf(sentence),
    ...(sentence.projection && { projection: sentence.projection }),
    context: [...readAbove(sentence.element), around].join("\n\n"),
    near: [headingAbove(sentence.element).heading, around].filter(Boolean).join("\n\n"),
    ...(worked.length > 0 && { figures: withAboveNow(worked, sentence.element) }),
  };
}

/** The figures a check reads in each of the Mind's Blocks, by Block id. */
export function figuresByBlock(blocks: Y.XmlFragment): ReadonlyMap<string, FigureOccurrence[]> {
  const index = new Map<string, FigureOccurrence[]>();
  for (const figure of figuresInMind(blocks)) {
    const id =
      figure.locator.kind === "text" ? figure.locator.from.blockId : figure.locator.blockId;
    const values = index.get(id) ?? [];
    values.push(figure);
    index.set(id, values);
  }
  return index;
}

/** What a Mind's stored checks are compared with of its figures now: each figure's context. */
export function figuresNow(blocks: Y.XmlFragment): { figureContexts: Map<string, string> } {
  return {
    figureContexts: new Map(figuresInMind(blocks).map((figure) => [figure.id, figure.context])),
  };
}

/** A paragraph's sentence as its check reads it: its words, its paragraph, its Citations and its figures. */
export function sentenceOf(
  element: Y.XmlElement,
  blockId: string,
  span: { from: number; to: number },
  figures: ReadonlyMap<string, readonly FigureOccurrence[]>,
): SelectedSentence {
  const frame = claimFrame(element);
  const projection = projectedRange(frame.projection, frame.pieces, span.from, span.to);
  const text = projection?.text ?? "";
  return {
    element,
    blockId,
    occurrence: frame.spans.filter((each) => each.from < span.from && each.text === text).length,
    from: span.from,
    to: span.to,
    text,
    context: frame.text,
    cited: citedIn(element, span.from, span.to),
    citations: citationsIn(element, span.from, span.to),
    figures: inSpan(figures.get(blockId) ?? [], span.from, span.to),
    ...(projection && { projection }),
  };
}

const inSpan = <Figure extends CheckFigure>(figures: readonly Figure[], from: number, to: number) =>
  figures.filter(
    (figure) =>
      figure.locator.kind === "chart" ||
      (figure.locator.from.offset >= from && figure.locator.to.offset <= to),
  );

function chartSentence(
  element: Y.XmlElement,
  figures: readonly FigureOccurrence[],
): SelectedSentence | null {
  const blockId = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  const chart = readChart(element.getAttributes());
  if (typeof blockId !== "string" || chartPoints(chart).length === 0 || fromAnalysisOnly(chart))
    return null;
  const text = textOf(element);
  return {
    element,
    blockId,
    occurrence: 0,
    from: 0,
    to: 1,
    text,
    context: text,
    cited: [],
    citations: [],
    figures: [...figures],
  };
}

function changesIn(element: Y.XmlElement, from: number, to: number): string[] {
  const found = new Set<string>();
  const add = (ref: { id: string } | null) => {
    if (ref) found.add(ref.id);
  };
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    add(readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE)));
  }
  for (const { node, start, size } of layout(element)) {
    if (start + size <= from || start >= to) continue;
    if (node instanceof Y.XmlElement) {
      add(readProposalAttribute(node.getAttribute(PROPOSAL_ATTRIBUTE)));
      continue;
    }
    let offset = start;
    for (const run of node.toDelta() as Run[]) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      if (offset < to && offset + length > from) {
        add(readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes)));
        add(readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes)));
      }
      offset += length;
    }
  }
  return [...found];
}

/** What a Citation, by its attributes, quotes; null for one with no quote. */
export function citedQuoteOf(attributes: Readonly<Record<string, unknown>>): CitedQuote | null {
  const { documentId, documentName, contentHash, passageId, quote } = attributes;
  if (typeof quote !== "string" || quote === "") return null;
  return {
    documentName: typeof documentName === "string" ? documentName : "",
    quote,
    ...(typeof documentId === "string" && { documentId }),
    ...(typeof contentHash === "string" && { contentHash }),
    ...(typeof passageId === "string" && { passageId }),
  };
}

/** The Citations in `from`..`to` of a Block, by their attributes. */
function citationNodesIn(
  element: Y.XmlElement,
  from: number,
  to: number,
): Record<string, unknown>[] {
  return layout(element).flatMap(({ node, start }) =>
    start >= from && start < to && node instanceof Y.XmlElement && node.nodeName === CITATION_NODE
      ? [node.getAttributes()]
      : [],
  );
}

/** What the Citations in `from`..`to` of a Block quote. */
const citedIn = (element: Y.XmlElement, from: number, to: number): CitedQuote[] =>
  citationNodesIn(element, from, to).flatMap((attributes) => citedQuoteOf(attributes) ?? []);

const citationsIn = (element: Y.XmlElement, from: number, to: number) =>
  citationNodesIn(element, from, to).map(citationAttributesOf);

const isTableCellParagraph = (element: Y.XmlElement): boolean =>
  element.parent instanceof Y.XmlElement && element.parent.nodeName === "tableCell";

function perCellWorkbookReader(doc: Y.Doc | null): () => boolean {
  let cached: boolean | undefined;
  return () => {
    if (cached === undefined) {
      const workbook = doc ? verificationOf(doc)?.workbook : undefined;
      cached = workbook?.typedBlocks !== undefined && workbook.cells !== undefined;
    }
    return cached;
  };
}

/** The sentences a mark from `from` to `to` lies on, and their words as a check reads them. */
function sentenceOfMark(frame: ReturnType<typeof claimFrame>, from: number, to: number) {
  const touched = frame.spans.filter((span) => span.from < to && span.to > from);
  return {
    touched,
    sentence: frame.text.slice(touched[0]?.start ?? 0, touched.at(-1)?.end ?? 0),
  };
}

function waitingProposalRanges(element: Y.XmlElement): WaitingProposalRange[] {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    if (readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE)) !== null) {
      return [{ from: 0, to: Number.POSITIVE_INFINITY }];
    }
  }
  const ranges: WaitingProposalRange[] = [];
  for (const { node, start, size } of layout(element)) {
    if (node instanceof Y.XmlElement) {
      if (readProposalAttribute(node.getAttribute(PROPOSAL_ATTRIBUTE)) !== null) {
        ranges.push({ from: start, to: start + size });
      }
      continue;
    }
    let offset = start;
    for (const run of node.toDelta() as Run[]) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      if (
        readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes)) !== null ||
        readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes)) !== null
      ) {
        ranges.push({ from: offset, to: offset + length });
      }
      offset += length;
    }
  }
  return ranges;
}

function claimFrame(element: Y.XmlElement, isPerCellWorkbook?: () => boolean) {
  const inWorkbookCell =
    isTableCellParagraph(element) &&
    (isPerCellWorkbook ? isPerCellWorkbook() : perCellWorkbookReader(element.doc)());
  const frame = claimSentenceFrame(inlinePieces(element), {
    waitingProposals: waitingProposalRanges(element),
    workbookCell: inWorkbookCell,
  });
  const spans = frame.spans.map((span) => ({
    ...span,
    cited: citedIn(element, span.from, span.extent),
    citations: citationsIn(element, span.from, span.extent),
  }));
  return { text: frame.text, pieces: frame.pieces, projection: frame.projection, spans };
}

/** A table's header cell names its column or row: a heading, not a sentence to check (#2378). */
export function inTableHeader(element: Y.XmlElement): boolean {
  for (let at = element.parent; at instanceof Y.XmlElement; at = at.parent)
    if (at.nodeName === "tableHeader") return true;
  return false;
}

/**
 * An Analysis's own table, and every cell of it, while the Note keeps its run: its run's, never
 * claims to check against the Documents (#2378).
 */
export function inAnalysisTable(element: Y.XmlElement): boolean {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent)
    if (at.nodeName === "table" && keptBinding(at.doc, at.getAttribute(ANALYSIS_TABLE_ATTRIBUTE)))
      return true;
  return false;
}

/** An Analysis table's caption line that only names its table (`onlyNamesItsTable`). */
export const isTableCaption = (element: Y.XmlElement): boolean =>
  element
    .toArray()
    .some((node) => node instanceof Y.XmlElement && node.nodeName === ANALYSIS_TABLE_NODE) &&
  onlyNamesItsTable(textOf(element));

/** A sentence that only names the Document it cites says where, not what: no check reads it (#3093). */
const namesItsSourceOnly = (span: { text: string; citations: readonly CitedSource[] }) =>
  onlyNamesItsSource(span.text, span.citations);

/** A paragraph no check reads as sentences: a table's heading, an Analysis table's caption or cell. */
const notSentences = (element: Y.XmlElement) =>
  inTableHeader(element) || inAnalysisTable(element) || isTableCaption(element);

/**
 * The sentences each stretch touches, each whole and once: a sentence a
 * stretch only touches is checked all the same. Headings aren't checked.
 */
export function selectedSentences(
  blocks: Y.XmlFragment,
  stretches: readonly TextStretch[],
): SelectedSentences {
  const all = textBlocks(blocks, { charts: true });
  const figures = figuresByBlock(blocks);
  const isPerCellWorkbook = perCellWorkbookReader(blocks.doc);
  const idOf = (element: Y.XmlElement) => element.getAttribute(BLOCK_ID_ATTRIBUTE);
  const sentences: SelectedSentence[] = [];
  const waiting: WaitingSentences = { sentences: [], changeIds: [] };
  const named: SourceNameSpan[] = [];
  const seen = new Set<string>();
  for (const { from, to } of stretches) {
    const first = all.findIndex(({ element }) => idOf(element) === from.blockId);
    const last = all.findIndex(({ element }) => idOf(element) === to.blockId);
    if (first < 0 || last < first) continue;
    for (const [index, { element, busy }] of all.slice(first, last + 1).entries()) {
      if (busy || (element.nodeName !== "paragraph" && element.nodeName !== CHART_NODE)) continue;
      if (element.nodeName === "paragraph" && notSentences(element)) continue;
      const blockId = idOf(element);
      if (typeof blockId !== "string") continue;
      if (element.nodeName === CHART_NODE) {
        const sentence = chartSentence(element, figures.get(blockId) ?? []);
        if (!sentence || seen.has(blockId)) continue;
        seen.add(blockId);
        const changes = changesIn(element, 0, 1);
        if (changes.length > 0) {
          waiting.sentences.push({ from: { blockId, offset: 0 }, to: { blockId, offset: 1 } });
          waiting.changeIds.push(...changes.filter((id) => !waiting.changeIds.includes(id)));
        } else sentences.push(sentence);
        continue;
      }
      const { text, spans } = claimFrame(element, isPerCellWorkbook);
      const start = index === 0 ? from.offset : 0;
      const end = index === last - first ? to.offset : Infinity;
      const occurrences = new Map<string, number>();
      for (const span of spans) {
        const words = span.text;
        const occurrence = occurrences.get(words) ?? 0;
        occurrences.set(words, occurrence + 1);
        const touched =
          start === end
            ? span.from <= start && start <= span.extent
            : span.from < end && span.extent > start;
        const key = `${blockId}:${span.from}`;
        if (!touched || seen.has(key)) continue;
        seen.add(key);
        const changes = changesIn(element, span.from, span.extent);
        if (changes.length > 0) {
          waiting.sentences.push({
            from: { blockId, offset: span.from },
            to: { blockId, offset: span.extent },
          });
          waiting.changeIds.push(...changes.filter((id) => !waiting.changeIds.includes(id)));
          continue;
        }
        if (namesItsSourceOnly(span)) {
          named.push({ element, from: span.from, to: span.extent });
          continue;
        }
        sentences.push({
          element,
          blockId,
          occurrence,
          from: span.from,
          to: span.to,
          text: words,
          context: text,
          cited: span.cited,
          citations: span.citations,
          projection: span.projection,
          figures: inSpan(figures.get(blockId) ?? [], span.from, span.to),
        });
      }
    }
  }
  return sentences.length + waiting.sentences.length > 0
    ? { ok: true, sentences, waiting, named }
    : { ok: false, reason: "nothing", named };
}

/** Every paragraph's text in reading order, changes still waiting included: what record cites refer back through. */
export function recordCiteParagraphs(blocks: Y.XmlFragment): NoteParagraph[] {
  return textBlocks(blocks).flatMap(({ element }) => {
    const blockId = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (element.nodeName !== "paragraph" || typeof blockId !== "string") return [];
    return [{ blockId, text: textOf(element) }];
  });
}

/** A checked sentence's Note text as `claimCheckShown` reads it (`ClaimCheckNow.noteText`). */
export const noteTextOfMarked = ({ noteText }: { noteText?: string }) =>
  noteText === undefined ? {} : { noteText: () => noteText };

/** The Note as a sentence's `Id.` and `supra` read it when its check is shown: its paragraphs read once, and only if one needs them. */
export function recordCiteNote(blocks: Y.XmlFragment): (place?: RecordCitePlace) => RecordCiteNote {
  let paragraphs: NoteParagraph[] | undefined;
  const read = () => {
    paragraphs ??= recordCiteParagraphs(blocks);
    return paragraphs;
  };
  return (place) => ({ paragraphs: read, ...(place && { place }) });
}

/**
 * The id of the top-level Block a sentence is in: its own paragraph's, or the table's or list's
 * that holds the paragraph. A write is named by its top-level Blocks.
 */
export function topLevelBlockId(sentence: Pick<SelectedSentence, "element" | "blockId">): string {
  let at: Y.XmlElement = sentence.element;
  while (at.parent instanceof Y.XmlElement) at = at.parent;
  const id = at.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" ? id : sentence.blockId;
}

/**
 * Every sentence of the Mind's paragraphs, in order, but those holding a change still waiting.
 * With `headings`, its headings' too: in someone else's file a heading, such as a slide's title,
 * may state a claim, and whether it does is the model's to decide (#3412).
 */
export function everySentence(
  blocks: Y.XmlFragment,
  { headings = false }: { headings?: boolean } = {},
): SelectedSentence[] {
  const figures = figuresByBlock(blocks);
  const isPerCellWorkbook = perCellWorkbookReader(blocks.doc);
  return textBlocks(blocks, { charts: true }).flatMap(({ element, busy }) => {
    const blockId = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (busy || typeof blockId !== "string") return [];
    if (element.nodeName === CHART_NODE) {
      const sentence = chartSentence(element, figures.get(blockId) ?? []);
      return sentence && changesIn(element, 0, 1).length === 0 ? [sentence] : [];
    }
    const read = element.nodeName === "paragraph" || (headings && element.nodeName === "heading");
    if (!read || notSentences(element)) return [];
    const frame = claimFrame(element, isPerCellWorkbook);
    return checkableSentenceSpans(frame).flatMap((span) =>
      namesItsSourceOnly(span)
        ? []
        : [
            {
              element,
              blockId,
              occurrence: span.occurrence,
              from: span.from,
              to: span.to,
              text: span.text,
              context: frame.text,
              cited: span.cited,
              citations: span.citations,
              projection: span.projection,
              figures: inSpan(figures.get(blockId) ?? [], span.from, span.to),
            },
          ],
    );
  });
}

/** Every sentence of the Note that only names the Document it cites (#3093), but those holding a change still waiting. */
export function sourceNamesIn(blocks: Y.XmlFragment): SourceNameSpan[] {
  const isPerCellWorkbook = perCellWorkbookReader(blocks.doc);
  return textBlocks(blocks).flatMap(({ element, busy }) => {
    if (busy || element.nodeName !== "paragraph" || notSentences(element)) return [];
    return checkableSentenceSpans(claimFrame(element, isPerCellWorkbook)).flatMap((span) =>
      namesItsSourceOnly(span) ? [{ element, from: span.from, to: span.extent }] : [],
    );
  });
}

/**
 * Takes an earlier check's mark off each of `named`, which no check reads now (#3093); true when
 * one had a mark.
 */
export function unmarkSourceNames(blocks: Y.XmlFragment, named: readonly SourceNameSpan[]) {
  const marks = markedSentences(blocks);
  let removed = false;
  for (const { element, from, to } of named) {
    for (const mark of marks) {
      if (mark.element !== element || mark.from >= to || mark.to <= from) continue;
      if (unmarkSentence(element, from, to, mark.check.action)) removed = true;
    }
  }
  return removed;
}

/** Whether any of `named` carries an earlier check's mark. */
export function marksASourceName(blocks: Y.XmlFragment, named: readonly SourceNameSpan[]) {
  if (named.length === 0) return false;
  const marks = markedSentences(blocks);
  return named.some(({ element, from, to }) =>
    marks.some((mark) => mark.element === element && mark.from < to && mark.to > from),
  );
}

/** Puts a check's mark on `from`..`to` of a Block's text, in place of any check there. */
export function markSentence(
  element: Y.XmlElement,
  from: number,
  to: number,
  check: ClaimCheckAttributes,
): void {
  if (element.nodeName === CHART_NODE) {
    if (from < 1 && to > 0) writeCheck(element, check);
    return;
  }
  const parts = layout(element).filter(({ start, size }) => start < to && start + size > from);
  const hasText = parts.some(({ node }) => node instanceof Y.XmlText);
  let owned = false;
  for (const { node } of parts) {
    if (!(node instanceof Y.XmlElement) || node.nodeName !== CALCULATED_FIGURE_NODE) continue;
    writeCheck(node, !hasText && !owned ? check : null);
    owned = true;
  }
  for (const { node, start, size } of layout(element)) {
    if (!(node instanceof Y.XmlText)) continue;
    const begin = Math.max(from, start);
    const end = Math.min(to, start + size);
    if (begin >= end) continue;
    node.format(
      begin - start,
      end - begin,
      keyedFormats(node, CLAIM_CHECK_MARK, storedCheck(check)),
    );
  }
}

/** Takes the marks of checks made by `action` off `from`..`to` of a Block's text; true if there were any. */
export function unmarkSentence(
  element: Y.XmlElement,
  from: number,
  to: number,
  action: ClaimCheckAttributes["action"],
): boolean {
  if (element.nodeName === CHART_NODE) {
    const check = readClaimCheck(element.getAttribute(CLAIM_CHECK_MARK));
    if (check?.action !== action || from >= 1 || to <= 0) return false;
    writeCheck(element, null);
    return true;
  }
  let removed = false;
  for (const { node, start } of layout(element)) {
    if (node instanceof Y.XmlElement && node.nodeName === CALCULATED_FIGURE_NODE) {
      const check = readClaimCheck(node.getAttribute(CLAIM_CHECK_MARK));
      if (check?.action === action && start < to && start + 1 > from) {
        writeCheck(node, null);
        removed = true;
      }
    }
    if (!(node instanceof Y.XmlText)) continue;
    let offset = start;
    for (const run of node.toDelta() as Run[]) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      for (const [key, value] of Object.entries(run.attributes ?? {})) {
        if (!isCheckKey(key) || readClaimCheck(value)?.action !== action) continue;
        if (offset >= to || offset + length <= from) continue;
        const begin = Math.max(from, offset);
        node.format(begin - start, Math.min(to, offset + length) - begin, { [key]: null });
        removed = true;
      }
      offset += length;
    }
  }
  return removed;
}

/** Where a check's mark is: its Block and the stretch of text from its first marked character to its last. */
export interface MarkedSentence {
  element: Y.XmlElement;
  from: number;
  to: number;
  check: ClaimCheckAttributes;
  partsComplete: boolean;
  /** Raw `parts` attribute kept only when `partsComplete` is false so retention can log skipped entries (#3961). */
  rawParts?: unknown;
}

function rawPartsOf(raw: unknown): unknown {
  return typeof raw === "object" && raw !== null && "parts" in raw ? raw.parts : undefined;
}

function completeParts(raw: unknown, check: ClaimCheckAttributes): boolean {
  const parts = rawPartsOf(raw);
  return parts == null || readClaimParts(parts, check.text, check.state) !== null;
}

/** A table cell's first paragraph: the cell's words as a workbook's check reads them. */
export const paragraphOf = (cell: unknown): Y.XmlElement | null => {
  const paragraph = cell instanceof Y.XmlElement ? cell.toArray()[0] : null;
  return paragraph instanceof Y.XmlElement ? paragraph : null;
};

export const isIn = (cell: unknown, ids: ReadonlySet<string> | null | undefined): boolean => {
  const id = ids && paragraphOf(cell)?.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" && ids?.has(id) === true;
};

const NO_WORKBOOK = {};

/** A table's rows as `rowCellsOf` read them, for each workbook's cells, kept while its words stay. */
const rowsRead = perBlockText(
  (_table: Y.XmlElement) =>
    new WeakMap<object, WeakMap<Y.XmlElement, readonly WorkbookRowCell[]>>(),
);

/**
 * A table row's cells as a workbook's check reads them, read once while the table's words stay the
 * same: a check's items and the marks of each report it lands read the same rows (#3948).
 */
export function rowCellsOf(
  row: Y.XmlElement,
  workbook?: WorkbookCells,
): readonly WorkbookRowCell[] {
  const table = row.parent;
  const kept = table instanceof Y.XmlElement ? rowsRead(table) : null;
  let rows = kept?.get(workbook ?? NO_WORKBOOK);
  const known = rows?.get(row);
  if (known) return known;
  const cells = row.toArray().map((each) => {
    const isFormula = isIn(each, workbook?.formulas);
    const isTyped = isIn(each, workbook?.typed);
    const left = workbook?.typed === null && isFormula;
    const paragraph = left ? null : paragraphOf(each);
    return {
      text: paragraph ? wordsOf(paragraph).trim() : "",
      isFormula,
      isTyped,
    };
  });
  if (kept) {
    rows ??= new WeakMap();
    kept.set(workbook ?? NO_WORKBOOK, rows);
    rows.set(row, cells);
  }
  return cells;
}

const workbookCells = new WeakMap<WorkbookCheck, WorkbookCells>();

/** A workbook's cells by their paragraphs' ids (#3278), read once for each record the Note holds. */
export function workbookCellsOfCheck(workbook: WorkbookCheck): WorkbookCells {
  const known = workbookCells.get(workbook);
  if (known) return known;
  const built: WorkbookCells = {
    formulas: new Set(workbook.formulaBlocks),
    typed: workbook.typedBlocks ? new Set(workbook.typedBlocks) : null,
    ...(workbook.cells && { cells: workbook.cells }),
  };
  workbookCells.set(workbook, built);
  return built;
}

/** The cells of a Note checked cell by cell (#3920); null for any other Note. */
function perCellWorkbookCells(doc: Y.Doc | null): WorkbookCells | null {
  const workbook = doc ? verificationOf(doc)?.workbook : undefined;
  return workbook?.typedBlocks !== undefined && workbook.cells !== undefined
    ? workbookCellsOfCheck(workbook)
    : null;
}

/**
 * For a paragraph that may label its row of a per-cell workbook, whether a mark from `from` to `to`
 * lies on words that only label it (`onlyLabelsItsRow`), as a check's items read the sentence;
 * null for any other paragraph.
 */
function rowLabelReader(
  element: Y.XmlElement,
  workbook: WorkbookCells | null,
): ((from: number, to: number) => boolean) | null {
  const cell = element.parent;
  const row = cell instanceof Y.XmlElement ? cell.parent : null;
  if (!workbook || !(cell instanceof Y.XmlElement) || cell.nodeName !== "tableCell") return null;
  if (!(row instanceof Y.XmlElement) || paragraphOf(cell) !== element) return null;
  if (isIn(cell, workbook.typed) || isIn(cell, workbook.formulas)) return null;
  const cells = rowCellsOf(row, workbook);
  const column = row.toArray().indexOf(cell);
  if (!labelsItsRow(cells, column)) return null;
  const frame = claimFrame(element, () => true);
  return (from, to) =>
    onlyLabelsItsRow(cells, column, sentenceOfMark(frame, from, to).sentence.trim());
}

/**
 * `read` of a top-level Block as the Note's workbook record has it (`perCellWorkbookCells`), kept
 * while the Block stays the same, for each record: a record is written without touching any Block,
 * and `perBlock` alone would keep what the one before it said.
 */
function perBlockAndRecord<T>(
  read: (block: Y.XmlElement, workbook: WorkbookCells | null) => T,
): (block: Y.XmlElement) => T {
  const kept = perBlock((_block: Y.XmlElement) => new WeakMap<object, { value: T }>());
  return (block) => {
    const workbook = perCellWorkbookCells(block.doc);
    const reads = kept(block);
    const known = reads.get(workbook ?? NO_WORKBOOK);
    if (known) return known.value;
    const value = read(block, workbook);
    reads.set(workbook ?? NO_WORKBOOK, { value });
    return value;
  };
}

let blockMarkReads = 0;

/**
 * How many times a top-level Block's marks have been read in this process: a test bounds what
 * landing a report reads again by it (#3948).
 */
export const blockMarksRead = (): number => blockMarkReads;

/**
 * Every check's mark in one of the Mind's top-level Blocks, in order. A mark an earlier check left
 * on a workbook row's label isn't one: the label is no item of a check (#3506), so nothing that
 * reads the Note's checks reads it, though it stays in the Note.
 */
const marksOfBlock = perBlockAndRecord((block, workbook): readonly MarkedSentence[] => {
  blockMarkReads += 1;
  const found = new Map<string, MarkedSentence>();
  for (const { element } of textBlocksOf(block, { charts: true })) {
    const marks = marksOfElement(element);
    if (marks.length === 0) continue;
    const labels = rowLabelReader(element, workbook);
    for (const mark of marks)
      if (!found.has(mark.check.id) && !labels?.(mark.from, mark.to))
        found.set(mark.check.id, mark);
  }
  return [...found.values()];
});

/** Every check's mark in one of a Block's paragraphs or charts, in order. */
const marksOfElement = perElement((element): readonly MarkedSentence[] => {
  const found = new Map<string, MarkedSentence>();
  const add = (raw: unknown, from: number, to: number, check = readClaimCheck(raw)) => {
    if (!check || found.has(check.id)) return;
    const partsComplete = completeParts(raw, check);
    found.set(check.id, {
      element,
      from,
      to,
      check,
      partsComplete,
      ...(!partsComplete && { rawParts: rawPartsOf(raw) }),
    });
  };
  if (element.nodeName === CHART_NODE) {
    add(element.getAttribute(CLAIM_CHECK_MARK), 0, 1);
    return [...found.values()];
  }
  for (const { node, start } of layout(element)) {
    if (node instanceof Y.XmlElement && node.nodeName === CALCULATED_FIGURE_NODE)
      add(node.getAttribute(CLAIM_CHECK_MARK), start, start + 1);
    if (!(node instanceof Y.XmlText)) continue;
    let offset = start;
    for (const run of node.toDelta() as Run[]) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      const raw = countingCheckOf(run.attributes)?.attrs;
      const check = readClaimCheck(raw);
      // A space a rewrite left between two sentences can keep an earlier check's mark: it would
      // stretch that mark over the next sentence, which then reads as changed (#3541).
      if (check && !blank(run)) {
        const known = found.get(check.id);
        if (known) {
          const partsComplete = completeParts(raw, check);
          known.to = offset + length;
          known.partsComplete &&= partsComplete;
          if (!partsComplete && known.rawParts === undefined) known.rawParts = rawPartsOf(raw);
        } else add(raw, offset, offset + length, check);
      }
      offset += length;
    }
  }
  return [...found.values()];
});

/**
 * The first of each check's marks in the Mind's Blocks, in order, each Block read once while it
 * stays the same: the Note's figures are read with them on every change (#746).
 */
function firstMarksIn<T extends { check: ClaimCheckAttributes }>(
  elements: readonly Y.XmlElement[],
  marksOf: (block: Y.XmlElement) => readonly T[],
): T[] {
  const found = new Map<string, T>();
  for (const block of elements) {
    for (const mark of marksOf(block))
      if (!found.has(mark.check.id)) found.set(mark.check.id, { ...mark });
  }
  return [...found.values()];
}

function firstMarks<T extends { check: ClaimCheckAttributes }>(
  blocks: Y.XmlFragment,
  marksOf: (block: Y.XmlElement) => readonly T[],
): T[] {
  return firstMarksIn(
    blocks.toArray().filter((block): block is Y.XmlElement => block instanceof Y.XmlElement),
    marksOf,
  );
}

/** Every check's mark in the Mind, in order. */
export function markedSentences(blocks: Y.XmlFragment): MarkedSentence[] {
  return firstMarks(blocks, marksOfBlock);
}

/**
 * Fast check for whether any sentence, chart or calculated figure holds a `checking` mark,
 * avoiding full `readClaimCheck` parsing across hundreds of marks on every cold open (#3943).
 */
export function hasCheckingMark(blocks: Y.XmlFragment): boolean {
  const isChecking = (raw: unknown): boolean =>
    typeof raw === "object" && raw !== null && (raw as { state?: unknown }).state === "checking";
  for (const { element } of textBlocks(blocks, { charts: true })) {
    if (element.nodeName === CHART_NODE) {
      if (isChecking(element.getAttribute(CLAIM_CHECK_MARK))) return true;
      continue;
    }
    for (const child of element.toArray()) {
      if (child instanceof Y.XmlElement && child.nodeName === CALCULATED_FIGURE_NODE) {
        if (isChecking(child.getAttribute(CLAIM_CHECK_MARK))) return true;
        continue;
      }
      if (!(child instanceof Y.XmlText)) continue;
      for (const run of child.toDelta() as Run[]) {
        if (!run.attributes) continue;
        const found = countingCheckOf(run.attributes);
        if (found && isChecking(found.attrs) && !blank(run)) return true;
      }
    }
  }
  return false;
}

/** Whether a check holds the User's keep as their own view, of it whole or of a part or figure. */
const holdsKeep = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.some(holdsKeep)
    : typeof value === "object" &&
      value !== null &&
      Object.entries(value).some(([key, inner]) =>
        key === "kept" ? inner === true : holdsKeep(inner),
      );

/** Whether the User kept a sentence of a Mind as their own view (#1111), whole or a part of it. */
export const keepsAView = (blocks: Y.XmlFragment): boolean =>
  markedSentences(blocks).some(({ check }) => holdsKeep(check));

/** Text that came from someone else's file or agent, whatever marks it carries (#78). */
const SOMEONE_ELSES: ReadonlySet<ThirdPartySource> = new Set([
  "imported",
  "web-page",
  "outside-agent",
]);

function topOf(element: Y.XmlElement): Y.XmlElement {
  let top = element;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  return top;
}

/**
 * Whether the assistant wrote the sentence at `from`..`to` of `element`, as the Note holds it now
 * (#3019): every word of it AI text, or in an Answer whose words are AI text as a whole, and none
 * of it from someone else's file. A word the User typed or made theirs makes it theirs; one they
 * only deleted leaves no trace, and nor does one a change still waiting takes out, as the sentence
 * reads once it is accepted.
 */
export function writtenByAssistant(
  blocks: Y.XmlFragment,
  { element, from, to }: { element: Y.XmlElement; from: number; to: number },
): boolean {
  if (element.nodeName === CHART_NODE) return false;
  const top = topOf(element);
  const answer = top.nodeName === ANSWER_BLOCK;
  // An Answer's origin is what it read, not whose words it holds.
  const blockId = top.getAttribute(BLOCK_ID_ATTRIBUTE);
  const origin =
    !answer && blocks.doc && typeof blockId === "string" ? textOriginOf(blocks.doc, blockId) : null;
  if (origin !== null && SOMEONE_ELSES.has(origin)) return false;
  if (answer && (top.getAttributes() as Record<string, unknown>).generatedMarks !== true)
    return true;
  let words = false;
  for (const { node, start } of layout(element)) {
    if (!(node instanceof Y.XmlText)) continue;
    let offset = start;
    for (const run of node.toDelta() as Run[]) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      const inside = offset < to && offset + length > from;
      offset += length;
      if (!inside || typeof run.insert !== "string") continue;
      const attributes = run.attributes ?? {};
      if (hasMarkIn(PROPOSAL_DELETE_MARK, attributes)) continue;
      if (GENERATED_MARK in attributes) words = true;
      // Inline code can't hold the mark, so the assistant's code is never AI text.
      else if (!(INLINE_CODE_MARK in attributes)) return false;
    }
  }
  return words;
}

/** `writtenByAssistant` for the sentence the check `checkId` is marked on; null when the Note holds no such mark yet. */
export function assistantWrote(blocks: Y.XmlFragment, checkId: string): boolean | null {
  const marked = markedSentences(blocks).find((each) => each.check.id === checkId);
  return marked ? writtenByAssistant(blocks, marked) : null;
}

/**
 * Whether `from`..`to` of `element` holds AI-written content (`GENERATED_MARK`, an Answer whose
 * words are AI text as a whole, or a Chart from an outside agent): text the User typed themselves
 * carries none.
 */
export function hasAiText(
  blocks: Y.XmlFragment,
  { element, from, to }: Pick<SelectedSentence, "element" | "from" | "to">,
): boolean {
  const top = topOf(element);
  if (element.nodeName === CHART_NODE) {
    const blockId = top.getAttribute(BLOCK_ID_ATTRIBUTE);
    return (
      blocks.doc !== null &&
      typeof blockId === "string" &&
      textOriginOf(blocks.doc, blockId) === "outside-agent"
    );
  }
  if (
    top.nodeName === ANSWER_BLOCK &&
    (top.getAttributes() as Record<string, unknown>).generatedMarks !== true
  )
    return true;
  for (const { node, start } of layout(element)) {
    if (!(node instanceof Y.XmlText)) continue;
    let offset = start;
    for (const run of node.toDelta() as Run[]) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      const runStart = offset;
      const runEnd = offset + length;
      offset = runEnd;
      if (runEnd <= from || runStart >= to || typeof run.insert !== "string") continue;
      const attributes = run.attributes ?? {};
      if (
        hasMarkIn(PROPOSAL_DELETE_MARK, attributes) ||
        hasMarkIn(PROPOSAL_INSERT_MARK, attributes) ||
        attributes[GENERATED_MARK] == null
      )
        continue;
      const slice = run.insert.slice(Math.max(0, from - runStart), Math.min(length, to - runStart));
      if (slice.trim() !== "") return true;
    }
  }
  return false;
}

/** Whether the User keeps a sentence as their own view (#1111, #1909): a kept mark at its place, with its words as they were. */
export function keptAsView(
  marks: readonly MarkedSentence[],
  sentence: Pick<SelectedSentence, "element" | "from" | "to" | "text">,
): boolean {
  return keptOn(
    marks
      .filter((mark) => mark.check.kept === true && mark.element === sentence.element)
      .map((mark) => ({ from: mark.from, to: mark.to, text: mark.check.text })),
    sentence,
  );
}

/**
 * Every check in the Mind with the whole sentences its marked text is in, as they read now, and
 * where its mark is (`MarkedSentence`).
 */
export function checkedSentences(blocks: Y.XmlFragment): CheckedSentence[] {
  return firstMarks(blocks, checkedOfBlock);
}

/** As `checkedSentences`, restricted to the given top-level Blocks. */
export function checkedSentencesInBlocks(elements: readonly Y.XmlElement[]): CheckedSentence[] {
  return firstMarksIn(elements, checkedOfBlock);
}

type CheckedSentence = MarkedSentence & {
  sentence: string;
  cited: CitedQuote[];
  /** Its Citations as the Note holds them: what a ✓ on a Passage its check found is held to (#3019). */
  citations: Partial<CitationAttributes>[];
  noteText?: string;
  place?: RecordCitePlace;
  /**
   * Where the whole sentences its mark is in are in the Block. A mark covers only their text, so
   * a figure that ends its line ("- North: total amount 9,450") is inside these but past the mark.
   */
  sentences: { from: number; to: number };
};

const checkedOfBlock = perBlockAndRecord((block, workbook): readonly CheckedSentence[] => {
  const isPerCellWorkbook = () => workbook !== null;
  return marksOfBlock(block).map((marked) => {
    const { element, from, to } = marked;
    if (element.nodeName === CHART_NODE)
      return {
        ...marked,
        sentence: textOf(element),
        cited: [],
        citations: [],
        sentences: { from: 0, to: 1 },
      };
    const { touched, sentence } = sentenceOfMark(claimFrame(element, isPerCellWorkbook), from, to);
    const blockId = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    const start = touched[0]?.from ?? 0;
    return {
      ...marked,
      sentence,
      cited: touched.flatMap((span) => span.cited),
      citations: touched.flatMap((span) => span.citations),
      noteText: textOf(element).slice(start, touched.at(-1)?.to ?? 0),
      ...(typeof blockId === "string" && { place: { blockId, from: start } }),
      sentences: {
        from: Math.min(touched[0]?.from ?? from, from),
        to: Math.max(touched.at(-1)?.to ?? to, to),
      },
    };
  });
});

/**
 * Each Citation's sentence as checks read it, by the Citation's id: what a person's own check of
 * it rests on (#1933), as the editor reads it.
 */
export function citationSentences(blocks: Y.XmlFragment): Map<
  string,
  {
    sentence: string;
    citation: Partial<CitationAttributes>;
    element: Y.XmlElement;
  }
> {
  const found = new Map<
    string,
    { sentence: string; citation: Partial<CitationAttributes>; element: Y.XmlElement }
  >();
  for (const { element } of textBlocks(blocks)) {
    const citations = layout(element).filter(
      ({ node }) => node instanceof Y.XmlElement && node.nodeName === CITATION_NODE,
    );
    if (citations.length === 0) continue;
    const text = textOf(element);
    const spans = sentenceSpansIn(element);
    for (const { node, start } of citations) {
      const id = node instanceof Y.XmlElement ? node.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
      const span = spans.find((each) => each.from <= start && start < each.to);
      if (typeof id === "string" && span && node instanceof Y.XmlElement)
        found.set(id, {
          sentence: text.slice(span.from, span.to),
          citation: { ...citationAttributesOf(node.getAttributes()), id },
          element,
        });
    }
  }
  for (const { element, sentence, check } of checkedSentences(blocks)) {
    for (const citation of check.parts?.flatMap(partCitations) ?? []) {
      if (!("id" in citation) || typeof citation.id !== "string" || found.has(citation.id))
        continue;
      found.set(citation.id, { sentence, citation, element });
    }
  }
  return found;
}

/** Changes a check's result where its mark is now; false when its mark has gone (its sentence was deleted). */
export function updateCheck(
  blocks: Y.XmlFragment,
  id: string,
  change: (check: ClaimCheckAttributes) => ClaimCheckAttributes,
): boolean {
  const marked = markedSentences(blocks).find((each) => each.check.id === id);
  if (!marked) return false;
  const changed = change(marked.check);
  if (marked.element.nodeName === CHART_NODE) {
    writeCheck(marked.element, changed);
    return true;
  }
  for (const { node } of layout(marked.element)) {
    if (node instanceof Y.XmlElement && node.nodeName === CALCULATED_FIGURE_NODE) {
      const check = readClaimCheck(node.getAttribute(CLAIM_CHECK_MARK));
      if (check?.id === id) writeCheck(node, changed);
    }
    if (!(node instanceof Y.XmlText)) continue;
    let offset = 0;
    for (const run of node.toDelta() as Run[]) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      // Only where this check counts: one that lost to another on these words lands nowhere.
      const counting = countingCheckOf(run.attributes);
      if (counting && readClaimCheck(counting.attrs)?.id === id)
        node.format(offset, length, { [counting.key]: storedCheck(changed) });
      offset += length;
    }
  }
  return true;
}
