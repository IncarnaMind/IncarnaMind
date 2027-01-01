/**
 * The User's sentences in a Mind's Yjs document, for their checks (#96):
 * which sentences a selection touches, and the `CLAIM_CHECK_MARK` that
 * holds each one's result on its text. Offsets are `TextPlace` offsets: an
 * inline node counts as one character.
 */
import * as Y from "yjs";
import { INLINE_CODE_MARK } from "../../../shared/aiText";
import { analysisCaptionTitle } from "../../../shared/analysisCaption";
import { isLeftBlank } from "../../../shared/blankLines";
import { chartPoints, fromAnalysisOnly, readChart } from "../../../shared/charts";
import { citationAttributesOf } from "../../../shared/citations";
import {
  keptOn,
  readClaimCheck,
  type StoredClaimCheck,
  storedCheck,
} from "../../../shared/claimChecks";
import { partCitations, readClaimParts } from "../../../shared/claimParts";
import { checkableSentenceSpans, claimSentenceFrame } from "../../../shared/claimSentences";
import { keptBinding } from "../../../shared/figureRuns";
import { countFigureSteps } from "../../../shared/figures";
import { checkForFootnote, madeForFootnote } from "../../../shared/footnoteChecks";
import {
  type InlineTextPiece,
  type InlineTextProjection,
  inlineSpan,
  projectInlineText,
  sliceInlineText,
} from "../../../shared/inlineText";
import { countingCheckOf, hasMarkIn, isCheckKey, keyedFormats } from "../../../shared/markKeys";
import { perBlockText, perElement, perNote } from "../../../shared/memo";
import { askedWords } from "../../../shared/raisedWords";
import { sentencesAt } from "../../../shared/sentenceCuts";
import { INLINE_NODE, numbersItsLine, wordsAt } from "../../../shared/sentences";
import { onlyNamesItsSource } from "../../../shared/sourceNames";
import { textOriginOf } from "../../../shared/textOrigins";
import { isUnitLine } from "../../../shared/unitLines";
import { verificationOf, type WorkbookCheck } from "../../../shared/verification";
import {
  labelsItsRow,
  onlyLabelsItsRow,
  type WorkbookRowCell,
} from "../../../shared/workbookTable";
import { wrapsRead } from "../../../shared/wrappedLines";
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
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type TextStretch,
  type ThirdPartySource,
  type WaitingSentences,
  WORD_ATOM_NODE,
} from "../../api";
import { isLeftOut } from "../../leftOut";
import { layout, textBlocks, textBlocksOf } from "../../proposals/write";
import type { NoteParagraph, RecordCiteNote, RecordCitePlace } from "../../recordCites/referents";
import { askedIn } from "./checkingMark";
import { earlierCutsOf } from "./earlierCuts";
import {
  type FigureOccurrence,
  figuresInMind,
  givenLayouts,
  headingAbove,
  namedAsGiven,
  readAbove,
  type TableLayouts,
  tableCellContext,
  withAboveNow,
} from "./figureOccurrences";
import { isFootnote, notedWords } from "./footnotes";
import {
  hasWaitingAround,
  inlinePieces,
  isInText,
  type Run,
  waitingChangesIn,
  waitingProposalRanges,
} from "./inlinePieces";
import { figuresIn, readTextOf, sentenceSpansIn, textOf } from "./readText";
import { cachedPerBlockAndRecord, cachedPerBlockByRow } from "./standingCache";
import { type TableReading, tableReading } from "./tableReading";
import { updateMarkedChecks } from "./updateChecks";
import type { WorkbookCells } from "./verifyTables";
import { cellAround, rowCellOf } from "./workbookCellTree";

function writeCheck(
  element: Y.XmlElement<Record<string, string | StoredClaimCheck>>,
  check: ClaimCheckAttributes | null,
): void {
  if (check) element.setAttribute(CLAIM_CHECK_MARK, storedCheck(check));
  else element.removeAttribute(CLAIM_CHECK_MARK);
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

/** A sentence no check reads (`statesNothing`), where it stands. */
export interface SourceNameSpan {
  element: Y.XmlElement;
  from: number;
  to: number;
}

/** The sentences a selection asks to check, and those that state nothing it touched, whose earlier marks go. */
export type SelectedSentences =
  | { ok: true; sentences: SelectedSentence[]; waiting: WaitingSentences; named: SourceNameSpan[] }
  | { ok: false; reason: "nothing"; named: SourceNameSpan[] };

/**
 * A sentence as its Note holds it, an inline node as U+FFFC: what its record cites are read in,
 * where its `text` leaves its Citations out (#2002).
 */
export const noteTextOf = (sentence: Pick<SelectedSentence, "element" | "from" | "to">): string =>
  readTextOf(sentence.element).within(sentence.from, sentence.to);

// A projection is never changed once made, so where what it leaves out starts and ends is worked out
// once, and each sentence's words cost no more than its own length (#2523).
const citationEdges = new WeakMap<
  InlineTextProjection,
  { starts: Map<number, number>; ends: Map<number, number> }
>();

function projectedRange(
  projection: InlineTextProjection,
  pieces: readonly InlineTextPiece[],
  from: number,
  to: number,
): InlineTextProjection | null {
  let edges = citationEdges.get(projection);
  if (!edges) {
    const starts = new Map<number, number>();
    const ends = new Map<number, number>();
    for (const piece of pieces)
      if (
        piece.kind === "citation" ||
        piece.kind === "removed" ||
        (piece.kind === "atom" && piece.shown === "")
      ) {
        starts.set(piece.from, piece.to);
        ends.set(piece.to, piece.from);
      }
    countFigureSteps(pieces.length);
    edges = { starts, ends };
    citationEdges.set(projection, edges);
  }
  for (let past = edges.starts.get(from); past !== undefined; past = edges.starts.get(from))
    from = past;
  for (let before = edges.ends.get(to); before !== undefined; before = edges.ends.get(to))
    to = before;
  const span = inlineSpan(projection, from, to);
  return span ? sliceInlineText(projection, span.start, span.end) : null;
}

/** Whether a Block holds an inline node that says something none of its words do (#4978). */
export const holdsHole = (element: Y.XmlElement): boolean =>
  inlinePieces(element).some((piece) => piece.kind === "atom" && piece.hole === true);

export function wordsOf(element: Y.XmlElement, from = 0, to = textOf(element).length): string {
  return wordsReader(element)(from, to);
}

type WordsReader = (from: number, to: number) => string;

/**
 * The words of any stretch of a Block, its text projected once for them all, so a paragraph of many
 * sentences costs no more than its length (#2512).
 */
export function wordsReader(element: Y.XmlElement): WordsReader {
  let root: unknown = element.parent;
  while (root instanceof Y.XmlElement) root = root.parent;
  if (!(root instanceof Y.XmlFragment)) return wordsReaderOf(element);
  const known = wordsReaders(root);
  const reader = known.get(element) ?? wordsReaderOf(element);
  known.set(element, reader);
  return reader;
}

// By Note, not by element: what a change holding the Block deletes is left out of its words too.
const wordsReaders = perNote((_blocks) => new WeakMap<Y.XmlElement, WordsReader>());

function wordsReaderOf(element: Y.XmlElement): WordsReader {
  if (element.nodeName === CHART_NODE) {
    const text = textOf(element);
    return () => text;
  }
  const pieces = inlinePieces(element);
  const projection = projectInlineText(pieces);
  return (from, to) => projectedRange(projection, pieces, from, to)?.said ?? "";
}

/** Where a sentence starts in its paragraph as `recordCiteParagraphs` gives it. */
export const recordPlaceOf = ({
  element,
  blockId,
  from,
}: Pick<SelectedSentence, "element" | "blockId" | "from">): RecordCitePlace => ({
  blockId,
  from: readTextOf(element).offsetOf(from) ?? from,
});

/** What a sentence's record cites are read by: its words, and where they are in the Note. */
export const recordReadingOf = (sentence: SelectedSentence) => ({
  noteText: noteTextOf(sentence),
  place: recordPlaceOf(sentence),
});

/** A sentence's words as its check judges them: `checkText`'s claim, without the reading around it. */
export const claimTextOf = (sentence: SelectedSentence): string =>
  sentence.projection?.said ?? wordsOf(sentence.element, sentence.from, sentence.to);

/**
 * A sentence as its check reads it: its words; the paragraph it is in, under what stands above it
 * in the Note (its title, the headings it is under, its section so far), which says what a line
 * is about that doesn't say so itself (#3332); that paragraph under its nearest heading alone,
 * which is what a decision model's lines were measured with (#3118); and those of its figures that
 * IncarnaMind worked out itself, which no Passage states.
 */
export function checkText(
  sentence: SelectedSentence,
  layouts: TableLayouts = givenLayouts(),
  omit?: ReadonlySet<Y.XmlElement>,
  ownWords?: string,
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
  // Of a Block the User left out, a model is given the words they chose alone.
  const words = wrapsRead(
    ownWords ?? (isLeftOut(sentence.element) ? claimTextOf(sentence) : wordsOf(sentence.element)),
  );
  const around =
    sentence.element.nodeName === CHART_NODE
      ? (sentence.figures?.find((figure) => figure.label)?.context ?? words)
      : (tableCellContext(sentence.element, words, layouts) ??
        [notedWords(sentence.element, layouts), words].filter(Boolean).join("\n\n"));
  return {
    claim: claimTextOf(sentence),
    ...(sentence.projection && { projection: sentence.projection }),
    context: [...readAbove(sentence.element, omit).map(wrapsRead), around].join("\n\n"),
    near: [headingAbove(sentence.element, omit).heading, around].filter(Boolean).join("\n\n"),
    ...(worked.length > 0 && {
      figures: withAboveNow(namedAsGiven(worked, sentence.element, layouts), sentence.element),
    }),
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

/** A Block's Citations in its text, by their attributes and where each starts. */
const citationNodesOf = (element: Y.XmlElement) =>
  layout(element).flatMap(({ node, start }) =>
    node instanceof Y.XmlElement && node.nodeName === CITATION_NODE && isInText(node)
      ? [{ start, attributes: node.getAttributes() as Record<string, unknown> }]
      : [],
  );

const isTableCellParagraph = (element: Y.XmlElement): boolean =>
  cellAround(element)?.nodeName === "tableCell";

/** The sentences a mark from `from` to `to` lies on, and their words as a check reads them. */
function sentenceOfMark(frame: ReturnType<typeof claimFrame>, from: number, to: number) {
  const touched = frame.spans.filter((span) => span.from < to && span.to > from);
  const words = (read: "text" | "said") =>
    touched.length === 1 && touched[0]
      ? touched[0].projection[read]
      : frame.projection[read].slice(touched[0]?.start ?? 0, touched.at(-1)?.end ?? 0);
  return { touched, sentence: words("text"), said: words("said") };
}

function buildClaimFrame(element: Y.XmlElement, inWorkbookCell: boolean) {
  const frame = claimSentenceFrame(inlinePieces(element), {
    waitingProposals: waitingProposalRanges(element),
    workbookCell: inWorkbookCell,
    footnote: isFootnote(element),
    results: earlierCutsOf(element),
  });
  const nodes = citationNodesOf(element);
  const inCell = cellAround(element) !== null;
  const spans = frame.spans.map((span) => {
    const inside = nodes.filter(({ start }) => start >= span.from && start < span.extent);
    const citations = inside.map(({ attributes }) => citationAttributesOf(attributes));
    return {
      ...span,
      cited: inside.flatMap(({ attributes }) => citedQuoteOf(attributes) ?? []),
      citations,
      textBlank:
        onlyNamesItsSource(span.text, citations) ||
        isLeftBlank(span.text) ||
        isUnitLine(span.text, inCell),
    };
  });
  const built = {
    text: frame.projection.said,
    pieces: frame.pieces,
    projection: frame.projection,
    spans,
  };
  return { ...built, checkable: checkableSentenceSpans(built) };
}

const claimFramePlain = perElement((element: Y.XmlElement) => buildClaimFrame(element, false));
const claimFrameCell = perElement((element: Y.XmlElement) => buildClaimFrame(element, true));
const claimFramePlainBlocked = perElement((element: Y.XmlElement) =>
  buildClaimFrame(element, false),
);
const claimFrameCellBlocked = perElement((element: Y.XmlElement) => buildClaimFrame(element, true));

function claimFrame(element: Y.XmlElement, isPerCellWorkbook?: () => boolean) {
  const inWorkbookCell =
    isTableCellParagraph(element) &&
    (isPerCellWorkbook ? isPerCellWorkbook() : tableReading(element.doc).perCellWorkbook());
  if (hasWaitingAround(element)) {
    return inWorkbookCell ? claimFrameCellBlocked(element) : claimFramePlainBlocked(element);
  }
  return inWorkbookCell ? claimFrameCell(element) : claimFramePlain(element);
}

/** A table's header cell names its column or row: a heading, not a sentence to check (#2378). */
export const inTableHeader = (element: Y.XmlElement): boolean =>
  cellAround(element)?.nodeName === "tableHeader";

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

/** An Analysis table's unedited generated caption. */
export const isTableCaption = (element: Y.XmlElement): boolean => {
  const nodes = element.toArray();
  const markers = nodes.filter(
    (node) => node instanceof Y.XmlElement && node.nodeName === ANALYSIS_TABLE_NODE,
  );
  if (
    markers.length !== 1 ||
    nodes.some((node) => node instanceof Y.XmlElement && node !== markers[0])
  )
    return false;
  const marker = markers[0];
  if (!(marker instanceof Y.XmlElement)) return false;
  const title = analysisCaptionTitle(element.doc, marker.getAttributes());
  return title !== null && wordsOf(element).replaceAll(INLINE_NODE, "").trim() === title.trim();
};

/**
 * A sentence that only names the Document it cites says where, not what (#3093), and a line left to
 * be filled in says nothing yet, as one that only gives a table's unit (#5023), a dash for no figure
 * or a form's question beside its answer (`TableReading`): no check reads them.
 */
const statesNothing = (
  element: Y.XmlElement,
  span: { text: string; textBlank: boolean; from: number; to: number },
  tables: TableReading,
) =>
  span.textBlank ||
  tables.isNoFigure(element, span.text) ||
  tables.isFormLabel(element) ||
  (tables.isRowName(element) &&
    !marksOfElement(element).some((mark) => mark.from < span.to && mark.to > span.from));

/** A paragraph no check reads as sentences: a table's heading, an Analysis table's caption or cell. */
const notSentences = (element: Y.XmlElement) =>
  inTableHeader(element) || inAnalysisTable(element) || isTableCaption(element);

const isText = (el: Y.XmlElement, headings = false) =>
  (el.nodeName === "paragraph" || isFootnote(el) || (headings && el.nodeName === "heading")) &&
  !notSentences(el);

/**
 * The sentences each stretch touches, each whole and once: a sentence a
 * stretch only touches is checked all the same.
 */
export function selectedSentences(
  blocks: Y.XmlFragment,
  stretches: readonly TextStretch[],
): SelectedSentences {
  const all = textBlocks(blocks, { charts: true, notes: true });
  const figures = figuresByBlock(blocks);
  const tables = tableReading(blocks.doc);
  const idOf = (el: Y.XmlElement) => el.getAttribute(BLOCK_ID_ATTRIBUTE);
  const sentences: SelectedSentence[] = [];
  const waiting: WaitingSentences = { sentences: [], changeIds: [] };
  const named: SourceNameSpan[] = [];
  const seen = new Set<string>();
  for (const { from, to } of stretches) {
    const first = all.findIndex(({ element }) => idOf(element) === from.blockId);
    const last = all.findIndex(({ element }) => idOf(element) === to.blockId);
    if (first < 0 || last < first) continue;
    for (const [index, { element, busy }] of all.slice(first, last + 1).entries()) {
      const blockId = idOf(element);
      if (busy || typeof blockId !== "string") continue;
      if (element.nodeName === CHART_NODE) {
        const sentence = chartSentence(element, figures.get(blockId) ?? []);
        if (!sentence || seen.has(blockId)) continue;
        seen.add(blockId);
        const changes = waitingChangesIn(element, 0, 1);
        if (changes.length > 0) {
          waiting.sentences.push({ from: { blockId, offset: 0 }, to: { blockId, offset: 1 } });
          waiting.changeIds.push(...changes.filter((id) => !waiting.changeIds.includes(id)));
        } else sentences.push(sentence);
        continue;
      }
      if (!isText(element, true)) continue;
      const { text, spans } = claimFrame(element, tables.perCellWorkbook);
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
        const changes = waitingChangesIn(element, span.from, span.extent);
        if (changes.length > 0) {
          waiting.sentences.push({
            from: { blockId, offset: span.from },
            to: { blockId, offset: span.extent },
          });
          waiting.changeIds.push(...changes.filter((id) => !waiting.changeIds.includes(id)));
          continue;
        }
        if (statesNothing(element, span, tables)) {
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
    return [{ blockId, text: readTextOf(element).text }];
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
 * Every sentence of the Mind's text Blocks, in order, but those holding a change still waiting.
 * `headings` selects a file's table reading; `noteHeadings` includes headings with Note table rules.
 * `figures: false` leaves out the figures in them, slow to read on a large sheet.
 */
export function everySentence(
  blocks: Y.XmlFragment,
  options: {
    headings?: boolean;
    noteHeadings?: boolean;
    onlyBlockIds?: ReadonlySet<string>;
    figures?: boolean;
  } = {},
): SelectedSentence[] {
  const figures = options.onlyBlockIds || options.figures === false ? null : figuresByBlock(blocks);
  const tables = tableReading(blocks.doc, !options.headings);
  return textBlocks(blocks, { charts: true, notes: true }).flatMap(({ element, busy }) => {
    const blockId = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (busy || typeof blockId !== "string" || options.onlyBlockIds?.has(blockId) === false)
      return [];
    if (element.nodeName === CHART_NODE) {
      const sentence = chartSentence(element, figures?.get(blockId) ?? []);
      return sentence && waitingChangesIn(element, 0, 1).length === 0 ? [sentence] : [];
    }
    if (!isText(element, options.headings || options.noteHeadings)) return [];
    const frame = claimFrame(element, tables.perCellWorkbook);
    const blockFigures = figures?.get(blockId) ?? [];
    return frame.checkable
      .filter((span) => !statesNothing(element, span, tables))
      .map((span) => ({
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
        figures: figures ? inSpan(blockFigures, span.from, span.to) : [],
      }));
  });
}

/** Every sentence of the Note that states nothing (`statesNothing`), but those holding a change still waiting. */
export function sourceNamesIn(blocks: Y.XmlFragment): SourceNameSpan[] {
  const tables = tableReading(blocks.doc);
  return textBlocks(blocks, { notes: true }).flatMap(({ element, busy }) => {
    if (busy || !isText(element)) return [];
    return claimFrame(element, tables.perCellWorkbook).checkable.flatMap((span) =>
      statesNothing(element, span, tables) ? [{ element, from: span.from, to: span.extent }] : [],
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
  const own = isFootnote(element) ? checkForFootnote(check) : check;
  const parts = layout(element).filter(({ start, size }) => start < to && start + size > from);
  const hasText = parts.some(({ node }) => node instanceof Y.XmlText);
  let owned = false;
  for (const { node } of parts) {
    if (!(node instanceof Y.XmlElement) || node.nodeName !== CALCULATED_FIGURE_NODE) continue;
    writeCheck(node, !hasText && !owned ? own : null);
    owned = true;
  }
  for (const { node, start, size } of layout(element)) {
    if (!(node instanceof Y.XmlText)) continue;
    const begin = Math.max(from, start);
    const end = Math.min(to, start + size);
    if (begin >= end) continue;
    node.format(begin - start, end - begin, keyedFormats(node, CLAIM_CHECK_MARK, storedCheck(own)));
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

/** A table cell's first paragraph: the one a workbook's record knows the cell by. */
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
  const cells = row.toArray().map((each) => rowCellOf(each, workbook));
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

let blockMarkReads = 0;

/**
 * How many times a top-level Block's marks have been read in this process: a test bounds what
 * landing a report reads again by it (#3948).
 */
export const blockMarksRead = (): number => blockMarkReads;

const marksOfBlock = cachedPerBlockByRow(
  perCellWorkbookCells,
  (root, workbook): readonly MarkedSentence[] => {
    const found = new Map<string, MarkedSentence>();
    for (const { element } of textBlocksOf(root, { charts: true, notes: true })) {
      const marks = marksOfElement(element);
      if (marks.length === 0) continue;
      const labels = rowLabelReader(element, workbook);
      for (const mark of marks)
        if (!found.has(mark.check.id) && !labels?.(mark.from, mark.to))
          found.set(mark.check.id, mark);
    }
    return [...found.values()];
  },
  (mark) => mark.check.id,
  () => {
    blockMarkReads += 1;
  },
);

/** Every check's mark in one of a Block's paragraphs or charts, in order. */
export const marksOfElement = perElement((element): readonly MarkedSentence[] => {
  const found = new Map<string, MarkedSentence>();
  const counts = (check: unknown) => !isFootnote(element) || madeForFootnote(check);
  const add = (raw: unknown, from: number, to: number, check = readClaimCheck(raw)) => {
    if (!check || found.has(check.id) || !counts(check)) return;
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
      if (check && counts(check) && !blank(run)) {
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
  // Earlier checks read the number typed before a line as a sentence of its own (#4957).
  const text = found.size > 0 ? textOf(element) : "";
  const marks = [...found.values()].filter(({ from, to }) => !numbersItsLine(text, from, to));
  if (
    marks.length === 0 ||
    !element
      .toArray()
      .some((node) => node instanceof Y.XmlElement && node.nodeName === WORD_ATOM_NODE)
  )
    return marks;
  // A Word atom may hold a sentence's end or beginning: no check reads it, nor stands on it (#4978).
  const { spans } = claimFrame(element);
  return marks.filter((mark) => spans.some((span) => span.from < mark.to && span.to > mark.from));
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
  for (const { element } of textBlocks(blocks, { charts: true, notes: true })) {
    if (element.nodeName === CHART_NODE) {
      if (isChecking(element.getAttribute(CLAIM_CHECK_MARK))) return true;
      continue;
    }
    const counts = (raw: unknown) =>
      isChecking(raw) && (!isFootnote(element) || madeForFootnote(raw));
    for (const child of element.toArray()) {
      if (child instanceof Y.XmlElement && child.nodeName === CALCULATED_FIGURE_NODE) {
        if (counts(child.getAttribute(CLAIM_CHECK_MARK))) return true;
        continue;
      }
      if (!(child instanceof Y.XmlText)) continue;
      for (const run of child.toDelta() as Run[]) {
        if (!run.attributes) continue;
        const found = countingCheckOf(run.attributes);
        if (found && counts(found.attrs) && !blank(run)) return true;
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
  return allAiText(element, from, to);
}

/** Whether every word of `from`..`to` of `element` is AI text, whichever AI wrote it. */
export function allAiText(element: Y.XmlElement, from: number, to: number): boolean {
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
  sentence: Pick<SelectedSentence, "element" | "from" | "to" | "text" | "projection">,
): boolean {
  return keptOn(
    marks
      .filter((mark) => mark.check.kept === true && mark.element === sentence.element)
      .map((mark) => ({ from: mark.from, to: mark.to, text: askedWords(mark.check) })),
    { from: sentence.from, to: sentence.to, text: askedWords(askedIn(sentence)) },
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
  /** `sentence` as the page shows it, its raised digits raised (#5040). */
  said: string;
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

const checkedOfBlock = cachedPerBlockAndRecord(
  perCellWorkbookCells,
  (block, workbook): readonly CheckedSentence[] => {
    const isPerCellWorkbook = () => workbook !== null;
    return marksOfBlock(block).map((marked) => {
      const { element, from, to } = marked;
      if (element.nodeName === CHART_NODE)
        return {
          ...marked,
          sentence: textOf(element),
          said: textOf(element),
          cited: [],
          citations: [],
          sentences: { from: 0, to: 1 },
        };
      const { touched, sentence, said } = sentenceOfMark(
        claimFrame(element, isPerCellWorkbook),
        from,
        to,
      );
      const blockId = element.getAttribute(BLOCK_ID_ATTRIBUTE);
      const start = touched[0]?.from ?? 0;
      return {
        ...marked,
        sentence,
        said,
        cited: touched.flatMap((span) => span.cited),
        citations: touched.flatMap((span) => span.citations),
        noteText: readTextOf(element).within(start, touched.at(-1)?.to ?? 0),
        ...(typeof blockId === "string" && {
          place: recordPlaceOf({ element, blockId, from: start }),
        }),
        sentences: {
          from: Math.min(touched[0]?.from ?? from, from),
          to: Math.max(touched.at(-1)?.to ?? to, to),
        },
      };
    });
  },
);

/**
 * Each Citation's sentence as checks read it, by the Citation's id: what a person's own check of
 * it rests on (#1933), as the editor reads it. `sentences`: with it, the one a mark made before
 * #5013 rests on, where that was cut differently.
 */
export function citationSentences(blocks: Y.XmlFragment): Map<
  string,
  {
    sentence: string;
    sentences: readonly string[];
    citation: Partial<CitationAttributes>;
    element: Y.XmlElement;
  }
> {
  const found: ReturnType<typeof citationSentences> = new Map();
  for (const { element } of textBlocks(blocks)) {
    const citations = layout(element).filter(
      ({ node }) => node instanceof Y.XmlElement && node.nodeName === CITATION_NODE,
    );
    if (citations.length === 0) continue;
    const read = readTextOf(element);
    const spans = sentenceSpansIn(element, read);
    for (const { node, start: at } of citations) {
      const start = read.offsetOf(at);
      if (start === null) continue;
      const id = node instanceof Y.XmlElement ? node.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
      const span = spans.find((each) => each.from <= start && start < each.to);
      if (typeof id === "string" && span && node instanceof Y.XmlElement)
        found.set(id, {
          sentence: wordsAt(read.text, span),
          sentences: sentencesAt(read.text, start, figuresIn(element, read)),
          citation: { ...citationAttributesOf(node.getAttributes()), id },
          element,
        });
    }
  }
  for (const { element, sentence, check } of checkedSentences(blocks)) {
    for (const citation of check.parts?.flatMap(partCitations) ?? []) {
      if (!("id" in citation) || typeof citation.id !== "string" || found.has(citation.id))
        continue;
      found.set(citation.id, { sentence, sentences: [sentence], citation, element });
    }
  }
  return found;
}

/** Changes every matching check's result in one pass over the Note's marks (#4873). */
export function updateChecks(
  blocks: Y.XmlFragment,
  ids: ReadonlySet<string>,
  change: (check: ClaimCheckAttributes) => ClaimCheckAttributes,
): number {
  return ids.size === 0 ? 0 : updateMarkedChecks(markedSentences(blocks), ids, change);
}

/** Changes a check's result where its mark is now; false when its mark has gone (its sentence was deleted). */
export function updateCheck(
  blocks: Y.XmlFragment,
  id: string,
  change: (check: ClaimCheckAttributes) => ClaimCheckAttributes,
): boolean {
  return updateChecks(blocks, new Set([id]), change) > 0;
}

export function marksByElement(blocks: Y.XmlFragment): ReadonlyMap<Y.XmlElement, MarkedSentence[]> {
  const byElement = new Map<Y.XmlElement, MarkedSentence[]>();
  for (const mark of markedSentences(blocks)) {
    const marks = byElement.get(mark.element);
    if (marks) marks.push(mark);
    else byElement.set(mark.element, [mark]);
  }
  return byElement;
}

export const markOn = (
  marks: ReadonlyMap<Y.XmlElement, MarkedSentence[]>,
  line: SelectedSentence,
) => marks.get(line.element)?.find((mark) => mark.from < line.to && mark.to > line.from);
