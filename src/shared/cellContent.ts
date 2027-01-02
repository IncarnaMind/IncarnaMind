import * as Y from "yjs";
import {
  GENERATED_MARK,
  KEPT_USER_MARK,
  PROPOSAL_ATTRIBUTE,
  type ProposalAttribute,
  WORD_CHANGE_ID,
} from "../core/api";

export interface JsonCellNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: readonly { type: string }[];
  content?: readonly JsonCellNode[];
}

const CELL_CONTAINERS = new Set([
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "taskList",
  "listItem",
  "taskItem",
  "blockquote",
  "codeBlock",
]);

const TEXT_BLOCKS = new Set(["paragraph", "heading"]);

export interface CellTextRun {
  text: string;
  generated: boolean;
}

export interface CellNodeReading<N> {
  name(node: N): string;
  children(node: N): readonly N[];
  /** Text runs when `node` is a text leaf/container, or `null` for element nodes. */
  textRuns(node: N): readonly CellTextRun[] | null;
  proposalKind(node: N): "insert" | "delete" | null;
}

function proposalKindOf(value: unknown): "insert" | "delete" | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.request !== "string") return null;
  return record.kind === "insert" || record.kind === "delete" ? record.kind : null;
}

/** Whether `rowRef` is an unaccepted AI-inserted row (not a Word-tracked change). */
export const isPendingAiInsertedRow = (rowRef: ProposalAttribute | null | undefined): boolean =>
  Boolean(rowRef && rowRef.kind === "insert" && !rowRef.id.startsWith(WORD_CHANGE_ID));

/** Whether a single child node inside a cell holds User content (text or non-inserted inline/block). */
export function isUserContentNodeIn<N>(
  node: N,
  reading: CellNodeReading<N>,
  includeInline = true,
): boolean {
  const runs = reading.textRuns(node);
  if (runs !== null) return runs.some((run) => run.text !== "" && !run.generated);
  if (CELL_CONTAINERS.has(reading.name(node))) {
    return hasUserContentIn(node, reading, includeInline);
  }
  return includeInline && reading.proposalKind(node) !== "insert";
}

/**
 * Whether `node` holds User content: non-empty text without `GENERATED_MARK`, or
 * (when `includeInline` is true) an inline node not inserted by a pending Proposal.
 */
export function hasUserContentIn<N>(
  node: N,
  reading: CellNodeReading<N>,
  includeInline = true,
): boolean {
  for (const child of reading.children(node)) {
    if (isUserContentNodeIn(child, reading, includeInline)) return true;
  }
  return false;
}

/** Whether `node` holds any content at all (non-empty text or an inline node). */
export function holdsAnyContentIn<N>(node: N, reading: CellNodeReading<N>): boolean {
  const isTextBlock = TEXT_BLOCKS.has(reading.name(node));
  for (const child of reading.children(node)) {
    const runs = reading.textRuns(child);
    if (runs !== null) {
      if (runs.some((run) => run.text !== "")) return true;
      continue;
    }
    if (isTextBlock || holdsAnyContentIn(child, reading)) return true;
  }
  return false;
}

/**
 * Single rule deciding whether the User filled a table cell:
 * - Inside an unaccepted AI-inserted row (`pendingAiRow`), only User content counts (words the AI
 *   suggested with `GENERATED_MARK` do not).
 * - In any other row (including an AI row the User accepted, or a Word-tracked row), any non-empty
 *   content counts.
 */
export function isUserFilledCell<N>(
  cell: N,
  pendingAiRow: boolean,
  reading: CellNodeReading<N>,
): boolean {
  return pendingAiRow ? hasUserContentIn(cell, reading, true) : holdsAnyContentIn(cell, reading);
}

type YNode = Y.XmlElement | Y.XmlText;

const Y_CELL_READING: CellNodeReading<YNode> = {
  name: (node) => (node instanceof Y.XmlElement ? node.nodeName : ""),
  children: (node) =>
    node instanceof Y.XmlElement
      ? node
          .toArray()
          .filter(
            (child): child is YNode => child instanceof Y.XmlElement || child instanceof Y.XmlText,
          )
      : [],
  textRuns: (node) => {
    if (!(node instanceof Y.XmlText)) return null;
    const runs: CellTextRun[] = [];
    for (const run of node.toDelta() as {
      insert: unknown;
      attributes?: Record<string, unknown>;
    }[]) {
      if (typeof run.insert === "string") {
        runs.push({
          text: run.insert,
          generated: Boolean(
            run.attributes &&
              (GENERATED_MARK in run.attributes || KEPT_USER_MARK in run.attributes),
          ),
        });
      }
    }
    return runs;
  },
  proposalKind: (node) =>
    node instanceof Y.XmlElement ? proposalKindOf(node.getAttribute(PROPOSAL_ATTRIBUTE)) : null,
};

const JSON_CELL_READING: CellNodeReading<JsonCellNode> = {
  name: (node) => node.type ?? "",
  children: (node) => node.content ?? [],
  textRuns: (node) =>
    node.type === "text"
      ? [
          {
            text: node.text ?? "",
            generated: Boolean(
              node.marks?.some(
                (mark) => mark.type === GENERATED_MARK || mark.type === KEPT_USER_MARK,
              ),
            ),
          },
        ]
      : null,
  proposalKind: (node) => proposalKindOf(node.attrs?.[PROPOSAL_ATTRIBUTE]),
};

/**
 * Whether `node` holds User content: text without `GENERATED_MARK`, or (when `includeInline` is
 * true, for unmarked cells the User created) an inline node not inserted by a pending Proposal.
 */
export function hasUserCellContent(node: Y.XmlElement, includeInline = true): boolean {
  return hasUserContentIn(node, Y_CELL_READING, includeInline);
}

/** Whether `element` holds any content (words or an inline node); empty paragraphs hold nothing. */
export function holdsContent(element: Y.XmlElement): boolean {
  return holdsAnyContentIn(element, Y_CELL_READING);
}

export function isUserFilledYCell(cell: Y.XmlElement, pendingAiRow: boolean): boolean {
  return isUserFilledCell(cell, pendingAiRow, Y_CELL_READING);
}

export function isUserContentYNode(node: Y.XmlElement): boolean {
  return isUserContentNodeIn(node, Y_CELL_READING, true);
}

export function isUserFilledJsonCell(cell: JsonCellNode, pendingAiRow: boolean): boolean {
  return isUserFilledCell(cell, pendingAiRow, JSON_CELL_READING);
}
