/**
 * Where a figure of a Note's schedule sits in the editor, and the one way a sentence's check is
 * written back onto it: pure, so the editor's check cards and the schedule's actions share it.
 */
import type { Mark, MarkType, Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import {
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  type CheckFigure,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  FOOTNOTE_NODE,
} from "../../../core/api";
import { detectLanguage } from "../../../core/documents/textLanguage";
import { readChart } from "../../../shared/charts";
import { storedCheck } from "../../../shared/claimChecks";
import { type FigureContext, figureContextOf, figureLanguageTag } from "../../../shared/figures";
import { checkForFootnote } from "../../../shared/footnoteChecks";
import { paragraphPlaces, readPlaces } from "./paragraphPlaces";

/** How a sentence writes its numbers, as the check read it (the core's `documentFigureContext`). */
export const sentenceFigureContext = (sentence: string): FigureContext =>
  figureContextOf(sentence, figureLanguageTag(detectLanguage(sentence.slice(0, 20_000))));

/** The words of the paragraph `block`, at `pos`, between two places in the document, as checks read them. */
export function textBetween(block: ProseMirrorNode, pos: number, from: number, to: number): string {
  const { text, starts, ends } = readPlaces(block, pos);
  return text.slice(starts.indexOf(from), ends.indexOf(to) + 1);
}

export interface FigurePlace {
  from: number;
  to: number;
  node?: true;
}

export function figurePlace(doc: ProseMirrorNode, figure: CheckFigure): FigurePlace | null {
  let found: FigurePlace | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    const locator = figure.locator;
    if (locator.kind === "chart") {
      if (node.type.name !== CHART_NODE || node.attrs.id !== locator.blockId) return true;
      const value = readChart(node.attrs).data.rows[locator.row]?.values[locator.series];
      if (value?.shown === figure.reading.chars)
        found = { from: pos, to: pos + node.nodeSize, node: true };
      return false;
    }
    if (!node.inlineContent || node.attrs.id !== locator.from.blockId) return true;
    const places = paragraphPlaces(node, pos);
    const from = places.starts[locator.from.offset];
    const to = places.ends[locator.to.offset - 1];
    if (from === undefined || to === undefined) return false;
    const atom = doc.nodeAt(from);
    if (
      figure.calculated
        ? atom?.type.name === CALCULATED_FIGURE_NODE && atom.attrs.id === figure.id
        : textBetween(node, pos, from, to) === figure.reading.chars
    )
      found = { from, to };
    return false;
  });
  return found;
}

/** Whether `mark` may sit on `node` beside the marks it already carries (#3961). */
const markAllowedOn = (node: ProseMirrorNode, mark: Mark): boolean =>
  !node.marks.some(
    (each) =>
      each.type !== mark.type && (each.type.excludes(mark.type) || mark.type.excludes(each.type)),
  );

/** Whether `node`, at `pos` in a stretch from `from`, is a footnote, whose text has checks of its own (#4978). */
const isNoteWithin = (node: ProseMirrorNode, pos: number, from: number): boolean =>
  node.type.name === FOOTNOTE_NODE && pos >= from;

/** Takes the marks of `type` off the words from `from` to `to`, but not off their footnotes' texts. */
export function removeOwnMark(tr: Transaction, from: number, to: number, type: MarkType): void {
  const ranges: [number, number][] = [];
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (node.isInline && type.isInSet(node.marks))
      ranges.push([Math.max(pos, from), Math.min(pos + node.nodeSize, to)]);
    return !isNoteWithin(node, pos, from);
  });
  for (const [start, end] of ranges) tr.removeMark(start, end, type);
}

/** Adds `mark` over `from`..`to` only on text nodes whose other marks allow it (#3961), a footnote's text left out. */
export function addMarkAllowed(tr: Transaction, from: number, to: number, mark: Mark): void {
  const ranges: [number, number][] = [];
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (node.isText && markAllowedOn(node, mark)) {
      ranges.push([Math.max(pos, from), Math.min(pos + node.nodeSize, to)]);
    }
    return !isNoteWithin(node, pos, from);
  });
  for (const [start, end] of ranges) tr.addMark(start, end, mark);
}

export function writeSentenceCheck(
  tr: Transaction,
  span: FigurePlace,
  check: ClaimCheckAttributes,
): void {
  const ofFootnote = tr.doc.resolve(span.from).parent.type.name === FOOTNOTE_NODE;
  const stored = storedCheck(ofFootnote ? checkForFootnote(check) : check);
  const owner = tr.doc.nodeAt(span.from);
  if (span.node && owner?.type.name === CHART_NODE) {
    tr.setNodeMarkup(span.from, undefined, { ...owner.attrs, [CLAIM_CHECK_MARK]: stored });
    return;
  }
  const type = tr.doc.type.schema.marks[CLAIM_CHECK_MARK];
  if (!type) return;
  const marked = (node: ProseMirrorNode) =>
    node.isText && node.marks.some((mark) => mark.type === type && mark.attrs.id === check.id);
  let rewrite = false;
  let hasText = false;
  tr.doc.nodesBetween(span.from, span.to, (node, pos) => {
    if (marked(node)) rewrite = true;
    if (node.isText) hasText = true;
    return !isNoteWithin(node, pos, span.from);
  });
  // A check written again keeps to the words it had: words typed into the sentence since keep
  // their own state. A sentence with no check yet gets it on all its words.
  const checked = (node: ProseMirrorNode) => node.isText && (!rewrite || marked(node));
  let owned = false;
  const mark = type.create(stored);
  const ranges: [number, number][] = [];
  const figures: { pos: number; attrs: Record<string, unknown> }[] = [];
  tr.doc.nodesBetween(span.from, span.to, (node, pos) => {
    if (checked(node)) {
      if (markAllowedOn(node, mark)) {
        ranges.push([Math.max(pos, span.from), Math.min(pos + node.nodeSize, span.to)]);
      }
    } else if (node.type.name === CALCULATED_FIGURE_NODE) {
      figures.push({
        pos,
        attrs: {
          ...node.attrs,
          [CLAIM_CHECK_MARK]: !hasText && !owned ? stored : null,
        },
      });
      owned = true;
    }
    return !isNoteWithin(node, pos, span.from);
  });
  for (const [start, end] of ranges) tr.addMark(start, end, mark);
  for (const figure of figures) tr.setNodeMarkup(figure.pos, undefined, figure.attrs);
}
