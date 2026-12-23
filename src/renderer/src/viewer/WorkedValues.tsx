import { useEffect, useState } from "react";
import type { Document } from "../../../core/api";
import { cellIndex } from "../../../core/documents/formats/sheetLayout";
import { joinsUnspaced } from "../../../shared/transcriptTurns";
import { parseCellRef } from "../../../shared/units";
import { core } from "../core";
import { useT } from "../i18n";
import { useVersionContentHash } from "./useDocumentFile";

/** What IncarnaMind worked out of a sheet's formulas the file saved no result for (#3963). */
export interface SheetWorked {
  /** Each value as its cell shows it, by `cellIndex`. */
  cells: ReadonlyMap<number, string>;
  /** Exact numbers for worked numeric cells (non-dates), by `cellIndex`. */
  numbers: ReadonlyMap<number, number>;
  /** Formula cells the file saved no result for that couldn't be worked out, by `cellIndex`. */
  notWorkedCells: ReadonlySet<number>;
  /** The formulas the file saved no result for that couldn't be worked out. */
  notWorked: number;
  /** How many of the values read a hidden sheet, and which. */
  hidden: number;
  from: readonly string[];
}

/**
 * The values the core worked out when it read this version of a workbook, by sheet; null while
 * that version is still being read, and none when the version read isn't the bytes shown (an
 * earlier version opened from History, or a file edited on disk before reprocessing completes).
 */
export function useWorkedValues(
  document: Document,
  bytesHash?: string,
): ReadonlyMap<string, SheetWorked> | null {
  const [worked, setWorked] = useState<ReadonlyMap<string, SheetWorked> | null>(null);
  const { id, kind, status, readHiddenSheets } = document;
  const versionHash = useVersionContentHash();
  const contentHash = bytesHash ?? versionHash ?? document.contentHash;
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read worked values when hidden-sheet reading toggles
  useEffect(() => {
    setWorked(kind === "xlsx" ? null : NONE);
    if (kind !== "xlsx" || status === "queued" || status === "extracting") return;
    let current = true;
    core
      .readDocumentText(id)
      .then((text) => {
        const matches =
          text.contentHash === contentHash &&
          (versionHash === null || text.contentHash === versionHash);
        if (current) setWorked(matches ? bySheet(text.pages) : NONE);
      })
      .catch((error: unknown) => {
        console.error("viewer.sheet.workedValues", error);
        if (current) setWorked(NONE);
      });
    return () => {
      current = false;
    };
  }, [id, kind, contentHash, versionHash, status, readHiddenSheets]);
  return worked;
}

const NONE: ReadonlyMap<string, SheetWorked> = new Map();

type Page = Awaited<ReturnType<typeof core.readDocumentText>>["pages"][number];

function bySheet(pages: readonly Page[]): Map<string, SheetWorked> {
  type Building = {
    cells: Map<number, string>;
    numbers: Map<number, number>;
    notWorkedCells: Set<number>;
    notWorked: number;
    hidden: number;
    from: string[];
  };
  const sheets = new Map<string, Building>();
  for (const { label } of pages) {
    if (!label?.worked && !label?.workedNumbers && !label?.notWorked) continue;
    const name = label.sheet ?? "";
    const sheet: Building = sheets.get(name) ?? {
      cells: new Map(),
      numbers: new Map(),
      notWorkedCells: new Set(),
      notWorked: 0,
      hidden: 0,
      from: [],
    };
    sheets.set(name, sheet);
    for (const [ref, shown] of Object.entries(label.worked ?? {})) {
      const at = parseCellRef(ref);
      if (at) sheet.cells.set(cellIndex(at.row, at.column), shown);
    }
    for (const [ref, num] of Object.entries(label.workedNumbers ?? {})) {
      const at = parseCellRef(ref);
      if (at) sheet.numbers.set(cellIndex(at.row, at.column), num);
    }
    for (const ref of label.notWorked ?? []) {
      const at = parseCellRef(ref);
      if (at) sheet.notWorkedCells.add(cellIndex(at.row, at.column));
    }
    sheet.notWorked += label.notWorked?.length ?? 0;
    for (const names of Object.values(label.workedFrom ?? {})) {
      sheet.hidden++;
      for (const each of names) if (!sheet.from.includes(each)) sheet.from.push(each);
    }
  }
  return sheets;
}

/**
 * Once for the sheet shown: that IncarnaMind worked its values out, and how many it couldn't, in
 * one line when both are so.
 */
export function WorkedValuesNotice({ worked }: { worked: SheetWorked | undefined }) {
  const t = useT();
  if (!worked || (worked.cells.size === 0 && worked.notWorked === 0)) return null;
  const count = worked.cells.size;
  const notWorked = { count: worked.notWorked.toLocaleString() };
  if (count === 0)
    return (
      <p data-testid="viewer-sheet-not-worked" className="viewer-sheet-notice">
        {t(
          worked.notWorked === 1 ? "viewer.sheet.notWorked.one" : "viewer.sheet.notWorked.other",
          notWorked,
        )}
      </p>
    );
  const plural = worked.hidden < count ? "some" : count === 1 ? "one" : "other";
  const said =
    worked.hidden === 0
      ? t(count === 1 ? "viewer.sheet.worked.one" : "viewer.sheet.worked.other", {
          count: count.toLocaleString(),
        })
      : t(
          worked.from.length === 1
            ? (`viewer.sheet.worked.sheet.${plural}` as const)
            : (`viewer.sheet.worked.sheets.${plural}` as const),
          {
            count: count.toLocaleString(),
            used: worked.hidden.toLocaleString(),
            name: worked.from[0] ?? "",
          },
        );
  const also = worked.notWorked > 0 ? t("viewer.sheet.notWorked.also", notWorked) : "";
  const between = also === "" || joinsUnspaced(said, also) ? "" : " ";
  return (
    <p data-testid="viewer-sheet-worked" className="viewer-sheet-notice">
      {`${said}${between}${also}`}
    </p>
  );
}
