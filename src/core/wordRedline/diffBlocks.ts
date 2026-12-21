import { randomUUID } from "node:crypto";
import type { NodeJSON } from "../../shared/blockJson";
import {
  BLOCK_ID_ATTRIBUTE,
  type DocumentVersionText,
  PROPOSAL_ATTRIBUTE,
  type WordChangeRequest,
  type WordImportReport,
  type WordLook,
  type WordNoteNumbering,
  type WordSource,
} from "../api";
import { diffSteps } from "../proposals/diff";
import {
  blockTextDeep,
  diceSimilarity,
  pairHunkBlocks,
  tokenSet,
  toSegments,
  unanchorMovedIslands,
} from "./diffAlign";
import {
  type ChangeTracker,
  createChangeTracker,
  diffTextBlock,
  markSubtreeInline,
  normalizeAcceptedNode,
  plainTextOf,
} from "./diffInline";
import { diffList, diffTable, type StructureDiffHelpers } from "./diffStructures";
import type { WordRedlineVersionSource } from "./versions";

export interface BuiltRedline {
  blocks: NodeJSON[];
  sources: Map<string, WordSource>;
  changes: Map<string, WordChangeRequest>;
  look: WordLook | null;
  noteNumbering: WordNoteNumbering | null;
  report: WordImportReport | null;
}

const TEXT_BLOCKS = new Set(["paragraph", "heading"]);
const LIST_BLOCKS = new Set(["bulletList", "orderedList"]);

function blocksFromText(pages: DocumentVersionText["pages"]): NodeJSON[] {
  const blocks: NodeJSON[] = [];
  for (const page of pages) {
    for (const raw of page.text.split(/\n{2,}/)) {
      const trimmed = raw.trim();
      if (trimmed === "") continue;
      blocks.push({
        type: "paragraph",
        attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
        content: [{ type: "text", text: trimmed }],
      });
    }
  }
  return blocks;
}

function sourceBlocks(source: WordRedlineVersionSource): NodeJSON[] {
  const raw = source.kind === "package" ? source.structure.blocks : blocksFromText(source.pages);
  return raw.map(normalizeAcceptedNode).filter((node): node is NodeJSON => node !== null);
}

function withBlockId(node: NodeJSON): NodeJSON {
  const id = node.attrs?.[BLOCK_ID_ATTRIBUTE];
  if (typeof id === "string" && id !== "") return node;
  return { ...node, attrs: { ...(node.attrs ?? {}), [BLOCK_ID_ATTRIBUTE]: randomUUID() } };
}

function blockKey(node: NodeJSON): string {
  if (TEXT_BLOCKS.has(node.type)) return `p:${plainTextOf(node)}`;
  if (LIST_BLOCKS.has(node.type)) return `list:${blockTextDeep(node)}`;
  if (node.type === "table") return `table:${blockTextDeep(node)}`;
  return `${node.type}:${JSON.stringify(node.attrs ?? {})}:${blockTextDeep(node)}`;
}

function markWholeBlock(
  node: NodeJSON,
  kind: "insert" | "delete",
  tracker: ChangeTracker,
): NodeJSON {
  const text = blockTextDeep(node);
  if (text.trim() === "") return node;
  const ref = tracker.next(kind === "delete" ? text : "");
  if (TEXT_BLOCKS.has(node.type)) {
    return withBlockId({
      ...node,
      attrs: { ...(node.attrs ?? {}), [PROPOSAL_ATTRIBUTE]: { ...ref, kind } },
    });
  }
  return withBlockId(markSubtreeInline(node, kind, ref));
}

const HELPERS: StructureDiffHelpers = {
  blockTextDeep,
  tokenSet,
  diceSimilarity,
  diffBlockSequences,
};

function diffPairedBlock(left: NodeJSON, right: NodeJSON, tracker: ChangeTracker): NodeJSON {
  if (TEXT_BLOCKS.has(left.type) && TEXT_BLOCKS.has(right.type)) {
    return diffTextBlock(left, right, tracker);
  }
  if (LIST_BLOCKS.has(left.type) && LIST_BLOCKS.has(right.type)) {
    return diffList(left, right, tracker, HELPERS);
  }
  if (left.type === "table" && right.type === "table") {
    return diffTable(left, right, tracker, HELPERS);
  }
  return right;
}

function diffBlockSequences(
  left: readonly NodeJSON[],
  right: readonly NodeJSON[],
  tracker: ChangeTracker,
  inCell: boolean,
): NodeJSON[] {
  const steps = diffSteps(left.map(blockKey), right.map(blockKey));
  const segments = inCell
    ? toSegments(left, right, steps)
    : unanchorMovedIslands(toSegments(left, right, steps));
  const out: NodeJSON[] = [];

  const emitUnpaired = (node: NodeJSON, kind: "insert" | "delete") => {
    if (inCell) {
      const text = blockTextDeep(node);
      if (text.trim() === "") {
        out.push(node);
        return;
      }
      const ref = tracker.next(kind === "delete" ? text : "");
      out.push(withBlockId(markSubtreeInline(node, kind, ref)));
      return;
    }
    out.push(markWholeBlock(node, kind, tracker));
  };

  for (const segment of segments) {
    if (segment.kind === "equal") {
      out.push(...segment.right);
      continue;
    }
    const { removed, added } = segment;
    if (removed.length === 0) {
      for (const node of added) emitUnpaired(node, "insert");
      continue;
    }
    if (added.length === 0) {
      for (const node of removed) emitUnpaired(node, "delete");
      continue;
    }
    const pairs = pairHunkBlocks(removed, added);
    let li = 0;
    let ri = 0;
    for (const [lIdx, rIdx] of pairs) {
      while (li < lIdx) emitUnpaired(removed[li++] as NodeJSON, "delete");
      while (ri < rIdx) emitUnpaired(added[ri++] as NodeJSON, "insert");
      out.push(diffPairedBlock(removed[li++] as NodeJSON, added[ri++] as NodeJSON, tracker));
    }
    while (li < removed.length) emitUnpaired(removed[li++] as NodeJSON, "delete");
    while (ri < added.length) emitUnpaired(added[ri++] as NodeJSON, "insert");
  }
  return out;
}

/**
 * Compares two versions of a Word Document into a redline's Blocks: unchanged paragraphs stay
 * untouched, modified paragraphs are diffed word-by-word, lists align item-by-item, and tables
 * keep their cells as cells with changes marked inside each cell.
 */
export function buildRedlineBlocks(
  earlier: WordRedlineVersionSource,
  current: WordRedlineVersionSource,
  currentAt: string,
): BuiltRedline {
  const tracker = createChangeTracker(currentAt);
  const blocks = diffBlockSequences(sourceBlocks(earlier), sourceBlocks(current), tracker, false);
  return {
    blocks,
    sources: current.kind === "package" ? current.structure.sources : new Map(),
    changes: tracker.changes,
    look: current.kind === "package" ? current.structure.look : null,
    noteNumbering: current.kind === "package" ? current.structure.noteNumbering : null,
    report: current.kind === "package" ? current.structure.report : null,
  };
}
