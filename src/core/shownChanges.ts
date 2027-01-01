/**
 * Someone's changes from a Word file, read as changes (#734, see
 * `theirChangesReading`): what a model and the reader of an export are
 * shown. Inline content in stretches by the change each is part of, a
 * Block's change on its words, and Blocks with every change accepted.
 */
import { type Block, type Inline, isWordChange, type Pending, type TableCell } from "./mindText";

/** A change as shown: what it does to the words it is on, and who made it when. */
export interface ShownChange {
  kind: "insert" | "delete";
  pending: Pending;
}

/** A stretch of inline content one change is on, or none is. */
export interface ChangeSpan {
  change: ShownChange | null;
  content: Inline[];
}

const changeOf = (inline: Inline): ShownChange | null =>
  inline.deleted
    ? { kind: "delete", pending: inline.deleted }
    : inline.inserted
      ? { kind: "insert", pending: inline.inserted }
      : null;

const sameChange = (a: ShownChange | null, b: ShownChange | null) =>
  a === b || (a !== null && b !== null && a.kind === b.kind && a.pending.id === b.pending.id);

/** Inline content in stretches, each with the change it is part of, in order. */
export function changeSpans(content: readonly Inline[]): ChangeSpan[] {
  const spans: ChangeSpan[] = [];
  for (const inline of content) {
    const change = changeOf(inline);
    const last = spans.at(-1);
    if (last && sameChange(last.change, change)) last.content.push(inline);
    else spans.push({ change, content: [inline] });
  }
  return spans;
}

/** A Block's words, each with the change the Block is part of as a whole: a paragraph someone added. */
export function changedContent(block: Block & { content: Inline[] }): Inline[] {
  const { inserted, deleted } = block;
  if (!inserted && !deleted) return block.content;
  return block.content.map((inline) => ({
    ...inline,
    ...(inserted && { inserted }),
    ...(deleted && { deleted }),
  }));
}

/** What a change's note says it did: added words, removed them, or replaced some with others. */
export type NotedChange = Omit<ShownChange, "kind"> & { kind: ShownChange["kind"] | "replace" };

/**
 * The change whose note goes after the span at `at`, if it ends one there: the
 * last part of a change, a replacement's words removed and then added.
 */
export function changeEnding(spans: readonly ChangeSpan[], at: number): NotedChange | null {
  const change = spans[at]?.change;
  if (!change || spans[at + 1]?.change?.pending.id === change.pending.id) return null;
  const before = spans[at - 1]?.change;
  const replaced = before?.pending.id === change.pending.id && before.kind !== change.kind;
  return replaced ? { ...change, kind: "replace" } : change;
}

/**
 * Someone else's change from their Word file, which "accepted" applies; the AI's own stays
 * waiting (#2292).
 */
const someoneElses = (pending: Pending | undefined): boolean => isWordChange(pending);

function withoutInserted(value: Inline): Inline;
function withoutInserted(value: Block): Block;
function withoutInserted(value: Inline | Block): Inline | Block {
  const { inserted: _inserted, ...rest } = value;
  return rest;
}

function acceptedInline(content: readonly Inline[]): Inline[] {
  return content.flatMap((inline): Inline[] => {
    if (someoneElses(inline.deleted)) return [];
    const kept = someoneElses(inline.inserted) ? withoutInserted(inline) : inline;
    return kept.kind === "footnote" ? [{ ...kept, content: acceptedInline(kept.content) }] : [kept];
  });
}

function acceptedTableRows(rows: readonly TableCell[][]): TableCell[][] {
  const rowKept = rows.map(
    (row) =>
      row.length > 0 &&
      !row.every((cell) => someoneElses(cell.deleted) || someoneElses(cell.cellChange?.deleted)),
  );
  const taken = rows.map(() => new Set<number>());
  const placedRaw: { col: number; across: number; down: number; cell: TableCell }[][] = rows.map(
    () => [],
  );
  const colDeleted = new Map<number, boolean>();
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] as TableCell[];
    let col = 0;
    for (const cell of row) {
      while (taken[r]?.has(col)) col++;
      const startCol = col;
      const across = Math.max(1, cell.colspan);
      const down = Math.min(Math.max(1, cell.rowspan), rows.length - r);
      for (let rr = r; rr < r + down; rr++) {
        for (let cc = startCol; cc < startCol + across; cc++) taken[rr]?.add(cc);
      }
      placedRaw[r]?.push({ col: startCol, across, down, cell });
      if (rowKept[r] && across === 1) {
        const del = Boolean(someoneElses(cell.cellChange?.deleted));
        const prev = colDeleted.get(startCol);
        colDeleted.set(startCol, prev === undefined ? del : prev && del);
      }
      col += across;
    }
  }
  const deletedCols = new Set<number>();
  for (const [c, del] of colDeleted) if (del) deletedCols.add(c);

  const injected = new Map<number, { col: number; cell: TableCell }[]>();
  const kept: TableCell[][] = [];

  for (let r = 0; r < rows.length; r++) {
    const placed: { col: number; cell: TableCell }[] = [];
    for (const { col: startCol, across, down, cell } of placedRaw[r] ?? []) {
      const droppedSpan =
        across > 1
          ? Array.from({ length: across }, (_, i) => startCol + i).filter((c) => deletedCols.has(c))
              .length
          : 0;
      const narrowedAcross = across - droppedSpan;
      if (!rowKept[r]) {
        if (narrowedAcross < 1) continue;
        let firstKept = -1;
        let staying = 0;
        for (let rr = r + 1; rr < r + down; rr++) {
          if (rowKept[rr]) {
            if (firstKept === -1) firstKept = rr;
            staying++;
          }
        }
        if (firstKept !== -1) {
          const list = injected.get(firstKept) ?? [];
          list.push({
            col: startCol,
            cell: {
              header: cell.header,
              colspan: narrowedAcross,
              rowspan: staying,
              align: cell.align,
              content: [{ kind: "paragraph", content: [] }],
            },
          });
          injected.set(firstKept, list);
        }
        continue;
      }
      if (someoneElses(cell.cellChange?.deleted) || narrowedAcross < 1) continue;
      let rowspan = down;
      if (down > 1) {
        rowspan = 0;
        for (let rr = r; rr < r + down; rr++) if (rowKept[rr]) rowspan++;
        rowspan = Math.max(1, rowspan);
      }
      const { inserted: _ins, deleted: _del, cellChange, ...rest } = cell;
      const keptCellChange =
        cellChange && !someoneElses(cellChange.inserted) && !someoneElses(cellChange.deleted)
          ? { cellChange }
          : {};
      placed.push({
        col: startCol,
        cell: {
          ...rest,
          colspan: narrowedAcross,
          rowspan,
          ...(!someoneElses(cell.inserted) && cell.inserted && { inserted: cell.inserted }),
          ...(!someoneElses(cell.deleted) && cell.deleted && { deleted: cell.deleted }),
          ...keptCellChange,
          content: withTheirChangesAccepted(cell.content),
        },
      });
    }
    if (!rowKept[r]) continue;
    const extra = injected.get(r);
    const merged = extra
      ? [...placed, ...extra].sort((a, b) => a.col - b.col).map((entry) => entry.cell)
      : placed.map((entry) => entry.cell);
    if (merged.length > 0) kept.push(merged);
  }
  return kept;
}

/**
 * Blocks with someone else's changes accepted: what they added kept as plain text, what they
 * removed gone. The AI's own changes stay marked (#2292).
 */
export function withTheirChangesAccepted(blocks: readonly Block[]): Block[] {
  return blocks.flatMap((block): Block[] => {
    if (someoneElses(block.deleted)) return [];
    const kept = someoneElses(block.inserted) ? withoutInserted(block) : block;
    switch (kept.kind) {
      case "paragraph":
      case "heading":
      case "question":
        return [{ ...kept, content: acceptedInline(kept.content) }];
      case "list":
        return [{ ...kept, items: kept.items.map(withTheirChangesAccepted) }];
      case "quote":
        return [{ ...kept, content: withTheirChangesAccepted(kept.content) }];
      case "table": {
        const rows = acceptedTableRows(kept.rows);
        return rows.length > 0 ? [{ ...kept, rows }] : [];
      }
      case "chart":
        return [{ ...kept, sources: acceptedInline(kept.sources) }];
      default:
        return [kept];
    }
  });
}
