/**
 * Finding a quote in DOM a library drew (docx-preview's pages), and marking
 * it there, the way the text view marks it in its own text: the matched text
 * is wrapped in `<mark class="quote-highlight">`. The quote is found with the
 * Citation check's own matcher (`findQuoteInPieces`) over the DOM's text
 * nodes, a line break between blocks, so the badge and the highlight agree.
 */
import { withoutListNumbers } from "../../../shared/listNumbers";
import {
  findQuoteInPieces,
  type PieceRange,
  type TextPiece,
  type TextRange,
} from "../../../shared/quoteMatch";
import {
  nestPieceSpans,
  type PieceSpan,
  type PreparedPieces,
  preparePieces,
} from "../../../shared/quotePieces";

const BLOCKS = new Set([
  "P",
  "DIV",
  "LI",
  "TD",
  "TH",
  "TR",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "SECTION",
  "ARTICLE",
  "TABLE",
  "UL",
  "OL",
  "HEADER",
  "FOOTER",
  "ASIDE",
  "FIGURE",
  "BLOCKQUOTE",
]);
const SKIPPED = new Set(["STYLE", "SCRIPT", "NOSCRIPT", "TEMPLATE"]);

/**
 * The text nodes under `root`, in order; only those `within` touches, if
 * given. Text under an element marked `data-quote-skip` inside `root` is
 * left out; `root` may itself be inside one, as a Word comment's note in the
 * margin is, to look in it alone.
 */
export function textNodes(root: Node, within?: Range): Text[] {
  const walker = root.ownerDocument?.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement;
      const skipped = parent?.closest("[data-quote-skip]");
      if (
        !parent ||
        SKIPPED.has(parent.tagName) ||
        (skipped && skipped !== root && root.contains(skipped))
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      if (!node.textContent) return NodeFilter.FILTER_REJECT;
      if (within && !within.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  for (let node = walker?.nextNode(); node; node = walker?.nextNode()) nodes.push(node as Text);
  return nodes;
}

/** The nearest block element around a node: text in different blocks reads with a line break between. */
function blockOf(node: Node): Element | null {
  let current = node.parentElement;
  while (current && !BLOCKS.has(current.tagName)) current = current.parentElement;
  return current;
}

/**
 * The text nodes a Citation's quote is looked for in: the section it cites,
 * within the drawn article or notes of the Units it names, or the whole
 * Document when the section can't be placed though those Units are in the
 * file (#2810). `place` is empty when none of them is: there is nothing to
 * look in, and a match elsewhere would pass for the cited place.
 */
export function quoteNodesIn(
  body: Element,
  section: { range: Range } | null,
  place: string,
): Text[] {
  if (place === "") return [];
  if (section === null) return textNodes(body);
  return textNodes(body, section.range).filter((node) =>
    Boolean(node.parentElement?.closest(place)),
  );
}

/** Whether a `<br>` element sits between `a` and `b` in document order (pdf.js line breaks, Word Shift+Enter). */
function hasBreakBetween(a: Node, b: Node): boolean {
  let current: Node | null = a;
  while (current && current !== b) {
    if (current.firstChild && current !== a) current = current.firstChild;
    else {
      while (current && !current.nextSibling) current = current.parentNode;
      current = current?.nextSibling ?? null;
    }
    if (!current || current === b) return false;
    if (current.nodeType === 1 && (current as Element).tagName.toUpperCase() === "BR") return true;
  }
  return false;
}

/** The text nodes as the pieces of one text, a line break between blocks or across `<br>`. */
export const piecesOf = (nodes: readonly Text[]): TextPiece[] =>
  nodes.map((node, index) => ({
    text: node.data,
    breakAfter:
      index + 1 < nodes.length &&
      (blockOf(node) !== blockOf(nodes[index + 1] as Node) ||
        hasBreakBetween(node, nodes[index + 1] as Node)),
  }));

/**
 * Finds `quote` in `nodes` and wraps what it covers in marks; returns them in
 * order, or null if the quote isn't there. `style` gives the mark's class and
 * the data it carries: a Citation's wash, or a highlight's colour (#327).
 */
export interface MarkStyle {
  className: string;
  data: Record<string, string>;
  /** Joins a quote's parts that a line break split, so the wash reads as one. */
  joins?: boolean;
}

export function markText(
  nodes: readonly Text[],
  quote: string,
  style: MarkStyle,
  chosen?: TextRange,
): HTMLElement[] | null {
  const pieces = piecesOf(nodes);
  let found: { piece: number; start: number; end: number }[];
  if (chosen) {
    // The pieces of the occurrence the selection was made at, not another of the same words.
    found = [];
    let at = 0;
    for (const [index, piece] of pieces.entries()) {
      const start = Math.max(chosen.start, at) - at;
      const end = Math.min(chosen.end, at + piece.text.length) - at;
      if (start < end) found.push({ piece: index, start, end });
      at += piece.text.length + (piece.breakAfter ? 1 : 0);
    }
  } else {
    // The numbers Word draws are no text of the page drawn here (#5023).
    found = findQuoteInPieces(pieces, withoutListNumbers(quote)) ?? [];
  }
  if (found.length === 0) return null;
  const marks: HTMLElement[] = [];
  // From the last part back, so earlier offsets in the same text node still hold.
  for (let index = found.length - 1; index >= 0; index--) {
    const part = found[index] as (typeof found)[number];
    const node = nodes[part.piece] as Text;
    const range = node.ownerDocument.createRange();
    range.setStart(node, part.start);
    range.setEnd(node, part.end);
    const mark = node.ownerDocument.createElement("mark");
    const previous = found[index - 1];
    const next = found[index + 1];
    const joins =
      style.joins === true
        ? `${previous && part.start === 0 && previous.end === (nodes[previous.piece] as Text).data.length ? " quote-highlight--joins-before" : ""}${
            next && next.start === 0 && part.end === node.data.length
              ? " quote-highlight--joins-after"
              : ""
          }`
        : "";
    mark.className = `${style.className}${joins}`;
    for (const [name, value] of Object.entries(style.data)) mark.dataset[name] = value;
    try {
      range.surroundContents(mark);
    } catch {
      // A range that only partly covers another mark: this piece stays unmarked.
      continue;
    }
    marks.unshift(mark);
  }
  return marks;
}

interface PieceWrap extends PieceSpan {
  style: MarkStyle;
}

/** A quote to mark; `pick` where the first place its words stand may not be its own. */
export interface MarkedQuote {
  quote: string;
  style: MarkStyle;
  pick?: "last" | "only";
}

/** The last place `quote` stands, or its only one; null when it stands in several. */
function pickPlace(
  pieces: PreparedPieces,
  quote: string,
  pick: "last" | "only",
): PieceRange[] | null {
  const found: PieceRange[][] = [];
  pieces.find(quote, (ranges) => {
    found.push(ranges);
    return false;
  });
  return (pick === "last" || found.length === 1 ? found.at(-1) : null) ?? null;
}

/**
 * Finds and wraps many quotes in `nodes` in one pass: prepares `piecesOf(nodes)` once so the
 * document text is normalised once, prefers unclaimed occurrences when a quote appears more than
 * once, and nests overlapping or contained claims cleanly so no matched claim loses its mark.
 */
export function markTexts(
  nodes: readonly Text[],
  items: readonly MarkedQuote[],
): (HTMLElement[] | null)[] {
  if (nodes.length === 0 || items.length === 0) return items.map(() => null);
  const prepared = preparePieces(piecesOf(nodes));
  const results: (HTMLElement[] | null)[] = items.map(() => null);
  const takenByPiece = new Map<number, { start: number; end: number }[]>();
  const wrapsByPiece = new Map<number, PieceWrap[]>();

  const hasNoOverlap = (ranges: readonly { piece: number; start: number; end: number }[]) =>
    ranges.every(
      (part) =>
        !(takenByPiece.get(part.piece) ?? []).some(
          (span) => part.start < span.end && span.start < part.end,
        ),
    );

  for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
    const item = items[itemIndex];
    if (!item) continue;
    const found = item.pick
      ? pickPlace(prepared, item.quote, item.pick)
      : prepared.find(item.quote, hasNoOverlap);
    if (!found || found.length === 0) continue;
    for (let partIndex = 0; partIndex < found.length; partIndex++) {
      const part = found[partIndex];
      if (!part) continue;
      const taken = takenByPiece.get(part.piece) ?? [];
      taken.push({ start: part.start, end: part.end });
      takenByPiece.set(part.piece, taken);
      const list = wrapsByPiece.get(part.piece) ?? [];
      list.push({
        item: itemIndex,
        partIndex,
        start: part.start,
        end: part.end,
        style: item.style,
      });
      wrapsByPiece.set(part.piece, list);
    }
    results[itemIndex] = [];
  }

  const orderedMarks = new Map<number, { partIndex: number; start: number; mark: HTMLElement }[]>();
  for (const [pieceIndex, rawWraps] of wrapsByPiece) {
    const node = nodes[pieceIndex];
    const parent = node?.parentNode;
    if (!node || !parent) continue;
    const text = node.data;
    const valid = rawWraps.filter((w) => w.start >= 0 && w.end <= text.length && w.start < w.end);
    if (valid.length === 0) continue;

    const doc = node.ownerDocument;
    const spans = valid.length === 1 ? valid : nestPieceSpans(valid);
    const frag = doc.createDocumentFragment();
    const stack: { end: number; node: Node }[] = [{ end: text.length, node: frag }];
    let cursor = 0;

    const closeUpTo = (limit: number) => {
      while (stack.length > 1 && (stack[stack.length - 1]?.end ?? 0) <= limit) {
        const top = stack.pop();
        if (top && cursor < top.end) {
          top.node.appendChild(doc.createTextNode(text.slice(cursor, top.end)));
          cursor = top.end;
        }
      }
    };

    for (const span of spans) {
      closeUpTo(span.start);
      const current = stack[stack.length - 1];
      if (current && cursor < span.start) {
        current.node.appendChild(doc.createTextNode(text.slice(cursor, span.start)));
        cursor = span.start;
      }
      const mark = doc.createElement("mark");
      mark.className = span.style.className;
      for (const [name, value] of Object.entries(span.style.data)) mark.dataset[name] = value;
      current?.node.appendChild(mark);
      const list = orderedMarks.get(span.item) ?? [];
      list.push({ partIndex: span.partIndex, start: span.start, mark });
      orderedMarks.set(span.item, list);
      stack.push({ end: span.end, node: mark });
    }
    closeUpTo(text.length);
    if (cursor < text.length) frag.appendChild(doc.createTextNode(text.slice(cursor)));

    parent.insertBefore(frag, node);
    parent.removeChild(node);
  }
  for (const [itemIndex, list] of orderedMarks) {
    list.sort((a, b) => a.partIndex - b.partIndex || a.start - b.start);
    results[itemIndex] = list.map((entry) => entry.mark);
  }
  return results;
}

/**
 * Finds `quote` in `nodes` and wraps what it covers in marks; returns them in
 * order, or null if the quote isn't there.
 */
export function markQuote(
  nodes: readonly Text[],
  quote: string,
  chosen?: TextRange,
): HTMLElement[] | null {
  return markText(
    nodes,
    quote,
    {
      className: "quote-highlight",
      data: { quoteHighlight: "" },
      joins: true,
    },
    chosen,
  );
}

/** Unwraps every `<mark>` matching `selector` under `root`, leaving the text as it was. */
export function unmarkMarks(root: Element, selector: string): void {
  const parents = new Set<Node>();
  for (const mark of root.querySelectorAll(selector)) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parents.add(parent);
  }
  for (const parent of parents) parent.normalize();
}

/** Takes the marks `markQuote` made out again, leaving the text as it was. */
export const unmarkQuote = (root: Element): void => unmarkMarks(root, "mark[data-quote-highlight]");

// A footnote's number, set as a superscript in the text, isn't in the text a quote is checked against.
export function withoutFootnoteNumbers<T>(body: HTMLElement, read: () => T): T {
  const numbers = [...body.querySelectorAll<HTMLElement>("sup")].filter((sup) =>
    /^\s*\d{1,3}\s*$/.test(sup.textContent ?? ""),
  );
  for (const sup of numbers) sup.dataset.quoteSkip = "";
  try {
    return read();
  } finally {
    for (const sup of numbers) delete sup.dataset.quoteSkip;
  }
}
