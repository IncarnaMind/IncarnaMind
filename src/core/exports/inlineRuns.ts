import type { Block, Inline } from "../mindText";

/** Maps one run of inline content; `inChart` for a Chart's sources, `inNote` inside a footnote. */
type MapRun = (content: Inline[], inChart: boolean, inNote: boolean) => Inline[];

/** Each run of inline content in the Blocks, in order, mapped by `map`; Chart sources if `charts`. */
export function mapInlines(blocks: readonly Block[], map: MapRun, charts = true): Block[] {
  const mapContent = (content: Inline[], inChart: boolean, inNote: boolean): Inline[] => {
    if (!content.some((inline) => inline.kind === "footnote")) {
      return map(content, inChart, inNote);
    }
    const out: Inline[] = [];
    let segment: Inline[] = [];
    const flush = () => {
      if (segment.length === 0) return;
      out.push(...map(segment, inChart, inNote));
      segment = [];
    };
    for (const inline of content) {
      if (inline.kind === "footnote") {
        flush();
        out.push({ ...inline, content: mapContent(inline.content, false, true) });
      } else {
        segment.push(inline);
      }
    }
    flush();
    return out;
  };
  const visit = (block: Block): Block => {
    switch (block.kind) {
      case "paragraph":
      case "heading":
      case "question":
        return { ...block, content: mapContent(block.content, false, false) };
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
        return charts ? { ...block, sources: mapContent(block.sources, true, false) } : block;
      default:
        return block;
    }
  };
  return blocks.map(visit);
}

/** As `mapInlines`, leaving a Chart's sources to its caption (#2412). */
export const mapProse = (blocks: readonly Block[], map: MapRun) => mapInlines(blocks, map, false);
