import type { Block, Inline, ListItem } from "./markdownParse";
import type { ObsidianCallout, ObsidianSpan } from "./obsidian";

interface IndexedSpan {
  index: number;
  span: ObsidianSpan;
}

function firstInlineStart(blocks: readonly Block[]): number | null {
  for (const block of blocks) {
    if (block.kind === "paragraph" || block.kind === "heading") {
      const found = firstStartInInlines(block.inlines);
      if (found !== null) return found;
    } else if (block.kind === "quote") {
      const found = firstInlineStart(block.blocks);
      if (found !== null) return found;
    } else if (block.kind === "list") {
      for (const item of block.items) {
        const found = firstStartInInlines(item.inlines) ?? firstInlineStart(item.children);
        if (found !== null) return found;
      }
    } else if (block.kind === "verbatim" || block.kind === "frontMatter") {
      return block.start;
    }
  }
  return null;
}

function firstStartInInlines(inlines: readonly Inline[]): number | null {
  for (const inline of inlines) {
    if (inline.kind === "text" || inline.kind === "code" || inline.kind === "embed") {
      return inline.start;
    }
    if (
      inline.kind === "strong" ||
      inline.kind === "em" ||
      inline.kind === "strike" ||
      inline.kind === "highlight" ||
      inline.kind === "link" ||
      inline.kind === "wikilink"
    ) {
      const found = firstStartInInlines(inline.children);
      if (found !== null) return found;
    }
  }
  return null;
}

function splitTextBySpans(
  start: number,
  end: number,
  links: readonly IndexedSpan[],
  highlights: readonly IndexedSpan[],
): Inline[] {
  const activeLinks = links.filter((item) => item.span.end > start && item.span.start < end);
  const activeHighlights = highlights.filter(
    (item) => item.span.end > start && item.span.start < end,
  );
  if (activeLinks.length === 0 && activeHighlights.length === 0) {
    return [{ kind: "text", start, end }];
  }

  const points = new Set<number>([start, end]);
  for (const { span } of [...activeLinks, ...activeHighlights]) {
    if (span.start > start && span.start < end) points.add(span.start);
    if (span.end > start && span.end < end) points.add(span.end);
  }
  const sorted = [...points].sort((a, b) => a - b);
  const out: Inline[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const from = sorted[i] ?? start;
    const to = sorted[i + 1] ?? end;
    if (from >= to) continue;
    const link = activeLinks.find((item) => item.span.start <= from && item.span.end >= to);
    const highlighted = activeHighlights.some(
      (item) => item.span.start <= from && item.span.end >= to,
    );
    let node: Inline =
      link?.span.kind === "embed"
        ? { kind: "embed", spanIndex: link.index, start: from, end: to }
        : link?.span.kind === "wikilink"
          ? {
              kind: "wikilink",
              spanIndex: link.index,
              children: [{ kind: "text", start: from, end: to }],
            }
          : { kind: "text", start: from, end: to };
    if (highlighted && node.kind !== "embed") {
      const prev = out.at(-1);
      if (prev?.kind === "highlight") {
        prev.children.push(node);
        continue;
      }
      node = { kind: "highlight", children: [node] };
    }
    out.push(node);
  }
  return out;
}

function applyInlines(
  inlines: readonly Inline[],
  links: readonly IndexedSpan[],
  highlights: readonly IndexedSpan[],
): Inline[] {
  return inlines.flatMap((inline): Inline[] => {
    if (inline.kind === "text") {
      return splitTextBySpans(inline.start, inline.end, links, highlights);
    }
    if (
      inline.kind === "strong" ||
      inline.kind === "em" ||
      inline.kind === "strike" ||
      inline.kind === "highlight"
    ) {
      return [{ ...inline, children: applyInlines(inline.children, links, highlights) }];
    }
    if (inline.kind === "link") {
      return [{ ...inline, children: applyInlines(inline.children, links, highlights) }];
    }
    return [inline];
  });
}

function calloutForQuote(
  blocks: readonly Block[],
  body: string,
  callouts: readonly ObsidianCallout[],
): { type: string } | undefined {
  if (callouts.length === 0) return undefined;
  const start = firstInlineStart(blocks);
  if (start === null) return undefined;
  for (const callout of callouts) {
    if (callout.offset <= start) {
      const between = body.slice(callout.offset, start);
      if (!between.includes("\n") && /^[ >\t]*$/.test(between)) {
        return { type: callout.type };
      }
    }
  }
  return undefined;
}

function applyBlocks(
  blocks: readonly Block[],
  body: string,
  links: readonly IndexedSpan[],
  highlights: readonly IndexedSpan[],
  callouts: readonly ObsidianCallout[],
): Block[] {
  return blocks.map((block): Block => {
    switch (block.kind) {
      case "heading":
        return { ...block, inlines: applyInlines(block.inlines, links, highlights) };
      case "paragraph":
        return { ...block, inlines: applyInlines(block.inlines, links, highlights) };
      case "quote": {
        const callout = calloutForQuote(block.blocks, body, callouts);
        return {
          ...block,
          blocks: applyBlocks(block.blocks, body, links, highlights, callouts),
          ...(callout && { callout }),
        };
      }
      case "list":
        return {
          ...block,
          items: block.items.map(
            (item): ListItem => ({
              ...item,
              inlines: applyInlines(item.inlines, links, highlights),
              children: applyBlocks(item.children, body, links, highlights, callouts),
            }),
          ),
        };
      case "table":
        return {
          ...block,
          head: block.head.map((cell) => applyInlines(cell, links, highlights)),
          rows: block.rows.map((row) => row.map((cell) => applyInlines(cell, links, highlights))),
        };
      default:
        return block;
    }
  });
}

/**
 * Decorates Markdown blocks parsed from an Obsidian note's `body` with wikilinks, embeds,
 * `==highlights==`, and callout quotes while keeping every text offset aligned to `body` (#576).
 */
export function applyObsidianMarkup(
  blocks: readonly Block[],
  body: string,
  spans: readonly ObsidianSpan[],
  callouts: readonly ObsidianCallout[],
): Block[] {
  if (spans.length === 0 && callouts.length === 0) return [...blocks];
  const links: IndexedSpan[] = [];
  const highlights: IndexedSpan[] = [];
  spans.forEach((span, index) => {
    if (span.kind === "highlight") highlights.push({ index, span });
    else links.push({ index, span });
  });
  return applyBlocks(blocks, body, links, highlights, callouts);
}
