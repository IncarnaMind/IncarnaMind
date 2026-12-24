import type { Block } from "./markdown";

/** The most of each a view draws: past these the window stands still for seconds, or for good. */
export const MOST_PARAGRAPHS = 100_000;
export const MOST_BLOCKS = 100_000;
export const MOST_CUES = 20_000;

/** How many blocks a Markdown text draws, those inside its quotes, lists and tables among them. */
export function blockCount(blocks: readonly Block[]): number {
  let count = 0;
  const waiting = [blocks];
  for (let some = waiting.pop(); some; some = waiting.pop()) {
    count += some.length;
    for (const block of some) {
      if (block.kind === "quote") waiting.push(block.blocks);
      else if (block.kind === "table") count += block.rows.length;
      else if (block.kind === "list") {
        count += block.items.length;
        for (const item of block.items) waiting.push(item.children);
      }
    }
  }
  return count;
}
