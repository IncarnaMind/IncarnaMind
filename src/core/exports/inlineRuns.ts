import type { Block, Inline } from "../mindText";

/** Maps one run of inline content; `inChart` when it is a Chart's sources. */
type MapRun = (content: Inline[], inChart: boolean) => Inline[];

/** Each run of inline content in the Blocks, in order, mapped by `map`; Chart sources if `charts`. */
export function mapInlines(blocks: readonly Block[], map: MapRun, charts = true): Block[] {
  const visit = (block: Block): Block => {
    switch (block.kind) {
      case "paragraph":
      case "heading":
      case "question":
        return { ...block, content: map(block.content, false) };
      case "list":
        return { ...block, items: block.items.map((item) => item.map(visit)) };
      case "quote":
        return { ...block, content: block.content.map(visit) };
      case "table":
        return {
          ...block,
          rows: block.rows.map((row) =>
            row.map((cell) => ({ ...cell, content: cell.content.map(visit) })),
          ),
        };
      // A chart's sources, side by side, are one cluster: "Source: (Acme, 2025, p. 4; …)".
      case "chart":
        return charts ? { ...block, sources: map(block.sources, true) } : block;
      default:
        return block;
    }
  };
  return blocks.map(visit);
}

/** As `mapInlines`, leaving a Chart's sources to its caption (#2412). */
export const mapProse = (blocks: readonly Block[], map: MapRun) => mapInlines(blocks, map, false);
