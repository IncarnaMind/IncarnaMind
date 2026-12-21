import type { NodeJSON } from "../../../shared/blockJson";
import { TABLE_OF_CONTENTS_NODE } from "../../api";
import { type Block, headingEntries } from "../../mindText";
import type { ContentsEntry, DocxWriter } from "../docx";
import type { WordIds } from "../wordml";

export interface TocBookmark {
  id: number;
  name: string;
}

const HEADING_CONTAINERS = new Set([
  "orderedList",
  "bulletList",
  "taskList",
  "listItem",
  "taskItem",
  "blockquote",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
]);

function headingOf(node: NodeJSON): { level: number; text: string } | null {
  if (node.type !== "heading") return null;
  const text = (node.content ?? [])
    .flatMap((each) => (each.type === "text" ? [each.text ?? ""] : []))
    .join("")
    .trim();
  if (text === "") return null;
  const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6);
  return { level, text };
}

function hasContents(nodes: readonly NodeJSON[]): boolean {
  return nodes.some(
    (node) =>
      node.type === TABLE_OF_CONTENTS_NODE ||
      (Array.isArray(node.content) && hasContents(node.content)),
  );
}

function collectHeadings(nodes: readonly NodeJSON[], into: NodeJSON[]): void {
  for (const node of nodes) {
    if (node.type === "heading") {
      into.push(node);
    } else if (HEADING_CONTAINERS.has(node.type)) {
      collectHeadings(node.content ?? [], into);
    }
  }
}

/**
 * Collects every heading of a Word Note in document order (table cells, list items and quotes
 * included) when the Note holds a table of contents, allocating a unique `_Toc` bookmark for each.
 */
export function prepareWordToc(
  current: readonly NodeJSON[],
  bookmarks: Set<string>,
  ids: WordIds,
): {
  contents: ContentsEntry[];
  bookmarkOf(node: NodeJSON): TocBookmark | null;
  registerHeadings(node: NodeJSON, blocks: readonly Block[], writer: DocxWriter): void;
} {
  let nextToc = 90000001;
  const contents: ContentsEntry[] = [];
  const bookmarksOf = new Map<string, TocBookmark>();
  const bookmarksByNode = new Map<NodeJSON, TocBookmark>();
  const headingNodes: NodeJSON[] = [];
  if (hasContents(current)) collectHeadings(current, headingNodes);
  for (const node of headingNodes) {
    const heading = headingOf(node);
    if (!heading) continue;
    let name = "";
    do name = `_Toc${nextToc++}`;
    while (bookmarks.has(name));
    bookmarks.add(name);
    const bookmark: TocBookmark = { id: ids.take("annotation"), name };
    const id = node.attrs?.id;
    if (typeof id === "string") bookmarksOf.set(id, bookmark);
    bookmarksByNode.set(node, bookmark);
    contents.push({ ...heading, name });
  }
  return {
    contents,
    bookmarkOf(node) {
      const direct = bookmarksByNode.get(node);
      if (direct) return direct;
      const id = node.attrs?.id;
      return typeof id === "string" ? (bookmarksOf.get(id) ?? null) : null;
    },
    registerHeadings(node, blocks, writer) {
      if (bookmarksByNode.size === 0) return;
      const nested: NodeJSON[] = [];
      collectHeadings([node], nested);
      const marks = nested.flatMap((each) => {
        const mark = bookmarksByNode.get(each);
        return mark ? [mark] : [];
      });
      if (marks.length === 0) return;
      headingEntries(blocks).forEach((entry, at) => {
        const mark = marks[at];
        if (mark) writer.anchor(entry.block, mark);
      });
    },
  };
}

function nextParagraphProperties(xml: string, from: number): number {
  let at = from;
  while (at < xml.length) {
    const found = xml.indexOf("<w:pPr", at);
    if (found === -1) return -1;
    const next = xml[found + 6];
    if (
      next === ">" ||
      next === "/" ||
      next === " " ||
      next === "\n" ||
      next === "\t" ||
      next === "\r"
    )
      return found;
    at = found + 6;
  }
  return -1;
}

function closesItself(xml: string, at: number): boolean {
  const end = xml.indexOf(">", at);
  return end !== -1 && xml[end - 1] === "/";
}

/**
 * Writes a bookmark into a paragraph after its properties, so Word's schema order holds even
 * when a tracked formatting change nests another `pPr` inside them.
 */
export function bookmarkParagraph(xml: string, bookmark: { id: number; name: string }): string {
  const open = xml.indexOf(">") + 1;
  const close = xml.lastIndexOf("</w:p>");
  if (open <= 0 || close === -1) return xml;
  let insertAt = open;
  const exact = xml.startsWith("<w:pPr", open) && /[\s>/]/.test(xml[open + 6] ?? "");
  if (exact && closesItself(xml, open)) {
    insertAt = xml.indexOf(">", open) + 1;
  } else if (exact) {
    const tagEnd = xml.indexOf(">", open) + 1;
    let depth = 1;
    let at = tagEnd;
    while (at < xml.length) {
      const nextOpen = nextParagraphProperties(xml, at);
      const nextClose = xml.indexOf("</w:pPr>", at);
      if (nextClose === -1) break;
      if (nextOpen !== -1 && nextOpen < nextClose) {
        if (closesItself(xml, nextOpen)) {
          at = xml.indexOf(">", nextOpen) + 1;
          continue;
        }
        depth++;
        at = nextOpen + 6;
      } else {
        at = nextClose + 8;
        depth--;
        if (depth === 0) {
          insertAt = at;
          break;
        }
      }
    }
  }
  return `${xml.slice(0, insertAt)}<w:bookmarkStart w:id="${bookmark.id}" w:name="${bookmark.name}"/>${xml.slice(insertAt, close)}<w:bookmarkEnd w:id="${bookmark.id}"/>${xml.slice(close)}`;
}
