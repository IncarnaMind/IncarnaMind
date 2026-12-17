/**
 * A workbook table cell's lines, as the core's check and the editor's counts both read them
 * (#4021): one reader over either document, so the two give the same tables (#3920).
 */
import { BLOCK_ID_ATTRIBUTE, PROPOSAL_ATTRIBUTE } from "../core/api";
import { readProposalAttribute, TEXT_BLOCKS } from "./proposals";
import { workbookCellSpans } from "./workbookCellSpans";
import type { WorkbookSentenceInput } from "./workbookTable";

/** How to walk a cell of one kind of document: the Note's Yjs blocks or the editor's nodes. */
export interface CellTree<Node> {
  children(node: Node): readonly Node[];
  name(node: Node): string;
  attribute(node: Node, name: string): unknown;
  /** A text block's words as the check reads them, untrimmed. */
  words(node: Node): string;
}

interface CellBlock {
  readonly blockId: string;
  readonly words: string;
}

/** A cell as the check reads it. */
export interface WorkbookCellLines {
  /** Its first paragraph's Block id: what the workbook's record knows the cell by. */
  readonly blockId: string;
  /** Every line of the cell: each paragraph after the first is a further line, as a line break is. */
  readonly text: string;
  /**
   * Its first paragraph, where other paragraphs follow it: whether a cell holds a figure is read
   * from it alone, so "2200" over "(estimate)" stays a figure.
   */
  readonly head?: string;
  /** Each sentence of the cell, by the paragraph it is in. */
  sentences(): WorkbookSentenceInput[];
}

const idOf = (value: unknown): string => (typeof value === "string" ? value : "");

function addBlocks<Node>(nodes: readonly Node[], tree: CellTree<Node>, blocks: CellBlock[]): void {
  for (const child of nodes) {
    // A paragraph a change would add isn't the Note's until it is accepted; the first stands as
    // the cell's own, as it always has.
    if (
      blocks.length > 0 &&
      readProposalAttribute(tree.attribute(child, PROPOSAL_ATTRIBUTE))?.kind === "insert"
    ) {
      continue;
    }
    if (TEXT_BLOCKS.has(tree.name(child))) {
      const blockId = idOf(tree.attribute(child, BLOCK_ID_ATTRIBUTE));
      blocks.push({ blockId, words: tree.words(child) });
    } else addBlocks(tree.children(child), tree, blocks);
  }
}

function sentencesOf(blocks: readonly CellBlock[]): WorkbookSentenceInput[] {
  const sentences: WorkbookSentenceInput[] = [];
  for (const { blockId, words } of blocks) {
    if (blockId === "") continue;
    const occurrences = new Map<string, number>();
    for (const span of workbookCellSpans(words)) {
      const text = words.slice(span.from, span.to);
      const occurrence = occurrences.get(text) ?? 0;
      occurrences.set(text, occurrence + 1);
      sentences.push({ blockId, occurrence, text });
    }
  }
  return sentences;
}

class CellLines implements WorkbookCellLines {
  readonly head: string | undefined;
  constructor(
    readonly blockId: string,
    readonly text: string,
    head: string,
    /** The cell's text blocks, or the words of its one paragraph. */
    private readonly blocks: readonly CellBlock[] | string,
  ) {
    this.head = head === text ? undefined : head;
  }

  sentences(): WorkbookSentenceInput[] {
    const { blockId, blocks } = this;
    return sentencesOf(typeof blocks === "string" ? [{ blockId, words: blocks }] : blocks);
  }
}

/** The lines of a workbook table `cell` (#4021). */
export function workbookCellLines<Node>(cell: Node, tree: CellTree<Node>): WorkbookCellLines {
  const children = tree.children(cell);
  const first = children[0];
  const blockId = first === undefined ? "" : idOf(tree.attribute(first, BLOCK_ID_ATTRIBUTE));
  if (children.length === 1 && first !== undefined && TEXT_BLOCKS.has(tree.name(first))) {
    const words = tree.words(first);
    const text = words.trim();
    return new CellLines(blockId, text, text, words);
  }
  const blocks: CellBlock[] = [];
  addBlocks(children, tree, blocks);
  const text = blocks
    .map((block) => block.words)
    .join("\n")
    .trim();
  return new CellLines(blockId, text, blocks[0]?.words.trim() ?? "", blocks);
}
