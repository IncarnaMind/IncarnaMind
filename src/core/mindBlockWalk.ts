import type { Block, Footnote, Inline } from "./mindText";

export interface HeadingEntry {
  block: Extract<Block, { kind: "heading" }>;
  level: number;
  text: string;
}

/** Every heading of the Blocks, in the order a writer meets them (a table of contents, #1935). */
export function headingEntries(blocks: readonly Block[]): HeadingEntry[] {
  const entries: HeadingEntry[] = [];
  const visit = (block: Block) => {
    switch (block.kind) {
      case "heading": {
        const text = block.content
          .flatMap((inline) => (inline.kind === "text" ? [inline.text] : []))
          .join("")
          .trim();
        if (text !== "") entries.push({ block, level: block.level, text });
        break;
      }
      case "list":
        for (const item of block.items) for (const child of item) visit(child);
        break;
      case "quote":
        for (const child of block.content) visit(child);
        break;
      case "table":
        for (const row of block.rows)
          for (const cell of row) for (const child of cell.content) visit(child);
        break;
      default:
        break;
    }
  };
  for (const block of blocks) visit(block);
  return entries;
}

/**
 * Every Citation's footnote in the Blocks, in order, those inside the User's footnotes too
 * unless `inFootnotes` is false: there a Citation is words of the note, with no marker.
 */
export function footnotesIn(
  blocks: readonly Block[],
  { inFootnotes = true }: { inFootnotes?: boolean } = {},
): Footnote[] {
  const found: Footnote[] = [];
  const inInline = (content: readonly Inline[]) => {
    for (const inline of content) {
      if (inline.kind === "citation") found.push(inline.footnote);
      else if (inline.kind === "footnote" && inFootnotes) inInline(inline.content);
    }
  };
  const visit = (block: Block) => {
    switch (block.kind) {
      case "paragraph":
      case "heading":
      case "question":
        inInline(block.content);
        break;
      case "list":
        for (const item of block.items) item.forEach(visit);
        break;
      case "quote":
        block.content.forEach(visit);
        break;
      case "table":
        for (const row of block.rows) for (const cell of row) cell.content.forEach(visit);
        break;
      case "chart":
        inInline(block.sources);
        break;
    }
  };
  blocks.forEach(visit);
  return found;
}
