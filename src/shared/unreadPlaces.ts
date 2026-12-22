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
  WORD_BLOCK_NODE,
  WORD_CHANGE_ID,
} from "../core/api";
import type { Language } from "../core/language";
import { claimSentenceFrame } from "./claimSentences";
import type { MessageKey, MessageParams } from "./i18n";
import { listOf } from "./i18n/join";
import { type InlineTextPiece, nodePiece } from "./inlineText";
import { markValueOf } from "./markKeys";
import { readProposalAttribute, readProposalRef } from "./proposals";
import { namesASource, saidIn } from "./saidIn";
import { sentenceSpans } from "./sentences";
import { readWordAtom, WORD_PLACEHOLDER, wordAtomInSentence } from "./wordFiles";

const KINDS = [
  "textBox",
  "control",
  "table",
  "change",
  "equation",
  "field",
  "footnote",
  "endnote",
] as const;

export type UnreadPlaceKind = (typeof KINDS)[number];

export interface UnreadPlace {
  kind: UnreadPlaceKind;
  /** Its position in the window's document, or its number among the places in the core. */
  at: number;
  /** The first of its words that say something, to find it by. */
  words: string;
}

/** Fields that show what the writer put in, not a number, a date or a reference Word fills in. */
const WRITTEN_FIELDS: ReadonlySet<string> = new Set([
  "=",
  "DOCPROPERTY",
  "DOCVARIABLE",
  "FILLIN",
  "FORMTEXT",
  "IF",
  "MERGEFIELD",
  "QUOTE",
]);

const CLOSED: Partial<Record<string, UnreadPlaceKind>> = {
  textBox: "textBox",
  shape: "textBox",
  control: "control",
  table: "table",
  insertion: "change",
};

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

const textOf = (node: PlaceNode): string => node.text ?? node.children().map(textOf).join("");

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
  if (name !== WORD_ATOM_NODE && name !== WORD_BLOCK_NODE) return null;
  const atom = readWordAtom(attributes);
  const field = atom.info?.field;
  if (field === "TOC") return null;
  const kind =
    atom.kind === "field" && field !== undefined && WRITTEN_FIELDS.has(field)
      ? "field"
      : CLOSED[atom.kind];
  if (!kind) return null;
  // A drawing's label is its alt text, which isn't on the page.
  const own = kind === "textBox" ? atom.text : atom.text || atom.label;
  if (WORD_PLACEHOLDER.test(own)) return null;
  const words =
    saidIn(own) ?? (around !== undefined && saidIn(around) !== null ? own.trim() : null);
  return words === null ? null : { kind, at, words };
}

/**
 * Of a paragraph: the Word atoms whose words a check reads in the sentence around them, the sentences
 * the others break, and those it leaves out for a tracked change or an equation, each at that, its
 * longest words to find it by.
 */
function readInSentences(children: readonly PlaceNode[]): {
  read: ReadonlySet<PlaceNode>;
  around: ReadonlyMap<PlaceNode, string>;
  leftOut: UnreadPlace[];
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
    return { read: new Set(), around: new Map(), leftOut: [] };
  const { spans, holed, projection } = claimSentenceFrame(
    placed.map(({ piece }) => piece),
    { waitingProposals: placed.flatMap(({ node, piece }) => (node.change ? [piece] : [])) },
  );
  const leftOutAt = (
    kind: UnreadPlaceKind,
    at: number | undefined,
    span: { from: number; to: number; text: string },
  ): UnreadPlace[] => {
    // A check asks a line that no full stop ends, as an equation often does.
    if (at === undefined || saidIn(`${span.text.trim()}.`) === null) return [];
    const words = placed.flatMap(({ piece }) =>
      piece.kind === "text"
        ? [piece.text.slice(Math.max(0, span.from - piece.from), Math.max(0, span.to - piece.from))]
        : [],
    );
    return [
      {
        kind,
        at,
        words: words.reduce((most, each) => (each.length > most.length ? each : most), "").trim(),
      },
    ];
  };
  const leftOut = [
    ...spans.flatMap((span) =>
      leftOutAt(
        "change",
        placed.find(
          ({ node, piece }) => node.change && piece.from < span.extent && piece.to > span.from,
        )?.node.at,
        span,
      ),
    ),
    ...holed.flatMap((span) =>
      leftOutAt("equation", placed.find(({ piece }) => piece.from === span.hole)?.node.at, span),
    ),
  ];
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
  return { read, around, leftOut };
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
  const { read, around: broken, leftOut } = readInSentences(children);
  const asked = inRow || isAskedWhole(node, children);
  const within = children.flatMap((child): UnreadPlace[] =>
    asked && child.name === WORD_ATOM_NODE && readWordAtom(child.attributes).kind === "equation"
      ? [{ kind: "equation", at: child.at, words: textOf(node).trim() }]
      : read.has(child) ||
          (asked && child.name === WORD_ATOM_NODE && wordAtomInSentence(child.attributes) !== null)
        ? []
        : placesIn(child, asked && child.name !== FOOTNOTE_NODE, broken.get(child)),
  );
  // No check reads a heading, changed or not.
  return node.name === "heading" || leftOut.length === 0
    ? within
    : [...within, ...leftOut].sort((a, b) => a.at - b.at);
}

interface WindowNode {
  type: { name: string };
  attrs: Record<string, unknown>;
  text?: string | undefined;
  marks: readonly { type: { name: string }; attrs: Record<string, unknown> }[];
  forEach(visit: (child: WindowNode, offset: number) => void): void;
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

/** The unread places of the window's document, in order. */
export function unreadPlacesOf(doc: WindowNode): UnreadPlace[] {
  const places: UnreadPlace[] = [];
  doc.forEach((block, offset) => {
    let known = placesOfBlock.get(block);
    if (!known) {
      known = placesIn(windowNode(block, 0));
      placesOfBlock.set(block, known);
    }
    for (const place of known) places.push({ ...place, at: offset + place.at });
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

/** "1 text box and 2 footnotes". */
export function unreadPlaceWords(
  places: readonly Pick<UnreadPlace, "kind">[],
  t: (key: MessageKey, params?: MessageParams) => string,
  language: Language,
): string {
  const named = KINDS.flatMap((kind) => {
    const count = places.filter((place) => place.kind === kind).length;
    if (count === 0) return [];
    return [
      t(count === 1 ? `unreadPlaces.${kind}.one` : `unreadPlaces.${kind}`, {
        count: new Intl.NumberFormat(language).format(count),
      }),
    ];
  });
  return listOf(named, language);
}

/** "Not read: 1 text box and 2 footnotes", as one of a state's parts; nothing for no place. */
export const unreadPlacesParts = (
  { unreadPlaces }: { unreadPlaces?: readonly UnreadPlace[] | undefined },
  t: (key: MessageKey, params?: MessageParams) => string,
  language: Language,
): string[] =>
  unreadPlaces?.length
    ? [t("unreadPlaces.notRead", { places: unreadPlaceWords(unreadPlaces, t, language) })]
    : [];
