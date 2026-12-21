/**
 * Draws a Document's highlights in its page and puts a small note mark beside
 * each (#327). Views that draw their file as DOM mark it here, through the
 * same matcher a Citation's wash uses; views that draw React text get the
 * ranges (`annotationRangesIn`). The note mark opens its note on hover or
 * focus (`AnnotationNoteLayer`).
 */
import type { Annotation, AnnotationColour } from "../../../core/api";
import type { SourceUnit } from "../../../core/documents/formats/text";
import { vaultReadableQuote } from "../../../shared/obsidian";
import { findQuote, findQuoteOccurrences, type TextRange } from "../../../shared/quoteMatch";
import { iconMarkup } from "../components/icons";
import { markText, piecesOf, textNodes } from "./domQuote";

/** The words of `text` that fall inside a highlight, with the highlight that holds them. */
export interface AnnotationRange extends TextRange {
  id: string;
  colour: AnnotationColour;
  /** Whether the highlight has a note, which its mark opens rather than adds. */
  hasNote: boolean;
}

/**
 * The words' own place, out of the places the same words appear: the one whose neighbours fit
 * the selection's, so a highlight of the second "the deposit is held" isn't drawn on the first.
 */
export function placedRange(
  text: string,
  annotation: Annotation,
  quote = annotation.quote,
): TextRange | null {
  const occurrences = findQuoteOccurrences(text, quote);
  const matches = occurrences.length > 0 ? occurrences : (findQuote(text, quote) ?? []);
  if (matches.length <= 1) return matches[0] ?? null;
  const parts = annotation.anchor?.parts ?? [];
  const before = parts[0]?.before ?? "";
  const after = parts.at(-1)?.after ?? "";
  const fits = (range: TextRange) =>
    (before === "" || text.slice(0, range.start).endsWith(before)) &&
    (after === "" || text.slice(range.end).startsWith(after));
  return matches.find(fits) ?? matches[0] ?? null;
}

/** Where each highlight's quote is in `text`, in order; one whose words aren't there is left out. */
export function annotationRangesIn(
  text: string,
  annotations: readonly Annotation[],
  units?: readonly SourceUnit[],
  vault = false,
): AnnotationRange[] {
  const ranges: AnnotationRange[] = [];
  for (const annotation of annotations) {
    if (annotation.missing || annotation.quote.trim() === "") continue;
    let sliceStart = 0;
    let haystack = text;
    if (units && annotation.pageFrom !== null) {
      const to = annotation.pageTo ?? annotation.pageFrom;
      const span = units.filter((u) => u.page >= (annotation.pageFrom ?? 0) && u.page <= to);
      const first = span[0];
      const last = span.at(-1);
      if (!first || !last) continue;
      sliceStart = first.start;
      haystack = text.slice(first.start, last.end);
    }
    let range = placedRange(haystack, annotation);
    if (!range && vault) {
      const alt = vaultReadableQuote(annotation.quote);
      if (alt) range = placedRange(haystack, annotation, alt);
    }
    if (!range) continue;
    ranges.push({
      start: range.start + sliceStart,
      end: range.end + sliceStart,
      id: annotation.id,
      colour: annotation.colour,
      hasNote: annotation.note !== null,
    });
  }
  return ranges.sort((a, b) => a.start - b.start);
}

/** A note's mark, which opens its note on hover or focus: a button, so the keyboard reaches it. */
export function noteMarkElement(
  annotation: Annotation,
  doc: globalThis.Document,
  label: string,
): HTMLButtonElement {
  const button = doc.createElement("button");
  button.type = "button";
  button.dataset.annotationNote = annotation.id;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.className = "annotation-note-mark";
  button.dataset.hasNote = annotation.note === null ? "false" : "true";
  button.innerHTML = iconMarkup("note");
  return button;
}

/** Marks each highlight's quote in `root`, a note mark after it; returns where each was marked. */
export function markAnnotationsInDom(
  root: Element,
  annotations: readonly Annotation[],
  labelOf: (annotation: Annotation) => string,
): Map<string, HTMLElement[]> {
  const marked = new Map<string, HTMLElement[]>();
  for (const annotation of annotations) {
    if (annotation.missing || annotation.quote.trim() === "") continue;
    const nodes = textNodes(root);
    const text = piecesOf(nodes)
      .map((piece) => piece.text + (piece.breakAfter ? "\n" : ""))
      .join("");
    const chosen = placedRange(text, annotation);
    const marks = markText(
      nodes,
      annotation.quote,
      {
        className: `annotation-highlight annotation-highlight--${annotation.colour}`,
        data: { annotationId: annotation.id, colour: annotation.colour },
      },
      chosen ?? undefined,
    );
    if (marks && marks.length > 0) marked.set(annotation.id, marks);
  }
  for (const [id, marks] of marked) {
    const last = marks.at(-1);
    const annotation = annotations.find((each) => each.id === id);
    if (!last || !annotation) continue;
    last.after(noteMarkElement(annotation, root.ownerDocument, labelOf(annotation)));
  }
  return marked;
}

/** Takes the highlights and note marks out of `root`, leaving the file's text as it was. */
export function unmarkAnnotationsInDom(root: Element): void {
  for (const button of root.querySelectorAll("[data-annotation-note]")) button.remove();
  for (const mark of root.querySelectorAll("mark[data-annotation-id]")) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  }
}

/** Places one note mark in a PDF page's right margin per highlight that starts on `page`. */
export function placePdfNoteMarks(
  host: HTMLElement,
  pageElement: HTMLElement,
  page: number,
  pageWidth: number,
  highlights: ReadonlyMap<string, Annotation>,
  anchors: ReadonlyMap<string, HTMLElement>,
  labelOf: (annotation: Annotation) => string,
  readOnly = false,
): void {
  host.replaceChildren();
  if (readOnly) return;
  const box = pageElement.getBoundingClientRect();
  for (const annotation of highlights.values()) {
    if ((annotation.pageFrom ?? page) !== page) continue;
    const anchor = anchors.get(annotation.id);
    if (!anchor) continue;
    const rect = anchor.getClientRects()[0] ?? anchor.getBoundingClientRect();
    const button = noteMarkElement(annotation, anchor.ownerDocument, labelOf(annotation));
    button.classList.add("annotation-note-mark--in-page");
    button.style.top = `${rect.top - box.top - 2}px`;
    button.style.left = `${Math.max(0, pageWidth - 20)}px`;
    host.append(button);
  }
}
