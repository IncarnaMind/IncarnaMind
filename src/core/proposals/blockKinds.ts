/** The kinds of Block a model reads and writes a paragraph as, by a Markdown-like marker at its start. */
import * as Y from "yjs";
import { LIST_ITEMS, LISTS } from "../../shared/emptiedLists";
import type { NodeJSON } from "../answers/blocks";
import type { BlockKind } from "../api";

/** Containers a removed paragraph takes with it when it is all they hold. */
export const WRAPPERS: ReadonlySet<string> = new Set([...LISTS, ...LIST_ITEMS, "blockquote"]);

/** The checklist item a paragraph opens; null for any other paragraph. */
export function taskOf(element: Y.XmlElement): Y.XmlElement | null {
  const item = element.parent;
  return item instanceof Y.XmlElement && item.nodeName === "taskItem" && item.get(0) === element
    ? item
    : null;
}

/** Yjs types every attribute a string; the editor writes this one as true or false. */
export const isTicked = (task: Y.XmlElement): boolean =>
  (task.getAttribute("checked") as unknown) === true;

/** A paragraph's or heading's kind of Block, from where it is. */
export function kindOf(element: Y.XmlElement): BlockKind {
  if (element.nodeName === "heading") {
    return `heading:${Math.min(6, Math.max(1, Number(element.getAttribute("level")) || 1))}`;
  }
  const task = taskOf(element);
  if (task) return isTicked(task) ? "task:done" : "task";
  const parent = element.parent;
  if (parent instanceof Y.XmlElement && parent.nodeName === "listItem") {
    const list = parent.parent;
    return list instanceof Y.XmlElement && list.nodeName === "orderedList" ? "numbered" : "bullet";
  }
  if (parent instanceof Y.XmlElement && parent.nodeName === "blockquote") return "quote";
  return "paragraph";
}

const isTask = (kind: BlockKind) => kind === "task" || kind === "task:done";

export const isItemKind = (kind: BlockKind) =>
  kind === "bullet" || kind === "numbered" || isTask(kind);

/** The list a kind of item goes in and the item itself; null for a kind that is no list item. */
export function listOf(kind: BlockKind): { type: string; item: NodeJSON } | null {
  if (kind === "bullet") return { type: "bulletList", item: { type: "listItem" } };
  if (kind === "numbered") return { type: "orderedList", item: { type: "listItem" } };
  if (!isTask(kind)) return null;
  return {
    type: "taskList",
    item: { type: "taskItem", attrs: { checked: kind === "task:done" } },
  };
}

/**
 * The kind of a paragraph written in the place of an item of kind `old`, or after it: one with no
 * marker is an item too, and a plain bullet in a checklist is an item of it, which keeps the tick
 * of the one it takes the place of (#3602).
 */
export function kindBeside(
  old: BlockKind,
  written: BlockKind | null,
  inPlace: boolean,
): BlockKind | null {
  if (isTask(old) && (written === null || written === "bullet")) return inPlace ? old : "task";
  return written === null && !inPlace && isItemKind(old) ? old : written;
}

/** How the model reads a paragraph's kind: a Markdown-like marker at its start; none for a plain one. */
export function blockMarker(kind: BlockKind): string {
  if (kind.startsWith("heading:")) return `${"#".repeat(Number(kind.slice("heading:".length)))} `;
  const markers: Partial<Record<BlockKind, string>> = {
    bullet: "- ",
    numbered: "1. ",
    quote: "> ",
    task: "- [ ] ",
    "task:done": "- [x] ",
  };
  return markers[kind] ?? "";
}

/** A Block's marker at a line's start, as the model writes it. */
export const BLOCK_MARKER = String.raw`(?:#{1,6}|[-*•]|\d+[.)]|>)[ \t]`;
/** The box after a bullet's marker that makes it a checklist item. */
const BOX = String.raw`\[[ xX]\](?:[ \t]+|$)`;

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
const LOOKS_BOXED = new RegExp(String.raw`^(?=\\*${BOX})`);
const ESCAPED_BOX = new RegExp(String.raw`^\\(?=\\*${BOX})`);

/**
 * A paragraph's text with each line that would read as a Block's marker
 * escaped the way Markdown does ("\1. Background"), so that it stays text
 * (#703). The first line has nothing to escape after a marker of its own, but
 * a box typed as a bullet's words.
 */
export function escapeMarkers(text: string, kind: BlockKind): string {
  const escaped = text.replace(LOOKS_MARKED[kind === "paragraph" ? "start" : "next"], "$1\\");
  return kind === "bullet" ? escaped.replace(LOOKS_BOXED, "\\") : escaped;
}

/** One of the model's paragraphs, after a marker of `kind`, with those escapes taken off: one backslash each. */
export function unescapeMarkers(paragraph: string, kind: BlockKind | null): string {
  const words = paragraph.replace(ESCAPED_MARKER[kind === null ? "start" : "next"], "$1");
  return kind === "bullet" ? words.replace(ESCAPED_BOX, "") : words;
}

/** A marker at the start of one of the model's paragraphs: its kind, and how long the marker is. */
export function readBlockMarker(paragraph: string): { kind: BlockKind; length: number } | null {
  const marker = new RegExp(`^${BLOCK_MARKER}+`).exec(paragraph)?.[0];
  if (marker === undefined) return null;
  const hashes = /^#+/.exec(marker)?.[0].length;
  if (hashes) return { kind: `heading:${hashes}`, length: marker.length };
  if (marker.startsWith(">")) return { kind: "quote", length: marker.length };
  if (/^\d/.test(marker)) return { kind: "numbered", length: marker.length };
  const box = new RegExp(`^${BOX}`).exec(paragraph.slice(marker.length))?.[0];
  if (box === undefined) return { kind: "bullet", length: marker.length };
  return { kind: /x/i.test(box) ? "task:done" : "task", length: marker.length + box.length };
}
