import type { Block, Inline } from "./markdownParse";

/** Calls `visit` with each inline of the blocks, in reading order, one before those inside it. */
export function eachInline(blocks: readonly Block[], visit: (inline: Inline) => void): void {
  const inlines = (list: readonly Inline[]): void => {
    for (const inline of list) {
      visit(inline);
      if ("children" in inline) inlines(inline.children);
    }
  };
  for (const block of blocks) {
    if (block.kind === "heading" || block.kind === "paragraph") inlines(block.inlines);
    else if (block.kind === "quote") {
      inlines(block.callout?.title ?? []);
      eachInline(block.blocks, visit);
    } else if (block.kind === "list") {
      for (const item of block.items) {
        inlines(item.inlines);
        eachInline(item.children, visit);
      }
    } else if (block.kind === "table") {
      for (const row of [block.head, ...block.rows]) row.forEach(inlines);
    }
  }
}
