import {
  type Block,
  type FailedSentence,
  type Inline,
  isWordChange,
  type Pending,
} from "../mindText";
import type { Piece } from "./passages";

const waits = (inserted: Pending | undefined) => inserted !== undefined && !isWordChange(inserted);

/** The sentences to comment on in some words, each once. */
export const failedIn = (content: readonly Inline[]): FailedSentence[] => [
  ...new Set(
    content.flatMap((each) =>
      each.kind === "text" && each.sentenceCheck ? [each.sentenceCheck] : [],
    ),
  ),
];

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
          if (inline.kind === "footnote" && !waits(inline.inserted))
            yield { key: inline, authorship: "neither", sentences: failedIn(inline.content) };
          if (inline.kind !== "text" || waits(inline.inserted)) continue;
          const authorship = inline.ai ? "ai" : inline.text.trim() === "" ? "neither" : "own";
          yield {
            key: inline,
            authorship,
            sentences: failedIn([inline]),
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

/** The text pieces someone commented on, in Blocks only suggested: nothing else is said of such words. */
export function* commentedPiecesOf(blocks: readonly Block[]): Generator<Piece> {
  for (const { key, comments } of piecesOf(blocks))
    if (comments) yield { key, authorship: "neither", comments };
}

/** The sentences of a Mind's Blocks whose check isn't good, each once. */
export function sentencesToComment(blocks: readonly Block[]): FailedSentence[] {
  const failed = new Map<string, FailedSentence>();
  for (const { sentences = [] } of piecesOf(blocks))
    for (const each of sentences) failed.set(each.id, each);
  return [...failed.values()];
}
