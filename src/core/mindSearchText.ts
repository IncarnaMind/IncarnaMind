/**
 * A Block's words for Note search (`mindIndex.ts`), kept apart from `blockText`/`plainText` in
 * `mindText.ts` so Check and AI context never change (#5248).
 */
import * as Y from "yjs";
import { figureShownText } from "../shared/calculatedFigures";
import { readChart } from "../shared/charts";
import { hasMarkIn } from "../shared/markKeys";
import { perBlock } from "../shared/memo";
import { cutAtWord } from "../shared/naming";
import { readProposalAttribute } from "../shared/proposals";
import { readWordAtom, wordAtomText } from "../shared/wordFiles";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_INSERT_MARK,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
} from "./api";

const proposedOnly = (element: Y.XmlElement) =>
  readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert";

const stringAttribute = (element: Y.XmlElement, name: string): string => {
  const value = element.getAttribute(name);
  return typeof value === "string" ? value : "";
};

const SEARCHABLE_INLINE: ReadonlySet<string> = new Set([
  CALCULATED_FIGURE_NODE,
  DOCUMENT_CHIP_NODE,
  WORD_ATOM_NODE,
  "inlineMath",
]);

const hasSearchableInline = (children: readonly unknown[]): boolean =>
  children.some(
    (child) =>
      child instanceof Y.XmlText ||
      (child instanceof Y.XmlElement && SEARCHABLE_INLINE.has(child.nodeName)),
  );

const appendSeparated = (parts: string[], piece: string): void => {
  if (!piece) return;
  const prev = parts.at(-1);
  if (prev && !/\s$/u.test(prev) && !/^\s/u.test(piece)) parts.push(" ");
  parts.push(piece);
};

function searchableInlineText(element: Y.XmlElement | Y.XmlText, footnotes = false): string {
  if (element instanceof Y.XmlText) {
    return (element.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[])
      .map((run) =>
        typeof run.insert === "string" && !hasMarkIn(PROPOSAL_INSERT_MARK, run.attributes)
          ? run.insert
          : "",
      )
      .join("");
  }
  if (!footnotes && element.nodeName === FOOTNOTE_NODE) return "";
  if (element.nodeName === CALCULATED_FIGURE_NODE) return figureShownText(element.getAttributes());
  if (element.nodeName === WORD_ATOM_NODE || element.nodeName === WORD_BLOCK_NODE) {
    return wordAtomText(readWordAtom(element.getAttributes() as Record<string, unknown>));
  }
  if (element.nodeName === DOCUMENT_CHIP_NODE) return stringAttribute(element, "name");
  if (element.nodeName === "inlineMath") return stringAttribute(element, "latex");
  const parts: string[] = [];
  let prevAtom = false;
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      const text = searchableInlineText(child, footnotes);
      if (text) {
        if (prevAtom) appendSeparated(parts, text);
        else parts.push(text);
        prevAtom = false;
      }
      continue;
    }
    if (!(child instanceof Y.XmlElement) || proposedOnly(child)) continue;
    const text = searchableInlineText(child, footnotes);
    if (
      child.nodeName === DOCUMENT_CHIP_NODE ||
      child.nodeName === WORD_ATOM_NODE ||
      child.nodeName === "inlineMath"
    ) {
      appendSeparated(parts, text);
      if (text) prevAtom = true;
    } else if (text) {
      parts.push(text);
      prevAtom = false;
    }
  }
  return parts.join("");
}

/**
 * A top-level Block's searchable words: everything `blockText` reads, plus tab titles, chart
 * titles, standalone Document chips, Word blocks/atoms and equations as typed.
 */
export function searchableBlockText(element: Y.XmlElement): string {
  const lines: string[] = [];
  const visit = (node: Y.XmlElement) => {
    if (proposedOnly(node)) return;
    if (node.nodeName === NOTE_TAB_NODE) {
      lines.push(stringAttribute(node, NOTE_TAB_TITLE_ATTRIBUTE));
      return;
    }
    if (node.nodeName === CHART_NODE) {
      lines.push(readChart(node.getAttributes() as Record<string, unknown>).title);
      return;
    }
    if (node.nodeName === WORD_BLOCK_NODE) {
      lines.push(wordAtomText(readWordAtom(node.getAttributes() as Record<string, unknown>)));
      return;
    }
    if (node.nodeName === "blockMath") {
      lines.push(stringAttribute(node, "latex"));
      return;
    }
    const children = node.toArray();
    if (!hasSearchableInline(children)) {
      for (const child of children) if (child instanceof Y.XmlElement) visit(child);
      return;
    }
    lines.push(searchableInlineText(node));
    for (const child of children) {
      if (child instanceof Y.XmlElement && child.nodeName === FOOTNOTE_NODE && !proposedOnly(child))
        lines.push(searchableInlineText(child, true));
    }
  };
  visit(element);
  return lines
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join("\n");
}

export interface ReadBlock {
  blockId: string;
  kind: string;
  position: number;
  text: string;
}

export interface LeadingLine {
  kind: string;
  text: string;
}

export const LEADING_LINES = 2;
const LINE_LENGTH = 300;

const firstLine = (text: string) => {
  const line = text
    .split("\n")
    .find((each) => each.trim() !== "")
    ?.trim();
  return line && cutAtWord(line, LINE_LENGTH);
};

export function leadingLinesOf(blocks: readonly Pick<ReadBlock, "kind" | "text">[]): LeadingLine[] {
  const lines: LeadingLine[] = [];
  for (const block of blocks) {
    if (block.kind === NOTE_TAB_NODE) continue;
    const text = firstLine(block.text);
    if (text) lines.push({ kind: block.kind, text });
    if (lines.length === LEADING_LINES) break;
  }
  return lines;
}

/** A Block's words, read again only once a change touches it: a long Note is read after each burst of typing. */
const textOfBlock = perBlock(searchableBlockText);

export function readTopLevel(blocks: Y.XmlFragment): ReadBlock[] {
  const read: ReadBlock[] = [];
  const seen = new Set<string>();
  blocks.toArray().forEach((child, position) => {
    if (!(child instanceof Y.XmlElement)) return;
    const id: unknown = child.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id !== "string" || id === "" || seen.has(id)) return;
    seen.add(id);
    read.push({ blockId: id, kind: child.nodeName, position, text: textOfBlock(child) });
  });
  return read;
}
