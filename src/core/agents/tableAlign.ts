import type * as Y from "yjs";
import type { TableAlign } from "../../shared/markdownTables";

export const alignOfCell = (cell: Y.XmlElement): TableAlign => {
  const align = cell.getAttribute("align");
  return align === "left" || align === "center" || align === "right" ? align : null;
};

export const delimiterOf = (align: TableAlign): string =>
  align === "center" ? ":---:" : align === "right" ? "---:" : align === "left" ? ":---" : "---";

export const delimiterRow = (aligns: readonly TableAlign[]): string =>
  `| ${aligns.map(delimiterOf).join(" | ")} |`;

/** One row of cells as a pipe table's heading row, to make its cells' Blocks from. */
export const pipeRow = (texts: readonly string[], align: readonly TableAlign[] | null): string =>
  `| ${texts.join(" | ")} |\n${delimiterRow(texts.map((_, i) => align?.[i] ?? null))}`;

export function applySentAlign<T extends { cell: Record<string, unknown> }>(
  inherited: T,
  sentAlign: TableAlign | undefined,
): T {
  if (sentAlign === undefined) return inherited;
  if (sentAlign) return { ...inherited, cell: { ...inherited.cell, align: sentAlign } };
  const cell = Object.fromEntries(
    Object.entries(inherited.cell).filter(([key]) => key !== "align"),
  );
  return { ...inherited, cell };
}

/**
 * Alignment for a row in a whole-table takeover (`work.taken`): explicit markers always apply;
 * `---` strips inherited alignment on newly added columns, or when another column sent a marker,
 * and otherwise preserves the alignment that stood in that column.
 */
export function takenCellLook<T extends { cell: Record<string, unknown> }>(
  base: Y.XmlElement | null,
  last: Y.XmlElement | null,
  lookOf: (cell: Y.XmlElement | null, sameColumn: boolean) => T,
  withNeighbour: (look: T, like: Y.XmlElement | null, width: null) => T,
  align: readonly TableAlign[] | null | undefined,
  column: number,
): T {
  const inherited = base ? lookOf(base, true) : withNeighbour(lookOf(last, false), last, null);
  if (!align) return inherited;
  const sent = align[column];
  if (sent === undefined) return inherited;
  if (sent !== null) return applySentAlign(inherited, sent);
  const hasAnyMarker = align.some((each) => each !== null);
  return !base || hasAnyMarker ? applySentAlign(inherited, null) : inherited;
}

/**
 * Alignment for an added column: takes whatever the sent table wrote, `---` (none) included, so a
 * new plain column beside a right-aligned column does not inherit its neighbour's alignment.
 */
export function withAddedColumnAlign<T extends { cell: Record<string, unknown> }>(
  base: T,
  column: { old: number | null; next: number | null } | undefined,
  align: readonly TableAlign[] | null | undefined,
): T {
  if (column?.old == null && column?.next != null && align) {
    return applySentAlign(base, align[column.next] ?? null);
  }
  return base;
}
