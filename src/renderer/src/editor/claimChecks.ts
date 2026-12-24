/**
 * Checks of the User's own sentences in the editor (#96): the mark that
 * holds a sentence's result (`CLAIM_CHECK_MARK`), where each check is now,
 * how it shows (`claimCheckShown`), whether its mark shows (`markShown`), and
 * the wash behind a sentence found unsupported or contradicted.
 */
import { Extension, Mark } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  type CellFigurePlace,
  CHART_NODE,
  CITATION_NODE,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  type ClaimCheckPart,
  type ClaimFirstReading,
  FOOTNOTE_NODE,
  type JudgedWith,
  type RetainedFigureAnalysis,
  type SearchScope,
  WORD_ATOM_NODE,
} from "../../../core/api";
import type { NoteParagraph, RecordCiteNote } from "../../../core/recordCites/referents";
import { chartCheckText, chartPoints, readChart } from "../../../shared/charts";
import { citationAttributesOf } from "../../../shared/citations";
import { asCitedNow } from "../../../shared/citedNow";
import {
  analysisFigureShown,
  type ClaimCheckNow,
  type ClaimCheckShown,
  claimCheckShown,
  claimMarkState,
  figureCheckShown,
  foundElsewhere,
  judgedShown,
  type NoteFooting,
  readClaimCheck,
  sameJudgedWith,
  showsPartRows,
  workedOutOf,
} from "../../../shared/claimChecks";
import { firstReadingOf } from "../../../shared/claimParts";
import { resultsInText } from "../../../shared/claimSentences";
import { madeForFootnote } from "../../../shared/footnoteChecks";
import {
  type InlineTextPiece,
  inlineRange,
  nodePiece,
  projectInlineText,
  sentenceIn,
  sliceInlineText,
  wholeInlineRange,
} from "../../../shared/inlineText";
import { ySyncOf } from "../../../shared/markKeys";
import { withPageConfirmed } from "../../../shared/scanConfirmed";
import { sameScope } from "../../../shared/searchScope";
import { sentenceSpansWith } from "../../../shared/sentenceCuts";
import { numbersItsLine, wordsAt } from "../../../shared/sentences";
import { onlyNamesItsSource } from "../../../shared/sourceNames";
import type { WorkbookCheck } from "../../../shared/verification";
import { onWrongRow, withWorkNow } from "../../../shared/workedFigures";
import { type ChangedTextBlock, changedTextBlocks, stepsStayWithinChanged } from "./changedBlocks";
import { CLAIM_CHECK_ATTRIBUTES, CLAIM_CHECK_UNDEFINED_DEFAULT } from "./claimCheckAttrs";
import { isKept, type KeptPlace, type KeptShown, keptPlace, keptShown } from "./keptMarks";
import { readPlaces } from "./paragraphPlaces";
import { resultsOn } from "./placedResults";
import { raisedReader, saidOf, wordsNow } from "./saidWords";
import { rowLabelAt, withRowsOfChanged } from "./workbookCells";

/** The room a sentence's check mark takes at the end of its sentence when the Mind's margin folds. */
const INLINE_ROOM = "claim-inline-room";
/** Between a sentence's last word or Citation marker and its mark. */
const INLINE_GAP = 4;

/**
 * A sentence's check, on its text. A copied sentence pastes without it: its
 * check belongs where it was made.
 */
export const ClaimCheck = Mark.create({
  name: CLAIM_CHECK_MARK,
  inclusive: false,
  addAttributes: () =>
    Object.fromEntries(
      CLAIM_CHECK_ATTRIBUTES.map((name) => [
        name,
        {
          // Only a carried check names its Answer or says it read only Citations, a check made
          // before #3986 kept nothing of what it was judged with, and only the User's own AI gives
          // a change, the quotes that say otherwise and the rows a workbook's figure was read by:
          // a null stored on every other checked sentence would take a long Note past its size
          // bound (#2220).
          default: CLAIM_CHECK_UNDEFINED_DEFAULT.has(name) ? undefined : null,
          parseHTML: () => null,
          rendered: false,
        },
      ]),
    ),
  parseHTML: () => [],
  renderHTML: ({ mark }) => ["span", { "data-claim-check": String(mark.attrs.id ?? "") }, 0],
  // The editor's Yjs sync keeps each check under a key of its own and reads one when two meet on
  // the same words, by the core's rule (patches/y-tiptap/marks.mjs, #2996).
  extendMarkSchema: (extension) =>
    extension.name === CLAIM_CHECK_MARK ? ySyncOf(CLAIM_CHECK_MARK) : {},
});

function computeClaimPlaces(block: ProseMirrorNode, pos: number) {
  const raw = readPlaces(block, pos);
  const read = raisedReader(block, pos);
  const pieces: InlineTextPiece[] = [];
  let at = 0;
  const addText = (to: number) => {
    for (let next = at; at < to; at = next) {
      do next++;
      while (next < to && raw.starts[next] === raw.ends[next - 1]);
      const [from, end] = [raw.starts[at], raw.ends[next - 1]];
      if (from === undefined || end === undefined) continue;
      const text = raw.text.slice(at, next);
      pieces.push({ kind: "text", text, ...(read && { said: read(text, from) }), from, to: end });
    }
  };
  for (const each of raw.inline) {
    addText(each.at);
    const place = { from: each.pos, to: raw.ends[each.at] ?? each.pos + each.node.nodeSize };
    pieces.push(nodePiece(each.node.type.name, each.node.attrs, place));
    at = each.at + 1;
  }
  addText(raw.text.length);
  const projection = projectInlineText(pieces);
  const citations = pieces.filter((piece) => piece.kind === "citation");
  const results = resultsInText(projection, resultsOn(block, pos));
  const sentences = sentenceSpansWith(projection.text, results).flatMap((span, index, all) => {
    const range = inlineRange(projection, span.from, span.to);
    if (!range) return [];
    const { from, to: end } = range;
    const next = projection.starts[all[index + 1]?.from ?? projection.text.length] ?? Infinity;
    const to = citations
      .filter((cite) => cite.from >= end && cite.to <= next)
      .reduce((last, cite) => Math.max(last, cite.to), end);
    const text = wordsAt(projection.text, span);
    const said = read && { said: wordsAt(projection.said, span) };
    return [{ start: span.from, end: span.to, from, to, text, ...said }];
  });
  const inline = raw.inline.map((each) => {
    const at = projection.rawStarts.findIndex((start) => start !== null && start >= each.at);
    return { ...each, at: at < 0 ? projection.text.length : at };
  });
  return { ...projection, inline, sentences };
}

/**
 * Per-block zero-based sentence places shared between `ClaimChecks` and `noteHealth` (#3943).
 */
const zeroPlacesCache = new WeakMap<ProseMirrorNode, ReturnType<typeof computeClaimPlaces>>();

export function claimPlaces(block: ProseMirrorNode, pos: number) {
  if (pos === 0) {
    const cached = zeroPlacesCache.get(block);
    if (cached) return cached;
    const computed = computeClaimPlaces(block, 0);
    zeroPlacesCache.set(block, computed);
    return computed;
  }
  return computeClaimPlaces(block, pos);
}

/**
 * Where characters `from`–`to` of a check's sentence, as its check read it, are in the document,
 * a node whose words they cut taken whole; null when the sentence has moved or changed.
 */
export function placeInSentence(
  state: EditorState,
  claim: Pick<ClaimSpan, "sentence">,
  { from, to }: { from: number; to: number },
): { from: number; to: number } | null {
  const $start = state.doc.resolve(claim.sentence.from);
  if (!$start.parent.inlineContent) return null;
  const places = claimPlaces($start.parent, $start.start() - 1);
  const at = places.starts.indexOf(claim.sentence.from);
  const whole = places.sentences.find((each) => each.start === at && each.to === claim.sentence.to);
  const read = whole
    ? sentenceIn(places, whole.start, whole.end)
    : sliceInlineText(places, at, at + claim.sentence.text.length);
  return read?.text === claim.sentence.text ? wholeInlineRange(read, from, to) : null;
}

/** A check where it is in the editor now. */
export interface ClaimSpan {
  kind?: "chart";
  check: ClaimCheckAttributes;
  /** The first marked character, and after the last. */
  from: number;
  to: number;
  /** The whole sentences the marked text is in, as they read now. */
  sentence: { from: number; to: number; text: string; said?: string };
  /** A paragraph's sentences: its Block and where they are in its text, as the core places figures. */
  place?: { blockId: string; from: number; to: number };
  /** Where the footnote's marker is that the sentence is the text of: all the Note draws of it. */
  footnote?: { from: number; to: number };
}

export function shiftSpan<Span extends ClaimSpan>(span: Span, by: number): Span {
  if (by === 0) return span;
  const { sentence, footnote } = span;
  return {
    ...span,
    from: span.from + by,
    to: span.to + by,
    sentence: { ...sentence, from: sentence.from + by, to: sentence.to + by },
    ...(footnote && { footnote: { from: footnote.from + by, to: footnote.to + by } }),
  };
}

/**
 * A mark's attributes read as a check, once while the mark lasts: ProseMirror never changes a
 * mark's or a node's attributes in place, so the same mark gives the same check object (#3943).
 */
const readChecks = new WeakMap<object, ClaimCheckAttributes | null>();

function checkOf(value: unknown): ClaimCheckAttributes | null {
  if (typeof value !== "object" || value === null) return readClaimCheck(value);
  const known = readChecks.get(value);
  if (known !== undefined) return known;
  const check = readClaimCheck(value);
  readChecks.set(value, check);
  return check;
}

interface BlockCheck {
  span: ClaimSpan;
  /** The Citation nodes' attributes within `span.sentence`, cached with the block (#3943). */
  citations: readonly Record<string, unknown>[];
}

/**
 * The checks in each text block, placed as if the block began the document: a block a change
 * leaves alone is the same node, so its checks and their Citations are found once, not again at
 * every keystroke (#3943).
 */
const blockChecks = new WeakMap<ProseMirrorNode, readonly BlockCheck[]>();

function citationsInBlockRange(
  block: ProseMirrorNode,
  inline: readonly { node: ProseMirrorNode; at: number; pos: number }[],
  hasContainerInline: boolean,
  sentenceFrom: number,
  sentenceTo: number,
): readonly Record<string, unknown>[] {
  if (!hasContainerInline) {
    const found: Record<string, unknown>[] = [];
    for (const each of inline) {
      if (
        each.node.type.name === CITATION_NODE &&
        each.pos >= sentenceFrom &&
        each.pos < sentenceTo
      )
        found.push(each.node.attrs);
    }
    return found;
  }
  const relFrom = sentenceFrom - 1;
  const relTo = sentenceTo - 1;
  const found: Record<string, unknown>[] = [];
  block.nodesBetween(relFrom, relTo, (node, relPos) => {
    if (node.type.name === CITATION_NODE && relPos >= relFrom && relPos < relTo)
      found.push(node.attrs);
    return true;
  });
  return found;
}

/** A block's own checks and those of its footnotes' texts, in reading order. */
function checksOfBlock(block: ProseMirrorNode): readonly BlockCheck[] {
  const known = blockChecks.get(block);
  if (known) return known;
  const noted: BlockCheck[] = [];
  block.forEach((child, offset) => {
    if (child.type.name !== FOOTNOTE_NODE) return;
    const footnote = { from: 1 + offset, to: 1 + offset + child.nodeSize };
    for (const each of ownChecksOf(child))
      noted.push({ ...each, span: { ...shiftSpan(each.span, footnote.from), footnote } });
  });
  const own = ownChecksOf(block);
  const entries =
    noted.length === 0
      ? own
      : [...own, ...noted].sort((a, b) => a.span.sentence.from - b.span.sentence.from);
  blockChecks.set(block, entries);
  return entries;
}

function ownChecksOf(block: ProseMirrorNode): readonly BlockCheck[] {
  const entries: BlockCheck[] = [];
  const found = new Map<string, { check: ClaimCheckAttributes; from: number; to: number }>();
  block.forEach((child, offset) => {
    if (child.type.name === CITATION_NODE) return;
    const from = 1 + offset;
    const to = from + child.nodeSize;
    const mark = child.marks.find((each) => each.type.name === CLAIM_CHECK_MARK);
    const check = mark
      ? checkOf(mark.attrs)
      : child.type.name === CALCULATED_FIGURE_NODE
        ? checkOf(child.attrs[CLAIM_CHECK_MARK])
        : null;
    // As the core reads marks: a blank space never stretches one over the next sentence (#3541).
    const counts = block.type.name !== FOOTNOTE_NODE || madeForFootnote(check);
    if (check && counts && !(child.isText && child.text?.trim() === "")) {
      const seen = found.get(check.id);
      if (seen) seen.to = to;
      else found.set(check.id, { check, from, to });
    }
  });
  if (found.size > 0) {
    const places = claimPlaces(block, 0);
    const { text, starts, ends, sentences, inline } = places;
    const hasContainerInline = inline.some((each) => !each.node.isLeaf);
    const holdsWordAtom = inline.some(({ node }) => node.type.name === WORD_ATOM_NODE);
    for (const { check, from, to } of found.values()) {
      let markedStart = starts.indexOf(from);
      let markedEnd = ends.indexOf(to) + 1;
      if (markedStart < 0 || markedEnd <= markedStart) continue;
      // Ignore whitespace at a mark's edges (e.g. a space before a rewritten Citation) unless the
      // stored check text itself keeps that edge whitespace, so it never stretches the sentence
      // text beyond what the core reads (#3542).
      if (!/^\s/.test(check.text))
        while (markedStart < markedEnd && /\s/.test(text[markedStart] ?? "")) markedStart++;
      if (!/\s$/.test(check.text))
        while (markedEnd > markedStart && /\s/.test(text[markedEnd - 1] ?? "")) markedEnd--;
      if (markedEnd <= markedStart) continue;
      const spanFrom = starts[markedStart] ?? from;
      const spanTo = ends[markedEnd - 1] ?? to;
      const touched = sentences.filter((span) => span.from < spanTo && span.to > spanFrom);
      // As the core reads it: the sentence's end or beginning is in a Word atom (#4978).
      if (touched.length === 0 && holdsWordAtom) continue;
      if (numbersItsLine(text, markedStart, markedEnd)) continue;
      const start = Math.min(markedStart, touched[0]?.start ?? markedStart);
      const end = Math.max(markedEnd, touched.at(-1)?.end ?? markedEnd);
      const range = inlineRange(places, start, end);
      if (!range) continue;
      const blockId = block.attrs[BLOCK_ID_ATTRIBUTE];
      const placeFrom = places.rawStarts[start];
      const placeTo = places.rawEnds[end - 1];
      const sentenceFrom = range.from;
      const sentenceTo = Math.max(range.to, touched.at(-1)?.to ?? 0);
      entries.push({
        span: {
          check,
          from,
          to,
          sentence: {
            from: sentenceFrom,
            to: sentenceTo,
            ...(touched.length === 1 && touched[0]
              ? { text: touched[0].text, ...(touched[0].said && { said: touched[0].said }) }
              : { text: text.slice(start, end), said: places.said.slice(start, end) }),
          },
          ...(typeof blockId === "string" &&
            typeof placeFrom === "number" &&
            typeof placeTo === "number" && { place: { blockId, from: placeFrom, to: placeTo } }),
        },
        citations: citationsInBlockRange(
          block,
          inline,
          hasContainerInline,
          sentenceFrom,
          sentenceTo,
        ),
      });
    }
  }
  return entries;
}

/**
 * The checks of the text block at `pos`, as `checksOfBlock` places them, but for a mark an earlier
 * check left on a row label of `workbook`, as the core reads them (#3506): every walk over a
 * Note's checks reads them here.
 */
function checksAt(
  doc: ProseMirrorNode,
  block: ProseMirrorNode,
  pos: number,
  workbook: WorkbookCheck | null,
): readonly BlockCheck[] {
  const checks = checksOfBlock(block);
  const labels = checks.length > 0 ? rowLabelAt(doc, pos + 1, workbook) : null;
  return labels ? checks.filter(({ span }) => !labels(span.sentence.text)) : checks;
}

/**
 * Every check in the document, top to bottom: the one reading of a Note's marks. A mark an earlier
 * check left on a row label of `workbook` isn't one, as the core reads it (#3506).
 */
export function claimSpans(doc: ProseMirrorNode, workbook: WorkbookCheck | null): ClaimSpan[] {
  const spans: ClaimSpan[] = [];
  doc.descendants((block, pos) => {
    if (block.type.name === CHART_NODE) {
      const check = checkOf(block.attrs[CLAIM_CHECK_MARK]);
      if (check)
        spans.push({
          kind: "chart",
          check,
          from: pos,
          to: pos + block.nodeSize,
          sentence: {
            from: pos,
            to: pos + block.nodeSize,
            text: chartCheckText(readChart(block.attrs)),
          },
        });
      return false;
    }
    if (!block.isTextblock) return true;
    for (const { span } of checksAt(doc, block, pos, workbook)) spans.push(shiftSpan(span, pos));
    return false;
  });
  return spans;
}

/** The Note's paragraphs as the core's record cites read them (`recordCiteParagraphs`). */
function noteParagraphs(doc: ProseMirrorNode): NoteParagraph[] {
  const paragraphs: NoteParagraph[] = [];
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    const blockId = block.attrs[BLOCK_ID_ATTRIBUTE];
    if (block.type.name === "paragraph" && typeof blockId === "string")
      paragraphs.push({ blockId, text: readPlaces(block, pos).text });
    return false;
  });
  return paragraphs;
}

/**
 * The Note as a check's `Id.` and `supra` read it now, its paragraphs read once and only if needed;
 * `onRead` hears when they are.
 */
function noteOf(
  doc: ProseMirrorNode,
): (span: ClaimSpan, onRead: () => void) => { note: RecordCiteNote; noteText(): string } {
  let paragraphs: NoteParagraph[] | undefined;
  const read = () => {
    paragraphs ??= noteParagraphs(doc);
    return paragraphs;
  };
  return ({ place, sentence }, onRead) => ({
    note: {
      paragraphs: () => {
        onRead();
        return read();
      },
      ...(place && { place: { blockId: place.blockId, from: place.from } }),
    },
    noteText: () => {
      onRead();
      return place
        ? (read()
            .find((paragraph) => paragraph.blockId === place.blockId)
            ?.text.slice(place.from, place.to) ?? sentence.text)
        : sentence.text;
    },
  });
}

/** What a check is compared with besides its sentence: the Documents' versions and the Mind's Folder. */
export interface ClaimContext {
  /** Kept across a change until the next is read, so a total never falls back to its stored footing meanwhile. */
  footing: NoteFooting;
  figureContexts?: ReadonlyMap<string, string> | null;
  /** Where each figure the one Check reads in a table's cells is, by Block: its start and end in the Block's text. */
  figurePlaces?: ReadonlyMap<string, readonly (readonly [number, number])[]> | null;
  /** Each live Document's current version, by id; null while they aren't known. */
  versions: ReadonlyMap<string, string> | null;
  folderId: string | null;
  scope: SearchScope | null;
  /** The walled Folder that keeps a Document inside it, seen from the Note; null when it may read it. */
  keptInside?: ((documentId: string) => string | null) | null;
  /** What each result that keeps what it was judged with would be judged with now, as the core says (`useJudgedNow`). */
  judgedNow?: ReadonlyMap<string, JudgedWith> | null;
  /** A verified workbook's cells: a mark on a cell that only labels its row isn't shown (#3506). */
  workbook?: WorkbookCheck | null;
}

/** A result as it shows now, read as the core reads it, with what its line would be judged with now. */
const shownNow = (
  check: ClaimCheckAttributes,
  now: ClaimCheckNow & Pick<ClaimContext, "judgedNow">,
) => claimCheckShown(check, { ...now, judgedWith: () => now.judgedNow?.get(check.id) ?? null });

export function claimPartRows(check: ClaimCheckAttributes): ClaimCheckAttributes["parts"] {
  return showsPartRows(check) ? check.parts : undefined;
}

/** `ClaimContext.figurePlaces` from where the core reads figures in table cells. */
export function figurePlacesOf(
  cells: readonly CellFigurePlace[],
): Map<string, (readonly [number, number])[]> {
  const places = new Map<string, (readonly [number, number])[]>();
  for (const { blockId, from, to } of cells)
    places.set(blockId, [...(places.get(blockId) ?? []), [from, to]]);
  return places;
}

/** A check where it is, and how it shows: never one the User keeps as their own view, which shows nothing. */
export interface ShownClaim extends ClaimSpan {
  shown: Exclude<ClaimCheckShown, { state: "kept" }>;
  /**
   * The check as the sentence's Citations read it now (`asCitedNow`, #3019): what its mark and card
   * show. `check` is what the mark stores, its sums as they add up now (#5150), which every change
   * to the mark starts from.
   */
  reads: ClaimCheckAttributes;
  /** The sentence's Citations as `claimsOf` read the check with them: the same array while they are the same. */
  citations?: readonly Partial<CitationAttributes>[];
  /**
   * A needs-recheck its sentence's edit made, where the check would still hold with the words it was
   * checked on: what an edit leaves to check only if nothing else moved since (#2313).
   */
  holdsWithItsText?: boolean;
  /** A figure its check confirmed rests on a row marked wrong (#5150). */
  onWrongRow?: true;
}

type ReadNow = Pick<
  ShownClaim,
  "check" | "shown" | "reads" | "citations" | "holdsWithItsText" | "onWrongRow"
>;

interface ClaimDecoration {
  from: number;
  to: number;
  kind: "node" | "inline";
  attrs: Record<string, string>;
}

interface ClaimState {
  context: ClaimContext;
  claims: readonly ShownClaim[];
  /** The marks the User keeps as their own view (#1111), at their places. */
  kept: readonly KeptPlace[];
  /** Whether the Mind's margin has folded and each mark sits in the text (see `setClaimInline`). */
  inline: boolean;
  /** Each mark's own width, by its check's id, for the room it takes at its sentence's end. */
  rooms: ReadonlyMap<string, number>;
  /** Whether the Note shows every result (`setClaimEveryResult`, #3358). */
  everyResult: boolean;
  /** Whether any reading read the rest of the Note (as an `Id.` or `supra` does). */
  hasReadNote: boolean;
  /** Stable identity token while every claim's `check` and `shown` remain identical (#3943). */
  checksToken: object;
  /** Cached per-claim decoration descriptors, shifted per block without rescanning unchanged blocks. */
  claimDecorations: readonly ClaimDecoration[];
  decorations: DecorationSet;
}

const claimsKey = new PluginKey<ClaimState>("claimChecks");

/** A transaction with this meta compares the checks with new Documents or a new Folder (`setClaimContext`). */
const CONTEXT = "claimContext";
/** A transaction with this meta folds the margin's marks into the text, or unfolds them (`setClaimInline`). */
const INLINE = "claimInline";
/** A transaction with this meta says how wide each mark is, for the room it takes (`setClaimRooms`). */
const ROOMS = "claimRooms";
/** A transaction with this meta shows every result, or only what needs the reader (`setClaimEveryResult`). */
const EVERY = "claimEveryResult";

const NO_ROOMS: ReadonlyMap<string, number> = new Map();

const NO_CONTEXT: ClaimContext = {
  footing: "not-yet-known",
  versions: null,
  folderId: null,
  scope: null,
};

/** The Citation nodes' attributes in a sentence's stretch of the document, as its card finds them (`citationsOf`). */
function citationNodesWithin(
  doc: ProseMirrorNode,
  { from, to }: { from: number; to: number },
): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === CITATION_NODE && pos >= from && pos < to) found.push(node.attrs);
    return true;
  });
  return found;
}

/** The Citations in a sentence's stretch of the document, as its card finds them (`citationsOf`). */
const citationsWithin = (doc: ProseMirrorNode, sentence: { from: number; to: number }) =>
  citationNodesWithin(doc, sentence).map(citationAttributesOf);

/** How a check of a sentence read, and what it was read with. */
interface Reading {
  text: string;
  /** The sentence's Citation nodes' attributes: the same objects while the Citations are the same. */
  held: readonly Record<string, unknown>[];
  context: ClaimContext;
  /** Whether it read the rest of the Note, as an `Id.` or `supra` does: any change may move that. */
  readNote: boolean;
  /** Null for a sentence that only names its source, which no check reads (#3093). */
  shown: ReadNow | KeptShown | null;
}

/**
 * The last reading of each check (`claimsOf`): one a change leaves with its sentence, its Citations
 * and what it reads of the context the same is read again unchanged, not worked out anew at every
 * keystroke for every checked sentence in the Note (#3943).
 */
const readings = new WeakMap<ClaimCheckAttributes, Reading>();

/** What of the context only a check of figures reads: how they foot, where they are, what frames them. */
const OF_FIGURES: ReadonlySet<keyof ClaimContext> = new Set([
  "footing",
  "figureContexts",
  "figurePlaces",
]);

/** Whether a figure foots the same in two contexts: both unknown yet, or its totals and their wait. */
function footsAlike(id: string, a: NoteFooting, b: NoteFooting): boolean {
  if (a === b) return true;
  if (a === "not-yet-known" || b === "not-yet-known") return false;
  const was = a.get(id);
  const now = b.get(id);
  return was === now || (was?.waiting === now?.waiting && was?.footing === now?.footing);
}

/**
 * Whether a check's own figures read the same against two contexts (`figureCheckShown`): each one's
 * context and how it foots. A key typed in one sentence brings new contexts for that sentence's
 * figures only, and every other check's reading stands (#3943).
 */
function figuresReadAlike(check: ClaimCheckAttributes, a: ClaimContext, b: ClaimContext): boolean {
  const figures = check.figures ?? [];
  if (figures.length === 0) return true;
  return (
    (a.figureContexts == null) === (b.figureContexts == null) &&
    figures.every(
      (figure) =>
        a.figureContexts?.get(figure.id) === b.figureContexts?.get(figure.id) &&
        footsAlike(figure.id, a.footing, b.footing),
    )
  );
}

function sameVersionsMap(
  a: ReadonlyMap<string, string> | null | undefined,
  b: ReadonlyMap<string, string> | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const [id, hash] of a) {
    if (b.get(id) !== hash) return false;
  }
  return true;
}

function sameJudgedMap(
  a: ReadonlyMap<string, JudgedWith> | null | undefined,
  b: ReadonlyMap<string, JudgedWith> | null | undefined,
): boolean {
  if (a === b) return true;
  if ((a?.size ?? 0) === 0 && (b?.size ?? 0) === 0) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const [id, value] of a) {
    if (!sameJudgedWith(value, b.get(id))) return false;
  }
  return true;
}

/**
 * Whether a check reads the same against two contexts: everything of them it reads is the same. Of
 * what results would be judged with now it reads only its own line, and of the figures' contexts
 * and footing only its own figures'.
 */
function readsAlike(check: ClaimCheckAttributes, a: ClaimContext, b: ClaimContext): boolean {
  if (a === b) return true;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof ClaimContext)[]);
  for (const key of keys) {
    if (a[key] === b[key]) continue;
    if (key === "versions" && sameVersionsMap(a.versions, b.versions)) continue;
    if (key === "scope" && a.scope && b.scope && sameScope(a.scope, b.scope)) continue;
    if (
      key === "judgedNow" &&
      sameJudgedWith(a.judgedNow?.get(check.id), b.judgedNow?.get(check.id))
    )
      continue;
    if (OF_FIGURES.has(key) && figuresReadAlike(check, a, b)) continue;
    return false;
  }
  return true;
}

const sameItems = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((each, at) => each === b[at]);

/** How a check shows now, against its sentence and Citations as they are and the context. */
function shownClaim(
  doc: ProseMirrorNode,
  span: ClaimSpan,
  citations: readonly Partial<CitationAttributes>[],
  context: ClaimContext,
  note: ReturnType<typeof noteOf>,
  onRead: () => void,
): ReadNow | KeptShown {
  let shown = shownNow(span.check, {
    ...context,
    ...wordsNow(span.sentence),
    citations,
    ...note(span, onRead),
  });
  const holdsWithItsText =
    shown.state === "needs-recheck" && shown.why === "edited"
      ? shownNow(span.check, {
          ...context,
          text: span.check.text,
          raised: span.check.raised,
          citations,
          ...note(span, onRead),
        })
      : null;
  if (span.kind === "chart") {
    const node = doc.nodeAt(span.from);
    const chart = readChart(node?.attrs ?? {});
    const expected = chartPoints(chart).length * (chart.kind === "scatter" ? 2 : 1);
    if (
      (!span.check.figures?.length || span.check.figures.length !== expected) &&
      shown.state !== "kept" &&
      shown.state !== "checking" &&
      shown.state !== "needs-recheck" &&
      (!span.check.figures?.length || shown.state === "supported")
    )
      shown = { state: "not-checked", reason: "unread" };
  }
  if (shown.state === "kept") return keptShown(span.check, shown);
  const now = context.judgedNow?.get(span.check.id) ?? null;
  const check = withWorkNow(span.check, now);
  return {
    check,
    shown,
    reads: asCitedNow(withPageConfirmed(check), citations, span.sentence.text),
    citations,
    ...(onWrongRow(span.check, now) && { onWrongRow: true as const }),
    ...(holdsWithItsText !== null && {
      holdsWithItsText:
        holdsWithItsText.state === "supported" ||
        holdsWithItsText.state === "unsupported" ||
        holdsWithItsText.state === "contradicted" ||
        holdsWithItsText.state === "own-view" ||
        holdsWithItsText.state === "works-out" ||
        holdsWithItsText.state === "kept",
    }),
  };
}

const sameClaimShown = (a: ClaimCheckShown, b: ClaimCheckShown): boolean => {
  if (a === b) return true;
  if (a.state !== b.state) return false;
  if (a.state === "not-checked" && b.state === "not-checked") return a.reason === b.reason;
  if (a.state === "needs-recheck" && b.state === "needs-recheck") return a.why === b.why;
  return true;
};

function readingOf(
  doc: ProseMirrorNode,
  span: ClaimSpan,
  context: ClaimContext,
  note: ReturnType<typeof noteOf>,
  preHeld?: readonly Record<string, unknown>[],
): Reading {
  const held = preHeld ?? citationNodesWithin(doc, span.sentence);
  const before = readings.get(span.check);
  const heldSame = before !== undefined && sameItems(before.held, held);
  if (
    before &&
    !before.readNote &&
    before.text === saidOf(span) &&
    heldSame &&
    readsAlike(span.check, before.context, context)
  )
    return before;
  let readNote = false;
  const prevShown = before && !isKept(before.shown) ? before.shown : null;
  const citations = (heldSame && prevShown?.citations) || held.map(citationAttributesOf);
  let shown = onlyNamesItsSource(span.sentence.text, citations)
    ? null
    : shownClaim(doc, span, citations, context, note, () => {
        readNote = true;
      });
  if (
    prevShown &&
    shown &&
    !isKept(shown) &&
    sameClaimShown(prevShown.shown, shown.shown) &&
    prevShown.check === shown.check &&
    prevShown.onWrongRow === shown.onWrongRow &&
    prevShown.reads === shown.reads &&
    prevShown.citations === shown.citations &&
    prevShown.holdsWithItsText === shown.holdsWithItsText
  ) {
    shown = prevShown;
  }
  const reading: Reading = { text: saidOf(span), held, context, readNote, shown };
  readings.set(span.check, reading);
  return reading;
}

function readAllClaims(
  doc: ProseMirrorNode,
  context: ClaimContext,
): Pick<ClaimState, "claims" | "kept" | "hasReadNote"> {
  const claims: ShownClaim[] = [];
  const kept: KeptPlace[] = [];
  const note = noteOf(doc);
  let hasReadNote = false;
  doc.descendants((block, pos) => {
    if (block.type.name === CHART_NODE) {
      const check = checkOf(block.attrs[CLAIM_CHECK_MARK]);
      if (check) {
        const span: ClaimSpan = {
          kind: "chart",
          check,
          from: pos,
          to: pos + block.nodeSize,
          sentence: {
            from: pos,
            to: pos + block.nodeSize,
            text: chartCheckText(readChart(block.attrs)),
          },
        };
        const shown = shownClaim(doc, span, [], context, note, () => undefined);
        if (isKept(shown)) kept.push(keptPlace(span, shown));
        else claims.push({ ...span, ...shown });
      }
      return false;
    }
    if (!block.isTextblock) return true;
    for (const entry of checksAt(doc, block, pos, context.workbook ?? null)) {
      const span = shiftSpan(entry.span, pos);
      const reading = readingOf(doc, span, context, note, entry.citations);
      if (reading.readNote) hasReadNote = true;
      if (isKept(reading.shown)) kept.push(keptPlace(span, reading.shown));
      else if (reading.shown) claims.push({ ...span, ...reading.shown });
    }
    return false;
  });
  return { claims, kept, hasReadNote };
}

/** The checks in a document as they show now, and the sentences the User keeps as their own view. */
export function claimsOf(
  doc: ProseMirrorNode,
  context: ClaimContext,
): Pick<ClaimState, "claims" | "kept"> {
  const { claims, kept } = readAllClaims(doc, context);
  return { claims, kept };
}

/**
 * What a checked sentence takes in the Note: a wash where it needs a look, and, with every result
 * shown (#3358), a quiet dotted line under a Supported verdict the check worked out from the
 * Documents (#3322). Null for a sentence the Documents state and for its writer's own view, which
 * only the margin marks: a judgement is not a kind of working.
 */
export function claimWash(
  shown: ClaimCheckShown,
  check: Pick<ClaimCheckAttributes, "parts">,
  everyResult = false,
): string | null {
  if (shown.state === "unsupported" || shown.state === "contradicted") return shown.state;
  return everyResult && shown.state === "supported" && (check.parts ?? []).some(workedOutOf)
    ? "worked-out"
    : null;
}

function claimDecorationsFor(
  doc: ProseMirrorNode,
  claims: readonly ShownClaim[],
  inline: boolean,
  rooms: ReadonlyMap<string, number>,
  everyResult: boolean,
): ClaimDecoration[] {
  const items: ClaimDecoration[] = [];
  const ends = new Map<number, { to: number; room: number }>();
  for (const claim of claims) {
    const { shown, check, kind, footnote } = claim;
    const { from, to } = footnote ?? claim;
    const wash = claimWash(shown, check, everyResult);
    if (wash) {
      items.push({
        from,
        to,
        kind: kind === "chart" || footnote ? "node" : "inline",
        attrs: { class: `claim-wash claim-wash--${wash}` },
      });
    }
    if (inline && markShown(claim, everyResult)) {
      const end = footnote?.to ?? claim.sentence.to;
      const last = doc.resolve(end).nodeBefore;
      const start = end - (last && !last.isText ? last.nodeSize : 1);
      const before = ends.get(start)?.room ?? 0;
      ends.set(start, { to: end, room: before + (rooms.get(check.id) ?? 0) + INLINE_GAP });
    }
  }
  // A folded Mind draws each mark at its sentence's end, in the text, so the fold's 40px gutter
  // stays the text's: the sentence's last word or Citation marker keeps the mark's room in its own
  // box, its width plus 4px before it — and 4px after it too when the next sentence follows without
  // a space (Chinese full-width punctuation, #3819), so the mark never sits against the next word.
  // Marks that end at one footnote's marker stand side by side after it.
  for (const [from, { to, room }] of ends) {
    const resolved = doc.resolve(to);
    const after =
      resolved.parentOffset < resolved.parent.content.size
        ? doc.textBetween(to, to + 1, "", "")
        : "";
    const trailing = after !== "" && !/\s/u.test(after) ? INLINE_GAP : 0;
    items.push({
      from,
      to,
      kind: "inline",
      attrs: { class: INLINE_ROOM, style: `padding-right: ${room + trailing}px` },
    });
  }
  // `applyChangedBlocks` takes them block by block, in the order they stand.
  return items.sort((a, b) => a.from - b.from);
}

function materializeClaimDecorations(items: readonly ClaimDecoration[]): Decoration[] {
  return items.map((item) =>
    item.kind === "node"
      ? Decoration.node(item.from, item.to, item.attrs)
      : Decoration.inline(item.from, item.to, item.attrs),
  );
}

function stateOf(
  doc: ProseMirrorNode,
  context: ClaimContext,
  inline = false,
  rooms: ReadonlyMap<string, number> = NO_ROOMS,
  everyResult = false,
): ClaimState {
  const { claims, kept, hasReadNote } = readAllClaims(doc, context);
  const claimDecorations = claimDecorationsFor(doc, claims, inline, rooms, everyResult);
  return {
    context,
    claims,
    kept,
    inline,
    rooms,
    everyResult,
    hasReadNote,
    checksToken: {},
    claimDecorations,
    decorations: DecorationSet.create(doc, materializeClaimDecorations(claimDecorations)),
  };
}

function shiftKept(kept: KeptPlace, by: number): KeptPlace {
  return by === 0 ? kept : { ...kept, from: kept.from + by, to: kept.to + by };
}

function shiftClaimDecoration(deco: ClaimDecoration, by: number): ClaimDecoration {
  return by === 0 ? deco : { ...deco, from: deco.from + by, to: deco.to + by };
}

function applyChangedBlocks(
  tr: Transaction,
  prev: ClaimState,
  changed: readonly ChangedTextBlock[],
): ClaimState {
  if (changed.length === 0) return prev;
  const { context, inline, rooms, everyResult } = prev;
  const doc = tr.doc;
  const note = noteOf(doc);
  const nextClaims: ShownClaim[] = [];
  const nextKept: KeptPlace[] = [];
  const nextClaimDecorations: ClaimDecoration[] = [];
  let hasReadNote = false;
  let sameChecks = true;
  let claimIndex = 0;
  let keptIndex = 0;
  let decoIndex = 0;
  let shift = 0;
  const mapDecorations = stepsStayWithinChanged(tr, changed);
  let decorations = mapDecorations ? prev.decorations.map(tr.mapping, doc) : DecorationSet.empty;
  const addedDecorations: ClaimDecoration[] = [];

  const workbook = context.workbook ?? null;
  for (const { beforeFrom, beforeTo, afterFrom, afterTo, block } of withRowsOfChanged(
    doc,
    changed,
    workbook,
  )) {
    while (claimIndex < prev.claims.length) {
      const each = prev.claims[claimIndex];
      if (!each || each.from >= beforeFrom) break;
      nextClaims.push(shiftSpan(each, shift));
      claimIndex++;
    }
    const prevBlockClaims: ShownClaim[] = [];
    while (claimIndex < prev.claims.length) {
      const each = prev.claims[claimIndex];
      if (!each || each.from >= beforeTo) break;
      prevBlockClaims.push(each);
      claimIndex++;
    }
    while (keptIndex < prev.kept.length) {
      const each = prev.kept[keptIndex];
      if (!each || each.from >= beforeFrom) break;
      nextKept.push(shiftKept(each, shift));
      keptIndex++;
    }
    while (keptIndex < prev.kept.length) {
      const each = prev.kept[keptIndex];
      if (!each || each.from >= beforeTo) break;
      keptIndex++;
    }
    while (decoIndex < prev.claimDecorations.length) {
      const each = prev.claimDecorations[decoIndex];
      if (!each || each.from >= beforeFrom) break;
      nextClaimDecorations.push(shiftClaimDecoration(each, shift));
      decoIndex++;
    }
    while (decoIndex < prev.claimDecorations.length) {
      const each = prev.claimDecorations[decoIndex];
      if (!each || each.from >= beforeTo) break;
      decoIndex++;
    }
    if (mapDecorations && afterFrom + 1 < afterTo - 1) {
      const stale = decorations
        .find(afterFrom, afterTo)
        .filter((deco) => deco.from >= afterFrom + 1 && deco.to <= afterTo - 1);
      if (stale.length > 0) decorations = decorations.remove(stale);
    }
    const blockClaims: ShownClaim[] = [];
    for (const entry of checksAt(doc, block, afterFrom, workbook)) {
      const span = shiftSpan(entry.span, afterFrom);
      const reading = readingOf(doc, span, context, note, entry.citations);
      if (reading.readNote) hasReadNote = true;
      if (isKept(reading.shown)) {
        nextKept.push(keptPlace(span, reading.shown));
      } else if (reading.shown) {
        const entryClaim: ShownClaim = { ...span, ...reading.shown };
        nextClaims.push(entryClaim);
        blockClaims.push(entryClaim);
      }
    }
    if (
      sameChecks &&
      (prevBlockClaims.length !== blockClaims.length ||
        prevBlockClaims.some(
          (was, at) => was.check !== blockClaims[at]?.check || was.shown !== blockClaims[at]?.shown,
        ))
    ) {
      sameChecks = false;
    }
    if (blockClaims.length > 0) {
      const blockDecos = claimDecorationsFor(doc, blockClaims, inline, rooms, everyResult);
      nextClaimDecorations.push(...blockDecos);
      if (mapDecorations) addedDecorations.push(...blockDecos);
    }
    shift = afterTo - beforeTo;
  }

  while (claimIndex < prev.claims.length) {
    const each = prev.claims[claimIndex];
    if (each) nextClaims.push(shiftSpan(each, shift));
    claimIndex++;
  }
  while (keptIndex < prev.kept.length) {
    const each = prev.kept[keptIndex];
    if (each) nextKept.push(shiftKept(each, shift));
    keptIndex++;
  }
  while (decoIndex < prev.claimDecorations.length) {
    const each = prev.claimDecorations[decoIndex];
    if (each) nextClaimDecorations.push(shiftClaimDecoration(each, shift));
    decoIndex++;
  }
  if (!mapDecorations) {
    decorations =
      nextClaimDecorations.length > 0
        ? DecorationSet.create(doc, materializeClaimDecorations(nextClaimDecorations))
        : DecorationSet.empty;
  } else if (addedDecorations.length > 0) {
    decorations = decorations.add(doc, materializeClaimDecorations(addedDecorations));
  }
  return {
    context,
    claims: nextClaims,
    kept: nextKept,
    inline,
    rooms,
    everyResult,
    hasReadNote,
    checksToken: sameChecks ? prev.checksToken : {},
    claimDecorations: nextClaimDecorations,
    decorations,
  };
}

/** How the checks of a Mind's sentences cover its Documents (#764). */
export interface Coverage {
  /** More than half of the sentences that got a verdict found nothing in the Documents. */
  mostlyUncovered: boolean;
  /** Some of them were checked in a Folder only, so every Document could still say something. */
  canWiden: boolean;
  /** From the first to the last sentence that found nothing: where "Check against all Documents" goes. */
  range: { from: number; to: number } | null;
  /** How the first of them was checked. */
  action: ShownClaim["check"]["action"] | null;
}

const NO_COVERAGE: Coverage = {
  mostlyUncovered: false,
  canWiden: false,
  range: null,
  action: null,
};

/** Whether the checks, taken together, say the Documents don't cover most of what was checked. */
export function coverageOf(claims: readonly ShownClaim[]): Coverage {
  let checked = 0;
  const lacking: ShownClaim[] = [];
  for (const claim of claims) {
    const { state } = claim.shown;
    if (state === "supported" || state === "contradicted") checked++;
    else if (state === "unsupported") {
      checked++;
      lacking.push(claim);
    }
  }
  const first = lacking[0];
  const last = lacking.at(-1);
  if (!first || !last || checked < 2 || lacking.length * 2 <= checked) return NO_COVERAGE;
  return {
    mostlyUncovered: true,
    canWiden: lacking.some(
      (claim) => !claim.check.scope.widened && claim.check.scope.folderId !== null,
    ),
    range: { from: first.from, to: last.to },
    action: first.check.action,
  };
}

/** Whether two readings of the coverage say the same. */
export const sameCoverage = (a: Coverage, b: Coverage | null | undefined): boolean =>
  b !== null &&
  b !== undefined &&
  a.mostlyUncovered === b.mostlyUncovered &&
  a.canWiden === b.canWiden &&
  a.range?.from === b.range?.from &&
  a.range?.to === b.range?.to;

export { canBeCited, foundElsewhere } from "../../../shared/claimChecks";

/** What a check's margin glyph shows (`claimMarkState`). */
export const markOf = (claim: ShownClaim) => claimMarkState(claim.shown.state, claim.check);

const QUIET: ReadonlySet<ClaimCheckShown["state"]> = new Set([
  "supported",
  "own-view",
  "works-out",
]);

/**
 * Whether a check's mark shows on the page (#3358): what needs a look, what wasn't checked, a check
 * still running and a first reading always do, so a sentence with no mark beside it is one a check
 * found Supported. A Supported sentence, its writer's own view, a figure that adds up and one that can be cited show their
 * marks only with every result shown, as each did before.
 */
export function markShown(claim: ShownClaim, everyResult: boolean): boolean {
  if (firstReadingShown(claim)) return true;
  const mark = markOf(claim);
  if (mark === "not-checked") return everyResult || !foundElsewhere(claim);
  return everyResult || !QUIET.has(mark);
}

/**
 * The decision model's first reading a sentence shows (#3118): while the AI model still checks
 * it, and once that check ended with no verdict, which leaves the reading unconfirmed. A verdict
 * shows as itself and keeps the reading only as its record, whatever it shows as now.
 */
export const firstReadingShown = ({
  shown,
  check,
}: Pick<ShownClaim, "shown" | "check">): ClaimFirstReading | null =>
  shown.state === check.state && (check.state === "checking" || check.state === "not-checked")
    ? firstReadingOf(check)
    : null;

/** The parts of a check, as its Citations read them now, that are Supported, not yet cited (#3019). */
export function waitingParts({
  check,
  reads,
}: Pick<ShownClaim, "check" | "reads">): ReadonlySet<ClaimCheckPart> {
  return new Set(
    (reads.parts ?? []).filter(
      (part, index) =>
        part.verdict === "not-checked" &&
        part.reason === "found-elsewhere" &&
        (check.parts?.[index]?.verdict ?? check.state) === "supported",
    ),
  );
}

/** The checks in the editor, as they show now. Empty without `ClaimChecks`. */
export function shownClaims(state: EditorState): readonly ShownClaim[] {
  return claimsKey.getState(state)?.claims ?? [];
}

/** The checks of one state by their marks' keys (`markKeyOf`), and the first sentence of each check. */
interface MarkIndex {
  byKey: ReadonlyMap<string, ShownClaim>;
  first: ReadonlyMap<string, ShownClaim>;
}

const markIndexes = new WeakMap<readonly ShownClaim[], MarkIndex>();

/** Where a check's sentence is held: its Block, which typing anywhere leaves as it is. */
const heldIn = (claim: ShownClaim) => claim.place?.blockId ?? `@${claim.sentence.from}`;

function keyIn(first: ReadonlyMap<string, ShownClaim>, claim: ShownClaim): string {
  const { id } = claim.check;
  const top = first.get(id);
  return !top || heldIn(top) === heldIn(claim) ? id : `${id}:${heldIn(claim)}`;
}

function markIndexOf(state: EditorState): MarkIndex {
  const claims = shownClaims(state);
  const known = markIndexes.get(claims);
  if (known) return known;
  const first = new Map<string, ShownClaim>();
  const byKey = new Map<string, ShownClaim>();
  for (const claim of claims) {
    if (!first.has(claim.check.id)) first.set(claim.check.id, claim);
    byKey.set(keyIn(first, claim), claim);
  }
  const index = { byKey, first };
  markIndexes.set(claims, index);
  return index;
}

/**
 * What tells `claim`'s mark and card apart from every other: its check's id, as whatever opens a
 * check's card by id expects. Enter inside a checked sentence leaves its check on both halves,
 * each in a Block of its own, so the check's later sentences add their Block to the id.
 */
export const markKeyOf = (state: EditorState, claim: ShownClaim): string =>
  keyIn(markIndexOf(state).first, claim);

/** The check whose mark has `key`, where its sentence is now. */
export const claimByKey = (state: EditorState, key: string): ShownClaim | undefined =>
  markIndexOf(state).byKey.get(key);

/** The check whose mark has `key`, where its sentence is now; `drawn` once it is gone. */
export const claimNow = (state: EditorState, key: string, drawn: ShownClaim): ShownClaim =>
  claimByKey(state, key) ?? drawn;

/** Whether two readings of a check show the same, wherever its sentence has moved. */
export const readsTheSame = (a: ShownClaim | null, b: ShownClaim | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.kind === b.kind &&
    a.check === b.check &&
    a.reads === b.reads &&
    a.shown === b.shown &&
    a.citations === b.citations &&
    a.holdsWithItsText === b.holdsWithItsText &&
    a.onWrongRow === b.onWrongRow &&
    saidOf(a) === saidOf(b));

/** The table row a position is in, as the Note's check reads a row's figures together; null outside a table. */
function rowAround(doc: ProseMirrorNode, at: number): { from: number; to: number } | null {
  const place = doc.resolve(Math.min(at, doc.content.size));
  for (let depth = place.depth; depth > 0; depth--)
    if (place.node(depth).type.name === "tableRow")
      return { from: place.before(depth), to: place.after(depth) };
  return null;
}

/** `claimSpans` of an editor's Note, with the workbook its checks are read with (`setClaimContext`). */
export const claimSpansIn = (state: EditorState): ClaimSpan[] =>
  claimSpans(state.doc, claimsKey.getState(state)?.context.workbook ?? null);

/**
 * How a figure's check shows, and whether that check worked it out again from its kept
 * inputs (a calculated figure's "Inputs found · recalculated").
 */
export function figureShownIn(
  state: EditorState,
  id: string,
  run: RetainedFigureAnalysis | null = null,
  result: string | null = null,
  /** Where the figure is: only the check of the sentence that holds it is its own (#2378). */
  at: number | null = null,
): ClaimCheckShown & { recalculated?: true } {
  const context = claimsKey.getState(state)?.context ?? NO_CONTEXT;
  const row = at === null ? null : rowAround(state.doc, at);
  for (const span of claimSpans(state.doc, context.workbook ?? null)) {
    // A figure pasted elsewhere with the same id never takes another sentence's check; a table
    // cell's figure is checked with its row's.
    if (
      at !== null &&
      (row
        ? span.sentence.to <= row.from || span.sentence.from >= row.to
        : at < span.sentence.from || at >= span.sentence.to)
    )
      continue;
    const now = {
      ...context,
      ...wordsNow(span.sentence),
      citations: span.kind === "chart" ? [] : citationsWithin(state.doc, span.sentence),
    };
    const child = span.check.figures?.find((figure) => figure.id === id);
    if (!child) {
      // A sentence is judged whole, its figures in it: a figure with no result of its own shows
      // its sentence's check.
      if (!span.check.figures?.length) {
        if (span.check.kept) return shownNow(span.check, now);
        // An Analysis's figure is its run's: no check of the sentence's words stands for it (#2378).
        if (result !== null) continue;
        return shownNow({ ...span.check, figures: undefined }, now);
      }
      continue;
    }
    if (span.check.kept) return shownNow(span.check, now);
    const judged = judgedShown(span.check, figureCheckShown(child, now), {
      judgedWith: () => context.judgedNow?.get(span.check.id) ?? null,
    });
    const shown = analysisFigureShown(judged, {
      run,
      result,
      versions: now.versions,
      keptInside: context.keptInside ?? null,
      check: child,
    });
    // A workbook's figure shows how it was worked out on its own card (#2347).
    return shown.state === "supported" && child.calculation && !child.calculation.figure.workbook
      ? { ...shown, recalculated: true }
      : shown;
  }
  return analysisFigureShown(
    { state: "not-checked", reason: "unread" },
    { run, result, versions: context.versions, keptInside: context.keptInside ?? null },
  );
}

const NONE_KEPT: readonly KeptPlace[] = [];
const EMPTY_CHECKS_TOKEN: object = {};

/** Stable identity token while every claim's `check` and `shown` remain unchanged (#3943). */
export function claimChecksToken(state: EditorState): object {
  return claimsKey.getState(state)?.checksToken ?? EMPTY_CHECKS_TOKEN;
}

/** The marks the User keeps as their own view, at their places: not counted. */
export function keptSpans(state: EditorState): readonly KeptPlace[] {
  return claimsKey.getState(state)?.kept ?? NONE_KEPT;
}

/** Compares the checks with the Documents and the Mind's Folder and scope as they are now. */
export function setClaimContext(
  view: Pick<EditorView, "state" | "dispatch">,
  context: ClaimContext,
): void {
  const now = claimsKey.getState(view.state)?.context;
  const sameScopes =
    now?.scope === context.scope ||
    (now?.scope && context.scope && sameScope(now.scope, context.scope));
  if (
    now &&
    sameVersionsMap(now.versions, context.versions) &&
    now.folderId === context.folderId &&
    sameScopes &&
    now.figureContexts === context.figureContexts &&
    now.figurePlaces === context.figurePlaces &&
    now.keptInside === context.keptInside &&
    sameJudgedMap(now.judgedNow, context.judgedNow) &&
    now.workbook === context.workbook &&
    now.footing === context.footing
  )
    return;
  view.dispatch(view.state.tr.setMeta(CONTEXT, context).setMeta("addToHistory", false));
}

/** Folds the margin's marks into the text, at their sentences' ends, or unfolds them (`MarginChecks`). */
export function setClaimInline(view: EditorView, inline: boolean): void {
  if ((claimsKey.getState(view.state)?.inline ?? false) === inline) return;
  view.dispatch(view.state.tr.setMeta(INLINE, inline).setMeta("addToHistory", false));
}

/** Says how wide each mark is, by its check's id, so its sentence keeps exactly that room plus 4px. */
export function setClaimRooms(view: EditorView, rooms: ReadonlyMap<string, number>): void {
  const now = claimsKey.getState(view.state)?.rooms ?? NO_ROOMS;
  if (now.size === rooms.size && [...rooms].every(([id, width]) => now.get(id) === width)) return;
  view.dispatch(view.state.tr.setMeta(ROOMS, rooms).setMeta("addToHistory", false));
}

/** Shows every result's mark and line, or only what needs the reader (`markShown`, #3358). */
export function setClaimEveryResult(view: EditorView, everyResult: boolean): void {
  if ((claimsKey.getState(view.state)?.everyResult ?? false) === everyResult) return;
  view.dispatch(view.state.tr.setMeta(EVERY, everyResult).setMeta("addToHistory", false));
}

/** Whether the editor shows every result (`setClaimEveryResult`). */
export function everyResultShown(state: EditorState): boolean {
  return claimsKey.getState(state)?.everyResult ?? false;
}

/** Keeps the checks, how they show, and the washes behind sentences found unsupported or contradicted. */
export const ClaimChecks = Extension.create<{ context?: () => ClaimContext }>({
  name: "claimChecks",

  addOptions: () => ({}),

  addProseMirrorPlugins() {
    const initialContext = this.options.context;
    return [
      new Plugin<ClaimState>({
        key: claimsKey,
        state: {
          init: (_config, state) => stateOf(state.doc, initialContext?.() ?? NO_CONTEXT),
          apply: (tr, claims) => {
            const context = tr.getMeta(CONTEXT) as ClaimContext | undefined;
            const inline = tr.getMeta(INLINE) as boolean | undefined;
            const rooms = tr.getMeta(ROOMS) as ReadonlyMap<string, number> | undefined;
            const every = tr.getMeta(EVERY) as boolean | undefined;
            if (
              context ||
              rooms ||
              (inline !== undefined && inline !== claims.inline) ||
              (every !== undefined && every !== claims.everyResult)
            )
              return stateOf(
                tr.doc,
                context ?? claims.context,
                inline ?? claims.inline,
                rooms ?? claims.rooms,
                every ?? claims.everyResult,
              );
            if (!tr.docChanged) return claims;
            if (tr.getMeta("noClaims") && !claims.claims.length && !claims.kept.length)
              return claims;
            // An edit keeps the figures' contexts until the next are read, as it keeps their
            // footing: a figure of the edited sentence reads as edited by its own words at once.
            const changed = !claims.hasReadNote ? changedTextBlocks(tr.before, tr.doc) : null;
            if (changed !== null) return applyChangedBlocks(tr, claims, changed);
            return stateOf(tr.doc, claims.context, claims.inline, claims.rooms, claims.everyResult);
          },
        },
        props: {
          decorations: (state) => claimsKey.getState(state)?.decorations,
        },
      }),
    ];
  },
});
