import type { MarkJSON, NodeJSON } from "../../shared/blockJson";
import { readProposalAttribute, type TargetReading, targetTextIn } from "../../shared/proposals";
import {
  NOT_CONTENT,
  NOT_MARK_CONTENT,
  NOT_TEXT_CONTENT,
  readWordAtom,
  sorted,
} from "../../shared/wordFiles";
import {
  COMMENT_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
  type WordAtomKind,
} from "../api";

export const TEXT_BLOCKS: ReadonlySet<string> = new Set(["paragraph", "heading"]);
export const LIST_BLOCKS: ReadonlySet<string> = new Set(["bulletList", "orderedList"]);

/** A place in one file's package names something else in the other's. */
const PLACE = "source";

const NOT_COMPARED: ReadonlySet<string> = new Set([...NOT_CONTENT, PLACE]);
const NOT_COMPARED_OF_WORD: ReadonlySet<string> = new Set([...NOT_COMPARED, "hash", "info"]);
const MARKS_NOT_COMPARED: ReadonlySet<string> = new Set([...NOT_TEXT_CONTENT, COMMENT_MARK]);

/** Word moves its own bookmarks and ranges at every save, and neither is seen in the text. */
const UNSEEN: ReadonlySet<WordAtomKind> = new Set(["bookmark", "range"]);

/** What of a Word file is told apart by its XML, its text not saying what it looks like. */
const TOLD_BY_XML: ReadonlySet<WordAtomKind> = new Set([
  "textBox",
  "shape",
  "smartArt",
  "chart",
  "picture",
  "object",
  "symbol",
  "other",
]);

const isWordNode = (node: NodeJSON) =>
  node.type === WORD_ATOM_NODE || node.type === WORD_BLOCK_NODE;

export const isUnseen = (node: NodeJSON): boolean =>
  node.type === WORD_ATOM_NODE && UNSEEN.has(readWordAtom(node.attrs ?? {}).kind);

function attributesKey(node: NodeJSON): unknown {
  if (!isWordNode(node)) return sorted(node.attrs ?? {}, NOT_COMPARED);
  const atom = readWordAtom(node.attrs ?? {});
  return [
    sorted(node.attrs ?? {}, NOT_COMPARED_OF_WORD),
    sorted(node.attrs?.info ?? {}, new Set(["looks"])),
    TOLD_BY_XML.has(atom.kind) ? node.attrs?.hash : null,
  ];
}

/** What a node is apart from what it holds: two of the same key differ only in their content. */
export const shellKey = (node: NodeJSON): string =>
  JSON.stringify([node.type, attributesKey(node)]);

const marksKey = (marks: readonly MarkJSON[]): string =>
  JSON.stringify(
    marks
      .filter((mark) => !MARKS_NOT_COMPARED.has(mark.type))
      .map((mark) => [mark.type, sorted(mark.attrs ?? {}, NOT_MARK_CONTENT)])
      .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
  );

const keys = new WeakMap<NodeJSON, string>();

/**
 * Nodes side by side by what they hold, all the way down: their words, marks and attributes, but
 * not their ids, their place in the file or the fonts and spacing kept as its look. Two drafts'
 * nodes of the same key read the same in a Note.
 */
export function contentKeyOf(nodes: readonly NodeJSON[]): string {
  const parts: unknown[] = [];
  let run: [text: string, marks: string] | null = null;
  for (const node of nodes) {
    if (node.type === "text") {
      if (!node.text) continue;
      const marks = marksKey(node.marks ?? []);
      if (run && run[1] === marks) run[0] += node.text;
      else {
        run = [node.text, marks];
        parts.push(run);
      }
    } else if (!isUnseen(node)) {
      run = null;
      parts.push(contentKey(node));
    }
  }
  return JSON.stringify(parts);
}

export function contentKey(node: NodeJSON): string {
  const known = keys.get(node);
  if (known !== undefined) return known;
  const key = JSON.stringify([shellKey(node), contentKeyOf(node.content ?? [])]);
  keys.set(node, key);
  return key;
}

const JSON_READING: TargetReading<NodeJSON> = {
  text: (node) => (node.type === "text" ? (node.text ?? "") : null),
  name: (node) => node.type,
  children: (node) => node.content ?? [],
};

/** The nodes' text as a change's target reads it (`targetText`). */
export const targetTextOf = (nodes: readonly NodeJSON[]): string =>
  nodes.map((node) => targetTextIn(node, JSON_READING)).join("");

/** An empty paragraph or heading. */
export const isBlank = (node: NodeJSON): boolean =>
  TEXT_BLOCKS.has(node.type) && (node.content ?? []).every(isUnseen);

/** A draft as it reads with the changes tracked in its own file accepted: a redline shows only what differs between the two. */
export function acceptedBlocks(nodes: readonly NodeJSON[]): NodeJSON[] {
  return nodes.flatMap((node): NodeJSON[] => {
    if (readProposalAttribute(node.attrs?.[PROPOSAL_ATTRIBUTE])?.kind === "delete") return [];
    const marks = node.marks ?? [];
    if (marks.some((mark) => mark.type === PROPOSAL_DELETE_MARK)) return [];
    const { [PROPOSAL_ATTRIBUTE]: _proposal, ...attrs } = node.attrs ?? {};
    const kept = marks.filter((mark) => mark.type !== PROPOSAL_INSERT_MARK);
    return [
      {
        type: node.type,
        ...(node.attrs && { attrs }),
        ...(node.content && { content: acceptedBlocks(node.content) }),
        ...(node.text !== undefined && { text: node.text }),
        ...(kept.length > 0 && { marks: kept }),
      },
    ];
  });
}

/** Draft 1's nodes in a Note backed by draft 2's file: without their places in their own file, or its comments. */
export function withoutPlaces(nodes: readonly NodeJSON[]): NodeJSON[] {
  return nodes.map((node) => {
    const { [PLACE]: _place, ...attrs } = node.attrs ?? {};
    const marks = (node.marks ?? []).filter((mark) => mark.type !== COMMENT_MARK);
    return {
      type: node.type,
      ...(node.attrs && { attrs }),
      ...(node.content && { content: withoutPlaces(node.content) }),
      ...(node.text !== undefined && { text: node.text }),
      ...(marks.length > 0 && { marks }),
    };
  });
}
