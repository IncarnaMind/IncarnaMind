import type { NodeJSON } from "../../../shared/blockJson";
import type { XmlElement } from "../../documents/formats/xml";
import { type Counterpart, counterpartsOf } from "./mind";
import { baseCellOrigins } from "./tableChanges";

/** The indices in the longest increasing run of `values` (ignoring -1s): what stays in its place. */
export function longestIncreasing(values: readonly number[]): Set<number> {
  const tails: number[] = [];
  const tailIndex: number[] = [];
  const previous = new Array<number>(values.length).fill(-1);
  values.forEach((value, index) => {
    if (value < 0) return;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((tails[middle] as number) < value) low = middle + 1;
      else high = middle;
    }
    tails[low] = value;
    tailIndex[low] = index;
    previous[index] = low > 0 ? (tailIndex[low - 1] as number) : -1;
  });
  const kept = new Set<number>();
  for (let at = tailIndex[tails.length - 1] ?? -1; at >= 0; at = previous[at] as number) {
    kept.add(values[at] as number);
  }
  return kept;
}

/**
 * Whether every row and column of a `sameTableShape` table still comes from the same base `<w:tr>`
 * and `<w:tc>` rather than a shifted, moved, or deleted-and-replaced row or column (#5192).
 */
export function sameTableOrigins(
  baseRows: readonly NodeJSON[],
  rows: readonly NodeJSON[],
  origins: ReadonlyMap<NodeJSON, XmlElement>,
  baseKey: (node: NodeJSON) => string | null,
  currentOf: (blocks: readonly NodeJSON[]) => Counterpart[],
): boolean {
  const baseCells = baseCellOrigins(baseRows, origins, baseKey);
  const originOf = (cell: NodeJSON) => {
    for (const inner of currentOf(cell.content ?? [])) {
      const found = inner.key ? baseCells.get(inner.key) : undefined;
      if (found) return found;
    }
    return null;
  };
  const cellHasBaseKey = (baseCell: NodeJSON) =>
    counterpartsOf(baseCell.content ?? [], baseKey).some((inner) => inner.key !== null);

  const occupied: boolean[][] = rows.map(() => []);
  const colKeyed = new Set<number>();
  const colMatched = new Set<number>();

  for (let r = 0; r < rows.length; r++) {
    const baseRow = baseRows[r] as NodeJSON;
    const row = rows[r] as NodeJSON;
    const baseTr = origins.get(baseRow);
    const baseRowCells = baseRow.content ?? [];
    const curCells = row.content ?? [];
    let rowKeyed = false;
    let rowMatched = false;
    let col = 0;
    for (let c = 0; c < curCells.length; c++) {
      while (occupied[r]?.[col]) col++;
      const baseCell = baseRowCells[c] as NodeJSON;
      const cell = curCells[c] as NodeJSON;
      const baseTc = origins.get(baseCell);
      const colspan = Math.max(Math.trunc(Number(cell.attrs?.colspan)) || 1, 1);
      const rowspan = Math.max(Math.trunc(Number(cell.attrs?.rowspan)) || 1, 1);
      for (let dr = 0; dr < rowspan; dr++) {
        const line = occupied[r + dr];
        if (!line) continue;
        for (let dc = 0; dc < colspan; dc++) line[col + dc] = true;
      }
      const keyed = Boolean(baseTc && cellHasBaseKey(baseCell));
      if (keyed) {
        rowKeyed = true;
        if (colspan === 1) colKeyed.add(col);
      }
      const origin = originOf(cell);
      if (origin) {
        if ((baseTr && origin.tr !== baseTr) || (baseTc && origin.tc !== baseTc)) return false;
        if (baseTr && origin.tr === baseTr) rowMatched = true;
        if (baseTc && origin.tc === baseTc && colspan === 1) colMatched.add(col);
      }
      col += colspan;
    }
    if (rowKeyed && !rowMatched) return false;
  }
  for (const col of colKeyed) if (!colMatched.has(col)) return false;
  return true;
}
