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

export function withAddedColumnAlign<T extends { cell: Record<string, unknown> }>(
  base: T,
  column: { old: number | null; next: number | null } | undefined,
  align: readonly TableAlign[] | null | undefined,
): T {
  if (column?.old == null && column?.next != null && align?.[column.next]) {
    return applySentAlign(base, align[column.next]);
  }
  return base;
}
