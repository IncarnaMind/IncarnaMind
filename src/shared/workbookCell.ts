/**
 * A workbook table cell's lines, as the core's check and the editor's counts both read them
 * (#4021): one reader over either document, so the two give the same tables (#3920).
 */
import { BLOCK_ID_ATTRIBUTE, PROPOSAL_ATTRIBUTE } from "../core/api";
import { readProposalAttribute, TEXT_BLOCKS } from "./proposals";
import { INLINE_NODE } from "./sentences";
import { workbookCellSpans } from "./workbookCellSpans";
import type { WorkbookSentenceInput } from "./workbookTable";

/** How to walk a cell of one kind of document: the Note's Yjs blocks or the editor's nodes. */
export interface CellTree<Node> {
  children(node: Node): readonly Node[];
  name(node: Node): string;
  attribute(node: Node, name: string): unknown;
  /** A text block's words as the check reads them, untrimmed. */
  words(node: Node): string;
  /** Whether a text block with an inline node in its words holds one that says something they don't. */
  holed(node: Node): boolean;
}

interface CellBlock {
  readonly blockId: string;
  readonly words: string;
}

/** A cell as the check reads it. */
export interface WorkbookCellLines {
  /**
   * The Block id the workbook's record knows the cell by: the paragraph the import wrote, wherever
   * it now is in the cell (a list's item), else its first paragraph's.
   */
  readonly blockId: string;
  /**
   * Every line of the cell: each paragraph after the first is a further line, as a line break is;
   * an empty one, or one of spaces alone, adds nothing. A cell that holds what no words here say,
   * such as a control nobody filled in, reads as an empty one, whatever it says beside it (#4978).
   */
  readonly text: string;
  /**
   * Its first line, where other lines follow it: whether a cell holds a figure is read from it
   * alone, so "2200" over "(estimate)" stays a figure.
   */
  readonly head?: string;
  /** Each sentence of the cell, by the paragraph it is in. */
  sentences(): WorkbookSentenceInput[];
}

const idOf = (value: unknown): string => (typeof value === "string" ? value : "");

function addBlocks<Node>(nodes: readonly Node[], tree: CellTree<Node>, blocks: Node[]): void {
  for (const child of nodes) {
    // A paragraph a change would add isn't the Note's until it is accepted; the first stands as
    // the cell's own, as it always has.
    if (
      blocks.length > 0 &&
      readProposalAttribute(tree.attribute(child, PROPOSAL_ATTRIBUTE))?.kind === "insert"
    ) {
      continue;
    }
    if (TEXT_BLOCKS.has(tree.name(child))) blocks.push(child);
    // A table in the cell has rows of its own (#4978).
    else if (tree.name(child) !== "table") addBlocks(tree.children(child), tree, blocks);
  }
}

/** The cell's only paragraph, or its text blocks at any depth, first to last. */
function blocksOf<Node>(cell: Node, tree: CellTree<Node>): { only?: Node; blocks: Node[] } {
  const children = tree.children(cell);
  const first = children[0];
  if (children.length === 1 && first !== undefined && TEXT_BLOCKS.has(tree.name(first))) {
    return { only: first, blocks: [first] };
  }
  const blocks: Node[] = [];
  addBlocks(children, tree, blocks);
  return { blocks };
}

const addressedIn = (
  ids: readonly string[],
  addresses: Readonly<Record<string, string>> | undefined,
): string => (addresses && ids.find((id) => addresses[id] !== undefined)) ?? ids[0] ?? "";

/** `WorkbookCellLines.blockId` of `cell`, its words unread. */
export function workbookCellBlockId<Node>(
  cell: Node,
  tree: CellTree<Node>,
  addresses?: Readonly<Record<string, string>>,
): string {
  const ids = blocksOf(cell, tree).blocks.map((each) =>
    idOf(tree.attribute(each, BLOCK_ID_ATTRIBUTE)),
  );
  return addressedIn(ids, addresses);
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

/** The words of each of a cell's text blocks; none of a cell with a hole in it. */
function wordsRead<Node>(blocks: readonly Node[], tree: CellTree<Node>): string[] {
  const words = blocks.map((each) => tree.words(each));
  const holed = blocks.some(
    (each, index) => words[index]?.includes(INLINE_NODE) && tree.holed(each),
  );
  return holed ? words.map(() => "") : words;
}

/**
 * The lines of a workbook table `cell` (#4021), with the Block id of the paragraph `addresses`, the
 * workbook's cells by Block id, gives an address.
 */
export function workbookCellLines<Node>(
  cell: Node,
  tree: CellTree<Node>,
  addresses?: Readonly<Record<string, string>>,
): WorkbookCellLines {
  const { only, blocks: nodes } = blocksOf(cell, tree);
  if (only !== undefined) {
    const words = wordsRead([only], tree)[0] ?? "";
    const text = words.trim();
    return new CellLines(idOf(tree.attribute(only, BLOCK_ID_ATTRIBUTE)), text, text, words);
  }
  const words = wordsRead(nodes, tree);
  const blocks: CellBlock[] = nodes.map((each, index) => ({
    blockId: idOf(tree.attribute(each, BLOCK_ID_ATTRIBUTE)),
    words: words[index] ?? "",
  }));
  const lines = blocks.filter((block) => block.words.trim() !== "");
  const text = lines
    .map((block) => block.words)
    .join("\n")
    .trim();
  const blockId = addressedIn(
    blocks.map((block) => block.blockId),
    addresses,
  );
  return new CellLines(blockId, text, lines[0]?.words.trim() ?? "", blocks);
}
