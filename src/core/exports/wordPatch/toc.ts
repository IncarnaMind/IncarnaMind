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
