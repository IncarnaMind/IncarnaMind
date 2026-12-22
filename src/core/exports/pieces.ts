import { type Block, isWordChange, type Pending } from "../mindText";
import type { Piece } from "./wordReview";

const waits = (inserted: Pending | undefined) => inserted !== undefined && !isWordChange(inserted);

/**
 * The text pieces of a Mind's Blocks in document order, as Word writes them, for
 * finding AI text's passages and the sentences to comment on (`Review.mark`):
 * text is the AI's or the User's; what a change still waiting adds, a
 * Citation, a chart's values and the Bibliography are neither. A Word file's own tracked
 * changes are read as if accepted (#4978).
 */
export function* piecesOf(blocks: readonly Block[]): Generator<Piece> {
  for (const block of blocks) {
    if (waits(block.inserted)) continue;
    switch (block.kind) {
      case "paragraph":
      case "heading":
      case "question":
        for (const inline of block.content) {
          if (inline.kind !== "text" || waits(inline.inserted)) continue;
          const authorship = inline.ai ? "ai" : inline.text.trim() === "" ? "neither" : "own";
          yield {
            key: inline,
            authorship,
            sentence: inline.sentenceCheck,
            ...(inline.marks.comments && { comments: inline.marks.comments }),
          };
        }
        break;
      case "list":
        for (const item of block.items) yield* piecesOf(item);
        break;
      case "quote":
        yield* piecesOf(block.content);
        break;
      case "table":
        for (const row of block.rows) for (const cell of row) yield* piecesOf(cell.content);
        break;
    }
  }
}
