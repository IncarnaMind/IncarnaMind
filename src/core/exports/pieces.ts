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
 * text is the AI's or the User's; a Citation, a chart's values and the
 * Bibliography are neither. Of what a change still waiting adds (`suggested`)
 * only the words someone commented on are given, as neither. A Word file's own
 * tracked changes are read as if accepted (#4978).
 */
export function* piecesOf(blocks: readonly Block[], suggested = false): Generator<Piece> {
  for (const block of blocks) {
    const added = suggested || waits(block.inserted);
    switch (block.kind) {
      case "paragraph":
      case "heading":
      case "question":
        for (const inline of block.content) {
          const { comments } = inline.kind === "text" ? inline.marks : {};
          if (added || waits(inline.inserted)) {
            if (comments) yield { key: inline, authorship: "neither", comments };
            continue;
          }
          if (inline.kind === "footnote")
            yield { key: inline, authorship: "neither", sentences: failedIn(inline.content) };
          if (inline.kind !== "text") continue;
          const authorship = inline.ai ? "ai" : inline.text.trim() === "" ? "neither" : "own";
          yield {
            key: inline,
            authorship,
            sentences: failedIn([inline]),
            ...(comments && { comments }),
          };
        }
        break;
      case "list":
        for (const item of block.items) yield* piecesOf(item, added);
        break;
      case "quote":
        yield* piecesOf(block.content, added);
        break;
      case "table":
        for (const row of block.rows)
          for (const cell of row) yield* piecesOf(cell.content, added || waits(cell.inserted));
        break;
    }
  }
}

/** The sentences of a Mind's Blocks whose check isn't good, each once. */
export function sentencesToComment(blocks: readonly Block[]): FailedSentence[] {
  const failed = new Map<string, FailedSentence>();
  for (const { sentences = [] } of piecesOf(blocks))
    for (const each of sentences) failed.set(each.id, each);
  return [...failed.values()];
}
