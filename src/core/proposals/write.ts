/**
 * Writing Proposals into a Mind's Yjs document (see `PROPOSAL_INSERT_MARK` in
 * ../api), in the shape the editor's binding reads (see ../answers/blocks):
 *
 * - `readSelection` reads a stretch of a Mind's text, from one paragraph or
 *   heading to another (`TextPlace`), as the model will read it: Citations
 *   and the User's footnotes as numbered markers ("[1]", "[^1]"), formulas as
 *   $…$, paragraphs apart.
 * - `proposeRewrite` compares that stretch with the model's new text, word by
 *   word (./diff), and marks each place that changed as a Proposal of its
 *   own: the words it removes stay, under `proposalDelete`, and the words it
 *   adds go after them, under `proposalInsert`. Paragraphs the new text adds
 *   or drops are Proposals on whole Blocks.
 *   A Markdown table in the new text is a new table Block (#961), its cells'
 *   markers the stretch's Citations; pipe lines that make no table are
 *   written nowhere (`Written.unmadeTable`).
 * - `proposeAfter` adds new paragraphs under the stretch, each a Proposal.
 * - `proposeBlocks` writes new content for a whole element (an Answer
 *   written again) over what it holds, and `proposeOver` over Blocks of a
 *   Mind (the assistant's own text written anew): Blocks kept as they are,
 *   each paragraph paired with the one it is most like and compared word by
 *   word, lists item by item, and other Blocks added or removed whole.
 * - `takeBackForRegenerate` rejects a Proposal and says where the text it
 *   covered is now, to make it again from that text.
 *
 * Nothing in the Mind is changed but by marks, attributes and the new words,
 * which are AI text (`GENERATED_MARK`) and stay so once accepted: the User's
 * text stays where and what it was until they accept. Each Proposal records
 * the text it changes (`ProposalRef.target`), so that it goes out of date
 * once that text changes.
 */
import * as Y from "yjs";
import { INLINE_CODE_MARK } from "../../shared/aiText";
import { citationsBeforeTheStop, citedAttributesCover } from "../../shared/citationStop";
import {
  hasTablePipe,
  looksLikeTable,
  rowCells,
  type TableAlign,
  tableStart,
} from "../../shared/markdownTables";
import {
  hasMarkIn,
  keyedFormats,
  keyedMarkOf,
  markKeyOf,
  markValueOf,
} from "../../shared/markKeys";
import { MISSING_NUMBER_WORDS } from "../../shared/missingNumbers";
import { citesSource, linkSources, type NamedSource } from "../../shared/namedSources";
import {
  INLINE_NODES,
  NODE_CHARACTER,
  readProposalAttribute,
  readProposalRef,
  recordedTarget,
  resolveProposals,
  targetText,
} from "../../shared/proposals";
import { citationElementId } from "../../shared/signOffs";
import { createElement, formattingOf, type NodeJSON } from "../answers/blocks";
import {
  emphasisOf,
  escapeEmphasis,
  escapeRemovedMark,
  type Look,
  withoutEmphasisEscapes,
} from "../answers/markdown";
import {
  BLOCK_ID_ATTRIBUTE,
  type BlockKind,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  type LeftOutPart,
  MIND_CONTENT_FIELD,
  MISSING_NUMBER_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
  type ProposalRef,
  type TextPlace,
} from "../api";
import { MOST_OF_IT, mapsOnto } from "../edits/applies";
import {
  escapeNames,
  NAME_AT_LINE,
  NAME_LINE,
  namesRemoval,
  type ParagraphName,
  paragraphName,
  readName,
  readRemovals,
  strayName,
  unescapeNames,
  unnameRemovals,
} from "../edits/prompt";
import {
  diffSteps,
  hunksOf,
  JOINED_CHARS,
  type KeepsLater,
  REWRITTEN_SHARE,
  type Step,
  splitWords,
} from "./diff";
import {
  CITING,
  type CitingNodes,
  citingKey,
  nodeKey,
  splitCiting,
  tally,
  type Unplaced,
  unplacedSince,
} from "./placed";

/** The Blocks whose text can be edited: Notes' and Answers' paragraphs and headings. */
const TEXT_BLOCKS: ReadonlySet<string> = new Set(["paragraph", "heading"]);
/** Elements whose text isn't edited, and whose Blocks aren't looked into. */
const NOT_EDITED: ReadonlySet<string> = new Set(["question", "codeBlock", "blockMath"]);
/** Containers a removed paragraph takes with it when it is all they hold. */
const WRAPPERS: ReadonlySet<string> = new Set([
  "listItem",
  "bulletList",
  "orderedList",
  "blockquote",
]);

/** What a table holds, which a new table climbs out of to go beside: tables don't go in tables. */
const TABLE_PARTS: ReadonlySet<string> = new Set(["table", "tableRow", "tableCell", "tableHeader"]);

const MATH = "inlineMath";
const BREAK = "hardBreak";

type Attributes = Record<string, unknown>;

interface Run {
  insert: unknown;
  attributes?: Attributes;
}

/** A token of the selected text: where it is in its Block (in `TextPlace` offsets) and what it is. */
interface OldToken {
  /** What the diff compares (see `keyOf`). */
  key: string;
  from: number;
  to: number;
  /** How a Proposal that removes it records it (`targetText`). */
  target: string;
  /** Its text, or for an inline node its name and attributes. */
  text?: string;
  /** An inline node as the model reads it: "[1]", "$x^2$". */
  shown?: string;
  attributes?: Attributes;
  node?: InlineNode;
}

/** An inline node of the selection, or one the new text adds. */
interface InlineNode {
  name: string;
  attributes: Attributes;
  /** What it holds, copied where it moves to: a footnote's text. */
  source?: Y.XmlElement;
  /** For a Citation the new text cites again: the id of the selection's Citation it is (#1933). */
  cites?: string;
}

/** The part of one paragraph or heading the selection covers. */
interface Segment {
  element: Y.XmlElement;
  from: number;
  to: number;
  /** The selection covers all of its text. */
  whole: boolean;
  /**
   * Its text is a paragraph of `Selection.text`. An empty one isn't: the
   * model's paragraphs pair with only those it was shown.
   */
  shown: boolean;
  /** Its tokens in [from, to), leading and trailing spaces left out: they stay as they are. */
  tokens: OldToken[];
  /** Where those tokens start and end (`from`..`to` with the spaces left out). */
  start: number;
  end: number;
  /** How many characters of it the selection shows: what `Selection.characters` counts. */
  characters: number;
  /**
   * The kind of Block the model was shown it as (`blockMarker`): its own,
   * when the selection starts at the Block's start; a plain paragraph's
   * otherwise, as a part of a Block has no marker.
   */
  kind: BlockKind;
}

/** A paragraph's or heading's kind of Block, from where it is. */
function kindOf(element: Y.XmlElement): BlockKind {
  if (element.nodeName === "heading") {
    return `heading:${Math.min(6, Math.max(1, Number(element.getAttribute("level")) || 1))}`;
  }
  const parent = element.parent;
  if (parent instanceof Y.XmlElement && parent.nodeName === "listItem") {
    const list = parent.parent;
    return list instanceof Y.XmlElement && list.nodeName === "orderedList" ? "numbered" : "bullet";
  }
  if (parent instanceof Y.XmlElement && parent.nodeName === "blockquote") return "quote";
  return "paragraph";
}

/** How the model reads a paragraph's kind: a Markdown-like marker at its start; none for a plain one. */
function blockMarker(kind: BlockKind): string {
  if (kind.startsWith("heading:")) return `${"#".repeat(Number(kind.slice("heading:".length)))} `;
  return kind === "bullet" ? "- " : kind === "numbered" ? "1. " : kind === "quote" ? "> " : "";
}

/** A Block's marker at a line's start, as the model writes it. */
const BLOCK_MARKER = String.raw`(?:#{1,6}|[-*•]|\d+[.)]|>)[ \t]`;

/**
 * Lines whose text starts like a Block's marker (a typed "1. Background", a
 * pasted "• Revenue grew"), after any backslashes that escape one: from the
 * paragraph's start, or only after its first line.
 */
const LOOKS_MARKED = {
  start: new RegExp(String.raw`(^|\n)(?=\\*${BLOCK_MARKER})`, "g"),
  next: new RegExp(String.raw`(\n)(?=\\*${BLOCK_MARKER})`, "g"),
};
const ESCAPED_MARKER = {
  start: new RegExp(String.raw`(^|\n)\\(?=\\*${BLOCK_MARKER})`, "g"),
  next: new RegExp(String.raw`(\n)\\(?=\\*${BLOCK_MARKER})`, "g"),
};

/**
 * A paragraph's text with each line that would read as a Block's marker
 * escaped the way Markdown does ("\1. Background"), so that it stays text
 * (#703). The first line has nothing to escape after a marker of its own.
 */
const escapeMarkers = (text: string, kind: BlockKind) =>
  text.replace(LOOKS_MARKED[kind === "paragraph" ? "start" : "next"], "$1\\");

/** One of the model's paragraphs with those escapes taken off: one backslash each. */
const unescapeMarkers = (paragraph: string, marked: boolean) =>
  paragraph.replace(ESCAPED_MARKER[marked ? "next" : "start"], "$1");

/** A marker at the start of one of the model's paragraphs: its kind, and how long the marker is. */
function readBlockMarker(paragraph: string): { kind: BlockKind; length: number } | null {
  const marker = new RegExp(`^${BLOCK_MARKER}+`).exec(paragraph)?.[0];
  if (marker === undefined) return null;
  const hashes = /^#+/.exec(marker)?.[0].length;
  const kind: BlockKind = hashes
    ? `heading:${hashes}`
    : marker.startsWith(">")
      ? "quote"
      : /^\d/.test(marker)
        ? "numbered"
        : "bullet";
  return { kind, length: marker.length };
}

/** A stretch of a Mind's text, read for Edit with AI. */
export interface Selection {
  segments: Segment[];
  /** The Citations in it, in order: marker n is `citations[n - 1]`. */
  citations: Attributes[];
  citedElements: Y.XmlElement[];
  /** The User's footnotes in it, in order: marker "[^n]" is `footnotes[n - 1]`. */
  footnotes: Y.XmlElement[];
  /**
   * Its calculated figures, in order, when the selection was read with them (`readSelection`'s
   * `figures`): marker "[=n]" is `figures[n - 1]`. Otherwise a figure reads as nothing.
   */
  figures: Y.XmlElement[];
  /** The Block as the model reads it with a `Swap` made; only when one was asked for. */
  swapped?: SwapRead;
  /** The selected text as the editor reads it: an inline node as U+FFFC, a line per paragraph. */
  plain: string;
  /**
   * The selected text as the model reads it: markers for Citations,
   * paragraphs apart, each Block that isn't a plain paragraph with its kind's
   * marker (`blockMarker`), and then text that looks like one escaped
   * (`escapeMarkers`).
   */
  text: string;
  /** `text` with each paragraph's name before it (`paragraphName`), and typed text that reads as one escaped (#2356). */
  named: string;
  /** Some paragraph of `text` has a kind's marker: the model's paragraphs are read with theirs. */
  marked: boolean;
  /** The whole paragraphs it is in, the same way. */
  context: string;
  /**
   * The words just before and just after it in its paragraphs, when it is
   * part of one: its new text must fit between them, and not repeat them.
   * "" at a paragraph's edge.
   */
  before: string;
  after: string;
  /** How many characters it holds, for the model's window. */
  characters: number;
  /**
   * The words the mark where a figure couldn't be calculated reads as (#2577); null: the mark
   * reads as nothing.
   */
  missingNumber: string | null;
  /**
   * How many of those marks it holds: the new text's words of the mark, in either language, are
   * the mark again that many times at most, counted from its start, so words the User typed in a
   * passage with none stay words.
   */
  marks: number;
}

export type ReadResult =
  | { ok: true; selection: Selection }
  | { ok: false; reason: "changed" | "has-proposals" | "busy" };

const stringOf = (value: unknown) => (typeof value === "string" ? value : "");

/** The paragraphs and headings of the Mind, in order, at any depth, with whether an Answer being written holds them. */
export function textBlocks(
  blocks: Y.XmlFragment,
  { charts = false }: { charts?: boolean } = {},
): { element: Y.XmlElement; busy: boolean }[] {
  return blocks.toArray().flatMap((child) => textBlocksOf(child, { charts }));
}

/** `textBlocks` of one of the Mind's top-level Blocks. */
export function textBlocksOf(
  block: unknown,
  { charts = false }: { charts?: boolean } = {},
): { element: Y.XmlElement; busy: boolean }[] {
  const found: { element: Y.XmlElement; busy: boolean }[] = [];
  const visit = (child: unknown, busy: boolean) => {
    if (!(child instanceof Y.XmlElement) || NOT_EDITED.has(child.nodeName)) return;
    if (TEXT_BLOCKS.has(child.nodeName) || (charts && child.nodeName === CHART_NODE)) {
      found.push({ element: child, busy });
      return;
    }
    const answering =
      busy || (child.nodeName === "answer" && child.getAttribute("status") === "streaming");
    for (const each of child.toArray()) visit(each, answering);
  };
  visit(block, false);
  return found;
}

/** Whether a Block, or one it is in, is a Proposal's whole Block. */
function inProposal(element: Y.XmlElement): boolean {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    if (at.getAttribute(PROPOSAL_ATTRIBUTE) !== undefined) return true;
  }
  return false;
}

/**
 * A paragraph's text as it reads once every change waiting in it is accepted: what Proposals add
 * kept, what they take out left out, an inline node as the character a Citation or footnote is.
 */
export function textOnceAccepted(element: Y.XmlElement): string {
  let text = "";
  for (const { node } of layout(element)) {
    if (!(node instanceof Y.XmlText)) {
      text += NODE_CHARACTER;
      continue;
    }
    for (const run of node.toDelta() as Run[]) {
      if (typeof run.insert === "string" && !hasMarkIn(PROPOSAL_DELETE_MARK, run.attributes)) {
        text += run.insert;
      }
    }
  }
  return text;
}

/** An element's children with where each starts in its text, an inline node counting as one. */
export function layout(element: Y.XmlElement) {
  let at = 0;
  return element.toArray().flatMap((node) => {
    if (!(node instanceof Y.XmlText || node instanceof Y.XmlElement)) return [];
    const size = node instanceof Y.XmlText ? node.length : 1;
    const child = { node, start: at, size };
    at += size;
    return [child];
  });
}

const sizeOf = (element: Y.XmlElement) =>
  layout(element).reduce((sum, child) => sum + child.size, 0);

const hasProposal = (attributes: Attributes | undefined) =>
  hasMarkIn(PROPOSAL_INSERT_MARK, attributes) || hasMarkIn(PROPOSAL_DELETE_MARK, attributes);

/**
 * How a token is compared: words as they are; an inline node by what it is,
 * after a character no text holds (`n`: a Citation's or footnote's marker).
 */
const keyOf = {
  text: (text: string) => text,
  citation: (n: number) => `\u0000c${n}`,
  footnote: (n: number) => `\u0000f${n}`,
  figure: (n: number) => `\u0000g${n}`,
  math: (latex: string) => `\u0000m${latex}`,
  break: () => "\u0000b",
  missing: () => "\u0000x",
  node: (name: string, n: number) => `\u0000n${name}${n}`,
};

/** An exact replacement of some words of a paragraph (#3284): `old` as the paragraph holds them. */
export interface Swap {
  old: string;
  now: string;
}

/**
 * What a paragraph came to under a `Swap`: how many times `old` is in its text, whether the one
 * place it is spans a Citation, footnote or other inline node, and the paragraph as the model
 * reads it with the swap made, the same way as `Selection.text` and `Selection.named`.
 */
export interface SwapRead {
  count: number;
  crosses: boolean;
  text: string;
  named: string;
}

/**
 * The tokens with `swap.old` replaced by `swap.now`, when it is in them once and no inline node
 * sits inside it; the words around it keep their tokens and their looks. `count` says how often
 * it is there either way.
 */
function swapTokens(
  tokens: readonly OldToken[],
  swap: Swap,
): { count: number; crosses: boolean; tokens: OldToken[] | null } {
  const plain = tokens.map((token) => token.text ?? NODE_CHARACTER).join("");
  let count = 0;
  let first = -1;
  if (swap.old !== "") {
    for (let at = plain.indexOf(swap.old); at >= 0; at = plain.indexOf(swap.old, at + 1)) {
      count++;
      if (first < 0) first = at;
    }
  }
  if (count !== 1) return { count, crosses: false, tokens: null };
  const end = first + swap.old.length;
  if (plain.slice(first, end).includes(NODE_CHARACTER)) {
    return { count, crosses: true, tokens: null };
  }
  const out: OldToken[] = [];
  let pos = 0;
  let placed = false;
  for (const token of tokens) {
    const length = token.text?.length ?? 1;
    const from = pos;
    pos += length;
    if (pos <= first || from >= end || token.text === undefined) {
      out.push(token);
      continue;
    }
    const attributes = token.attributes;
    const piece = (text: string): OldToken => ({
      key: keyOf.text(text),
      from: token.from,
      to: token.to,
      target: text,
      text,
      ...(attributes && { attributes }),
    });
    if (from < first) out.push(piece(token.text.slice(0, first - from)));
    if (!placed && swap.now !== "") out.push(piece(swap.now));
    placed = true;
    if (pos > end) out.push(piece(token.text.slice(end - from)));
  }
  return { count, crosses: false, tokens: out };
}

/**
 * Reads the text from `from` to `to`, or says why it can't be edited: a place
 * isn't in the Mind (it changed), the text holds Proposals still waiting, or
 * an Answer being written holds it. With a `swap`, over one Block, the selection also holds that
 * Block as the model reads it with the swap made (`Selection.swapped`).
 */
export function readSelection(
  blocks: Y.XmlFragment,
  from: TextPlace,
  to: TextPlace,
  missingNumber: string | null = null,
  swap?: Swap,
  figures = false,
): ReadResult {
  const all = textBlocks(blocks);
  const first = all.findIndex(
    ({ element }) => element.getAttribute(BLOCK_ID_ATTRIBUTE) === from.blockId,
  );
  const last = all.findIndex(
    ({ element }) => element.getAttribute(BLOCK_ID_ATTRIBUTE) === to.blockId,
  );
  if (first < 0 || last < first) return { ok: false, reason: "changed" };
  const chosen = all.slice(first, last + 1);
  if (chosen.some((each) => each.busy)) return { ok: false, reason: "busy" };
  if (chosen.some(({ element }) => inProposal(element)))
    return { ok: false, reason: "has-proposals" };

  const citations: Attributes[] = [];
  const citedElements: Y.XmlElement[] = [];
  const footnotes: Y.XmlElement[] = [];
  const figureNodes: Y.XmlElement[] = [];
  const segments: Segment[] = [];
  const plain: string[] = [];
  const text: string[] = [];
  const context: string[] = [];
  const swapped: string[] = [];
  let swapCount = 0;
  let swapCrosses = false;
  let characters = 0;
  let marks = 0;
  /** An inline node of the selection, as the model reads it: a numbered marker, a formula. */
  const nodeToken = (node: Y.XmlElement, attributes: Attributes, index: number): NodeKey => {
    const name = node.nodeName;
    if (name === CITATION_NODE) {
      // One written before Citations had ids goes by its element's, which the versions kept before share.
      const id = attributes[BLOCK_ID_ATTRIBUTE] ?? citationElementId(node);
      citations.push(id ? { ...attributes, [BLOCK_ID_ATTRIBUTE]: id } : attributes);
      citedElements.push(node);
      return { key: keyOf.citation(citations.length), shown: `[${citations.length}]` };
    }
    if (name === FOOTNOTE_NODE) {
      footnotes.push(node);
      return {
        key: keyOf.footnote(footnotes.length),
        shown: `[^${footnotes.length}]`,
        source: node,
      };
    }
    if (name === CALCULATED_FIGURE_NODE && figures) {
      figureNodes.push(node);
      return { key: keyOf.figure(figureNodes.length), shown: `[=${figureNodes.length}]` };
    }
    if (name === MATH) {
      const latex = stringOf(attributes.latex);
      return { key: keyOf.math(latex), shown: `$${latex}$` };
    }
    if (name === BREAK) return { key: keyOf.break(), shown: "\n" };
    if (name === MISSING_NUMBER_NODE && missingNumber !== null) {
      marks++;
      return { key: keyOf.missing(), shown: missingNumber };
    }
    // Nothing the model can keep: it comes back without it, for the User to review.
    return { key: keyOf.node(name, index), shown: "" };
  };
  for (const [index, { element }] of chosen.entries()) {
    const size = sizeOf(element);
    const start = index === 0 ? from.offset : 0;
    const end = index === chosen.length - 1 ? to.offset : size;
    if (start < 0 || end > size || start > end) return { ok: false, reason: "changed" };
    const tokens = tokensIn(element, start, end, nodeToken);
    if (!tokens) return { ok: false, reason: "has-proposals" };
    // The spaces at either end stay as they are.
    let lo = 0;
    let hi = tokens.length;
    while (lo < hi && /^\s+$/.test(tokens[lo]?.text ?? "x")) lo++;
    while (hi > lo && /^\s+$/.test(tokens[hi - 1]?.text ?? "x")) hi--;
    const kept = tokens.slice(lo, hi);
    const shownText = tokens
      .map((token) => token.text ?? token.shown ?? "")
      .join("")
      .trim();
    const modelText = withEmphasis(tokens).trim();
    if (swap) {
      const read = swapTokens(tokens, swap);
      swapCount += read.count;
      swapCrosses ||= read.crosses;
      swapped.push(read.tokens ? withEmphasis(read.tokens).trim() : modelText);
    }
    const kind = start === 0 ? kindOf(element) : "paragraph";
    segments.push({
      element,
      from: start,
      to: end,
      whole: start === 0 && end === size,
      shown: shownText !== "",
      tokens: kept,
      start: kept[0]?.from ?? start,
      end: kept.at(-1)?.to ?? start,
      characters: shownText.length,
      kind,
    });
    plain.push(tokens.map((token) => token.text ?? NODE_CHARACTER).join(""));
    text.push(modelText);
    context.push(blockText(element, missingNumber));
    characters += shownText.length;
  }
  const firstBlock = chosen[0]?.element;
  const lastBlock = chosen.at(-1)?.element;
  const marked = segments.some((segment) => segment.shown && segment.kind !== "paragraph");
  const paragraphs = text
    .map((shown, index) => {
      const kind = segments[index]?.kind ?? "paragraph";
      return shown === "" || !marked ? shown : `${blockMarker(kind)}${escapeMarkers(shown, kind)}`;
    })
    .filter((each) => each !== "");
  const swappedParagraphs = swapped
    .map((shown, index) => {
      const kind = segments[index]?.kind ?? "paragraph";
      return shown === "" || !marked ? shown : `${blockMarker(kind)}${escapeMarkers(shown, kind)}`;
    })
    .filter((each) => each !== "");
  return {
    ok: true,
    selection: {
      ...(swap && {
        swapped: {
          count: swapCount,
          crosses: swapCrosses,
          text: swappedParagraphs.join("\n\n"),
          named: swappedParagraphs
            .map((each, index) => `${paragraphName(index)} ${escapeNames(each)}`)
            .join("\n\n"),
        },
      }),
      segments,
      citations,
      citedElements,
      footnotes,
      figures: figureNodes,
      plain: plain.join("\n"),
      text: paragraphs.join("\n\n"),
      named: paragraphs
        .map((each, index) => `${paragraphName(index)} ${escapeNames(each)}`)
        .join("\n\n"),
      marked,
      context: context.join("\n\n"),
      before: firstBlock
        ? nearWords(blockText(firstBlock, missingNumber, 0, from.offset), "before")
        : "",
      after: lastBlock ? nearWords(blockText(lastBlock, missingNumber, to.offset), "after") : "",
      characters,
      missingNumber,
      marks,
    },
  };
}

/** A stretch of a Mind's text as `readSelection` takes it: one part of an edit made in parts (#2348). */
export interface PartPlace {
  from: TextPlace;
  to: TextPlace;
}

/** A selection edited in parts, at the boundaries between its Blocks. */
export type PartsResult =
  | { ok: true; parts: (PartPlace & { plain: string })[] }
  /**
   * `block`: one Block alone is more than the model takes at once, `part` being it.
   * `changed`: the text can't be read now.
   */
  | { ok: false; reason: "block"; part: Selection }
  | { ok: false; reason: "changed" };

/**
 * The Block a text segment is part of, as a part may end between it and the next: a table is
 * one Block however many cells it has, and so is each list item — the nearest one, so an item
 * of a nested list is a Block of its own.
 */
function blockOf(segment: Segment, blocks: Y.XmlFragment): unknown {
  let block: Y.XmlElement | null = null;
  for (let at: unknown = segment.element; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName === "table") return at;
    if (at.nodeName === "listItem" && block === null) block = at;
    // An XmlElement is an XmlFragment too: only the Mind's own fragment is the top.
    if (at.parent === blocks) return block ?? segment.element;
  }
  return block ?? segment.element;
}

/**
 * The parts a selection too long for the model is edited in (#2348): each a run of whole
 * Blocks that `fits`, in order, and no part left out. A Block that alone doesn't fit is
 * the whole answer: a Block can't be split. A Block the selection has no text of, such as
 * an empty line at its edge, is in no part: there is nothing in it to edit.
 */
export function selectionParts(
  blocks: Y.XmlFragment,
  selection: Selection,
  fits: (part: Selection) => boolean,
): PartsResult {
  const placeOf = (segment: Segment, edge: "from" | "to"): TextPlace | null => {
    const blockId = segment.element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof blockId !== "string" || blockId === "") return null;
    return { blockId, offset: edge === "from" ? segment.from : segment.to };
  };
  const read = (first: Segment, last: Segment): Selection | null => {
    const from = placeOf(first, "from");
    const to = placeOf(last, "to");
    if (!from || !to) return null;
    const result = readSelection(blocks, from, to, selection.missingNumber);
    return result.ok ? result.selection : null;
  };
  // The runs of segments inside one Block: a part is whole ones of these.
  const runs: { first: Segment; last: Segment }[] = [];
  for (const segment of selection.segments) {
    const last = runs.at(-1);
    if (last && blockOf(last.first, blocks) === blockOf(segment, blocks)) last.last = segment;
    else runs.push({ first: segment, last: segment });
  }
  const editable = runs.filter((run) => (read(run.first, run.last)?.text ?? "") !== "");
  const parts: (PartPlace & { plain: string })[] = [];
  let start = 0;
  while (start < editable.length) {
    const first = editable[start];
    if (!first) return { ok: false, reason: "changed" };
    const alone = read(first.first, first.last);
    if (!alone) return { ok: false, reason: "changed" };
    if (!fits(alone)) return { ok: false, reason: "block", part: alone };
    let end = start;
    for (;;) {
      const next = editable[end + 1];
      if (!next) break;
      const more = read(first.first, next.last);
      if (!more) return { ok: false, reason: "changed" };
      if (!fits(more)) break;
      end += 1;
    }
    const to = editable[end];
    const from = placeOf(first.first, "from");
    const place = to && placeOf(to.last, "to");
    const plain = to && read(first.first, to.last)?.plain;
    if (!from || !place || plain === undefined) return { ok: false, reason: "changed" };
    parts.push({ from, to: place, plain });
    start = end + 1;
  }
  // Nothing the model could edit: the selection is empty lines.
  if (parts.length === 0) return { ok: false, reason: "changed" };
  return { ok: true, parts };
}

/** About how much of the Block before and after a part the model reads: meaning, not the passage. */
const AROUND_CHARACTERS = 600;

/** The end of `text` nearest the part, `characters` of it at most, cut at a word's edge. */
function endingWith(text: string, characters: number): string {
  if (text.length <= characters) return text;
  const cut = text.slice(text.length - characters);
  const space = cut.search(/\s/);
  return space < 0 ? cut : cut.slice(space + 1);
}

/** The start of `text` nearest the part, `characters` of it at most, cut at a word's edge. */
function startingWith(text: string, characters: number): string {
  if (text.length <= characters) return text;
  const cut = text.slice(0, characters);
  const space = cut.search(/\s\S*$/);
  return space < 0 ? cut : cut.slice(0, space);
}

/**
 * `selection` with the Blocks just before and after it added to its context (#2348): a part is
 * read with the text around it, as the whole selection is, and never changes those Blocks.
 */
export function withBlocksAround(blocks: Y.XmlFragment, selection: Selection): Selection {
  const all = textBlocks(blocks).map((each) => each.element);
  const first = selection.segments[0]?.element;
  const last = selection.segments.at(-1)?.element;
  const from = first ? all.indexOf(first) : -1;
  const to = last ? all.indexOf(last) : -1;
  if (from < 0 || to < from) return selection;
  const words = selection.missingNumber;
  const before =
    from > 0 ? endingWith(blockText(all[from - 1] as Y.XmlElement, words), AROUND_CHARACTERS) : "";
  const after =
    to < all.length - 1
      ? startingWith(blockText(all[to + 1] as Y.XmlElement, words), AROUND_CHARACTERS)
      : "";
  if (before === "" && after === "") return selection;
  return {
    ...selection,
    context: [before, selection.context, after].filter((each) => each !== "").join("\n\n"),
  };
}

/** A word's key with its look; spaces have none, since a run's edges are written outside its marks. */
const lookedKey = (key: string, text: string | undefined, look: Look) =>
  text === undefined || text.trim() === ""
    ? key
    : `${key}${look.bold ? "\u0001b" : ""}${look.italic ? "\u0001i" : ""}${look.strike ? "\u0001s" : ""}`;

const lookOf = (attributes: Attributes | undefined): Look => ({
  ...(attributes && Object.hasOwn(attributes, "bold") && { bold: true as const }),
  ...(attributes && Object.hasOwn(attributes, "italic") && { italic: true as const }),
  ...(attributes && Object.hasOwn(attributes, "strike") && { strike: true as const }),
});

/**
 * The tokens as the model reads them: words that are bold, italic or struck
 * through between `**`, `*` and `~~`, so it can keep them and tell what the
 * Mind already has (#1897). The spaces at a run's edges stay outside, and a
 * `\`, `*`, `_` or `~` in the words is escaped so it reads back as itself.
 */
function withEmphasis(
  tokens: readonly { text?: string; shown?: string; attributes?: Attributes }[],
) {
  let out = "";
  let run = "";
  let runLook: Look = {};
  const flush = () => {
    const [, lead = "", body = "", trail = ""] = /^(\s*)([\s\S]*?)(\s*)$/.exec(run) ?? [];
    let marked = escapeRemovedMark(body);
    if (body !== "") {
      if (runLook.strike) marked = `~~${marked}~~`;
      if (runLook.italic) marked = `*${marked}*`;
      if (runLook.bold) marked = `**${marked}**`;
    }
    out += lead + marked + trail;
    run = "";
  };
  for (const token of tokens) {
    const look = token.text === undefined ? {} : lookOf(token.attributes);
    if (
      Boolean(look.bold) !== Boolean(runLook.bold) ||
      Boolean(look.italic) !== Boolean(runLook.italic) ||
      Boolean(look.strike) !== Boolean(runLook.strike)
    ) {
      flush();
      runLook = look;
    }
    run += token.text === undefined ? (token.shown ?? "") : escapeEmphasis(token.text);
  }
  flush();
  return out;
}

/** The words of these Blocks' paragraphs and headings, a line each, as the Mind holds them once `request`'s changes are accepted. */
export const acceptedText = (elements: readonly Y.XmlElement[], request: string): string =>
  elements
    .flatMap((block) =>
      textBlocksOf(block).flatMap(({ element }) => viewOf(element, request, true) ?? []),
    )
    .join("\n");

/** A text Block's words as the Mind holds them without `request`'s changes, or once they are accepted; null for a Block that isn't there in that view. */
function viewOf(element: Y.XmlElement, request: string, accepted: boolean): string | null {
  // A list item taken out whole has its Proposal on the item, not on its paragraph (#2180).
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    const whole = readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE));
    if (whole?.request === request && whole.kind === (accepted ? "delete" : "insert")) return null;
  }
  let text = "";
  for (const { node } of layout(element)) {
    if (!(node instanceof Y.XmlText)) continue;
    for (const run of node.toDelta() as Run[]) {
      if (typeof run.insert !== "string") continue;
      const adds =
        readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes))?.request === request;
      const removes =
        readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes))?.request === request;
      if (accepted ? removes : adds) continue;
      text += run.insert;
    }
  }
  return text;
}

/**
 * The text of the Blocks from `from` to `to`, a line to a Block, as the Mind holds it and as it
 * will read once the changes of `request` are accepted: what an edit really did, not what the
 * model wrote.
 */
export function textAround(
  blocks: Y.XmlFragment,
  from: TextPlace,
  to: TextPlace,
  request: string,
): { before: string; after: string } {
  const all = textBlocks(blocks).map((each) => each.element);
  const first = all.findIndex(
    (element) => element.getAttribute(BLOCK_ID_ATTRIBUTE) === from.blockId,
  );
  const last = all.findIndex((element) => element.getAttribute(BLOCK_ID_ATTRIBUTE) === to.blockId);
  const chosen = first < 0 || last < first ? [] : all.slice(first, last + 1);
  const lines = (accepted: boolean) =>
    chosen.flatMap((element) => viewOf(element, request, accepted) ?? []).join("\n");
  return { before: lines(false), after: lines(true) };
}

/**
 * The words of the parts a rewrite left out and kept (`LeftOutPart`), a line to a part, as they
 * were: what stays because the text didn't speak of it, not what the text's own words leave out.
 */
export function leftOutText(
  blocks: Y.XmlFragment,
  parts: readonly LeftOutPart[],
  request: string,
): string {
  const elements = new Map(
    textBlocks(blocks).map(({ element }) => [element.getAttribute(BLOCK_ID_ATTRIBUTE), element]),
  );
  return parts
    .map(({ blockId, from, to }) => {
      const element = elements.get(blockId);
      if (!element) return "";
      let text = "";
      let at = 0;
      for (const { node, size } of layout(element)) {
        if (!(node instanceof Y.XmlText)) {
          at += size;
          continue;
        }
        for (const run of node.toDelta() as Run[]) {
          if (typeof run.insert !== "string") continue;
          if (
            readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes))?.request === request
          )
            continue;
          const end = at + run.insert.length;
          text += run.insert.slice(Math.max(0, from - at), Math.max(0, to - at));
          at = end;
        }
      }
      return text;
    })
    .join("\n");
}

/** About this many characters of the words around a selection are shown to the model. */
const NEAR_CHARACTERS = 80;

/**
 * The end of `text` nearest the selection, `NEAR_CHARACTERS` of it at most,
 * without a word cut in two at the far end.
 */
function nearWords(text: string, side: "before" | "after"): string {
  if (text.length <= NEAR_CHARACTERS) return text.trim();
  const cut = side === "before" ? text.slice(-NEAR_CHARACTERS) : text.slice(0, NEAR_CHARACTERS);
  const whole = side === "before" ? cut.replace(/^\S*\s+/u, "") : cut.replace(/\s+\S*$/u, "");
  return (whole === "" ? cut : whole).trim();
}

/** How an inline node is compared, and read by the model; a footnote moved takes its text along (`source`). */
interface NodeKey {
  key: string;
  shown?: string;
  source?: Y.XmlElement;
}

/**
 * The tokens of a paragraph's or heading's text from `start` to `end`
 * (`TextPlace` offsets): its words with their marks, and its inline nodes,
 * compared as `keyNode` says. Null when a Proposal waits there.
 */
function tokensIn(
  element: Y.XmlElement,
  start: number,
  end: number,
  keyNode: (node: Y.XmlElement, attributes: Attributes, index: number) => NodeKey,
): OldToken[] | null {
  const tokens: OldToken[] = [];
  for (const child of layout(element)) {
    if (child.node instanceof Y.XmlText) {
      let at = child.start;
      for (const run of child.node.toDelta() as Run[]) {
        if (typeof run.insert !== "string") continue;
        const runFrom = at;
        at += run.insert.length;
        const cut = run.insert.slice(Math.max(0, start - runFrom), Math.max(0, end - runFrom));
        if (at <= start || runFrom >= end || cut === "") continue;
        if (hasProposal(run.attributes)) return null;
        let tokenFrom = Math.max(start, runFrom);
        for (const word of splitWords(cut)) {
          tokens.push({
            key: keyOf.text(word),
            from: tokenFrom,
            to: tokenFrom + word.length,
            target: word,
            text: word,
            attributes: run.attributes ?? {},
          });
          tokenFrom += word.length;
        }
      }
      continue;
    }
    if (child.start < start || child.start >= end) continue;
    const attributes = child.node.getAttributes() as Attributes;
    if (PROPOSAL_ATTRIBUTE in attributes) return null;
    const { key, shown, source } = keyNode(child.node, attributes, tokens.length);
    tokens.push({
      key,
      from: child.start,
      to: child.start + 1,
      target: targetText(child.node),
      ...(shown !== undefined && { shown }),
      node: { name: child.node.nodeName, attributes, ...(source && { source }) },
    });
  }
  return tokens;
}

/**
 * A paragraph's text as context for the model, all of it or from `start` to
 * `end` (`TextPlace` offsets), as the Mind reads it: what Proposals still
 * waiting add left out, inline nodes as they read, Citations as "[·]".
 */
function blockText(
  element: Y.XmlElement,
  missingNumber: string | null,
  start = 0,
  end = Number.POSITIVE_INFINITY,
): string {
  let text = "";
  for (const { node, start: at, size } of layout(element)) {
    if (at + size <= start || at >= end) continue;
    if (node instanceof Y.XmlText) {
      let offset = at;
      for (const run of node.toDelta() as Run[]) {
        const words = stringOf(run.insert);
        const from = offset;
        offset += typeof run.insert === "string" ? words.length : 1;
        if (hasMarkIn(PROPOSAL_INSERT_MARK, run.attributes)) continue;
        text += words.slice(Math.max(0, start - from), Math.max(0, end - from));
      }
      continue;
    }
    if (readProposalAttribute(node.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert") continue;
    if (node.nodeName === MATH) text += `$${stringOf(node.getAttribute("latex"))}$`;
    else if (node.nodeName === BREAK) text += "\n";
    else if (node.nodeName === CITATION_NODE) text += "[·]";
    else if (node.nodeName === MISSING_NUMBER_NODE && missingNumber !== null) text += missingNumber;
  }
  return text.trim();
}

// ---------------------------------------------------------------------------
// The model's text

/** A token of the new text: words, or an inline node of the selection kept (or another). */
interface NewToken {
  key: string;
  text?: string;
  /** The words' own marks (an Answer's), instead of those of the words they replace. */
  marks?: Attributes;
  /** The bold, italic and strikethrough the model wrote around the words. */
  look?: Look;
  node?: InlineNode;
}

const MARKER = /\[\^(\d+)\]|\[(\d+)\]|\$|\n/g;

/**
 * One of the new text's paragraphs: its tokens, and the kind of Block it is
 * by its marker. Null kind: the model wrote no markers at all, though it was
 * shown some, so the paragraph's kind is unknown and it may take any Block's.
 * Only the new text has tables (`NewTable`).
 */
type NewParagraph = NewText | NewTable;

/**
 * The Citations and footnotes a reply's paragraphs place, as they were read: what it may add. A
 * footnote it moves brings the Citations in it.
 */
function placedBy(paragraphs: readonly NewParagraph[]): CitingNodes {
  const placed: CitingNodes = new Map();
  for (const { tokens } of paragraphs) {
    for (const { node } of tokens) {
      if (!node || !CITING.has(node.name)) continue;
      if (!node.source) {
        tally(placed, nodeKey(node.name, node.attributes), 1);
        continue;
      }
      tally(placed, citingKey(node.source), 1);
      for (const [key, n] of splitCiting(node.source, "").others) tally(placed, key, n);
    }
  }
  return placed;
}

interface NewText {
  kind: BlockKind | null;
  tokens: NewToken[];
  /** What its name says it is (#2356): the passage's paragraph it replaces, by place from 1, or a new one. */
  name?: ParagraphName;
  table?: undefined;
  open?: undefined;
  /** It holds lines that read as a table's rows but make no table. */
  unmade?: true;
  /** Written as a heading, list item or quote in a passage of plain paragraphs, though read as one. */
  asOther?: true;
  /** Its words name a paragraph, as the Note's own text never does (a typed one was shown escaped): the model talking about the passage (#2356). */
  namesOne?: true;
  notes: Notes;
  /** Repeated Citations dropped by `citationsBeforeTheStop` while placing this paragraph. */
  droppedRepeats?: Attributes[];
}

interface NewTable {
  kind: "table";
  /** All its cells' words and inline nodes. */
  tokens: NewToken[];
  name?: ParagraphName;
  /** Each row's cells' tokens, the heading row first, and its columns' alignment. */
  table: { align: TableAlign[]; rows: NewToken[][][] };
  /** Its next row may still be coming: the line after it is the last, and has no "|" yet. */
  open?: true;
  unmade?: undefined;
  asOther?: undefined;
  namesOne?: undefined;
  notes: Notes;
  /** Repeated Citations dropped by `citationsBeforeTheStop` across this table's cells. */
  droppedRepeats?: Attributes[];
}

/** What the new text had that the Mind doesn't get as it was written, for the model and the card. */
export interface Notes {
  /** Markers for none of the passage's Citations or footnotes: left out. */
  unmatchedMarkers: number;
  /** Sources in a table's cells written as a name in brackets that matched none of its Citations: kept as text. */
  unlinkedSources: number;
  /** Cells beyond a table's columns: their text kept in their row's last cell. */
  extraCells: number;
}

const noNotes = (): Notes => ({ unmatchedMarkers: 0, unlinkedSources: 0, extraCells: 0 });

export const someNotes = ({ unmatchedMarkers, unlinkedSources, extraCells }: Notes) => ({
  ...(unmatchedMarkers > 0 && { unmatchedMarkers }),
  ...(unlinkedSources > 0 && { unlinkedSources }),
  ...(extraCells > 0 && { extraCells }),
});

/** Adds one request's notes to another's: the notes of all the parts of an edit (#2348). */
export const addNotes = (to: Notes, from: Notes): void => {
  to.unmatchedMarkers += from.unmatchedMarkers;
  to.unlinkedSources += from.unlinkedSources;
  to.extraCells += from.extraCells;
};

const BREAK_TAG = /<br[ \t]*\/?>/gi;

interface TableText {
  align: TableAlign[];
  rows: string[][];
  extraCells: number;
  open: boolean;
}

function tablesApart(text: string): (string | TableText)[] {
  const lines = text.split("\n");
  const parts: (string | TableText)[] = [];
  let from = 0;
  let at = 0;
  while (at < lines.length) {
    const align = tableStart(lines, at);
    if (!align) {
      at++;
      continue;
    }
    parts.push(lines.slice(from, at).join("\n"));
    const table: TableText = { align, rows: [], extraCells: 0, open: false };
    const add = (line: string) => {
      const { cells, extra } = rowCells(line, align.length);
      table.rows.push(cells.map((cell) => cell.replace(/\\\|/g, "|").replace(BREAK_TAG, "\n")));
      table.extraCells += extra;
    };
    add(lines[at] ?? "");
    at += 2;
    for (; at < lines.length; at++) {
      const line = lines[at] ?? "";
      if (line.trim() === "" || !hasTablePipe(line)) {
        // A row written without a leading "|" has none until its first cell is.
        table.open = line.trim() !== "" && at === lines.length - 1;
        break;
      }
      add(line);
    }
    parts.push(table);
    from = at;
  }
  parts.push(lines.slice(from).join("\n"));
  return parts;
}

function citationKeyNumber(key: string): number {
  if (!key.startsWith("\u0000c")) return Number.NaN;
  const parsed = Number.parseInt(key.slice(2), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : Number.NaN;
}

/** Citation marker numbers (1-based) that already stood after a sentence's stop in `selection`. */
function citationsAlreadyAfterStop(selection: Selection): Set<number> {
  const after = new Set<number>();
  for (const segment of selection.segments) {
    if (!segment.tokens.some((token) => token.node?.name === CITATION_NODE)) continue;
    const nodes: NodeJSON[] = [];
    const markerOf = new WeakMap<NodeJSON, number>();
    for (const token of segment.tokens) {
      if (token.text !== undefined) {
        nodes.push({
          type: "text",
          text: token.text,
          ...(token.attributes && INLINE_CODE_MARK in token.attributes
            ? { marks: [{ type: "code" }] }
            : {}),
        });
      } else if (token.node?.name === BREAK) {
        nodes.push({ type: "hardBreak" });
      } else if (token.node?.name === CITATION_NODE) {
        const n = citationKeyNumber(token.key);
        const node: NodeJSON = { type: CITATION_NODE, attrs: token.node.attributes };
        if (!Number.isNaN(n)) markerOf.set(node, n);
        nodes.push(node);
      } else if (token.node) {
        nodes.push({ type: token.node.name });
      }
    }
    for (const node of citationsBeforeTheStop(nodes).moved) {
      const n = markerOf.get(node);
      if (n !== undefined) after.add(n);
    }
  }
  return after;
}

/** Character mask of paired Markdown backtick code spans in `tokens`, so code stops end nothing. */
function inlineCodeMask(tokens: readonly NewToken[]): boolean[] | null {
  if (!tokens.some((token) => token.text?.includes("`"))) return null;
  const chars: string[] = [];
  for (const token of tokens) {
    if (token.text !== undefined) {
      for (let i = 0; i < token.text.length; i++) chars.push(token.text.charAt(i));
    } else {
      chars.push("\uFFFC");
    }
  }
  const mask = new Array<boolean>(chars.length).fill(false);
  let at = 0;
  while (at < chars.length) {
    if (chars[at] !== "`") {
      at++;
      continue;
    }
    let ticks = 0;
    while (at + ticks < chars.length && chars[at + ticks] === "`") ticks++;
    let scan = at + ticks;
    let close = -1;
    while (scan < chars.length) {
      if (chars[scan] === "`") {
        let run = 0;
        while (scan + run < chars.length && chars[scan + run] === "`") run++;
        if (run === ticks) {
          close = scan + run;
          break;
        }
        scan += run;
        continue;
      }
      scan++;
    }
    if (close !== -1) {
      mask.fill(true, at, close);
      at = close;
    } else {
      at += ticks;
    }
  }
  return mask;
}

const isCodeToken = (token: OldToken | undefined): boolean =>
  Boolean(token?.attributes && INLINE_CODE_MARK in token.attributes);

const isNonSpaceKey = (key: string): boolean => !/^\s+$/.test(key);

/**
 * Indices in `tokens` that echo a complete contiguous inline-code run from the best-matching
 * segment of `selection` (`withEmphasis` omits backticks, so those stops are still code).
 */
function carriedCodeTokens(tokens: readonly NewToken[], selection: Selection): Set<number> {
  if (!selection.segments.some((segment) => segment.tokens.some(isCodeToken))) return new Set();
  const newKeys = tokens.map((token) => token.key);
  const newNonSpace = newKeys.filter(isNonSpaceKey).length;
  let bestScore = 0;
  let bestSteps: ReturnType<typeof diffSteps> | null = null;
  let bestOld: readonly OldToken[] | null = null;
  for (const segment of selection.segments) {
    const oldKeys = segment.tokens.map((token) => token.key);
    const steps = diffSteps(oldKeys, newKeys);
    let nonSpaceEqual = 0;
    let from = 0;
    for (const step of steps) {
      if (step === "equal" && isNonSpaceKey(oldKeys[from] ?? "")) nonSpaceEqual++;
      if (step !== "insert") from++;
    }
    const oldNonSpace = oldKeys.filter(isNonSpaceKey).length;
    const score = (2 * nonSpaceEqual) / Math.max(oldNonSpace + newNonSpace, 1);
    if (score > bestScore) {
      bestScore = score;
      bestSteps = steps;
      bestOld = segment.tokens;
    }
  }
  if (!bestSteps || !bestOld?.some(isCodeToken)) return new Set();
  const oldToNew = new Map<number, number>();
  let from = 0;
  let to = 0;
  for (const step of bestSteps) {
    if (step === "equal") oldToNew.set(from, to);
    if (step !== "insert") from++;
    if (step !== "delete") to++;
  }
  const carried = new Set<number>();
  let at = 0;
  while (at < bestOld.length) {
    if (!isCodeToken(bestOld[at])) {
      at++;
      continue;
    }
    let end = at;
    while (end < bestOld.length && isCodeToken(bestOld[end])) end++;
    const matched: number[] = [];
    let intact = true;
    for (let i = at; i < end; i++) {
      const mapped = oldToNew.get(i);
      if (mapped === undefined || (matched.length > 0 && mapped !== (matched.at(-1) ?? -1) + 1)) {
        intact = false;
        break;
      }
      matched.push(mapped);
    }
    if (intact) {
      for (const index of matched) carried.add(index);
    }
    at = end;
  }
  return carried;
}

/**
 * Applies `citationsBeforeTheStop` to one rewrite paragraph's tokens, keeping any Citation the
 * Note already held after a stop in place and recording dropped repeats in `droppedRepeats`.
 */
function placeTokensBeforeTheStop(
  tokens: NewToken[],
  selection: Selection,
  alreadyAfterStop: ReadonlySet<number>,
  droppedRepeats: Attributes[],
): NewToken[] {
  if (!tokens.some((token) => token.node?.name === CITATION_NODE)) return tokens;
  const codeMask = inlineCodeMask(tokens);
  const carriedCode = carriedCodeTokens(tokens, selection);
  const nodes: NodeJSON[] = [];
  const tokenOf = new WeakMap<NodeJSON, NewToken>();
  const ownNodes = new WeakSet<NodeJSON>();
  const fixedNodes = new WeakSet<NodeJSON>();
  const seenOwn = new Set<number>();
  let offset = 0;
  for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex++) {
    const token = tokens[tokenIndex];
    if (!token) continue;
    if (token.text !== undefined) {
      const { key: _key, text: _text, ...rest } = token;
      const metaMark =
        Object.keys(rest).length > 0
          ? [{ type: "tokenMeta", attrs: rest as Record<string, unknown> }]
          : [];
      const tokenInCode =
        carriedCode.has(tokenIndex) || Boolean(token.marks && INLINE_CODE_MARK in token.marks);
      if (!codeMask && !tokenInCode) {
        nodes.push({
          type: "text",
          text: token.text,
          ...(metaMark.length > 0 ? { marks: metaMark } : {}),
        });
      } else if (tokenInCode) {
        nodes.push({
          type: "text",
          text: token.text,
          marks: [...metaMark, { type: "code" }],
        });
      } else {
        for (let i = 0; i < token.text.length; i++) {
          const inCode = codeMask?.[offset + i] === true;
          const marks = inCode ? [...metaMark, { type: "code" }] : metaMark;
          nodes.push({
            type: "text",
            text: token.text.charAt(i),
            ...(marks.length > 0 ? { marks } : {}),
          });
        }
      }
      offset += token.text.length;
      continue;
    }
    offset += 1;
    if (token.node?.name === BREAK) {
      const node: NodeJSON = { type: "hardBreak" };
      tokenOf.set(node, token);
      nodes.push(node);
    } else if (token.node?.name === CITATION_NODE) {
      const n = citationKeyNumber(token.key);
      const node: NodeJSON = { type: CITATION_NODE, attrs: token.node.attributes };
      tokenOf.set(node, token);
      if (
        !Number.isNaN(n) &&
        n <= selection.citations.length &&
        !token.key.endsWith("*") &&
        !seenOwn.has(n)
      ) {
        seenOwn.add(n);
        ownNodes.add(node);
        if (alreadyAfterStop.has(n)) fixedNodes.add(node);
      }
      nodes.push(node);
    } else if (token.node) {
      const node: NodeJSON = { type: token.node.name };
      tokenOf.set(node, token);
      nodes.push(node);
    }
  }
  const placed = citationsBeforeTheStop(nodes, {
    moves: (node) => !fixedNodes.has(node),
    own: (node) => ownNodes.has(node),
    repeats: (moved, held) =>
      held.type === CITATION_NODE && citedAttributesCover(held.attrs, moved.attrs),
  });
  for (const node of placed.dropped) {
    const token = tokenOf.get(node);
    if (token?.node) droppedRepeats.push(token.node.attributes);
  }
  const out: NewToken[] = [];
  for (const node of placed.content) {
    const kept = tokenOf.get(node);
    if (kept) {
      out.push(kept);
      continue;
    }
    if (node.type === "text" && node.text) {
      const meta = node.marks?.find((mark) => mark.type === "tokenMeta")?.attrs as
        | Omit<NewToken, "key" | "text">
        | undefined;
      for (const word of splitWords(node.text)) {
        out.push({
          ...meta,
          key: keyOf.text(word),
          text: word,
        });
      }
    }
  }
  return out;
}

/**
 * The new text's paragraphs as tokens. A marker "[n]" is Citation n of the
 * selection, with `fresh` attributes when its check came out differently
 * now, and "[^n]" is its footnote n; a marker for none it had is left out.
 * A formula the selection had is kept; another stays text. When the
 * selection was shown with its Blocks' markers, each paragraph's marker is
 * read off as its kind, and the escapes of text that looks like one are
 * taken off. A table is one paragraph of kind "table". `named`: the passage
 * was shown with its paragraphs' names, and each paragraph's name, before or
 * just after its marker, is read off (#2356); a line that starts with one
 * starts a paragraph, and a name alone names the paragraph after it.
 */
function newParagraphs(
  text: string,
  selection: Selection,
  fresh: ReadonlyMap<number, Attributes>,
  named = false,
  placeCitations = false,
): NewParagraph[] {
  const alreadyAfterStop = placeCitations ? citationsAlreadyAfterStop(selection) : null;
  const formulas = new Set(
    selection.segments.flatMap((segment) =>
      segment.tokens.flatMap((token) =>
        token.node?.name === MATH ? [stringOf(token.node.attributes.latex)] : [],
      ),
    ),
  );
  // Written with an id of its own; which one is the selection's Citation is settled once the
  // changes are written (`settleCitedIds`).
  const citationNode = (n: number): NewToken | null => {
    const was = selection.citations[n - 1];
    const now = fresh.get(n) ?? was;
    if (!now) return null;
    const { [BLOCK_ID_ATTRIBUTE]: _, ...attributes } = now;
    const cites = was?.[BLOCK_ID_ATTRIBUTE];
    return {
      key: `${keyOf.citation(n)}${fresh.has(n) ? "*" : ""}`,
      node: {
        name: CITATION_NODE,
        attributes,
        ...(typeof cites === "string" && { cites }),
      },
    };
  };
  const footnoteNode = (n: number): NewToken | null => {
    const source = selection.footnotes[n - 1];
    if (!source) return null;
    return {
      key: keyOf.footnote(n),
      node: { name: FOOTNOTE_NODE, attributes: source.getAttributes() as Attributes, source },
    };
  };
  const figureNode = (n: number): NewToken | null => {
    const source = selection.figures[n - 1];
    if (!source) return null;
    return {
      key: keyOf.figure(n),
      node: { name: CALCULATED_FIGURE_NODE, attributes: source.getAttributes() as Attributes },
    };
  };
  // A figure's marker is read only where the selection was read with its figures.
  const markers = new RegExp(
    [
      MARKER.source,
      `(${selection.marks === 0 ? "(?!)" : MISSING_NUMBER_WORDS.source})`,
      ...(selection.figures.length > 0 ? [String.raw`\[=(\d+)\]`] : []),
    ].join("|"),
    "g",
  );
  let marksLeft = selection.marks;
  const tokensOf = (written: string, notes: Notes, droppedRepeats: Attributes[]): NewToken[] => {
    const tokens: NewToken[] = [];
    const emphasis = emphasisOf(written);
    const paragraph = emphasis?.plain ?? withoutEmphasisEscapes(written);
    // A paragraph with none of its own leaves the words it adds with the marks they sit beside.
    const looks = emphasis?.looks.some((look) => look.bold || look.italic || look.strike)
      ? emphasis.looks
      : null;
    const words = (part: string, from: number) => {
      let offset = from;
      for (const word of splitWords(part)) {
        tokens.push({
          key: keyOf.text(word),
          text: word,
          ...(looks && { look: looks[offset] ?? {} }),
        });
        offset += word.length;
      }
    };
    markers.lastIndex = 0;
    let at = 0;
    for (let match = markers.exec(paragraph); match !== null; match = markers.exec(paragraph)) {
      words(paragraph.slice(at, match.index), at);
      at = match.index + match[0].length;
      const [, footnote, citation, missing, figure] = match;
      if (match[0] === "$") {
        const nl = paragraph.indexOf("\n", at);
        const close = formulas.size > 0 ? paragraph.indexOf("$", at) : -1;
        const formula = close > at && (nl === -1 || close < nl) ? paragraph.slice(at, close) : null;
        if (formula !== null && formulas.has(formula)) {
          tokens.push({
            key: keyOf.math(formula),
            node: { name: MATH, attributes: { latex: formula } },
          });
          at = close + 1;
          markers.lastIndex = at;
        } else {
          words("$", match.index);
        }
      } else if (match[0] === "\n") {
        tokens.push({ key: keyOf.break(), node: { name: BREAK, attributes: {} } });
      } else if (missing !== undefined && marksLeft > 0) {
        marksLeft--;
        tokens.push({ key: keyOf.missing(), node: { name: MISSING_NUMBER_NODE, attributes: {} } });
      } else if (missing !== undefined) {
        words(match[0], match.index);
      } else if (footnote !== undefined || citation !== undefined) {
        const n = Number(footnote ?? citation);
        const node = footnote !== undefined ? footnoteNode(n) : citationNode(n);
        if (node) tokens.push(node);
        else {
          notes.unmatchedMarkers++;
          // Spaces left where an unknown marker was are one.
          if (/\s$/.test(paragraph.slice(0, match.index)) && /^\s/.test(paragraph.slice(at))) {
            at++;
            markers.lastIndex = at;
          }
        }
      } else if (figure !== undefined) {
        const node = figureNode(Number(figure));
        if (node) tokens.push(node);
        else notes.unmatchedMarkers++;
      } else {
        words(match[0], match.index);
      }
    }
    words(paragraph.slice(at), at);
    return alreadyAfterStop
      ? placeTokensBeforeTheStop(tokens, selection, alreadyAfterStop, droppedRepeats)
      : tokens;
  };
  // A line that starts with a Block's mark, or with a name, starts a paragraph, even after a
  // single line break.
  const apart = new RegExp(
    [
      String.raw`\n[ \t]*\n+`,
      ...(selection.marked ? [String.raw`\n(?=${BLOCK_MARKER})`] : []),
      ...(named ? [String.raw`\n(?=${NAME_LINE})`] : []),
    ].join("|"),
  );
  // Pipe lines the passage already had are the User's text, not a table that failed.
  const had = new Set(selection.text.split("\n").map((line) => line.trim()));
  const unmade = (paragraph: string) =>
    paragraph.split("\n").some((line) => looksLikeTable(line) && !had.has(line.trim()));
  const link = (source: NamedSource) => {
    const index = selection.citations.findIndex((citation) => citesSource(citation, source));
    return index < 0 ? null : `[${index + 1}]`;
  };
  /** A name off the start of a paragraph, when the passage was shown with names. */
  const nameOff = (written: string): { name: ParagraphName | null; rest: string } =>
    named ? readName(written) : { name: null, rest: written };
  /** No name read, but a ¶ where the paragraph starts: a name written wrong, refused. */
  const strayOf = (rest: string): { name?: ParagraphName } => {
    const stray = named ? strayName(rest) : null;
    return stray === null ? {} : { name: { unclear: stray } };
  };
  /** A paragraph's words with the names the passage showed escaped made words again. */
  const unescaped = (paragraph: string) => (named ? unescapeNames(paragraph) : paragraph);
  type Part = { name?: ParagraphName } & (
    | TableText
    | {
        marker: ReturnType<typeof readBlockMarker>;
        paragraph: string;
        asOther?: boolean;
        namesOne?: boolean;
      }
  );
  // One the User typed in the selection is their words, though the reply drops its escape.
  const typedNames = new Set(selection.text.match(NAMES_IN_WORDS) ?? []);
  const namesOne = (words: string) =>
    named && (words.match(NAMES_IN_WORDS) ?? []).some((each) => !typedNames.has(each));
  const source = named ? tableRowsUnnamed(text) : text;
  const read = tablesApart(source).flatMap((part): Part[] =>
    typeof part !== "string"
      ? [part]
      : part
          .split(apart)
          .map((paragraph) => paragraph.trim())
          .filter((paragraph) => paragraph !== "")
          .map((written) => {
            const first = nameOff(written);
            const name = first.name === null ? strayOf(first.rest) : { name: first.name };
            if (!selection.marked) {
              return {
                ...name,
                marker: null,
                paragraph: unescaped(first.rest),
                asOther: readBlockMarker(first.rest) !== null,
                namesOne: namesOne(first.rest),
              };
            }
            const marker = readBlockMarker(first.rest);
            const after = marker ? first.rest.slice(marker.length) : first.rest;
            // A name written after the paragraph's mark, as in "- ¶3 …".
            const second = first.name === null ? nameOff(after) : { name: null, rest: after };
            return {
              ...(first.name === null ? {} : name),
              ...(first.name === null && second.name === null && strayOf(second.rest)),
              ...(second.name !== null && { name: second.name }),
              marker,
              paragraph: unescaped(unescapeMarkers(second.rest, marker !== null)),
              namesOne: namesOne(second.rest),
            };
          }),
  );
  // A name alone names the paragraph after it, as when it stands on the line before a table.
  const parts: Part[] = [];
  for (const [index, part] of read.entries()) {
    const following = read[index + 1];
    const lone = "paragraph" in part && part.name !== undefined && part.paragraph === "";
    if (lone && following && following.name === undefined) {
      following.name = part.name;
      continue;
    }
    parts.push(part);
  }
  const anyMarker = parts.some((part) => "marker" in part && part.marker !== null);
  return parts.map((part): NewParagraph => {
    const notes = noNotes();
    const droppedRepeats: Attributes[] = [];
    const name = part.name === undefined ? {} : { name: part.name };
    if ("rows" in part) {
      notes.extraCells = part.extraCells;
      const rows = part.rows.map((row) =>
        row.map((cell) => {
          const linked = linkSources(cell, link);
          notes.unlinkedSources += linked.unlinked;
          return tokensOf(linked.text, notes, droppedRepeats);
        }),
      );
      return {
        kind: "table",
        tokens: rows.flat(2),
        ...name,
        table: { align: part.align, rows },
        ...(part.open && { open: true }),
        notes,
        ...(droppedRepeats.length > 0 && { droppedRepeats }),
      };
    }
    const { marker, paragraph } = part;
    return {
      kind: marker?.kind ?? (selection.marked && !anyMarker ? null : "paragraph"),
      tokens: tokensOf(paragraph, notes, droppedRepeats),
      ...name,
      ...(unmade(paragraph) && { unmade: true }),
      ...(part.asOther && { asOther: true }),
      ...(part.namesOne && { namesOne: true }),
      notes,
      ...(droppedRepeats.length > 0 && { droppedRepeats }),
    };
  });
}

/**
 * A reply's text with the names on its tables' lines moved off them, as a table's first line is a
 * table's only at a line's start: a name before its first row goes on a line of its own, and one
 * before each row after it goes, since a row is no paragraph (Claude Haiku 5.5 names every row).
 */
function tableRowsUnnamed(text: string): string {
  let inTable = false;
  return text
    .split("\n")
    .map((line) => {
      const name = NAME_AT_LINE.exec(line)?.[0] ?? "";
      const rest = line.slice(name.length);
      const row = rest.trimStart().startsWith("|");
      const out = !row || name === "" ? line : inTable ? rest : `${name.trim()}\n${rest}`;
      inTable = row;
      return out;
    })
    .join("\n");
}

/**
 * The words of each paragraph a <removed>…</removed> quotes (#2180), to tell which of the
 * selection's it is: a line each, as a model may run a section's paragraphs together, and a
 * cell each of a table.
 */
function quotedRuns(
  quote: string,
  selection: Selection,
  named: boolean,
): { text: string; chars: string }[] {
  return newParagraphs(quote, selection, new Map(), named)
    .flatMap((paragraph) => {
      if (paragraph.table) return paragraph.table.rows.flat(1);
      const runs: NewToken[][] = [[]];
      for (const token of paragraph.tokens) {
        if (token.node?.name === BREAK) runs.push([]);
        else runs.at(-1)?.push(token);
      }
      return runs;
    })
    .filter((run) => run.some((token) => token.text?.trim()))
    .map((run) => ({
      text: run
        .map((token) => token.text ?? "")
        .join("")
        .trim(),
      chars: newCharsOf(run).chars,
    }));
}

// ---------------------------------------------------------------------------
// Writing

export interface Written {
  /** The Proposals written, in order. */
  proposals: ProposalRef[];
  /** Citations the Proposals would remove and add back nowhere. */
  droppedCitations: number;
  /** Repeated Citations dropped by `citationsBeforeTheStop` while reading the rewrite. */
  droppedRepeats?: Attributes[];
  /** The text holds lines that read as a table's rows but make no table: nothing from them on was written. */
  unmadeTable?: true;
  /** Text it quotes as taken out that is in none of the paragraphs it left out word for word, once (#2180). */
  unplaced?: string[];
  /**
   * A paragraph of it named one of the passage's twice, one the passage hasn't, or one with no
   * words for it: nothing from there on was written (#2356).
   */
  misnamed?: true;
  /**
   * A paragraph of it rewrote one of the selection's without a <removed> the User typed there:
   * nothing from there on was written, for the edit to be refused (#2356).
   */
  droppedTypedTag?: true;
  /**
   * In a passage shown with names, the text's own words: its paragraphs with no name in a text
   * that names others, which are never written; or all of it, when it names none and would only
   * add lines (`onlyAside`). For the panel, when nothing else changes (#2356).
   */
  aside?: string[];
  /** The text names no paragraph, writes over none and takes none out: what it would add is only `aside`. */
  onlyAside?: true;
  /**
   * What it wrote changed a Citation, footnote or figure that was there, or added one its text
   * doesn't place (#2424): the change is refused.
   */
  notPlaced?: true;
  /**
   * What it wrote takes out the mark where a figure couldn't be calculated, which only a
   * calculated figure may take the place of (#2577): the change is refused.
   */
  takesMissingNumber?: true;
  /** What the paragraphs written had that they don't hold as it was written. */
  notes: Notes;
}

/** What a Proposal's marks and attributes hold: which it is, and the text it changes. */
const refOf = ({ id, request, target }: ProposalRef): ProposalRef =>
  target === undefined ? { id, request } : { id, request, target };

/** The marks of words a Proposal adds: always marked as AI text (`GENERATED_MARK`). */
const asAiText = (marks: Attributes): Attributes => ({ ...marks, [GENERATED_MARK]: {} });

/** Text a Proposal adds, and its marks, with no other Proposal's. */
function withoutProposals(attributes: Attributes | undefined): Attributes {
  const kept: Attributes = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    const mark = keyedMarkOf(key);
    if (mark !== PROPOSAL_INSERT_MARK && mark !== PROPOSAL_DELETE_MARK) kept[key] = value;
  }
  return kept;
}

/** The marks of the text next to where words are added: no link or code, which they aren't part of. */
function besideMarks(segment: Segment, at: number): Attributes {
  const near =
    [...segment.tokens].reverse().find((token) => token.text !== undefined && token.to <= at) ??
    segment.tokens.find((token) => token.text !== undefined && token.from >= at);
  const { link: _link, code: _code, ...marks } = withoutProposals(near?.attributes);
  return marks;
}

/** Marks `from`..`to` of a Block's text as removed by the Proposal. */
function markRemoved(element: Y.XmlElement, from: number, to: number, ref: ProposalRef): void {
  for (const child of layout(element)) {
    const start = Math.max(from, child.start);
    const end = Math.min(to, child.start + child.size);
    if (start >= end) continue;
    if (child.node instanceof Y.XmlText) {
      child.node.format(
        start - child.start,
        end - start,
        keyedFormats(child.node, PROPOSAL_DELETE_MARK, refOf(ref)),
      );
    } else {
      setProposal(child.node, { ...refOf(ref), kind: "delete" });
    }
  }
}

/**
 * The `proposal` attribute of a Block or inline node a Proposal adds or removes whole, recording
 * the text it changes: "" for one it adds, the node's `targetText` for one it removes.
 */
export const blockProposal = (
  ref: { id: string; request: string; follows?: string[] },
  kind: ProposalAttribute["kind"],
  text: string,
): ProposalAttribute => ({ ...ref, target: recordedTarget(text), kind });

/** Sets a node's `proposal` attribute. Yjs types attributes as text, but keeps any JSON value. */
export function setProposal(element: Y.XmlElement, value: ProposalAttribute): void {
  (element as unknown as Y.XmlElement<Record<string, ProposalAttribute>>).setAttribute(
    PROPOSAL_ATTRIBUTE,
    value,
  );
}

/** Puts `node` into a Block's text at `at`, splitting the text there if it must. */
export function insertNode(element: Y.XmlElement, at: number, node: Y.XmlElement): void {
  const children = layout(element);
  const inside = children.find(
    (child) => child.node instanceof Y.XmlText && child.start < at && at < child.start + child.size,
  );
  if (inside && inside.node instanceof Y.XmlText) {
    const local = at - inside.start;
    const tail: Run[] = [];
    let offset = 0;
    for (const run of inside.node.toDelta() as Run[]) {
      if (typeof run.insert !== "string") continue;
      const end = offset + run.insert.length;
      if (end > local) {
        tail.push({
          insert: run.insert.slice(Math.max(0, local - offset)),
          attributes: run.attributes ?? {},
        });
      }
      offset = end;
    }
    inside.node.delete(local, inside.size - local);
    const rest = new Y.XmlText();
    rest.applyDelta(tail.map((run) => ({ insert: run.insert, attributes: run.attributes ?? {} })));
    const index = children.indexOf(inside);
    element.insert(index + 1, [node, rest]);
    return;
  }
  element.insert(children.filter((child) => child.start + child.size <= at).length, [node]);
}

/** Puts `text` into a Block's text at `at`, with exactly these marks. */
function insertText(element: Y.XmlElement, at: number, text: string, marks: Attributes): void {
  const children = layout(element);
  const target =
    children.find(
      (child) =>
        child.node instanceof Y.XmlText && child.start < at && at <= child.start + child.size,
    ) ?? children.find((child) => child.node instanceof Y.XmlText && child.start === at);
  if (target && target.node instanceof Y.XmlText) {
    target.node.insert(at - target.start, text, { ...marks });
    return;
  }
  const fresh = new Y.XmlText();
  fresh.insert(0, text, { ...marks });
  element.insert(children.filter((child) => child.start + child.size <= at).length, [fresh]);
}

/**
 * An inline node for new text: a Citation, formula or line break, or a
 * footnote moved, copied with its text under an id of its own, since the
 * one it was copied from stays until the User accepts.
 */
function elementOf(node: InlineNode, newId: () => string): Y.XmlElement {
  if (node.source) {
    const copy = node.source.clone();
    copy.removeAttribute(PROPOSAL_ATTRIBUTE);
    copy.setAttribute(BLOCK_ID_ATTRIBUTE, newId());
    return copy;
  }
  const element = createElement({
    type: node.name,
    attrs: withoutProposalAttribute(node.attributes),
  });
  if (node.cites) citing.set(element, node.cites);
  return element;
}

/** The selection's Citation each Citation a rewrite wrote stands for, by its id (#1933). */
const citing = new WeakMap<Y.XmlElement, string>();

/** Whether the rewrite takes the element out: it, or a Block it is in, is a change that removes it. */
function takenOut(element: Y.XmlElement): boolean {
  if (element._item?.deleted) return true;
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    if (readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "delete") return true;
  }
  return false;
}

/**
 * Each of the selection's Citations goes by its id in one place only (#1933): where it was, while
 * the rewrite keeps it there, else the first Citation the new text writes for it, which moved
 * it. Every other Citation written for it is a copy, with an id of its own.
 */
function settleCitedIds(selection: Selection, blocks: Y.XmlFragment, newId: () => string): void {
  const written = new Map<string, Y.XmlElement[]>();
  for (const block of blocks.toArray()) {
    if (!(block instanceof Y.XmlElement)) continue;
    for (const node of block.createTreeWalker(
      (each) => each instanceof Y.XmlElement && each.nodeName === CITATION_NODE,
    )) {
      const cites = node instanceof Y.XmlElement ? citing.get(node) : undefined;
      if (node instanceof Y.XmlElement && cites)
        written.set(cites, [...(written.get(cites) ?? []), node]);
    }
  }
  for (const [index, original] of selection.citedElements.entries()) {
    const id = selection.citations[index]?.[BLOCK_ID_ATTRIBUTE];
    if (typeof id !== "string") continue;
    const moved = takenOut(original);
    for (const [at, copy] of (written.get(id) ?? []).entries()) {
      const own = copy.getAttribute(BLOCK_ID_ATTRIBUTE);
      if (moved && at === 0) {
        if (own !== id) copy.setAttribute(BLOCK_ID_ATTRIBUTE, id);
      } else if (own === id) copy.setAttribute(BLOCK_ID_ATTRIBUTE, newId());
    }
  }
}

/** An inline node the Proposal adds. */
function nodeElement(node: InlineNode, ref: ProposalRef, newId: () => string): Y.XmlElement {
  const element = elementOf(node, newId);
  setProposal(element, { ...refOf(ref), kind: "insert" });
  return element;
}

function withoutProposalAttribute(attributes: Attributes): Attributes {
  const { [PROPOSAL_ATTRIBUTE]: _proposal, ...rest } = attributes;
  return rest;
}

const sameMarks = (a: Attributes, b: Attributes) => JSON.stringify(a) === JSON.stringify(b);

const LOOK_MARKS = ["bold", "italic", "strike"] as const;

/**
 * Words as the model wrote them: bold, italic and strikethrough exactly as it gave them, whatever
 * the words they replace had; but code, which holds no other look, stays as it is (#2362).
 */
function withLook(marks: Attributes, look: Look): Attributes {
  if (INLINE_CODE_MARK in marks) return marks;
  const own = { ...marks };
  for (const name of LOOK_MARKS) {
    if (look[name]) own[name] = {};
    else delete own[name];
  }
  return own;
}

/**
 * Adds the new tokens at `at` in a Block's text, as the Proposal's words:
 * with their own marks (an Answer's), or else with `marks`.
 */
function insertTokens(
  element: Y.XmlElement,
  at: number,
  tokens: readonly NewToken[],
  marks: Attributes,
  ref: ProposalRef,
  newId: () => string,
): void {
  const inserted = refOf(ref);
  let position = at;
  let words = "";
  let wordMarks = marks;
  // A check marks a sentence's words, never the space at their edge: a space written with the
  // marks of the words it replaces would keep an earlier check's mark that no check takes off (#3466).
  const worded = (token: NewToken) => token.node === undefined && /\S/.test(token.text ?? "");
  const firstWord = tokens.findIndex(worded);
  const lastWord = tokens.findLastIndex(worded);
  const flush = () => {
    if (words === "") return;
    insertText(element, position, words, {
      ...asAiText(wordMarks),
      [markKeyOf(PROPOSAL_INSERT_MARK, inserted.id)]: inserted,
    });
    position += words.length;
    words = "";
  };
  for (const [index, token] of tokens.entries()) {
    if (token.node) {
      flush();
      insertNode(element, position, nodeElement(token.node, ref, newId));
      position += 1;
      continue;
    }
    const given = token.look ? withLook(token.marks ?? marks, token.look) : (token.marks ?? marks);
    const edge = index < firstWord || index > lastWord;
    const own = edge ? withoutCheck(given) : given;
    if (!sameMarks(own, wordMarks)) flush();
    wordMarks = own;
    words += token.text ?? "";
  }
  flush();
}

const withoutCheck = (marks: Attributes): Attributes =>
  Object.fromEntries(
    Object.entries(marks).filter(([key]) => keyedMarkOf(key) !== CLAIM_CHECK_MARK),
  );

/** A new paragraph or heading holding these tokens, with these attributes. */
function textBlockOf(
  tokens: readonly NewToken[],
  newId: () => string,
  type = "paragraph",
  attrs: Attributes = {},
): Y.XmlElement {
  const block = createElement({ type, attrs });
  const children: (Y.XmlElement | Y.XmlText)[] = [];
  let runs: Run[] = [];
  const flush = () => {
    if (runs.length === 0) return;
    const text = new Y.XmlText();
    text.applyDelta(runs.map((run) => ({ insert: run.insert, attributes: run.attributes ?? {} })));
    children.push(text);
    runs = [];
  };
  for (const token of tokens) {
    if (token.node) {
      flush();
      children.push(elementOf(token.node, newId));
      continue;
    }
    const marks = asAiText(token.marks ?? {});
    const last = runs.at(-1);
    if (last && sameMarks(last.attributes ?? {}, marks)) last.insert += token.text ?? "";
    else runs.push({ insert: token.text ?? "", attributes: marks });
  }
  flush();
  block.insert(0, children);
  return block;
}

/** A new paragraph, as the Proposal's whole Block, holding these tokens. */
function paragraphOf(
  tokens: readonly NewToken[],
  ref: ProposalRef,
  newId: () => string,
): Y.XmlElement {
  return textBlockOf(tokens, newId, "paragraph", {
    [PROPOSAL_ATTRIBUTE]: { ...refOf(ref), kind: "insert" } satisfies ProposalAttribute,
  });
}

/** The element a removed paragraph takes with it: the list item, list or quote that holds only it. */
function removedWith(element: Y.XmlElement): Y.XmlElement {
  let current = element;
  let parent = current.parent;
  while (parent instanceof Y.XmlElement && WRAPPERS.has(parent.nodeName) && parent.length === 1) {
    current = parent;
    parent = current.parent;
  }
  return current;
}

/**
 * Blocks to remove, with each list or quote they empty removed whole in their
 * place, so that accepting the Proposals leaves no empty list behind, which
 * the editor would drop beyond Undo's reach. In the order they come.
 */
function wholeWrappers(removed: readonly Y.XmlElement[]): Y.XmlElement[] {
  let units = [...removed];
  for (let changed = true; changed; ) {
    changed = false;
    for (const unit of units) {
      const parent = unit.parent;
      if (!(parent instanceof Y.XmlElement) || !WRAPPERS.has(parent.nodeName)) continue;
      const children = parent.toArray().filter((child) => child instanceof Y.XmlElement);
      if (!children.every((child) => units.includes(child))) continue;
      units = [...units.filter((each) => !children.includes(each)), parent];
      changed = true;
      break;
    }
  }
  const order = (unit: Y.XmlElement) => removed.findIndex((each) => isInside(each, unit));
  return units.sort((a, b) => order(a) - order(b));
}

/** Whether `element` is `container` or inside it. */
function isInside(element: Y.XmlElement, container: Y.XmlElement): boolean {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    if (at === container) return true;
  }
  return false;
}

/** Adds `elements` after `anchor`, in its parent. */
function addAfter(anchor: Y.XmlElement, elements: Y.XmlElement[]): void {
  addBeside(anchor, elements, "after");
}

/** Adds `elements` just after or just before `anchor`, in its parent. */
function addBeside(anchor: Y.XmlElement, elements: Y.XmlElement[], side: "after" | "before"): void {
  const parent = anchor.parent;
  if (!(parent instanceof Y.XmlElement || parent instanceof Y.XmlFragment)) return;
  const index = parent.toArray().indexOf(anchor);
  parent.insert(side === "after" ? index + 1 : index, elements);
}

/** The list item, list or quote a Block sits in, as far out as they go; with `tables`, a table too. */
function outermost(element: Y.XmlElement, tables = false): Y.XmlElement {
  let current = element;
  while (
    current.parent instanceof Y.XmlElement &&
    (WRAPPERS.has(current.parent.nodeName) || (tables && TABLE_PARTS.has(current.parent.nodeName)))
  ) {
    current = current.parent;
  }
  return current;
}

function addTable(
  place: Place,
  table: NonNullable<NewParagraph["table"]>,
  ref: ProposalRef,
  newId: () => string,
): Y.XmlElement {
  const element = createElement({ type: "table" });
  element.insert(
    0,
    table.rows.map((cells, index) => {
      const row = createElement({ type: "tableRow" });
      row.insert(
        0,
        cells.map((tokens, column) => {
          const align = table.align[column];
          const cell = createElement({
            type: index === 0 ? "tableHeader" : "tableCell",
            attrs: { colspan: 1, rowspan: 1, ...(align && { align }) },
          });
          cell.insert(0, [textBlockOf(tokens, newId)]);
          return cell;
        }),
      );
      return row;
    }),
  );
  setProposal(element, { ...refOf(ref), kind: "insert" });
  addBeside(outermost(place.element, true), [element], place.side);
  return element;
}

/** Where a new Block goes: next to a paragraph, heading or table, which is of this kind. */
interface Place {
  element: Y.XmlElement;
  kind: BlockKind | "table";
  side: "after" | "before";
}

/**
 * Adds a new Block of `kind` holding `tokens`, as a Proposal of its own, at
 * `place`: a list item into the list the place is in, when it is of that
 * list's kind, or else in a list of its own; a plain paragraph beside a plain
 * one; anything else beside the list or quote the place is in. Returns its
 * paragraph or heading, where the next new Block goes.
 */
function addBlock(
  place: Place,
  kind: BlockKind,
  tokens: readonly NewToken[],
  ref: ProposalRef,
  newId: () => string,
): Y.XmlElement {
  const proposal: ProposalAttribute = { ...refOf(ref), kind: "insert" };
  const heading = kind.startsWith("heading:");
  const text = textBlockOf(
    tokens,
    newId,
    heading ? "heading" : "paragraph",
    heading ? { level: Number(kind.slice("heading:".length)) } : {},
  );
  const listType = kind === "bullet" ? "bulletList" : kind === "numbered" ? "orderedList" : null;
  const item = place.element.parent;
  if (
    listType &&
    item instanceof Y.XmlElement &&
    item.nodeName === "listItem" &&
    item.parent instanceof Y.XmlElement &&
    item.parent.nodeName === listType
  ) {
    const added = createElement({ type: "listItem" });
    setProposal(added, proposal);
    added.insert(0, [text]);
    addBeside(item, [added], place.side);
    return text;
  }
  if (kind === "paragraph" && place.kind === "paragraph") {
    setProposal(text, proposal);
    addBeside(place.element, [text], place.side);
    return text;
  }
  let block = text;
  if (listType) {
    const added = createElement({ type: "listItem" });
    added.insert(0, [text]);
    block = createElement({ type: listType });
    block.insert(0, [added]);
  } else if (kind === "quote") {
    block = createElement({ type: "blockquote" });
    block.insert(0, [text]);
  }
  setProposal(block, proposal);
  addBeside(outermost(place.element), [block], place.side);
  return text;
}

/** The Citation a token is, by its marker (or by what it cites, in an Answer); null for any other token. */
function markerOf(token: { key: string }): string | null {
  const prefix = keyOf.citation(0).slice(0, -1);
  if (!token.key.startsWith(prefix)) return null;
  return token.key.slice(prefix.length).replace(/\*$/, "");
}

/** A run of kept tokens between two changes that joins them: only spaces and a few signs or letters. */
function joinsAcross(tokens: readonly OldToken[]) {
  return (from: number, to: number) => {
    const kept = tokens.slice(from, to);
    if (kept.some((token) => token.node)) return false;
    return (
      kept
        .map((token) => token.text ?? "")
        .join("")
        .replace(/\s+/g, "").length <= JOINED_CHARS
    );
  };
}

/** What a Proposal that removes these tokens records as the text it changes. */
const targetOf = (tokens: readonly OldToken[]) => tokens.map((token) => token.target).join("");

/** The Citations Proposals remove and add, by marker, to count those removed and added back nowhere. */
interface CitationNotes {
  removed: Set<string>;
  added: Set<string>;
  /** Characters: what the old text loses, what the new text has that the old hadn't, and all the new text. */
  characters: { removed: number; added: number; written: number };
}

const notesOf = (): CitationNotes => ({
  removed: new Set(),
  added: new Set(),
  characters: { removed: 0, added: 0, written: 0 },
});

const lengthOf = (tokens: readonly { text?: string }[]) =>
  tokens.reduce((sum, token) => sum + (token.text?.length ?? 1), 0);

const noteCitation = (into: Set<string>, token: { key: string }) => {
  const marker = markerOf(token);
  if (marker) into.add(marker);
};

const droppedOf = (notes: CitationNotes) =>
  [...notes.removed].filter((marker) => !notes.added.has(marker)).length;

/**
 * About 40% or more of the paragraph's words changed: written anew, read as
 * one change, before and after whole, never old and new words interleaved.
 * Words only added keep the rest as it was, read word by word.
 */
function rewritten(steps: readonly Step[], old: readonly OldToken[]) {
  const isWord = (text: string | undefined) => text === undefined || !/^\s+$/.test(text);
  let kept = 0;
  let at = 0;
  for (const step of steps) {
    if (step === "insert") continue;
    if (step === "equal" && isWord(old[at]?.text)) kept++;
    at++;
  }
  const words = old.filter((token) => isWord(token.text)).length;
  return words > 0 && words - kept >= words * REWRITTEN_SHARE;
}

/**
 * Writes the changes from a segment's tokens to `written`, each place that
 * changed a Proposal of its own (`next`, given the text it changes), from the
 * end, so the places read before each are still right. A whole heading that
 * changed at all, or a whole paragraph written anew, is one change.
 */
function writeHunks(
  segment: Segment,
  written: readonly NewToken[],
  next: (target: string) => ProposalRef,
  newId: () => string,
  notes: CitationNotes,
): void {
  // Once the reply gives words a look, a word that only changed its look is a change.
  const looked = written.some((token) => token.look);
  const tokens = looked ? withoutLookOnCode(segment.tokens, written) : written;
  const steps = diffSteps(
    segment.tokens.map((token) =>
      looked ? lookedKey(token.key, token.text, lookOf(token.attributes)) : token.key,
    ),
    tokens.map((token) =>
      looked ? lookedKey(token.key, token.text, token.look ?? {}) : token.key,
    ),
    undefined,
    keepsLaterOf(segment.tokens),
  );
  let hunks = hunksOf(steps, joinsAcross(segment.tokens));
  if (
    segment.whole &&
    hunks.length > 0 &&
    (segment.kind.startsWith("heading:") || rewritten(steps, segment.tokens))
  ) {
    hunks = [{ oldFrom: 0, oldTo: segment.tokens.length, newFrom: 0, newTo: tokens.length }];
  }
  const refs = hunks.map((hunk) => next(targetOf(segment.tokens.slice(hunk.oldFrom, hunk.oldTo))));
  for (let at = hunks.length - 1; at >= 0; at--) {
    const hunk = hunks[at] as (typeof hunks)[number];
    const ref = refs[at] as ProposalRef;
    const removed = segment.tokens.slice(hunk.oldFrom, hunk.oldTo);
    const added = tokens.slice(hunk.newFrom, hunk.newTo);
    const end = removed.at(-1)?.to ?? segment.tokens[hunk.oldFrom]?.from ?? segment.end;
    const firstWords = removed.find((token) => token.text !== undefined);
    const marks = firstWords ? withoutProposals(firstWords.attributes) : besideMarks(segment, end);
    insertTokens(segment.element, end, added, marks, ref, newId);
    if (removed.length > 0) markRemoved(segment.element, removed[0]?.from ?? end, end, ref);
    for (const token of removed) noteCitation(notes.removed, token);
    for (const token of added) noteCitation(notes.added, token);
    notes.characters.removed += lengthOf(removed);
    notes.characters.added += lengthOf(added);
  }
}

/**
 * Spaces alike in their marks keep the place they always had. Otherwise a space with the marks of
 * the removed word beside it is inside the span being cut, and goes with it; when both are, or
 * neither, the plainer stays. No old token holds a Proposal's marks (`tokensIn`).
 */
function keepsLaterOf(old: readonly OldToken[]): KeepsLater {
  const marks = (at: number) => old[at]?.attributes ?? {};
  const count = (at: number) => Object.keys(marks(at)).length;
  return (early, late) => {
    if (sameMarks(marks(early), marks(late))) return false;
    const earlyCut = sameMarks(marks(early), marks(early + 1));
    const lateCut = sameMarks(marks(late), marks(late - 1));
    return earlyCut === lateCut ? count(early) > count(late) : earlyCut;
  };
}

/**
 * The reply's words with no look where they keep words that are code: code holds no other look,
 * so a word the reply only made bold, italic or struck there is no change (#2362).
 */
function withoutLookOnCode(old: readonly OldToken[], tokens: readonly NewToken[]): NewToken[] {
  const steps = diffSteps(
    old.map((token) => token.key),
    tokens.map((token) => token.key),
  );
  const kept = [...tokens];
  let from = 0;
  let to = 0;
  for (const step of steps) {
    const was = old[from];
    const now = kept[to];
    if (step === "equal" && now?.look && was?.attributes && INLINE_CODE_MARK in was.attributes) {
      kept[to] = { ...now, look: {} };
    }
    if (step !== "insert") from++;
    if (step !== "delete") to++;
  }
  return kept;
}

/** A Proposal maker: each new Proposal of `request`, recording the text it changes, in order. */
function proposalsOf(request: string, newId: () => string) {
  const proposals: ProposalRef[] = [];
  const next = (target: string): ProposalRef => {
    const ref = { id: newId(), request, target: recordedTarget(target) };
    proposals.push(ref);
    return ref;
  };
  return { proposals, next };
}

const HAN = /^\p{Script=Han}+$/u;

/**
 * The words of a run, for telling how alike two runs are: no spaces or
 * punctuation, any case. Chinese runs count by pairs of characters, as any two
 * Chinese paragraphs share many single ones.
 */
function wordsOf(tokens: readonly { key: string; text?: string }[]): string[] {
  const words: string[] = [];
  let run: string[] = [];
  const endRun = () => {
    if (run.length === 1) words.push(run[0] ?? "");
    for (let index = 1; index < run.length; index++) words.push(`${run[index - 1]}${run[index]}`);
    run = [];
  };
  for (const token of tokens) {
    if (token.text !== undefined && HAN.test(token.text)) {
      run.push(...token.text);
      continue;
    }
    endRun();
    if (token.text === undefined) words.push(token.key.replace(/\*$/, ""));
    else if (/[\p{L}\p{N}]/u.test(token.text)) words.push(token.text.toLowerCase());
  }
  endRun();
  return words;
}

/** The share of `old`'s words that `next` has: 1 when `next` says all of it, in whatever shape. */
function covered(
  old: readonly { key: string; text?: string }[],
  next: readonly { key: string; text?: string }[],
): number {
  const a = wordsOf(old);
  if (a.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const word of wordsOf(next)) counts.set(word, (counts.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of a) {
    const left = counts.get(word) ?? 0;
    if (left === 0) continue;
    shared++;
    counts.set(word, left - 1);
  }
  return shared / a.length;
}

/** How alike two runs of words are, from 0 to 1: the share of their words they have in common. */
function likeness(old: readonly OldToken[], next: readonly NewToken[]): number {
  const a = wordsOf(old);
  const b = wordsOf(next);
  if (a.length + b.length === 0) return 1;
  const counts = new Map<string, number>();
  for (const word of a) counts.set(word, (counts.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of b) {
    const left = counts.get(word) ?? 0;
    if (left === 0) continue;
    shared++;
    counts.set(word, left - 1);
  }
  return (2 * shared) / (a.length + b.length);
}

/** How alike a paragraph of unknown kind must be to one of the selection's to pair with it. */
const UNKNOWN_KIND_LIKENESS = 0.3;

/**
 * How alike a new paragraph is to one of the selection's as a place to go: as `likeness`, but a
 * paragraph of unknown kind reads as a heading only when most of its words are the heading's. A
 * reply of one plain new sentence has no mark because it needs none, so "Working hours are
 * flexible." is no rewrite of the heading "Hours" (#2180).
 */
function placeLikeness(segment: Segment, paragraph: NewParagraph): number {
  if (
    paragraph.kind === null &&
    segment.kind.startsWith("heading:") &&
    covered(paragraph.tokens, segment.tokens) < MOST_OF_IT
  ) {
    return 0;
  }
  return likeness(segment.tokens, paragraph.tokens);
}
/**
 * How alike a new list item must be to one of the selection's to be its new
 * version: less, and the old one is removed and the new one added (DESIGN.md,
 * AI edits), so a bullet on a degree never reads as turning into one on a job.
 */
const COUNTERPART_LIKENESS = 0.25;
const LIST_ITEMS: ReadonlySet<BlockKind> = new Set(["bullet", "numbered"]);

const SCRIPTS: readonly [string, RegExp][] = [
  ["cjk", /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ["hangul", /\p{Script=Hangul}/u],
  ["latin", /\p{Script=Latin}/u],
  ["cyrillic", /\p{Script=Cyrillic}/u],
  ["greek", /\p{Script=Greek}/u],
  ["arabic", /\p{Script=Arabic}/u],
  ["hebrew", /\p{Script=Hebrew}/u],
];

function scriptOf(tokens: readonly { text?: string }[]): string | null {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    for (const letter of token.text?.match(/\p{L}/gu) ?? []) {
      const script = SCRIPTS.find(([, pattern]) => pattern.test(letter))?.[0] ?? "other";
      counts.set(script, (counts.get(script) ?? 0) + 1);
    }
  }
  let most: string | null = null;
  for (const [script, count] of counts)
    if (most === null || count > (counts.get(most) ?? 0)) most = script;
  return most;
}

/**
 * Whether a new paragraph can be the selection's paragraph written again. A
 * paragraph or heading in its place can, however reworded; a list item, one
 * of a list of separate things, only when close to it, or when the whole text
 * is being translated, since a translation shares no words with it.
 */
function counterpart(segment: Segment, alike: number, translating: boolean): boolean {
  return !LIST_ITEMS.has(segment.kind) || alike >= COUNTERPART_LIKENESS || translating;
}

/**
 * The selection's paragraphs left unpaired that new paragraphs in the same
 * place stand in for, between the same two pairs: one for one when there are
 * as many of each, else those the new ones share any words with, most alike
 * first. An edit that keeps what it left out still takes these out, so an
 * item reworded or replaced is never there twice. With `readsAs`, in a reply
 * that has left paragraphs out, a new one's place says nothing: only those it
 * reads as (#2333).
 */
function replacedIn(
  between: readonly Segment[],
  held: readonly NewParagraph[],
  paired: readonly (number | null)[],
  readsAs: ((segment: Segment, paragraph: NewParagraph) => boolean) | null = null,
): Segment[] {
  const replaced: Segment[] = [];
  let oldFrom = 0;
  let newFrom = 0;
  const gap = (oldTo: number, newTo: number) => {
    const olds = between.slice(oldFrom, oldTo);
    const news = held.slice(newFrom, newTo);
    // A table made of a list or paragraphs says them all in one: it stands in for each it covers.
    for (const paragraph of news) {
      if (!paragraph.table) continue;
      for (const segment of olds) {
        if (covered(segment.tokens, paragraph.tokens) >= NEARLY_ALL) replaced.push(segment);
      }
    }
    if (!readsAs && olds.length === news.length) {
      replaced.push(...olds);
      return;
    }
    const alike = olds
      .flatMap((segment, i) =>
        news.map((paragraph, j) => ({ i, j, alike: placeLikeness(segment, paragraph) })),
      )
      .filter(({ i, j, alike }) =>
        readsAs ? readsAs(olds[i] as Segment, news[j] as NewParagraph) : alike > 0,
      )
      .sort((a, b) => b.alike - a.alike);
    const usedOld = new Set<number>();
    const usedNew = new Set<number>();
    for (const { i, j } of alike) {
      if (usedOld.has(i) || usedNew.has(j)) continue;
      usedOld.add(i);
      usedNew.add(j);
      replaced.push(olds[i] as Segment);
    }
  };
  for (const [j, pair] of paired.entries()) {
    if (pair === null || pair === undefined) continue;
    gap(pair, j);
    oldFrom = pair + 1;
    newFrom = j + 1;
  }
  gap(between.length, held.length);
  return replaced;
}

/** How alike a new paragraph of unknown kind must be to one of the selection's to take its kind. */
const MOVED_LIKENESS = 0.5;
/**
 * How much more like one of the selection's paragraphs than like any other a new one of a reply
 * that leaves some out must be to take its place: a new line on the pattern of several (a cost,
 * a term) is as like each of them, and is added beside them (#2333).
 */
const CLEARLY_MORE = 0.1;
/**
 * How much of a paragraph the reply leaves out another must say for it to go unmarked, moved or
 * made into a table: nearly all of its words, so a new line that only reads like it takes nothing (#2180).
 */
const NEARLY_ALL = 0.9;

/**
 * The fewest words with which a new line says, by its words alone, which paragraph it rewrites: a
 * shorter one, such as "Changed to:" or "Done.", may have only words of a paragraph and name none.
 */
const TELLING_WORDS = 4;

/** The share of the words only one paragraph has that a new one must say, or be made of, to read as it by likeness. */
const HALF_ITS_OWN = 0.5;

/**
 * A word with a digit or a Chinese numeral, or a number written out: an amount, a date, a time
 * or a number that names a line ("Room 102"). It says how much or which, not what a line is
 * about. A pair of Chinese characters with a numeral in it is one ("月三", "十元").
 */
const isAmount = (word: string) =>
  /[\d零〇一二三四五六七八九十百千万亿两]/u.test(word) ||
  /^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)(?:-[a-z]+)?$/.test(
    word,
  );

/**
 * Whether a new paragraph says the same words as `segment` but other numbers: "Room 103 is
 * booked." for "Room 102 is booked.", "2026 revenue…" for "2025 revenue…". Whether it rewrites
 * that line or is a new one beside it can't be told, so a reply without names over several
 * paragraphs adds it (#2356).
 */
function onlyNumbersDiffer(segment: Segment, paragraph: NewParagraph): boolean {
  const old = wordsOf(segment.tokens);
  const now = wordsOf(paragraph.tokens);
  const rest = (words: readonly string[]) => words.filter((word) => !isAmount(word)).join("\n");
  return old.join("\n") !== now.join("\n") && rest(old) === rest(now);
}

/** How a text reads to compare it with another: each character, where it starts and where it ends. */
interface Reading {
  chars: string;
  at: number[];
  ends: number[];
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Words and signs as one reading compares them: any case, unless `asWritten`; each character as
 * Unicode composes it, so "résumé" typed either way reads the same; and no spaces but one where
 * a space or a line break parts two letters or digits, as it parts "now here" from "nowhere"
 * (#2589). Beside a Chinese character a space parts nothing, so "使用 Excel" reads as "使用Excel".
 * Each character of the reading keeps where its character starts and ends in the text, in UTF-16 units.
 */
function readChars(characters: Iterable<{ char: string; at: number }>, asWritten = false): Reading {
  const read: Reading = { chars: "", at: [], ends: [] };
  let last: string | null = null;
  let spaced: number | null = null;
  for (const each of characters) {
    if (/^\s+$/u.test(each.char)) {
      spaced ??= each.at;
      continue;
    }
    if (last !== null && spaced !== null && partsWords(last, each.char)) {
      read.chars += " ";
      read.at.push(spaced);
      read.ends.push(spaced + 1);
    }
    spaced = null;
    const char = (asWritten ? each.char : each.char.toLowerCase()).normalize("NFC");
    read.chars += char;
    for (let unit = 0; unit < char.length; unit++) {
      read.at.push(each.at);
      read.ends.push(each.at + each.char.length);
    }
    last = each.char;
  }
  return read;
}

/** Each character of a text as one sees it, with where it starts: positions in a Block count UTF-16 units. */
const graphemesOf = (text: string, from: number) =>
  [...GRAPHEMES.segment(text)].map(({ segment, index }) => ({ char: segment, at: from + index }));

/**
 * What a reading reads of a token. A line break parts two words on the page as a space does, and a
 * reply may write a space beside it or leave one out, so it reads as one; a Citation, a footnote
 * or a formula between two letters parts nothing (#2589).
 */
const readingOf = (token: { text?: string; node?: InlineNode }) =>
  token.text ?? (token.node?.name === BREAK ? "\n" : undefined);

/** A paragraph's words and signs as `readChars` reads them, each character where it is in its Block. */
function charsOf(tokens: readonly OldToken[], asWritten = false): Reading {
  return readChars(
    tokens.flatMap((token) => {
      const text = readingOf(token);
      return text === undefined ? [] : graphemesOf(text, token.from);
    }),
    asWritten,
  );
}

/** New text's words and signs as `charsOf` reads a paragraph's, each character where it is in that text. */
function newCharsOf(tokens: readonly NewToken[], asWritten = false): Reading {
  return readChars(
    graphemesOf(tokens.map((token) => readingOf(token) ?? "").join(""), 0),
    asWritten,
  );
}

/** A Chinese character: words run on without spaces there. */
const HAN_CHAR = /^\p{Script=Han}$/u;
/** A character that starts with a letter or a digit, its marks with it: one of a word's. */
const WORD_START = /^[\p{L}\p{N}]/u;
const HAN_START = /^\p{Script=Han}/u;
/** Two characters a space between parts into two words: of words, neither of them Chinese. */
const partsWords = (a: string, b: string) =>
  WORD_START.test(a) && WORD_START.test(b) && !HAN_START.test(a) && !HAN_START.test(b);
/** The character of a reading at `index`, whole where it takes two UTF-16 units. */
const charOf = (chars: string, index: number) => {
  const unit = chars.charCodeAt(index);
  const start = unit >= 0xdc00 && unit <= 0xdfff && index > 0 ? index - 1 : index;
  return String.fromCodePoint(chars.codePointAt(start) ?? 0x20);
};
/** A sentence or clause mark, a closing bracket or quote: it closes onto the word before it. */
const CLOSING = /^[.,;:!?…)\]}»”’"'。，、；：！？）】》」』]$/u;
/** An opening bracket or quote: the word after it starts there. */
const OPENING = /^[([{«“‘"'（【《「『]$/u;
/** Where a table's text sits: removals never leave one with no Block, so the table keeps its shape. */
const CELLS: ReadonlySet<string> = new Set(["tableCell", "tableHeader"]);

/**
 * Where a quote's words are in a paragraph, as characters of `charsOf` (#2180): the one place
 * they are, word for word and never cutting a word; null when they are nowhere, or in more than one place.
 */
function placeQuote(paragraph: Reading, quote: string): { first: number; end: number } | null {
  const places = placesOf(paragraph, quote);
  const [only] = places;
  return places.length === 1 && only !== undefined
    ? { first: only, end: only + quote.length }
    : null;
}

/**
 * Every place a quote's words are in a paragraph, word for word, never cutting a word or a
 * character: "draft" isn't in "drafts", nor "किताब" in "किताबें", nor "👍" in "👍🏽".
 */
function placesOf(paragraph: Reading, quote: string): number[] {
  if (quote === "") return [];
  const places: number[] = [];
  for (
    let at = paragraph.chars.indexOf(quote);
    at >= 0;
    at = paragraph.chars.indexOf(quote, at + 1)
  ) {
    const end = at + quote.length;
    const runsOn = (inside: number, outside: number) => {
      const [before, after] = inside < outside ? [inside, outside] : [outside, inside];
      return (
        // One character's UTF-16 units share its start; a quote's edge between them cuts it.
        paragraph.at[before] === paragraph.at[after] ||
        (paragraph.ends[before] === paragraph.at[after] &&
          partsWords(charOf(paragraph.chars, inside), charOf(paragraph.chars, outside)))
      );
    };
    if (at > 0 && runsOn(at, at - 1)) continue;
    if (end < paragraph.chars.length && runsOn(end - 1, end)) continue;
    places.push(at);
  }
  return places;
}

/**
 * The kind of a new paragraph the model wrote no mark for: that of the
 * selection's paragraph it is most like, when it is that paragraph moved;
 * else a plain paragraph's.
 */
function kindByLikeness(segments: readonly Segment[], paragraph: NewParagraph): BlockKind {
  let found: BlockKind = "paragraph";
  let best = MOVED_LIKENESS;
  for (const segment of segments) {
    const alike = placeLikeness(segment, paragraph);
    if (alike >= best) {
      best = alike;
      found = segment.kind;
    }
  }
  return found;
}

/**
 * Which of the selection's paragraphs each of the model's is, in order: the
 * pairing with the most pairs of the same kind of Block, the more alike the
 * better, so that a paragraph the new text moves is added where it now goes
 * rather than written into whatever paragraph held that place. One of
 * unknown kind pairs with any. Null: a new paragraph, paired with none.
 */
function pairUp(
  segments: readonly Segment[],
  paragraphs: readonly NewParagraph[],
  translating: boolean,
  may: (segment: Segment, paragraph: NewParagraph) => boolean = () => true,
): (number | null)[] {
  const weight = (i: number, j: number): number | null => {
    const segment = segments[i] as Segment;
    const paragraph = paragraphs[j] as NewParagraph;
    if (paragraph.kind !== null && paragraph.kind !== segment.kind) return null;
    const alike = placeLikeness(segment, paragraph);
    // Of unknown kind, only a paragraph like it can take a Block's place.
    if (paragraph.kind === null && alike < UNKNOWN_KIND_LIKENESS) return null;
    if (!counterpart(segment, alike, translating) || !may(segment, paragraph)) return null;
    return 1 + 2 * alike;
  };
  return bestPairing(segments.length, paragraphs.length, weight);
}

/**
 * Which row each column pairs with, in order (null: none), for the most `weight` in all; a
 * weight of null: those two can't pair.
 */
function bestPairing(
  rows: number,
  columns: number,
  weight: (row: number, column: number) => number | null,
): (number | null)[] {
  const weights = new Float64Array(rows * columns);
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < columns; j++) weights[i * columns + j] = weight(i, j) ?? Number.NaN;
  }
  const pairOf = (i: number, j: number) => weights[i * columns + j] ?? Number.NaN;
  // best[i][j]: the most the rows from i and the columns from j can pair for.
  const best = new Float64Array((rows + 1) * (columns + 1));
  const at = (i: number, j: number) => best[i * (columns + 1) + j] ?? 0;
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      const pair = pairOf(i, j);
      best[i * (columns + 1) + j] = Math.max(
        at(i + 1, j),
        at(i, j + 1),
        Number.isNaN(pair) ? Number.NEGATIVE_INFINITY : pair + at(i + 1, j + 1),
      );
    }
  }
  // From the start, pairing whenever that is as good as anything else: a tie pairs in order.
  const paired: (number | null)[] = new Array<number | null>(columns).fill(null);
  const TIE = 1e-9;
  let i = 0;
  let j = 0;
  while (i < rows && j < columns) {
    const pair = pairOf(i, j);
    if (!Number.isNaN(pair) && pair + at(i + 1, j + 1) >= at(i, j) - TIE) {
      paired[j] = i;
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j) - TIE) i++;
    else j++;
  }
  return paired;
}

/**
 * Writes the model's `text` for the selection as Proposals of `request`.
 * Each of its paragraphs pairs with the selection's paragraph it is (see
 * `pairUp`) and is compared with it word by word, so a heading stays a
 * heading and a list item a list item; a paragraph that pairs with none is a
 * new Block of its kind where it goes in the new text; and a paragraph of the
 * selection with none goes (its whole Block, if all of it was selected).
 * `fresh`: Citations whose check came out differently now, by marker, with
 * their new attributes: one the text keeps is replaced by the checked copy.
 * Call it in a Yjs transaction.
 */
export function proposeRewrite(
  selection: Selection,
  text: string,
  request: string,
  newId: () => string,
  fresh: ReadonlyMap<number, Attributes> = new Map(),
  {
    named = false,
    removesOnly = false,
    oneForOne = false,
  }: { named?: boolean; removesOnly?: boolean; oneForOne?: boolean } = {},
): Written {
  const rewrite = createRewriteStream(selection, request, newId, () => fresh, {
    named,
    removesOnly,
    oneForOne,
  });
  rewrite.write(text, true);
  rewrite.finish();
  const written = rewrite.written();
  return rewrite.unplaced() === null ? written : { ...written, notPlaced: true };
}

/** A <removed> tag as the User may type it, in any of the shapes a model writes the mark. */
const TYPED_TAG = /<\/?removed(?=[\s/>])[^<>]*?\/?>/gi;

const typedTagsIn = (tokens: readonly { text?: string }[]) =>
  tokens
    .map((token) => token.text ?? "")
    .join("")
    .match(TYPED_TAG)?.length ?? 0;

/** Paragraphs' names among a line's words, not escaped as the passage shows one the User typed. */
const NAMES_IN_WORDS = /(?<!\\)¶(?:\d+|\+)/g;

/** A line of plain words, as a model talks: no table, list item, heading or quote. */
const isPlain = (paragraph: NewParagraph) =>
  !paragraph.table &&
  !paragraph.asOther &&
  (paragraph.kind === null || paragraph.kind === "paragraph");

/** A paragraph's words as written, without its inline nodes. */
const plainWords = (tokens: readonly { text?: string }[]) =>
  tokens
    .map((token) => token.text ?? "")
    .join("")
    .trim();

/** How many of the selection's paragraphs a new one may pass over to pair with one much like it: those it passes go. */
const LOOKAHEAD = 2;

/** Where the next of the new text's paragraphs goes: anew over this paragraph of the selection, or after this one. */
export type RewritePlace = { over: Y.XmlElement } | { after: Y.XmlElement };

/**
 * `proposeRewrite`, as the model's text comes in (#202): each paragraph is
 * written once it is finished and its place is known, and nothing written
 * is written again, so nothing moves under the User. A paragraph much like
 * one of the selection's a little further on pairs with it at once, and those
 * it passes over go. Any other waits for the next that is (or the end), and
 * those between are paired as `pairUp` pairs them, so a section added in the
 * middle is added, not written over the one after it, and one moved up is
 * added where it now goes. When two are like none of the selection's before
 * any is much like one (a translation), each pairs in order as it comes.
 * With `leftOut: "keep"` the text may leave paragraphs out, and a paragraph it
 * doesn't name is never written over or taken out (#2333): a new one pairs by
 * its place only between two the text pairs with, or in a text that rewrites
 * every paragraph, known once it ends; else only with one it reads as
 * (`readsAs`), and otherwise it is added. `finish` takes out the selection's
 * paragraphs the text never reached, or with `leftOut: "keep"` keeps them
 * unless the text quotes them between <removed> and </removed> (#2180); a request stopped before leaves them. Call each in a
 * Yjs transaction on the document `selection` was read from.
 *
 * With `named`, the passage was shown with its paragraphs' names (`Selection.named`), and a text
 * that names any of its paragraphs says which paragraph each of its own replaces (#2356): each is
 * written into the paragraph it names, one named after a later one moves there, and one named ¶+
 * is new, after the one before it in the text or, first, before the next it names. A plain line
 * with no name is the text's own words (`aside`), never written; a table, list item or heading
 * with none is new. A paragraph it doesn't name is never written over or taken out, nor counted
 * as left out: only a quote takes one out. A name twice, one the passage hasn't, or one with no
 * words after it is `misnamed`: nothing more is written, for the edit to be refused. A text that
 * names none is paired as above, and is `onlyAside` when it would only add plain lines. Which
 * way a text is read is told by its first paragraph that has a name or reads much like one of the
 * selection's; nothing is written before it. A rewrite that leaves out a <removed> the
 * User typed is `droppedTypedTag`, refused too.
 */
export function createRewriteStream(
  selection: Selection,
  request: string,
  newId: () => string,
  fresh: (text: string) => ReadonlyMap<number, Attributes>,
  {
    leftOut: onLeftOut = "remove",
    named = false,
    removesOnly = false,
    addsNothing = false,
    oneForOne = false,
  }: {
    leftOut?: "keep" | "remove";
    named?: boolean;
    /** The request asks only for text to go (#2356). */
    removesOnly?: boolean;
    /** The task adds no paragraph (Shorten, Improve): a plain line that says none of the selection's words is the model's talk (#2333). */
    addsNothing?: boolean;
    /**
     * The selection is the one paragraph an agent named for its change: the text's first
     * paragraph is its new words, whatever they say, unless the text makes it another kind of
     * Block; the rest follow it (#3970). A list item too, however unlike: the name says which
     * item, where `counterpart` would take it out and add the new one after it.
     */
    oneForOne?: boolean;
  } = {},
) {
  const { proposals, next } = proposalsOf(request, newId);
  const notes = notesOf();
  // Only the paragraphs the model was shown: an empty one between two isn't in its text.
  const segments = selection.segments.filter((segment) => segment.shown);
  const blocks = segments[0]?.element.doc?.getXmlFragment(MIND_CONTENT_FIELD);
  const citingBefore = blocks && splitCiting(blocks, request);
  /** The text may leave paragraphs out, which stay: where a new one stands may say nothing of which it is (#2333). */
  const keeps = onLeftOut === "keep";
  const wordsIn = segments.map((segment) => new Set(wordsOf(segment.tokens)));
  /** Each paragraph's words that none of the selection's others has. */
  const ownWords = new Map(
    segments.map((segment, index) => [
      segment,
      new Set(
        [...(wordsIn[index] ?? [])].filter((word) =>
          wordsIn.every((words, other) => other === index || !words.has(word)),
        ),
      ),
    ]),
  );
  const indexOf = new Map(segments.map((segment, index) => [segment, index]));
  /** Over one paragraph, a new line that differs from it only in its numbers can only mean that one. */
  const numbersOnly = (segment: Segment, paragraph: NewParagraph) =>
    segments.length > 1 && onlyNumbersDiffer(segment, paragraph);
  const sameAs = segments.map((segment) => charsOf(segment.tokens).chars);
  /** As `sameAs`, in its case: a line written again in capitals is another line (#2589). */
  const asWritten = segments.map((segment) => charsOf(segment.tokens, true).chars);
  /**
   * How alike a new paragraph is to each of the selection's, whether it says words of that one's
   * own, what share of them (1 for one with none) and what share of its own words they are, how
   * much of it is that one's words, and how many words it has.
   */
  const nearness = new WeakMap<
    NewParagraph,
    {
      alike: number[];
      own: boolean[];
      ownShare: number[];
      ofOwn: number[];
      cover: number[];
      words: number;
    }
  >();
  const nearnessOf = (paragraph: NewParagraph) => {
    const known = nearness.get(paragraph);
    if (known) return known;
    const words = wordsOf(paragraph.tokens);
    const telling = new Set(words.filter((word) => !isAmount(word)));
    const ownSaid = segments.map((segment) => {
      const own = [...(ownWords.get(segment) ?? [])].filter((word) => !isAmount(word));
      return { said: own.filter((word) => telling.has(word)).length, of: own.length };
    });
    const found = {
      alike: segments.map((segment) => placeLikeness(segment, paragraph)),
      own: segments.map((segment) => words.some((word) => ownWords.get(segment)?.has(word))),
      ownShare: ownSaid.map(({ said, of }) => (of === 0 ? 1 : said / of)),
      ofOwn: ownSaid.map(({ said }) => (telling.size === 0 ? 0 : said / telling.size)),
      cover: segments.map((segment) => covered(paragraph.tokens, segment.tokens)),
      words: words.length,
    };
    nearness.set(paragraph, found);
    return found;
  };
  /**
   * Says more than half of the words only this paragraph has, or is made at least half of them,
   * amounts left out of both (Chinese words as pairs of characters, as `wordsOf` reads them).
   */
  const saysItsOwn = (segment: Segment, paragraph: NewParagraph) => {
    const { ownShare, ofOwn } = nearnessOf(paragraph);
    const index = indexOf.get(segment) ?? -1;
    return (ownShare[index] ?? 0) > HALF_ITS_OWN || (ofOwn[index] ?? 0) >= HALF_ITS_OWN;
  };
  /** Says more than half of the words only this paragraph has, amounts left out. */
  const saysMostOfItsOwn = (segment: Segment, paragraph: NewParagraph) =>
    (nearnessOf(paragraph).ownShare[indexOf.get(segment) ?? -1] ?? 0) > HALF_ITS_OWN;
  /**
   * Whether anything can say a new paragraph is this one of the selection's rather than one added
   * beside it: it has words no other has, amounts left out; the new one reads as it, word for
   * word; or, `renamed`, it is the selection's first and the text rewrites the paragraph after it
   * too, as a rename does (#2333). One with none, each of its words also in another's, can't be
   * told from a line added there, however alike, or however much of it the line says (#2356,
   * #2589). Every rule that lets a new paragraph take one of the selection's places, or read as
   * one moved, asks this first.
   */
  const mayTakePlace = (segment: Segment, paragraph: NewParagraph, renamed = false) => {
    const index = indexOf.get(segment) ?? -1;
    return (
      (renamed && index === 0) ||
      [...(ownWords.get(segment) ?? [])].some((word) => !isAmount(word)) ||
      newCharsOf(paragraph.tokens, true).chars === asWritten[index]
    );
  };
  /** Says under half of the words of every one of the selection's paragraphs, and reads like none. */
  const saysNothingOfTheirs = (paragraph: NewParagraph) => {
    const { cover, alike } = nearnessOf(paragraph);
    return cover.every((each) => each < MOST_OF_IT) && alike.every((each) => each < MOVED_LIKENESS);
  };
  /** Much like one of the selection's paragraphs, whichever it is. */
  const resembles = (paragraph: NewParagraph) =>
    nearnessOf(paragraph).alike.some((alike) => alike >= MOVED_LIKENESS);
  /**
   * A new paragraph reads as this one of the selection's: much like it, and clearly more like it
   * than like any other of whatever kind (a line more like a bullet than a paragraph is no
   * rewrite of the paragraph); or, as a summary of it is, made of nearly all its words and of no
   * other's, in at least `TELLING_WORDS` of them (#2333). One that would `standIn` for a Block
   * of another kind, which it can't pair with, must also say no word only another paragraph has:
   * a summary, or a table, that names several takes none of them out. Read as it by likeness, it
   * must also say more than half of the words only that one has, or be at least half made of them,
   * as a short summary of a long paragraph is, amounts left out of both: a new line on the others'
   * pattern shares their shape and maybe an amount, not what they are about. "网费每月30元。"
   * shares only "费每" and "30" with "水费每月30元。" (#2356). A name is checked against likeness
   * alone (`ownWords: false`): refusing fails closed.
   */
  const readsAs = (
    segment: Segment,
    paragraph: NewParagraph,
    {
      standIn = false,
      least = MOVED_LIKENESS,
      ownWords: saysOwn = true,
    }: { standIn?: boolean; least?: number; ownWords?: boolean } = {},
  ) => {
    if (saysOwn && !mayTakePlace(segment, paragraph)) return false;
    const { alike, own, cover, words } = nearnessOf(paragraph);
    const index = indexOf.get(segment) ?? -1;
    const mine = alike[index] ?? 0;
    const rivals = (beaten: (at: number) => boolean) =>
      segments.every(
        (_, at) =>
          at === index ||
          // Two that read the same lose nothing whichever of them it takes.
          sameAs[at] === sameAs[index] ||
          (beaten(at) && (!standIn || own[at] !== true)),
      );
    return (
      (mine >= least &&
        (!saysOwn || saysItsOwn(segment, paragraph)) &&
        rivals((at) => (alike[at] ?? 0) <= mine - CLEARLY_MORE)) ||
      (words >= TELLING_WORDS &&
        (cover[index] ?? 0) >= NEARLY_ALL &&
        rivals((at) => (cover[at] ?? 0) < NEARLY_ALL))
    );
  };
  const first = segments[0];
  let place: Place | null = first
    ? { element: first.element, kind: first.kind, side: "before" }
    : null;
  /** The selection's next paragraph not yet paired or gone. */
  let at = 0;
  /** How many of the new text's paragraphs are taken: written, or held. */
  let taken = 0;
  /** Paragraphs like none of the selection's, waiting for their place. */
  const held: NewParagraph[] = [];
  /** A paragraph much like one of the selection's was paired: the text is mostly kept. */
  let anchored = false;
  /** How many of the new text's paragraphs were paired with the selection's. */
  let pairedSoFar = 0;
  /** Each new paragraph the text wrote in a paragraph's place, with that paragraph. */
  const inPlaceOf: { segment: Segment; paragraph: NewParagraph }[] = [];
  /** A new paragraph was written, paired or added: where the next goes follows it. */
  let placedAny = false;
  /** Paragraphs like none of the selection's at all, before any was much like one. */
  let unlike = 0;
  /** Two were like none: the text is written anew, and each pairs in order. */
  let anew = false;
  const kept: Segment[] = [];
  /** Kept paragraphs a quote took words out of: the text spoke of them, so none is left out. */
  const quotedOutOf = new Set<Segment>();
  /** Of the selection's paragraphs, those new ones stand in for: they go, even when left-out ones are kept. */
  const replaced = new Set<Segment>();
  /** The new text's finished paragraphs so far. */
  let seen: readonly NewParagraph[] = [];
  const selectionScript = scriptOf(segments.flatMap((segment) => segment.tokens));
  /** Most of the new text's paragraphs are in another script than the selection: a translation. */
  const translating = () => {
    const scripts = seen.map((paragraph) => scriptOf(paragraph.tokens)).filter((each) => each);
    const other = scripts.filter((script) => script !== selectionScript).length;
    return selectionScript !== null && other * 2 > scripts.length;
  };
  /** A finished paragraph reads as a table's rows but makes none: nothing more is written. */
  let unmade = false;
  const notesWritten = noNotes();
  /** The text names the paragraph each of its own replaces: null until its first paragraph is read. */
  let byName: boolean | null = named ? null : false;
  /** The selection's paragraphs the text names, by index. */
  const namedSoFar = new Set<number>();
  /** Those it names with their words as they were, which it leaves as they are. */
  const unchangedNamed = new Set<Segment>();
  /** The last of the selection's paragraphs written in its place: one named before it has moved. */
  let lastInPlace = -1;
  /** New paragraphs before any the text names: they go just before the first it names. */
  const comingFirst: NewParagraph[] = [];
  /** Where the next new paragraph the text names as following one of the selection's goes: after those before it. */
  const following = new Map<Segment, Place>();
  let misnamed = false;
  let droppedTypedTag = false;
  const aside: string[] = [];
  let onlyAside = false;
  /** Finished paragraphs before any that names or reads as one of the selection's: none is written until one does, or the text ends. */
  let waiting: NewParagraph[] = [];
  let waited = false;
  /** The name of the paragraph being written now. */
  let writingName: ParagraphName | undefined;

  /** `skipping`: the paragraphs were passed over to pair a later one, so a paragraph written in their stead offsets them. */
  const remove = (gone: readonly Segment[], skipping = false) => {
    const blocks: Y.XmlElement[] = [];
    const strike = (segment: Segment) =>
      markRemoved(segment.element, segment.start, segment.end, next(targetOf(segment.tokens)));
    for (const segment of gone) {
      if (segment.whole) {
        blocks.push(removedWith(segment.element));
        if (skipping) skippedWhole++;
        else removedWhole++;
      } else strike(segment);
      for (const token of segment.tokens) noteCitation(notes.removed, token);
      notes.characters.removed += lengthOf(segment.tokens);
    }
    const units = wholeWrappers(blocks);
    for (const removed of units) {
      // A table cell left with no Block is dropped by the editor beyond Undo's reach (#2180):
      // what it holds keeps its shape, and its text is struck.
      const cell = removed.parent;
      const empties =
        cell instanceof Y.XmlElement &&
        CELLS.has(cell.nodeName) &&
        cell.toArray().every((child) => !(child instanceof Y.XmlElement) || units.includes(child));
      if (empties) {
        for (const segment of gone) if (isInside(segment.element, removed)) strike(segment);
        continue;
      }
      setProposal(removed, { ...refOf(next(targetText(removed))), kind: "delete" });
    }
  };

  /** The selection's paragraphs before `to` not paired go, or are kept. */
  const removeUpTo = (to: number, skipping = false) => {
    const passed = segments.slice(at, to).filter((segment) => segment.tokens.length > 0);
    if (onLeftOut === "keep") {
      remove(
        passed.filter((segment) => replaced.has(segment)),
        skipping,
      );
      kept.push(...passed.filter((segment) => !replaced.has(segment)));
    } else remove(passed, skipping);
    at = Math.max(at, to);
  };

  /** The paragraphs the finished text quotes between <removed> and </removed>, each by its words (#2180). */
  let quotes: { text: string; chars: string }[] = [];
  /** Quotes that are in none of the paragraphs it left out, word for word: nothing was taken out for them. */
  const unplaced: string[] = [];
  /** Characters of the selection's paragraphs the text quotes as taken out. */
  let quotedOut = 0;
  /** Paragraphs taken out whole, by a quote or because the text never reached them. */
  let removedWhole = 0;
  /** Paragraphs passed over to pair a later one: a translation's paragraph can pair past its own. */
  let skippedWhole = 0;
  /** Paragraphs added anew: a left-out paragraph much like one of them was moved there. */
  const addedAnew: NewParagraph[] = [];
  /** The selection's paragraphs the text wrote over or moved, each with its new words as a quote is compared. */
  const writtenOver = new Map<Segment, Reading>();

  const pairWith = (paragraph: NewParagraph, index: number) => {
    const segment = segments[index];
    if (!segment || droppedTypedTag) return;
    // A new line that differs from this one only in its numbers is added, paired by likeness or by place.
    if (keeps && numbersOnly(segment, paragraph)) {
      addNew(paragraph);
      return;
    }
    if (dropsTypedTag(segment, paragraph)) {
      droppedTypedTag = true;
      return;
    }
    addNotes(notesWritten, paragraph.notes);
    notes.characters.written += lengthOf(paragraph.tokens);
    removeUpTo(index, true);
    writtenOver.set(segment, newCharsOf(paragraph.tokens));
    writeHunks(segment, paragraph.tokens, next, newId, notes);
    place = { element: segment.element, kind: segment.kind, side: "after" };
    at = index + 1;
    pairedSoFar++;
    placedAny = true;
    inPlaceOf.push({ segment, paragraph });
  };

  /** A line of a reply to a task that adds nothing, which says none of the passage's words: the model's own talk, kept out of the Note. */
  const setAside = (paragraph: NewParagraph) => {
    if (!addsNothing || !isPlain(paragraph) || !saysNothingOfTheirs(paragraph)) return false;
    aside.push(plainWords(paragraph.tokens));
    return true;
  };

  const addNew = (paragraph: NewParagraph) => {
    if (setAside(paragraph)) return;
    if (!place) return;
    placedAny = true;
    addedAnew.push(paragraph);
    addNotes(notesWritten, paragraph.notes);
    for (const token of paragraph.tokens) noteCitation(notes.added, token);
    notes.characters.added += lengthOf(paragraph.tokens);
    notes.characters.written += lengthOf(paragraph.tokens);
    if (paragraph.table) {
      place = {
        element: addTable(place, paragraph.table, next(""), newId),
        kind: "table",
        side: "after",
      };
      return;
    }
    const kind = paragraph.kind ?? kindByLikeness(segments, paragraph);
    const added = addBlock(place, kind, paragraph.tokens, next(""), newId);
    place = { element: added, kind, side: "after" };
  };

  /**
   * The paragraphs held, written: paired with the selection's from `at` to `to` as `pairUp`
   * pairs them. `bounded`: the text pairs a paragraph with the selection's at `to` next.
   */
  const writeHeld = (to: number, bounded = false, next?: NewParagraph) => {
    const from = at;
    const between = segments.slice(from, to);
    const whole = translating();
    const renamed =
      from === 0 && next !== undefined && newCharsOf(next.tokens, true).chars !== asWritten[to];
    // Where the text may leave paragraphs out, a paragraph it doesn't name is never written over
    // (#2333). A place says which paragraph a new one is only in a stretch of as many new ones as
    // old, each written as their kind. Between two places the text holds, where it pairs with
    // the selection's paragraphs or starts as the selection does, that is one in the place of
    // one that says more than half of that one's own words (at the start, or is made at least half
    // of them, as a short summary is: between two lines the text keeps, a new line that repeats
    // part of one is as likely an addition, #2589), or several each more than half like
    // the one in its place, since a stray line such as "Changed to:" beside a new one names none,
    // and a new line on the pattern of the two around it says nothing of the one between (#2356). After the last (a partial text stops early, so
    // its end holds no place), each must also say in its words which it is: `TELLING_WORDS` of
    // them, somewhat like it and clearly more than like any other. So does a text that rewrites
    // every paragraph, none of its own much like one of the selection's (a translation). Any
    // other pairs only with one it reads as, and is added when it reads as none.
    const byTheirPlace =
      held.length === between.length &&
      held.every((paragraph) => !paragraph.asOther) &&
      (bounded
        ? held.length === 1
          ? mayTakePlace(between[0] as Segment, held[0] as NewParagraph, renamed) &&
            (from === 0 ? saysItsOwn : saysMostOfItsOwn)(
              between[0] as Segment,
              held[0] as NewParagraph,
            )
          : held.every(
              (paragraph, index) =>
                mayTakePlace(between[index] as Segment, paragraph, renamed) &&
                placeLikeness(between[index] as Segment, paragraph) > MOVED_LIKENESS,
            )
        : held.every(
            (paragraph, index) =>
              nearnessOf(paragraph).words >= TELLING_WORDS &&
              readsAs(between[index] as Segment, paragraph, { least: COUNTERPART_LIKENESS }),
          ));
    const rewritesAll =
      keeps &&
      pairedSoFar === 0 &&
      from === 0 &&
      held.length === segments.length &&
      !seen.some(resembles);
    const placed = !keeps || byTheirPlace || rewritesAll;
    // As many new paragraphs as old ones between two that held their place: each rewrites its own.
    const inPlace =
      placed &&
      between.length === held.length &&
      held.every((paragraph, index) => {
        const segment = between[index];
        return (
          segment !== undefined &&
          (paragraph.kind === null || paragraph.kind === segment.kind) &&
          counterpart(segment, likeness(segment.tokens, paragraph.tokens), whole)
        );
      });
    const paired = inPlace
      ? held.map((_, index) => index)
      : pairUp(
          between,
          held,
          whole,
          placed ? undefined : (segment, paragraph) => readsAs(segment, paragraph),
        );
    // A new Block in the place of one of its own kind, in a stretch its place says, takes that
    // one's place, as an item about something else does between two kept items (#1028). A Block
    // of another kind takes a paragraph's place by its place only in a text that rewrites every
    // paragraph: a heading or a table between two kept ones is new text.
    const takesPlace = (segment: Segment, paragraph: NewParagraph) =>
      (byTheirPlace &&
        paragraph.kind === segment.kind &&
        between.indexOf(segment) === held.indexOf(paragraph)) ||
      (!paragraph.table && readsAs(segment, paragraph, { standIn: true }));
    const byPlace = !keeps || rewritesAll;
    const standsIn = replacedIn(between, held, paired, byPlace ? null : takesPlace);
    const rewritten = new Set([
      ...standsIn,
      ...paired.flatMap((pair) => (pair === null || pair === undefined ? [] : [between[pair]])),
    ]);
    // What takes the place of the User's paragraphs keeps each <removed> they typed there (#2356).
    if (
      typedTagsIn([...rewritten].flatMap((segment) => segment?.tokens ?? [])) >
      typedTagsIn(held.flatMap((paragraph) => paragraph.tokens))
    ) {
      droppedTypedTag = true;
      held.length = 0;
      return;
    }
    for (const segment of standsIn) replaced.add(segment);
    // Nothing written yet: what is added goes before the paragraph the text pairs with next, or
    // with none, after the selection's last, never in place of the first.
    if (keeps && !placed && !placedAny) {
      const anchor = bounded ? segments[to] : segments.at(-1);
      if (anchor)
        place = { element: anchor.element, kind: anchor.kind, side: bounded ? "before" : "after" };
    }
    // A line that only fills a place, beside lines that clearly rewrite others, is talk where a
    // paragraph the text dropped stood; with none beside it, it is the paragraph's own new text.
    const rewrites = (index: number) => {
      const pair = paired[index];
      const segment = pair === null || pair === undefined ? undefined : between[pair];
      const paragraph = held[index];
      return !!segment && !!paragraph && placeLikeness(segment, paragraph) >= MOVED_LIKENESS;
    };
    const nextSegment = next === undefined ? undefined : segments[to];
    const someRewrite =
      held.some((_, index) => rewrites(index)) ||
      (!!next && !!nextSegment && placeLikeness(nextSegment, next) >= MOVED_LIKENESS);
    for (const [index, paragraph] of held.entries()) {
      if (droppedTypedTag) break;
      const pair = paired[index];
      if (pair === null || pair === undefined) addNew(paragraph);
      else if (!(someRewrite && !rewrites(index) && setAside(paragraph))) {
        pairWith(paragraph, from + pair);
      }
    }
    held.length = 0;
  };

  /** The selection's paragraph from `at` most like `paragraph`, when much like it; else null. */
  const muchLike = (paragraph: NewParagraph): number | null => {
    let best: number | null = null;
    let most = MOVED_LIKENESS;
    for (let index = at; index < segments.length; index++) {
      const segment = segments[index] as Segment;
      if (paragraph.kind !== null && paragraph.kind !== segment.kind) continue;
      const alike = placeLikeness(segment, paragraph);
      if (alike > most || (best === null && alike === most)) {
        best = index;
        most = alike;
      }
    }
    return best;
  };

  const take = (paragraph: NewParagraph) => {
    const near = muchLike(paragraph);
    // Much like several on their pattern, it reads as none of them in particular (#2333).
    const like =
      near !== null && keeps && !readsAs(segments[near] as Segment, paragraph) ? null : near;
    if (like !== null && like - at <= LOOKAHEAD + held.length) {
      writeHeld(like, true, paragraph);
      pairWith(paragraph, like);
      anchored = true;
      return;
    }
    held.push(paragraph);
    if (near === null && !anchored) unlike++;
    // Where paragraphs may be left out, whether the text is written anew is known only at its end.
    if (unlike >= 2 && !keeps) anew = true;
    if (at >= segments.length) writeHeld(at);
    else if (anew) writeHeld(Math.min(segments.length, at + held.length + LOOKAHEAD));
  };

  /**
   * Whether a rewrite of `segment` leaves out a <removed> the User typed there, which the passage
   * showed escaped: Claude Haiku 5.5 rewrote one as a quoted word when asked to be formal (#2356).
   */
  const dropsTypedTag = (segment: Segment, paragraph: NewParagraph) =>
    typedTagsIn(paragraph.tokens) < typedTagsIn(segment.tokens);

  /**
   * A name the paragraph's own words contradict: they read clearly more as another paragraph the
   * text hasn't named than as the one it names. A model can miscount (Claude Haiku 5.5 named ¶7
   * for a rewrite of ¶6, #2356), and that paragraph would be written over; this refuses, and pairs
   * nothing.
   */
  const namesAnother = (paragraph: NewParagraph, index: number): boolean =>
    segments.some(
      (other, at) =>
        at !== index &&
        !namedSoFar.has(at) &&
        readsAs(other, paragraph, { least: COUNTERPART_LIKENESS, ownWords: false }),
    );

  /** A heading named and written as something else: a model's own sentence about it, as "¶1 is a heading…" (#2356). */
  const headingLost = (segment: Segment, paragraph: NewParagraph) =>
    segment.kind.startsWith("heading") && !paragraph.kind?.startsWith("heading");

  /** A paragraph of a text that names the one each replaces (#2356), written where its name says. */
  const takeNamed = (paragraph: NewParagraph) => {
    // A line with no name, or one whose words name a paragraph ("¶+ after ¶7:"), is the text's own
    // words, never the Note's; a table, list item or heading with no name is new text after the
    // one before it.
    if ((paragraph.name === undefined || paragraph.namesOne) && isPlain(paragraph)) {
      const words = plainWords(paragraph.tokens);
      if (words !== "") aside.push(words);
      return;
    }
    const written = paragraph.name ?? { follows: null };
    // A name just past the last paragraph names none it could write over: the reply numbered a
    // new one (Claude Haiku 5.5 writes ¶16 for a sixteenth), which goes after the last.
    const name =
      "replaces" in written && written.replaces === segments.length + 1
        ? { follows: written.replaces }
        : written;
    const words = paragraph.tokens.some((token) => token.node || token.text?.trim());
    if ("unclear" in name) {
      misnamed = true;
      return;
    }
    const named = "replaces" in name ? name.replaces : name.follows;
    if (named === null) {
      if (!words) return;
      if (placedAny) addNew(paragraph);
      else comingFirst.push(paragraph);
      return;
    }
    const index = "follows" in name && named === segments.length + 1 ? named - 2 : named - 1;
    const segment = segments[index];
    if (!segment || !words || ("replaces" in name && namedSoFar.has(index))) {
      misnamed = true;
      return;
    }
    if ("follows" in name) {
      place = following.get(segment) ?? {
        element: segment.element,
        kind: segment.kind,
        side: "after",
      };
      for (const each of comingFirst.splice(0)) addNew(each);
      addNew(paragraph);
      if (place) following.set(segment, place);
      return;
    }
    if (namesAnother(paragraph, index) || headingLost(segment, paragraph)) {
      misnamed = true;
      return;
    }
    if (dropsTypedTag(segment, paragraph)) {
      droppedTypedTag = true;
      return;
    }
    namedSoFar.add(index);
    const moved = index < lastInPlace;
    if (!moved) place = { element: segment.element, kind: segment.kind, side: "before" };
    for (const each of comingFirst.splice(0)) addNew(each);
    if (
      !moved &&
      !paragraph.table &&
      (paragraph.kind === null || paragraph.kind === segment.kind)
    ) {
      addNotes(notesWritten, paragraph.notes);
      notes.characters.written += lengthOf(paragraph.tokens);
      const before = proposals.length;
      writeHunks(segment, paragraph.tokens, next, newId, notes);
      // Named with its words as they were, it is left as it is, and a quote may still take it out.
      if (proposals.length === before) unchangedNamed.add(segment);
      else writtenOver.set(segment, newCharsOf(paragraph.tokens));
      place = { element: segment.element, kind: segment.kind, side: "after" };
      placedAny = true;
      lastInPlace = index;
      return;
    }
    // Moved, or written as a Block of another kind: it goes where the text has it, and the paragraph it names goes.
    writtenOver.set(segment, newCharsOf(paragraph.tokens));
    addNew(paragraph);
    remove([segment]);
    if (!moved) lastInPlace = index;
  };

  const partsOf = (chosen: readonly Segment[]): LeftOutPart[] =>
    chosen.flatMap((segment) => {
      const blockId = segment.element.getAttribute(BLOCK_ID_ATTRIBUTE);
      return typeof blockId === "string"
        ? [
            {
              blockId,
              from: segment.start,
              to: segment.end,
              whole: segment.whole,
              kind: kindOf(segment.element),
            },
          ]
        : [];
    });

  /** New paragraphs that came before any the text names, when it names none: after the selection's last. */
  const placeComingFirst = () => {
    const last = segments.at(-1);
    if (comingFirst.length === 0 || !last) return;
    place = { element: last.element, kind: last.kind, side: "after" };
    for (const each of comingFirst.splice(0)) addNew(each);
  };

  /**
   * Of the paragraphs left out and kept, those the text says again were moved, and the words it
   * quotes as taken out go: a whole paragraph when the quotes say all of it, else only the words
   * quoted. A quote the text's own writing already took out is that writing's; any other that
   * isn't in one kept paragraph exactly once, or is only part of one while the text wrote the
   * same words again elsewhere, takes nothing out, and the edit is refused.
   */
  const settleLeftOut = () => {
    // A text that names its paragraphs says which moved: none it doesn't name is taken for moved.
    const said = byName ? [] : [...addedAnew];
    const moved: Segment[] = [];
    for (const segment of [...kept]) {
      const again = said.findIndex(
        (paragraph) =>
          (paragraph.kind === null || paragraph.kind === segment.kind) &&
          placeLikeness(segment, paragraph) >= MOVED_LIKENESS &&
          covered(segment.tokens, paragraph.tokens) >= NEARLY_ALL &&
          !numbersOnly(segment, paragraph) &&
          mayTakePlace(segment, paragraph),
      );
      if (again < 0) continue;
      const [movedTo] = said.splice(again, 1);
      if (movedTo) writtenOver.set(segment, newCharsOf(movedTo.tokens));
      moved.push(...kept.splice(kept.indexOf(segment), 1));
    }
    const read = new Map(segments.map((segment) => [segment, charsOf(segment.tokens)] as const));
    const stretches = new Map<Segment, { first: number; end: number; quote: string }[]>();
    const none: Reading = { chars: "", at: [], ends: [] };
    for (const quote of quotes) {
      const holds = (segment: Segment) =>
        placesOf(read.get(segment) ?? none, quote.chars).length > 0;
      const stillHolds = (segment: Segment) =>
        placesOf(writtenOver.get(segment) ?? none, quote.chars).length > 0;
      // Words a paragraph the text wrote over, moved or let go held and no longer holds are the
      // ones quoted: the same words in a kept paragraph stay (#2180).
      const dropped = segments.some(
        (segment) => !kept.includes(segment) && holds(segment) && !stillHolds(segment),
      );
      if (dropped) continue;
      const holding = kept.filter(holds);
      // A quote that is all of a paragraph is that paragraph, though its words are in others too.
      const exact = holding.filter((segment) => read.get(segment)?.chars === quote.chars);
      // Words the text wrote again as they were weren't taken out there, so which of their
      // places a part quote means can't be told.
      const writtenAgain = segments.some((segment) => holds(segment) && stillHolds(segment));
      const [target] =
        exact.length === 1 ? exact : holding.length === 1 && !writtenAgain ? holding : [];
      const place = !target
        ? null
        : exact.length === 1
          ? { first: 0, end: quote.chars.length }
          : placeQuote(read.get(target) ?? none, quote.chars);
      if (!target || !place) {
        unplaced.push(quote.text);
        continue;
      }
      stretches.set(target, [...(stretches.get(target) ?? []), { ...place, quote: quote.text }]);
    }
    const whole: Segment[] = [];
    for (const [segment, places] of stretches) {
      const { chars, at, ends } = read.get(segment) ?? { chars: "", at: [], ends: [] };
      const taken = new Array<boolean>(chars.length).fill(false);
      for (const { first, end } of places) taken.fill(true, first, end);
      // The space between two quoted stretches goes with them: they are one stretch, as a quote
      // cut at a line break is (#2589).
      for (let index = 1; index + 1 < chars.length; index++) {
        if (chars[index] === " " && taken[index - 1] && taken[index + 1]) taken[index] = true;
      }
      if (taken.every(Boolean)) {
        whole.push(segment);
        continue;
      }
      for (let first = taken.indexOf(true); first >= 0; first = taken.indexOf(true, first)) {
        let end = first;
        while (taken[end]) end++;
        const from = at[first] ?? segment.start;
        const part = partOf(segment, from, ends[end - 1] ?? from + 1);
        if (part) {
          removePart(segment, part);
          quotedOutOf.add(segment);
        } else {
          const start = first;
          unplaced.push(
            ...places
              .filter((place) => place.first < end && place.end > start)
              .map((each) => each.quote),
          );
        }
        first = end;
      }
    }
    kept.splice(0, kept.length, ...kept.filter((segment) => !whole.includes(segment)));
    for (const segment of whole) quotedOut += lengthOf(segment.tokens);
    remove([...moved, ...whole].sort((a, b) => segments.indexOf(a) - segments.indexOf(b)));
  };

  /**
   * What taking the quoted words from `quotedFrom` to `quotedTo` out of a paragraph takes (#2180):
   * those words, the Citation markers right after them, and one space beside them: the one after
   * them when nothing but a space, an opening mark or the paragraph's start is before them, or
   * the one before them at the paragraph's end or before a closing mark. Null when the words
   * start or end inside a word of text other than Chinese, hold a formula, a line break or a
   * footnote, or have a footnote right after them: the User's own words or what else would go
   * can't be told.
   */
  const partOf = (
    segment: Segment,
    quotedFrom: number,
    quotedTo: number,
  ): { from: number; to: number } | null => {
    const { tokens } = segment;
    const charAt = (position: number): string | undefined => {
      const token = tokens.find(
        (each) => each.text !== undefined && each.from <= position && position < each.to,
      );
      return token?.text?.[position - token.from];
    };
    const citation = (token: OldToken | undefined) => token?.node?.name === CITATION_NODE;
    const insideWord = (position: number) => {
      const before = charAt(position - 1);
      const after = charAt(position);
      return (
        before !== undefined &&
        after !== undefined &&
        !HAN_CHAR.test(before) &&
        !HAN_CHAR.test(after) &&
        tokens.some((each) => each.text !== undefined && each.from < position && position < each.to)
      );
    };
    if (insideWord(quotedFrom) || insideWord(quotedTo)) return null;
    const holdsNode = tokens.some(
      (each) =>
        each.text === undefined &&
        each.from >= quotedFrom &&
        each.from < quotedTo &&
        !citation(each),
    );
    if (holdsNode) return null;
    let to = quotedTo;
    for (
      let token = tokens.find((each) => each.from === to);
      token?.text === undefined && token?.node;
      token = tokens.find((each) => each.from === to)
    ) {
      if (!citation(token))
        return token.node.name === FOOTNOTE_NODE ? null : { from: quotedFrom, to };
      to = token.to;
    }
    const next = charAt(to);
    const before = charAt(quotedFrom - 1);
    const startsWord =
      before === undefined
        ? !tokens.some((each) => each.to <= quotedFrom)
        : /\s/.test(before) || OPENING.test(before);
    if (next !== undefined && /\s/.test(next)) {
      return startsWord ? { from: quotedFrom, to: to + 1 } : { from: quotedFrom, to };
    }
    const closes =
      next === undefined ? !tokens.some((each) => each.from >= to) : CLOSING.test(next);
    return closes && before !== undefined && /\s/.test(before)
      ? { from: quotedFrom - 1, to }
      : { from: quotedFrom, to };
  };

  /** Takes what `partOf` found out of a paragraph left out. */
  const removePart = (segment: Segment, { from, to }: { from: number; to: number }) => {
    const { tokens } = segment;
    const touched = tokens.filter((token) => token.to > from && token.from < to);
    const target = touched
      .map((token) =>
        token.text === undefined
          ? token.target
          : token.target.slice(
              Math.max(from, token.from) - token.from,
              Math.min(to, token.to) - token.from,
            ),
      )
      .join("");
    markRemoved(segment.element, from, to, next(target));
    for (const token of touched) noteCitation(notes.removed, token);
    const characters = touched.reduce(
      (sum, token) =>
        sum + (token.text === undefined ? 1 : Math.min(to, token.to) - Math.max(from, token.from)),
      0,
    );
    notes.characters.removed += characters;
    quotedOut += characters;
  };

  /** Runs `write`, and says whether it wrote any Proposal. */
  const wrote = (write: () => void): boolean => {
    const before = proposals.length;
    write();
    if (blocks) settleCitedIds(selection, blocks, newId);
    return proposals.length > before;
  };

  return {
    /**
     * What it wrote that changes a Citation, footnote or figure that was there, or adds one the
     * text didn't place as it was read, or more often (#2424); null when it wrote neither.
     */
    unplaced: (): Unplaced | null =>
      blocks === undefined || citingBefore === undefined
        ? { changed: {}, added: { unread: 1 } }
        : unplacedSince(citingBefore, blocks, request, placedBy(seen)),

    /**
     * The model's text so far: the paragraphs it has finished (all but the
     * last, or all of them once `done`) are written, or held until their
     * place is known. All at once, they pair as `pairUp` pairs them.
     * Returns whether any Proposal was written.
     */
    write: (text: string, done = false): boolean =>
      wrote(() => {
        if (unmade || misnamed || droppedTypedTag) return;
        const { text: said, quoted } = readRemovals(named ? unnameRemovals(text) : text, done);
        const paragraphs = newParagraphs(said, selection, fresh(said), named, true);
        if (done) quotes = quoted.flatMap((quote) => quotedRuns(quote, selection, named));
        const open = paragraphs.findIndex((paragraph) => paragraph.open);
        const finished = done
          ? paragraphs.length
          : Math.min(paragraphs.length - 1, open < 0 ? paragraphs.length : open);
        seen = paragraphs.slice(0, finished);
        if (paragraphs.slice(taken, finished).some((paragraph) => paragraph.unmade)) {
          unmade = true;
          return;
        }
        // A name written wrong says no paragraph: which one the text replaces can't be told.
        if (
          paragraphs
            .slice(taken, finished)
            .some((paragraph) => paragraph.name && "unclear" in paragraph.name)
        ) {
          misnamed = true;
          return;
        }
        // The first paragraph that names one of the selection's or reads much like one says how
        // the text is read, else a removal it names; lines before, like none ("Here is the
        // text:"), wait for it.
        if (byName === null) {
          const telling = paragraphs
            .slice(0, finished)
            .find((paragraph) => paragraph.name !== undefined || resembles(paragraph));
          if (telling) byName = telling.name !== undefined;
          else if (namesRemoval(text)) byName = true;
          else if (done) byName = false;
          else {
            waiting = paragraphs.slice(0, finished);
            waited ||= finished > 0;
            return;
          }
        }
        if (byName) {
          for (; taken < finished && !misnamed && !droppedTypedTag; taken++) {
            const paragraph = paragraphs[taken];
            if (paragraph) takeNamed(paragraph);
          }
          writingName = paragraphs[finished]?.name;
          return;
        }
        if (oneForOne) {
          for (; taken < finished; taken++) {
            const paragraph = paragraphs[taken];
            const segment = segments[0];
            if (!paragraph) continue;
            const sameKind =
              segment !== undefined &&
              !paragraph.table &&
              (paragraph.kind === null || paragraph.kind === segment.kind);
            if (taken === 0 && sameKind) pairWith(paragraph, 0);
            // After a list item, a paragraph that names no kind is the next item.
            else if (
              segment &&
              LIST_ITEMS.has(segment.kind) &&
              paragraph.kind === null &&
              !paragraph.table
            )
              addNew({ ...paragraph, kind: segment.kind });
            else addNew(paragraph);
          }
          return;
        }
        // A text written at once pairs all at once; one held for a name pairs as it came.
        if (done && taken === 0 && !waited) {
          held.push(...paragraphs);
          taken = paragraphs.length;
        }
        for (; taken < finished; taken++) {
          const paragraph = paragraphs[taken];
          if (paragraph) take(paragraph);
        }
        if (done) writeHeld(segments.length);
      }),

    /**
     * Stopped: the paragraphs held are written, each into the selection's
     * next one when much like it, else as a new Block where the text has got
     * to. Nothing the model never reached goes, so none of the selection's
     * paragraphs is removed.
     */
    stop: (): boolean =>
      wrote(() => {
        if (misnamed || droppedTypedTag) return;
        if (byName === null) {
          byName = false;
          for (const paragraph of waiting.slice(taken)) take(paragraph);
        }
        placeComingFirst();
        for (const paragraph of held) {
          const segment = segments[at];
          const alike =
            segment !== undefined &&
            (paragraph.kind === null || paragraph.kind === segment.kind) &&
            !dropsTypedTag(segment, paragraph) &&
            (keeps
              ? readsAs(segment, paragraph)
              : placeLikeness(segment, paragraph) >= MOVED_LIKENESS);
          if (!alike) {
            addNew(paragraph);
            continue;
          }
          addNotes(notesWritten, paragraph.notes);
          notes.characters.written += lengthOf(paragraph.tokens);
          writeHunks(segment, paragraph.tokens, next, newId, notes);
          place = { element: segment.element, kind: segment.kind, side: "after" };
          at += 1;
        }
        held.length = 0;
      }),

    /** The model is done: the selection's paragraphs it never reached go, and those it quotes as taken out. */
    finish: (): boolean =>
      wrote(() => {
        if (unmade || misnamed || droppedTypedTag) return;
        if (byName) {
          placeComingFirst();
          kept.push(
            ...segments.filter(
              (segment, index) =>
                (!namedSoFar.has(index) || unchangedNamed.has(segment)) &&
                segment.tokens.length > 0,
            ),
          );
        } else {
          writeHeld(segments.length);
          removeUpTo(segments.length);
        }
        settleLeftOut();
        // A task that adds nothing, whose every line is talk, writes nothing.
        if (addsNothing && aside.length > 0 && proposals.length === 0) onlyAside = true;
        // Shown names, a text that names none, writes in no paragraph's place, quotes none and
        // would add only plain lines is talking: "I found no typos." is its words, never the
        // Note's (#2356).
        const talks =
          named &&
          byName === false &&
          pairedSoFar === 0 &&
          replaced.size === 0 &&
          quotes.length === 0 &&
          notes.characters.removed === 0 &&
          addedAnew.length > 0 &&
          addedAnew.every(isPlain);
        if (talks) {
          onlyAside = true;
          aside.push(...addedAnew.map((paragraph) => plainWords(paragraph.tokens)));
        }
        // Asked only to take text out, a text that names none and writes in paragraphs' places
        // without saying their own words is talking too: a removal never writes mostly new text,
        // so "The sentence isn't in the passage." is its words, never the Note's (#2356).
        const talksOverRemoval =
          !talks &&
          removesOnly &&
          named &&
          byName === false &&
          quotes.length === 0 &&
          inPlaceOf.length > 0 &&
          inPlaceOf.every(
            ({ segment, paragraph }) => isPlain(paragraph) && !saysItsOwn(segment, paragraph),
          ) &&
          addedAnew.every(isPlain);
        if (talksOverRemoval) {
          onlyAside = true;
          aside.push(
            ...[...inPlaceOf.map(({ paragraph }) => paragraph), ...addedAnew].map((paragraph) =>
              plainWords(paragraph.tokens),
            ),
          );
        }
      }),

    /** The Proposals written so far. */
    written: (): Written => {
      const droppedRepeats = seen.flatMap((paragraph) => paragraph.droppedRepeats ?? []);
      return {
        proposals: [...proposals],
        droppedCitations: droppedOf(notes),
        ...(droppedRepeats.length > 0 && { droppedRepeats }),
        ...(unmade && { unmadeTable: true }),
        ...(unplaced.length > 0 && { unplaced: [...unplaced] }),
        ...(misnamed && { misnamed: true }),
        ...(droppedTypedTag && { droppedTypedTag: true }),
        ...(aside.length > 0 && { aside: [...aside] }),
        ...(onlyAside && { onlyAside: true }),
        notes: { ...notesWritten },
      };
    },

    /**
     * The selection's paragraphs the finished `text` quotes whole between <removed> and
     * </removed>, word for word, in one quote or in several that together cover it, as
     * `settleLeftOut` takes it out, each with its place in the selection and its words: what a typed
     * request's removal check asks about.
     */
    wholeQuotes: (text: string): { place: number; words: string }[] => {
      const { quoted } = readRemovals(named ? unnameRemovals(text) : text, true);
      const runs = quoted.flatMap((quote) => quotedRuns(quote, selection, named));
      const whole = segments.filter((segment) => {
        const read = charsOf(segment.tokens);
        if (read.chars === "") return false;
        const taken = new Array<boolean>(read.chars.length).fill(false);
        for (const run of runs) {
          const place = placeQuote(read, run.chars);
          if (place) taken.fill(true, place.first, place.end);
        }
        for (let index = 1; index + 1 < taken.length; index++) {
          if (read.chars[index] === " " && taken[index - 1] && taken[index + 1])
            taken[index] = true;
        }
        return taken.every(Boolean);
      });
      return whole
        .map((segment) => ({ place: segments.indexOf(segment), words: plainWords(segment.tokens) }))
        .filter(({ words }) => words !== "");
    },

    /** Characters removed: not those it quotes as taken out, nor those it left out, which stay. */
    extent: () => ({
      mapped: mapsOnto(notes.characters.written - notes.characters.added, notes.characters.written),
      removed: notes.characters.removed - quotedOut,
      added: notes.characters.added,
      removedWhole: removedWhole + Math.max(0, skippedWhole - addedAnew.length),
    }),

    /**
     * The paragraphs the text left out and are kept; none for a text that names its own, which
     * leaves the others as they are, nor for one that only quotes what goes (#2356).
     */
    leftOut: (): LeftOutPart[] =>
      partsOf(
        byName || seen.length === 0 ? [] : kept.filter((segment) => !quotedOutOf.has(segment)),
      ),

    /** The paragraphs a text that names its own didn't name or quote, which stay as they were. */
    unnamed: (): LeftOutPart[] =>
      partsOf(
        byName
          ? kept.filter((segment) => !quotedOutOf.has(segment) && !unchangedNamed.has(segment))
          : [],
      ),

    /** Where the next paragraph goes; null with no place for any. */
    writingAt(): RewritePlace | null {
      if (byName) {
        const index = writingName && "replaces" in writingName ? writingName.replaces - 1 : -1;
        const over = segments[index];
        if (over && !namedSoFar.has(index)) return { over: over.element };
        return placedAny && place ? { after: place.element } : null;
      }
      const ahead = segments[at];
      if (ahead) return { over: ahead.element };
      return place ? { after: place.element } : null;
    },
  };
}

export type RewriteStream = ReturnType<typeof createRewriteStream>;

/**
 * Adds `text` under the selection, as new paragraphs after the top-level
 * Block it ends in, each a Proposal of `request`. Markers in it are dropped:
 * nothing it says was checked. Call it in a Yjs transaction.
 */
export function proposeAfter(
  blocks: Y.XmlFragment,
  selection: Selection,
  text: string,
  request: string,
  newId: () => string,
): Written {
  const last = selection.segments.at(-1)?.element;
  let top: Y.XmlElement | null = last ?? null;
  while (top && top.parent instanceof Y.XmlElement) top = top.parent;
  if (!top || top.parent !== blocks)
    return { proposals: [], droppedCitations: 0, notes: noNotes() };
  const { proposals, next } = proposalsOf(request, newId);
  const paragraphs = text
    .replace(/\s*\[\^?\d+\]/g, "")
    .split(/\n[ \t]*\n+/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "");
  const added = paragraphs.map((paragraph) =>
    paragraphOf(
      splitWords(paragraph).map((word) => ({ key: keyOf.text(word), text: word })),
      next(""),
      newId,
    ),
  );
  addAfter(top, added);
  return { proposals, droppedCitations: 0, notes: noNotes() };
}

// ---------------------------------------------------------------------------
// An Answer written again, over the User's version

/** What tells one Citation from another in an Answer: what it cites, not its number. */
function citedKey(attributes: Attributes): string {
  const location = attributes.location;
  return [
    attributes.documentId,
    attributes.contentHash,
    attributes.quote,
    attributes.pageFrom,
    attributes.pageTo,
    location === undefined || location === null ? "" : JSON.stringify(location),
  ]
    .map((value) => (value === undefined || value === null ? "" : String(value)))
    .join("\u0001");
}

/** How an inline node of an Answer is compared: a Citation by what it cites, a formula by its LaTeX. */
function answerNodeKey(name: string, attributes: Attributes): string {
  if (name === CITATION_NODE) return `${keyOf.citation(0).slice(0, -1)}${citedKey(attributes)}`;
  if (name === MATH) return keyOf.math(stringOf(attributes.latex));
  if (name === BREAK) return keyOf.break();
  return `\u0000n${name}${JSON.stringify(withoutProposalAttribute(attributes))}`;
}

/** The attributes that make two Blocks of a type differ, beyond their text. */
const shapeOf = (name: string, attributes: Attributes) =>
  `${name}:${[attributes.level, attributes.start, attributes.language]
    .map((value) => (value === undefined || value === null ? "" : String(value)))
    .join(",")}`;

/** What a Block with no text is, beyond its type: a formula's LaTeX, a chart's figures. */
const leafOf = (attributes: Attributes) =>
  JSON.stringify(
    Object.entries(attributes)
      .filter(
        ([key, value]) =>
          key !== BLOCK_ID_ATTRIBUTE &&
          key !== PROPOSAL_ATTRIBUTE &&
          value !== null &&
          value !== undefined,
      )
      .sort(([a], [b]) => a.localeCompare(b)),
  );

/** How a Block of the Mind is compared with one of the new Answer: its type, shape and text. */
function elementKey(element: Y.XmlElement): string {
  const attributes = element.getAttributes() as Attributes;
  if (INLINE_NODES.has(element.nodeName)) return answerNodeKey(element.nodeName, attributes);
  if (element.length === 0 && !TEXT_BLOCKS.has(element.nodeName)) {
    return `\u0003${element.nodeName}${leafOf(attributes)}`;
  }
  const inside = element
    .toArray()
    .map((child) => {
      if (child instanceof Y.XmlText) {
        return (child.toDelta() as Run[]).map((run) => stringOf(run.insert)).join("");
      }
      return child instanceof Y.XmlElement ? elementKey(child) : "";
    })
    .join("");
  return `\u0003${shapeOf(element.nodeName, attributes)}{${inside}}`;
}

/** The same, for a Block of the new Answer. */
function jsonKey(node: NodeJSON): string {
  if (node.type === "text") return node.text ?? "";
  const attributes = node.attrs ?? {};
  if (INLINE_NODES.has(node.type)) return answerNodeKey(node.type, attributes);
  if ((node.content ?? []).length === 0 && !TEXT_BLOCKS.has(node.type)) {
    return `\u0003${node.type}${leafOf(attributes)}`;
  }
  const inside = (node.content ?? []).map(jsonKey).join("");
  return `\u0003${shapeOf(node.type, attributes)}{${inside}}`;
}

/** The new Answer's inline content as tokens, its words with their own marks. */
function jsonTokens(content: readonly NodeJSON[]): NewToken[] {
  const tokens: NewToken[] = [];
  for (const node of content) {
    if (node.type === "text") {
      const marks = formattingOf(node.marks) ?? {};
      for (const word of splitWords(node.text ?? "")) {
        tokens.push({ key: keyOf.text(word), text: word, marks });
      }
      continue;
    }
    const attributes = node.attrs ?? {};
    tokens.push({
      key: answerNodeKey(node.type, attributes),
      node: { name: node.type, attributes },
    });
  }
  return tokens;
}

/** Every Citation in an element, or in the new Answer's Block, by what it cites. */
export function citationsIn(node: Y.XmlElement | NodeJSON): string[] {
  if (node instanceof Y.XmlElement) {
    if (node.nodeName === CITATION_NODE) return [citedKey(node.getAttributes() as Attributes)];
    return node
      .toArray()
      .flatMap((child) => (child instanceof Y.XmlElement ? citationsIn(child) : []));
  }
  if (node.type === CITATION_NODE) return [citedKey(node.attrs ?? {})];
  return (node.content ?? []).flatMap(citationsIn);
}

const sameShape = (element: Y.XmlElement, node: NodeJSON) =>
  element.nodeName === node.type &&
  shapeOf(element.nodeName, element.getAttributes() as Attributes) ===
    shapeOf(node.type, node.attrs ?? {});

/** Two Blocks whose words are compared one by one: paragraphs, or headings of a level. */
const comparable = (element: Y.XmlElement, node: NodeJSON) =>
  TEXT_BLOCKS.has(element.nodeName) && sameShape(element, node);

const nested = (element: Y.XmlElement, node: NodeJSON) =>
  WRAPPERS.has(element.nodeName) && sameShape(element, node);

const childBlocks = (element: Y.XmlElement) =>
  element.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);

const idOf = (element: Y.XmlElement) => stringOf(element.getAttribute(BLOCK_ID_ATTRIBUTE));

const PAIRED_WORDS = /\p{Script=Han}+|[\p{L}\p{N}]+/gu;

/**
 * The words of all the text a Block holds, in the Mind or in the new text, as `wordsOf` reads
 * them, without `splitWords`: a long Mind compares every Block with every other.
 */
function wordsIn(block: Y.XmlElement | NodeJSON): string[] {
  const texts: string[] = [];
  const visit = (node: Y.XmlElement | Y.XmlText | NodeJSON) => {
    if (node instanceof Y.XmlText) {
      for (const run of node.toDelta() as Run[]) texts.push(stringOf(run.insert));
      return;
    }
    if (!(node instanceof Y.XmlElement) && node.type === "text") {
      texts.push(node.text ?? "");
      return;
    }
    const children =
      node instanceof Y.XmlElement
        ? node
            .toArray()
            .filter((child) => child instanceof Y.XmlElement || child instanceof Y.XmlText)
        : (node.content ?? []);
    for (const child of children) visit(child);
    texts.push(" ");
  };
  visit(block);
  const words: string[] = [];
  for (const [run] of texts.join("").matchAll(PAIRED_WORDS)) {
    if (!HAN.test(run)) words.push(run.toLowerCase());
    else if (run.length === 1) words.push(run);
    else for (let at = 1; at < run.length; at++) words.push(run.slice(at - 1, at + 1));
  }
  return words;
}

function sharedIn(a: Int32Array, b: Int32Array): number {
  let shared = 0;
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const x = a[i] ?? 0;
    const y = b[j] ?? 0;
    if (x === y) shared++;
    if (x <= y) i++;
    if (y <= x) j++;
  }
  return shared;
}

/**
 * Which of `old`'s Blocks each of `content`'s is written over (null: none, it is added): the
 * pairing of the most Blocks of a kind, the more of the shorter's words the other holds the
 * better, so a paragraph made longer, split or merged pairs with the one it grew from, and one
 * the new text adds or moves never takes the place of the one after it. A list item pairs only
 * with one close to it (DESIGN.md, How a change reads).
 */
function pairBlocks(old: readonly Y.XmlElement[], content: readonly NodeJSON[]): (number | null)[] {
  const numbers = new Map<string, number>();
  const read = (name: string, attributes: Attributes, block: Y.XmlElement | NodeJSON) => {
    const words = Int32Array.from(wordsIn(block), (word) => {
      const known = numbers.get(word);
      if (known !== undefined) return known;
      numbers.set(word, numbers.size);
      return numbers.size - 1;
    }).sort();
    const pairs = TEXT_BLOCKS.has(name) || WRAPPERS.has(name);
    return { shape: pairs ? shapeOf(name, attributes) : null, words };
  };
  const olds = old.map((element) =>
    read(element.nodeName, element.getAttributes() as Attributes, element),
  );
  const news = content.map((node) => read(node.type, node.attrs ?? {}, node));
  return bestPairing(old.length, content.length, (i, j) => {
    const a = olds[i];
    const b = news[j];
    if (!a || !b || a.shape === null || a.shape !== b.shape) return null;
    const total = a.words.length + b.words.length;
    const shorter = Math.min(a.words.length, b.words.length);
    const shared = shorter === 0 ? 0 : sharedIn(a.words, b.words);
    const held = shorter === 0 ? Number(total === 0) : shared / shorter;
    const alike = total === 0 ? 1 : (2 * shared) / total;
    if (old[i]?.nodeName === "listItem" && alike < COUNTERPART_LIKENESS) return null;
    return 1 + 2 * held;
  });
}

interface BlockWriter {
  next(target: string): ProposalRef;
  newId(): string;
  notes: CitationNotes;
}

/**
 * Writes `content` over `old`, Blocks side by side in `parent`, as Proposals. Blocks that are
 * the same stay as they are. Where they differ, each new Block goes over the old one it pairs
 * with (`pairBlocks`): a paragraph or heading word by word (one change if it is mostly new), a
 * list, list item or quote Block by Block inside it. The rest are removed and added whole, each
 * new one after the old ones before it. Returns the ids of the Blocks `content` is written as.
 */
function writeBlocks(
  parent: Y.XmlElement | Y.XmlFragment,
  old: readonly Y.XmlElement[],
  content: readonly NodeJSON[],
  writer: BlockWriter,
): string[] {
  const ids: string[] = [];
  let last: Y.XmlElement | null = null;
  const keep = (element: Y.XmlElement) => {
    last = element;
    ids.push(idOf(element));
  };
  const remove = (element: Y.XmlElement) => {
    for (const key of citationsIn(element)) writer.notes.removed.add(key);
    setProposal(element, { ...refOf(writer.next(targetText(element))), kind: "delete" });
    last = element;
  };
  const add = (node: NodeJSON) => {
    for (const key of citationsIn(node)) writer.notes.added.add(key);
    const element = createElement(node);
    setProposal(element, { ...refOf(writer.next("")), kind: "insert" });
    const [first] = old;
    if (last) addAfter(last, [element]);
    else if (first) addBeside(first, [element], "before");
    else parent.insert(0, [element]);
    keep(element);
  };
  const writeOver = (element: Y.XmlElement, node: NodeJSON) => {
    const size = sizeOf(element);
    const tokens = comparable(element, node)
      ? tokensIn(element, 0, size, (child, attributes) => ({
          key: answerNodeKey(child.nodeName, attributes),
        }))
      : null;
    if (tokens) {
      const segment: Segment = {
        element,
        from: 0,
        to: size,
        whole: true,
        shown: true,
        tokens,
        start: 0,
        end: size,
        characters: size,
        kind: kindOf(element),
      };
      writeHunks(segment, jsonTokens(node.content ?? []), writer.next, writer.newId, writer.notes);
    } else if (nested(element, node)) {
      writeBlocks(element, childBlocks(element), node.content ?? [], writer);
    } else {
      remove(element);
      add(node);
      return;
    }
    keep(element);
  };
  const steps = diffSteps(old.map(elementKey), content.map(jsonKey));
  let at = 0;
  for (const hunk of hunksOf(steps, () => false)) {
    for (; at < hunk.oldFrom; at++) keep(old[at] as Y.XmlElement);
    const removed = old.slice(hunk.oldFrom, hunk.oldTo);
    const added = content.slice(hunk.newFrom, hunk.newTo);
    const paired = pairBlocks(removed, added);
    const waiting: NodeJSON[] = [];
    let from = 0;
    for (const [index, node] of added.entries()) {
      const pair = paired[index];
      if (pair === null || pair === undefined) {
        waiting.push(node);
        continue;
      }
      for (; from < pair; from++) remove(removed[from] as Y.XmlElement);
      for (const each of waiting.splice(0)) add(each);
      writeOver(removed[from] as Y.XmlElement, node);
      from++;
    }
    for (; from < removed.length; from++) remove(removed[from] as Y.XmlElement);
    for (const each of waiting) add(each);
    at = hunk.oldTo;
  }
  for (; at < old.length; at++) keep(old[at] as Y.XmlElement);
  return ids;
}

/**
 * Writes `content` (an Answer written again) over what `container` holds now, as Proposals of
 * `request` (`writeBlocks`): what the User wrote stays until they accept a change to it.
 * `container` must hold no Proposals. Call it in a Yjs transaction.
 */
export function proposeBlocks(
  container: Y.XmlElement,
  content: readonly NodeJSON[],
  request: string,
  newId: () => string,
): Written {
  const { proposals, next } = proposalsOf(request, newId);
  const notes = notesOf();
  writeBlocks(container, childBlocks(container), content, { next, newId, notes });
  return { proposals, droppedCitations: droppedOf(notes), notes: noNotes() };
}

/**
 * Writes `content` over `old`, top-level Blocks side by side in a Mind, as Proposals of
 * `request` (`writeBlocks`). Returns the ids of the top-level Blocks `content` is written as,
 * in its order. Call it in a Yjs transaction.
 */
export function proposeOver(
  blocks: Y.XmlFragment,
  old: readonly Y.XmlElement[],
  content: readonly NodeJSON[],
  request: string,
  newId: () => string,
): string[] {
  const { next } = proposalsOf(request, newId);
  return writeBlocks(blocks, old, content, { next, newId, notes: notesOf() });
}

// ---------------------------------------------------------------------------
// Making a change again

/** The Block-wide Proposal an element is in: its own `proposal` attribute, or one of a Block around it. */
function wholeProposal(element: Y.XmlElement): ProposalAttribute | null {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    const attribute = readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE));
    if (attribute) return attribute;
  }
  return null;
}

/**
 * Rejects the Proposal `id`, in the caller's Yjs transaction, and says where
 * the text it covered is now: from where it starts to the end of the last
 * word it removes, the User's words among them included, for the request to
 * be made again from that text. Null when no paragraph or heading holds
 * text of it (it only added a Block), and nothing is changed then.
 */
export function takeBackForRegenerate(
  blocks: Y.XmlFragment,
  id: string,
): { from: TextPlace; to: TextPlace } | null {
  let from: TextPlace | null = null;
  let to: TextPlace | null = null;
  const isIt = (value: unknown) => readProposalRef(value)?.id === id;
  for (const { element } of textBlocks(blocks)) {
    const blockId = stringOf(element.getAttribute(BLOCK_ID_ATTRIBUTE));
    const whole = wholeProposal(element);
    if (whole?.id === id) {
      if (whole.kind === "delete") {
        from ??= { blockId, offset: 0 };
        to = { blockId, offset: sizeOf(element) };
      }
      continue;
    }
    /** Where each part will be once the Proposal is rejected: what it adds won't be there. */
    let offset = 0;
    for (const child of layout(element)) {
      if (child.node instanceof Y.XmlText) {
        for (const run of child.node.toDelta() as Run[]) {
          const length = typeof run.insert === "string" ? run.insert.length : 1;
          const adds = isIt(markValueOf(PROPOSAL_INSERT_MARK, run.attributes));
          const removes = isIt(markValueOf(PROPOSAL_DELETE_MARK, run.attributes));
          if (adds || removes) from ??= { blockId, offset };
          if (adds) continue;
          offset += length;
          if (removes) to = { blockId, offset };
        }
        continue;
      }
      const attribute = readProposalAttribute(child.node.getAttribute(PROPOSAL_ATTRIBUTE));
      const mine = attribute?.id === id;
      if (mine) from ??= { blockId, offset };
      if (mine && attribute?.kind === "insert") continue;
      offset += 1;
      if (mine) to = { blockId, offset };
    }
  }
  if (!from) return null;
  resolveProposals(blocks, (ref) => ref.id === id, "reject");
  return { from, to: to ?? from };
}
