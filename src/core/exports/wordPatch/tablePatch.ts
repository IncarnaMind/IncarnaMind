import type { NodeJSON } from "../../../shared/blockJson";
import { wordAuthor } from "../../documents/formats/wordRowChanges";
import { child, elements, type XmlElement } from "../../documents/formats/xml";
import { isWordChange, type Pendings, type ReviewReading } from "../../mindText";
import {
  applySplices,
  closeTag,
  endOf,
  openTag,
  type Splice,
  sliceOf,
  startOf,
} from "../packagePatch/text";
import type { WordIds } from "../wordml";
import type { Review } from "../wordReview";
import { cellOnlyPending } from "../wordTableChanges";
import { type Counterpart, nodePendings } from "./mind";
import { sameTableOrigins } from "./tableOrigins";
import { rebuiltTable } from "./tableRebuild";
import {
  patchResolvedTableMarks,
  sameShapeResolvedMarks,
  splicesClash,
  type TableResolvedFlags,
} from "./tableResolvedMarks";
import { patchSameShapeTableSizes, sameTableShape } from "./tableSize";

export interface TablePatchHost {
  text: string;
  parents: ReadonlyMap<XmlElement, XmlElement>;
  origins: ReadonlyMap<NodeJSON, XmlElement>;
  merged: ReadonlyMap<NodeJSON, readonly XmlElement[]>;
  baseKey: (node: NodeJSON) => string | null;
  baseReading: ReviewReading;
  reading: ReviewReading | undefined;
  review: Review;
  ids: WordIds;
  currentOf: (blocks: readonly NodeJSON[]) => Counterpart[];
  hasTypedInCell: (cell: NodeJSON, enclosing: Pendings) => boolean;
  cell: (
    tc: XmlElement,
    baseCell: NodeJSON,
    cell: NodeJSON,
    baseRowPending: Pendings,
    curRowPending: Pendings,
    extra?: readonly XmlElement[],
    stripped?: { del?: boolean; ins?: boolean },
  ) => Splice[];
  counterpartXml: (counterpart: Counterpart) => string;
  removedCopy: (
    element: XmlElement,
    sources: readonly string[],
    extra?: readonly Splice[],
    moved?: boolean,
  ) => string;
  sourcesIn: (counterpart: Counterpart) => string[];
  keptBetween: (table: XmlElement) => string;
}

export const isHeaderRow = (row: NodeJSON) =>
  (row.content ?? []).length > 0 &&
  (row.content ?? []).every((cell) => cell.type === "tableHeader");

const WRAPPER_PROPERTIES = new Set(["w:sdtPr", "w:sdtEndPr", "w:customXmlPr"]);

/** Opens and closes content-control / custom-XML wrappers around rebuilt table rows and cells. */
export class Wrapping {
  private open: XmlElement[] = [];
  private readonly closed = new Set<XmlElement>();
  constructor(private readonly text: string) {}
  to(chain: readonly XmlElement[]): string {
    const wanted = chain.filter((each) => this.open.includes(each) || !this.closed.has(each));
    let same = 0;
    while (same < this.open.length && same < wanted.length && this.open[same] === wanted[same])
      same++;
    let xml = "";
    for (let at = this.open.length - 1; at >= same; at--) {
      const element = this.open[at] as XmlElement;
      xml += closeTag(element);
      this.closed.add(element);
    }
    for (const element of wanted.slice(same)) {
      xml += openTag(this.text, element);
      for (const each of elements(element))
        if (WRAPPER_PROPERTIES.has(each.name)) xml += sliceOf(this.text, each);
    }
    this.open = wanted;
    return xml;
  }
}

function hasNewCellLevelTableChanges(
  baseRows: readonly NodeJSON[],
  rows: readonly NodeJSON[],
  baseReading: ReviewReading | undefined,
  reading: ReviewReading | undefined,
): boolean {
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] as NodeJSON;
    const baseRow = baseRows[r];
    const rowPending = nodePendings(row, reading);
    const baseRowPending = baseRow ? nodePendings(baseRow, baseReading) : {};
    const cells = row.content ?? [];
    const baseCells = baseRow?.content ?? [];
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c] as NodeJSON;
      const baseCell = baseCells[c];
      const own = cellOnlyPending(nodePendings(cell, reading), rowPending);
      const baseOwn = baseCell
        ? cellOnlyPending(nodePendings(baseCell, baseReading), baseRowPending)
        : {};
      if (
        (own.inserted && own.inserted.id !== baseOwn.inserted?.id) ||
        (own.deleted && own.deleted.id !== baseOwn.deleted?.id)
      )
        return true;
    }
  }
  return false;
}

function hasFilledPadding(
  baseRows: readonly NodeJSON[],
  rows: readonly NodeJSON[],
  origins: ReadonlyMap<NodeJSON, XmlElement>,
): boolean {
  const filled = (node: NodeJSON): boolean =>
    Boolean(node.text?.trim()) ||
    Boolean(node.type && node.type !== "paragraph" && node.type !== "heading" && !node.content) ||
    (node.content ?? []).some(filled);
  return rows.some((row, r) =>
    (row.content ?? []).some((cell, c) => {
      const baseCell = (baseRows[r]?.content ?? [])[c];
      return (!baseCell || !origins.get(baseCell)) && filled(cell);
    }),
  );
}

function sameShapeTableSplices(
  host: TablePatchHost,
  element: XmlElement,
  baseRows: readonly NodeJSON[],
  rows: readonly NodeJSON[],
  tableResolved: TableResolvedFlags,
): { splices: Splice[]; resolvedMarks: ReturnType<typeof sameShapeResolvedMarks> } | null {
  if (
    !sameTableShape(baseRows, rows) ||
    !sameTableOrigins(baseRows, rows, host.origins, host.baseKey, host.currentOf)
  )
    return null;
  const sizes = patchSameShapeTableSizes(
    host.text,
    element,
    baseRows,
    rows,
    (node) => host.origins.get(node),
    isHeaderRow,
  );
  const basePendings = baseRows.map((row) => nodePendings(row, host.baseReading));
  const pendings = rows.map((row) => nodePendings(row, host.reading));
  if (
    pendings.some(
      (each, r) => each.inserted && each.inserted.id !== basePendings[r]?.inserted?.id,
    ) ||
    hasNewCellLevelTableChanges(baseRows, rows, host.baseReading, host.reading)
  )
    return null;
  const resolvedMarks = sameShapeResolvedMarks(
    baseRows,
    rows,
    host.origins,
    host.merged,
    tableResolved,
  );
  if (
    baseRows.some((row, r) => {
      const tr = host.origins.get(row);
      return Boolean(
        pendings[r]?.deleted &&
          pendings[r]?.deleted?.id !== basePendings[r]?.deleted?.id &&
          tr &&
          resolvedMarks.rows.get(tr)?.has("w:del"),
      );
    })
  )
    return null;
  if (
    [...resolvedMarks.resolvedCols.values()].includes("w:cellIns") &&
    baseRows.some((baseRow) => {
      const tr = host.origins.get(baseRow);
      if (!tr) return false;
      const trPr = child(tr, "w:trPr");
      if (!trPr || !child(trPr, "w:del") || resolvedMarks.rows.get(tr)?.has("w:del")) return false;
      return (baseRow.content ?? []).some((cell) => !host.origins.get(cell));
    })
  )
    return null;
  const taken = baseRows.flatMap((row, r) => {
    const now = pendings[r] ?? {};
    const was = basePendings[r] ?? {};
    return now.deleted && now.deleted.id !== was.deleted?.id
      ? host.review.rowTakenOut(host.origins.get(row), now)
      : [];
  });
  const resolved = patchResolvedTableMarks(host.text, resolvedMarks);
  return splicesClash(taken, sizes, resolved)
    ? null
    : { splices: [...sizes, ...taken, ...resolved], resolvedMarks };
}

function tableResolvedFlags(
  counterpart: Counterpart,
  based: Counterpart,
  host: TablePatchHost,
): TableResolvedFlags {
  const baseTable = based.pending;
  const curTable = counterpart.pending;
  return {
    ...(isWordChange(baseTable.deleted) &&
      curTable.deleted?.id !== baseTable.deleted.id && {
        del: { id: baseTable.deleted.id, author: wordAuthor(baseTable.deleted.by) },
      }),
    ...(isWordChange(baseTable.inserted) &&
      curTable.inserted?.id !== baseTable.inserted.id && {
        ins: { id: baseTable.inserted.id, author: wordAuthor(baseTable.inserted.by) },
      }),
    ...(isWordChange(curTable.deleted) && { waitingDel: true }),
    ...(isWordChange(curTable.inserted) && { waitingIns: true }),
    hasTyped: (row, cell) =>
      host.hasTypedInCell(cell, { ...curTable, ...nodePendings(row, host.reading) }),
  };
}

/** Patches a Word table in place when its shape is unchanged, or rebuilds it cleanly. */
export function patchTableXml(
  host: TablePatchHost,
  counterpart: Counterpart,
  based: { counterpart: Counterpart; element: XmlElement },
  inPlace: boolean,
): Splice[] {
  const { element } = based;
  const baseRows = based.counterpart.node.content ?? [];
  const rows = counterpart.node.content ?? [];
  const tableResolved = tableResolvedFlags(counterpart, based.counterpart, host);
  if (hasFilledPadding(baseRows, rows, host.origins)) {
    return [
      {
        from: startOf(element),
        to: endOf(element),
        text: rebuiltTable(host, counterpart, based, tableResolved),
      },
    ];
  }
  const same = sameShapeTableSplices(host, element, baseRows, rows, tableResolved);
  if (!same) {
    return [
      {
        from: startOf(element),
        to: endOf(element),
        text: rebuiltTable(host, counterpart, based, tableResolved),
      },
    ];
  }
  const baseTablePending = based.counterpart.pending;
  const curTablePending = counterpart.pending;
  const splices: Splice[] = [...same.splices];
  rows.forEach((row, r) => {
    const baseRow = baseRows[r] as NodeJSON;
    const tr = host.origins.get(baseRow);
    const rowStripped = tr ? same.resolvedMarks.rows.get(tr) : undefined;
    const baseRowPending = { ...baseTablePending, ...nodePendings(baseRow, host.baseReading) };
    const curRowPending = { ...curTablePending, ...nodePendings(row, host.reading) };
    (row.content ?? []).forEach((cell, c) => {
      const baseCell = (baseRow.content ?? [])[c] as NodeJSON;
      const tc = host.origins.get(baseCell);
      if (!tc) return;
      const cellStripped = same.resolvedMarks.cells.get(tc);
      const stripped =
        rowStripped || cellStripped
          ? {
              del: Boolean(rowStripped?.has("w:del") || cellStripped?.has("w:cellDel")),
              ins: Boolean(rowStripped?.has("w:ins") || cellStripped?.has("w:cellIns")),
            }
          : undefined;
      splices.push(
        ...host.cell(tc, baseCell, cell, baseRowPending, curRowPending, undefined, stripped),
      );
    });
  });
  if (inPlace) return splices;
  const start = startOf(element);
  const xml = applySplices(
    sliceOf(host.text, element),
    splices.map((splice) => ({ ...splice, from: splice.from - start, to: splice.to - start })),
  );
  return [{ from: start, to: endOf(element), text: xml }];
}
