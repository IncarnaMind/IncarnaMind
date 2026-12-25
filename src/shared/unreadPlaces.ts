/**
 * The places of a Note or a checked file whose words no check reads (#4978): what a Word import
 * keeps closed, and what a footnote says after its source. One rule for the window, which walks its document, and the core,
 * which walks the Yjs one, so the card, the check record and the exported file count the same.
 */
import * as Y from "yjs";
import { FOOTNOTE_NODE, WORD_ATOM_NODE } from "../core/api";
import { claimSentenceFrame } from "./claimSentences";
import { type InlineTextPiece, nodePiece, SAYS } from "./inlineText";
import { isOnlyASource, readNote } from "./noteSources";
import { saidIn } from "./saidIn";
import { INLINE_NODE, sentenceSpans, wordsAt } from "./sentences";
import { type UnreadPlaceKind, unreadKindOf } from "./unreadKinds";
import type { FileUnread } from "./verification";
import { changeForChecks, changeOf, changesOnNode, changesOnText } from "./wordChanges";
import { readWordAtom, showsPrompt, wordAtomInSentence } from "./wordFiles";

export interface UnreadPlace {
  kind: UnreadPlaceKind;
  /** Its position in the window's document, or its number among the places in the core. */
  at: number;
  /** The first of its words that say something, to find it by. */
  words: string;
  /** The page, slide or sheet it is on, in a file read as those: a PDF's page with no text is itself one (#4992). */
  page?: number;
  /** The name the PDF gives that page, where it isn't its number. */
  printed?: string;
  /** In a file that shows nothing where it is, as a hidden sheet (#5099). */
  nowhere?: true;
  /** The first row not read, of a sheet read up to it (#5099). */
  row?: number;
}

/** A node of either document: a text node is a stretch of text of the same tracked change, or of none. */
interface PlaceNode {
  name: string;
  attributes: Record<string, unknown>;
  text: string | null;
  /** What the changes on it mean for a check. */
  change: ReturnType<typeof changeForChecks>;
  at: number;
  children(): PlaceNode[];
}

/** What a check reads of a node: a Word atom's words, and none that a tracked change removes or a table in it asks. */
const textOf = (node: PlaceNode): string => {
  if (node.change === "removed" || node.name === "table") return "";
  if (node.text !== null) return node.text;
  if (node.name === WORD_ATOM_NODE) return wordAtomInSentence(node.attributes) ?? "";
  return node.children().map(textOf).join("");
};

const longest = (words: readonly string[]): string =>
  words.reduce((most, each) => (each.length > most.length ? each : most), "").trim();

/** `around`: the sentences a Word atom breaks, which no check reads either. */
function placeOf(node: PlaceNode, around?: string): UnreadPlace | null {
  const { name, attributes, at } = node;
  if (name === FOOTNOTE_NODE) {
    const words = readNote(textOf(node)).unread;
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
  if (showsPrompt(atom) || (isNote && isOnlyASource(own))) return null;
  const words =
    saidIn(own) ?? (around !== undefined && saidIn(around) !== null ? own.trim() : null);
  return words === null ? null : { kind, at, words };
}

/**
 * Of a paragraph: the Word atoms whose words a check reads in the sentence around them, the sentences
 * the others break, and the holes a sentence isn't asked for, each with its longest words to find it by.
 */
function readInSentences(
  children: readonly PlaceNode[],
  footnote: boolean,
): {
  read: ReadonlySet<PlaceNode>;
  around: ReadonlyMap<PlaceNode, string>;
  holes: ReadonlyMap<PlaceNode, UnreadPlace>;
} {
  let end = 0;
  const placed = children.map((node) => {
    const place = { from: end, to: end + (node.text?.length ?? 1) };
    end = place.to;
    const piece: InlineTextPiece =
      node.change === "removed"
        ? { kind: "removed", text: node.text ?? INLINE_NODE, ...place }
        : node.text !== null
          ? { kind: "text", text: node.text, ...place }
          : nodePiece(node.name, node.attributes, place);
    return { node, piece };
  });
  if (!placed.some(({ piece }) => piece.kind === "atom" && (piece.word || piece.hole)))
    return { read: new Set(), around: new Map(), holes: new Map() };
  const { spans, holed, projection } = claimSentenceFrame(
    placed.map(({ piece }) => piece),
    {
      footnote,
      waitingProposals: placed.flatMap(({ node, piece }) =>
        node.change === "waiting" ? [piece] : [],
      ),
    },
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
        .map((span) => wordsAt(projection.text, span))
        .join("\n"),
    );
  }
  return { read, around, holes };
}

/** A row is asked whole, so a value alone in its cell is read with the cells beside it. */
const isAskedWhole = (node: PlaceNode, children: readonly PlaceNode[]) =>
  node.name === "tableRow" && children.length > 1 && textOf(node).trim() !== "";

const isHiddenText = (node: PlaceNode) => unreadKindOf(node.name, node.attributes) === "hiddenText";

const HOLDS_WORDS = /[\p{L}\p{N}]/u;

/** The places of a paragraph's hidden text: one for its runs side by side, and one for each atom that holds some. */
function hiddenIn(children: readonly PlaceNode[]): Map<PlaceNode, UnreadPlace> {
  const places = new Map<PlaceNode, UnreadPlace>();
  let first: PlaceNode | undefined;
  for (const child of children) {
    const run = isHiddenText(child);
    first = run ? (first ?? child) : undefined;
    if (child.text !== null) continue;
    const { text, info } = readWordAtom(child.attributes);
    const { at } = first ?? child;
    if (HOLDS_WORDS.test(run ? text : (info?.hidden ?? "")))
      places.set(first ?? child, { kind: "hiddenText", at, words: "" });
  }
  return places;
}

function placesIn(node: PlaceNode, inRow = false, around?: string): UnreadPlace[] {
  if (node.change === "removed") return [];
  const place = placeOf(node, around);
  const children = node.text === null ? node.children() : [];
  const hidden = hiddenIn(children);
  if (place) return [place, ...(node.name === FOOTNOTE_NODE ? hidden.values() : [])];
  if (!children.some((child) => child.text === null)) return [];
  const { read, around: broken, holes } = readInSentences(children, node.name === FOOTNOTE_NODE);
  const asked = (inRow && node.name !== "table") || isAskedWhole(node, children);
  const placesOf = (child: PlaceNode): UnreadPlace[] => {
    if (isHiddenText(child) || read.has(child)) return [];
    const hole = holes.get(child);
    if (hole) return [hole];
    if (asked && child.text === null) {
      const piece = nodePiece(child.name, child.attributes, { from: 0, to: 1 });
      const kind = unreadKindOf(child.name, child.attributes);
      if (piece.kind === "atom" && piece.word) return [];
      if (piece.kind === "atom" && piece.hole && kind) return [{ kind, at: child.at, words: "" }];
    }
    return placesIn(child, asked && child.name !== FOOTNOTE_NODE, broken.get(child));
  };
  return children.flatMap((child) => {
    const beside = hidden.get(child);
    return [...(beside ? [beside] : []), ...placesOf(child)];
  });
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
    change: changeOf(node),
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
      change: changeForChecks(changesOnText(attributes)),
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
              change: changeForChecks(changesOnNode(child.getAttributes())),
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

/** A file's unread pages and other places of it a check doesn't read, the way a card names them. */
export const unreadInFile = (unread: FileUnread | undefined): UnreadPlace[] => [
  ...(unread?.pages ?? []).map((page): UnreadPlace => {
    const printed = unread?.printed?.[page];
    return { kind: "page", at: 0, words: "", page, ...(printed !== undefined && { printed }) };
  }),
  ...(unread?.places ?? []).flatMap(({ kind, page, count, row }) =>
    Array.from(
      { length: count },
      (): UnreadPlace => ({
        kind,
        at: 0,
        words: "",
        ...(page === null ? { nowhere: true } : { page }),
        ...(row !== undefined && { row }),
      }),
    ),
  ),
];
