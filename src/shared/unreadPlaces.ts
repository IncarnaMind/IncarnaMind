/**
 * The places of a Note or a checked file whose words no check reads (#4978): what a Word import
 * keeps closed, and footnotes. One rule for the window, which walks its document, and the core,
 * which walks the Yjs one, so the card, the check record and the exported file count the same.
 */
import * as Y from "yjs";
import {
  FOOTNOTE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_ATOM_NODE,
  WORD_CHANGE_ID,
} from "../core/api";
import { claimSentenceFrame } from "./claimSentences";
import { type InlineTextPiece, nodePiece, SAYS } from "./inlineText";
import { markValueOf } from "./markKeys";
import { readProposalAttribute, readProposalRef } from "./proposals";
import { namesASource, saidIn } from "./saidIn";
import { sentenceSpans } from "./sentences";
import { type UnreadPlaceKind, unreadKindOf } from "./unreadKinds";
import { readWordAtom, showsPrompt, wordAtomInSentence } from "./wordFiles";

export interface UnreadPlace {
  kind: UnreadPlaceKind;
  /** Its position in the window's document, or its number among the places in the core. */
  at: number;
  /** The first of its words that say something, to find it by. */
  words: string;
  /** A PDF's page with no text to read (#4992), which has no words. */
  page?: number;
}

/** A node of either document: a text node is a stretch of text of the same tracked change, or of none. */
interface PlaceNode {
  name: string;
  attributes: Record<string, unknown>;
  text: string | null;
  /** What a tracked change of the Word file does to a stretch of text. */
  change?: "insert" | "delete" | undefined;
  at: number;
  children(): PlaceNode[];
}

/** What a node says, with the words a check reads for a Word atom. */
const textOf = (node: PlaceNode): string => {
  if (node.text !== null) return node.text;
  if (node.name === WORD_ATOM_NODE) return wordAtomInSentence(node.attributes) ?? "";
  return node.children().map(textOf).join("");
};

const longest = (words: readonly string[]): string =>
  words.reduce((most, each) => (each.length > most.length ? each : most), "").trim();

/** What a Block or a break of a tracked change of the Word file does; undefined for a change made in the app. */
function changeOf(attribute: unknown): "insert" | "delete" | undefined {
  const change = readProposalAttribute(attribute);
  return change?.id.startsWith(WORD_CHANGE_ID) ? change.kind : undefined;
}

const fromTheFile = (ref: unknown) => readProposalRef(ref)?.id.startsWith(WORD_CHANGE_ID);

/** `around`: the sentences a Word atom breaks, which no check reads either. */
function placeOf(node: PlaceNode, around?: string): UnreadPlace | null {
  const { name, attributes, at } = node;
  if (name !== "heading" && changeOf(attributes[PROPOSAL_ATTRIBUTE]) === "insert") {
    const words = saidIn(textOf(node));
    return words === null ? null : { kind: "change", at, words };
  }
  if (name === FOOTNOTE_NODE) {
    const text = textOf(node);
    const words = namesASource(text) ? null : saidIn(text);
    return words === null
      ? null
      : { kind: attributes.endnote === true ? "endnote" : "footnote", at, words };
  }
  const kind = unreadKindOf(name, attributes);
  if (kind === null) return null;
  if (kind === "equation" || kind === "chart" || kind === "diagram") return { kind, at, words: "" };
  const atom = readWordAtom(attributes);
  // A drawing's label is its alt text, which isn't on the page, and a note's is its number.
  const isNote = kind === "footnote" || kind === "endnote";
  const own = kind === "textBox" || isNote ? atom.text : atom.text || atom.label;
  if (showsPrompt(atom) || (isNote && namesASource(own))) return null;
  const words =
    saidIn(own) ?? (around !== undefined && saidIn(around) !== null ? own.trim() : null);
  return words === null ? null : { kind, at, words };
}

/**
 * Of a paragraph: the Word atoms whose words a check reads in the sentence around them, the sentences
 * the others break, the holes a sentence isn't asked for, and the sentences left out for a tracked
 * change, each at that; each place with its sentence's longest words to find it by.
 */
function readInSentences(children: readonly PlaceNode[]): {
  read: ReadonlySet<PlaceNode>;
  around: ReadonlyMap<PlaceNode, string>;
  holes: ReadonlyMap<PlaceNode, UnreadPlace>;
  changed: UnreadPlace[];
} {
  let end = 0;
  const placed = children.map((node) => {
    const place = { from: end, to: end + (node.text?.length ?? 1) };
    end = place.to;
    const piece: InlineTextPiece =
      node.change === "delete"
        ? { kind: "atom", shown: "", ...place }
        : node.text !== null
          ? { kind: "text", text: node.text, ...place }
          : nodePiece(node.name, node.attributes, place);
    return { node, piece };
  });
  if (
    !placed.some(
      ({ node, piece }) => node.change || (piece.kind === "atom" && (piece.word || piece.hole)),
    )
  )
    return { read: new Set(), around: new Map(), holes: new Map(), changed: [] };
  const { spans, holed, projection } = claimSentenceFrame(
    placed.map(({ piece }) => piece),
    { waitingProposals: placed.flatMap(({ node, piece }) => (node.change ? [piece] : [])) },
  );
  const wordsIn = (span: { from: number; to: number }) =>
    longest(
      placed.flatMap(({ piece }) =>
        piece.kind === "text"
          ? [
              piece.text.slice(
                Math.max(0, span.from - piece.from),
                Math.max(0, span.to - piece.from),
              ),
            ]
          : [],
      ),
    );
  const changed = spans.flatMap((span): UnreadPlace[] => {
    const change = placed.find(
      ({ node, piece }) => node.change && piece.from < span.extent && piece.to > span.from,
    );
    return !change || saidIn(span.text) === null
      ? []
      : [{ kind: "change", at: change.node.at, words: wordsIn(span) }];
  });
  const holes = new Map<PlaceNode, UnreadPlace>();
  for (const span of holed) {
    if (!SAYS.test(span.text)) continue;
    for (const { node, piece } of placed) {
      const kind = span.holes.includes(piece.from) && unreadKindOf(node.name, node.attributes);
      if (kind) holes.set(node, { kind, at: node.at, words: wordsIn(span) });
    }
  }
  const whole = sentenceSpans(projection.text);
  const read = new Set<PlaceNode>();
  const around = new Map<PlaceNode, string>();
  for (const { node, piece } of placed) {
    if (piece.kind !== "atom" || !piece.word) continue;
    if (spans.some((span) => span.from <= piece.from && span.to >= piece.to)) read.add(node);
    const start = projection.starts.indexOf(piece.from);
    const end = projection.ends.indexOf(piece.to, start) + 1;
    around.set(
      node,
      whole
        .filter((span) => span.from < end && span.to > start)
        .map((span) => projection.text.slice(span.from, span.to))
        .join("\n"),
    );
  }
  return { read, around, holes, changed };
}

/** A row is asked whole, so a value alone in its cell is read with the cells beside it. */
const isAskedWhole = (node: PlaceNode, children: readonly PlaceNode[]) =>
  node.name === "tableRow" && children.length > 1 && textOf(node).trim() !== "";

function placesIn(node: PlaceNode, inRow = false, around?: string): UnreadPlace[] {
  if (changeOf(node.attributes[PROPOSAL_ATTRIBUTE]) === "delete") return [];
  const place = placeOf(node, around);
  if (place) return [place];
  const children = node.text === null ? node.children() : [];
  if (!children.some((child) => child.text === null || child.change)) return [];
  const { read, around: broken, holes, changed } = readInSentences(children);
  const asked = inRow || isAskedWhole(node, children);
  const within = children.flatMap((child): UnreadPlace[] => {
    if (read.has(child)) return [];
    const hole = holes.get(child);
    if (hole) return [hole];
    if (asked && child.text === null) {
      const piece = nodePiece(child.name, child.attributes, { from: 0, to: 1 });
      const kind = unreadKindOf(child.name, child.attributes);
      if (piece.kind === "atom" && piece.word) return [];
      if (piece.kind === "atom" && piece.hole && kind) return [{ kind, at: child.at, words: "" }];
    }
    return placesIn(child, asked && child.name !== FOOTNOTE_NODE, broken.get(child));
  });
  // No check of a Note reads its headings, changed or not.
  return node.name === "heading" || changed.length === 0
    ? within
    : [...within, ...changed].sort((a, b) => a.at - b.at);
}

interface WindowNode {
  type: { name: string };
  attrs: Record<string, unknown>;
  text?: string | undefined;
  marks: readonly { type: { name: string }; attrs: Record<string, unknown> }[];
  forEach(visit: (child: WindowNode, offset: number, index: number) => void): void;
}

function windowNode(node: WindowNode, at: number): PlaceNode {
  return {
    name: node.type.name,
    attributes: node.attrs,
    text: node.text ?? null,
    change: node.marks.some(
      ({ type, attrs }) => type.name === PROPOSAL_DELETE_MARK && fromTheFile(attrs),
    )
      ? "delete"
      : node.marks.some(
            ({ type, attrs }) => type.name === PROPOSAL_INSERT_MARK && fromTheFile(attrs),
          )
        ? "insert"
        : undefined,
    at,
    children: () => {
      const children: PlaceNode[] = [];
      node.forEach((child, offset) => {
        children.push(windowNode(child, at + 1 + offset));
      });
      return children;
    },
  };
}

// The window reads its places after every key; a Block a change leaves alone is the same node.
const placesOfBlock = new WeakMap<WindowNode, readonly UnreadPlace[]>();

/** Words to find a place by that has none a page shows: its own Block's, or the nearest one's. */
function nearestWords(blocks: readonly WindowNode[], index: number): string {
  const near = [...blocks.slice(0, index + 1).reverse(), ...blocks.slice(index + 1)];
  for (const block of near) {
    const words: string[] = [];
    const collect = (node: WindowNode) =>
      node.text === undefined ? node.forEach(collect) : words.push(node.text);
    collect(block);
    const found = longest(words);
    if (found) return found;
  }
  return "";
}

/** The unread places of the window's document, in order. */
export function unreadPlacesOf(doc: WindowNode): UnreadPlace[] {
  const places: UnreadPlace[] = [];
  const blocks: WindowNode[] = [];
  doc.forEach((block) => {
    blocks.push(block);
  });
  doc.forEach((block, offset, index) => {
    let known = placesOfBlock.get(block);
    if (!known) {
      known = placesIn(windowNode(block, 0));
      placesOfBlock.set(block, known);
    }
    for (const { kind, at, words } of known)
      places.push({ kind, at: offset + at, words: words || nearestWords(blocks, index) });
  });
  return places;
}

const storedText = (text: Y.XmlText): PlaceNode[] =>
  (text.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]).map(
    ({ insert, attributes }) => ({
      name: "text",
      attributes: {},
      text: typeof insert === "string" ? insert : "",
      change: fromTheFile(markValueOf(PROPOSAL_DELETE_MARK, attributes))
        ? "delete"
        : fromTheFile(markValueOf(PROPOSAL_INSERT_MARK, attributes))
          ? "insert"
          : undefined,
      at: 0,
      children: () => [],
    }),
  );

const storedNodes = (node: Y.XmlElement | Y.XmlFragment): PlaceNode[] =>
  node.toArray().flatMap((child) =>
    child instanceof Y.XmlText
      ? storedText(child)
      : child instanceof Y.XmlElement
        ? [
            {
              name: child.nodeName,
              attributes: child.getAttributes(),
              text: null,
              at: 0,
              children: () => storedNodes(child),
            },
          ]
        : [],
  );

/** `unreadPlacesOf` the document as it is stored. */
export const unreadPlacesIn = (blocks: Y.XmlFragment): UnreadPlace[] =>
  storedNodes(blocks)
    .flatMap((block) => placesIn(block))
    .map((place, at) => ({ ...place, at }));
