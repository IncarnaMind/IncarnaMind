/**
 * What a workbook's formulas work out to where the file saved no result (#3963), as a script that
 * writes formulas leaves them. Worked out once, while the workbook is read in the documents
 * worker, from the same Units it is stored as and, where a formula reads one, its hidden sheets.
 * The values go in each Unit's label, never in its text: what a Citation quotes stays as the
 * file holds it.
 */
import { parseCellRef, type UnitText, type WorkbookFacts } from "../../shared/units";
import { gridUnits, type Sheet, type Workbook } from "../documents/formats/grid";
import { isDateFormat } from "../documents/formats/numbers";
import { formatNumber } from "../documents/formats/numberText";
import { errorCodeOf } from "../errors";
import { cellIndex, workbookModel } from "./model";
import { placeKey, recalculate, WorkbookEngine } from "./recalculate";
import { type Scalar, toText } from "./values";

/** The longest the formulas of one workbook are worked out for while it is read. */
export const WORKED_MS = 20_000;

/** A worked-out value as its cell shows it, in the file's number format. */
export function workedText(value: Scalar, format: string | undefined, date1904: boolean): string {
  if (typeof value === "number") return formatNumber(value, format, date1904);
  const text = toText(value);
  return typeof text === "string" ? text : text.code;
}

/**
 * Puts on `units` the values of the formulas they hold that the file saved no result for, and
 * which of those couldn't be worked out. When there is one to work out, the workbook is read
 * again with its hidden sheets (`readAll`), so a formula that reads them can be; each value
 * that reads one names it. None is worked out where the shared strings were cut: the words a
 * formula counts or looks up may be those lost.
 */
export async function putWorkedValues(
  units: UnitText[],
  workbook: Pick<Workbook, "hiddenSheets" | "stringsCut"> & Partial<Reading>,
  readAll: () => Promise<Reading>,
  ms = WORKED_MS,
): Promise<void> {
  if (!units.some((unit) => unsavedRefs(unit).length > 0)) return;
  const worked = workbook.stringsCut
    ? null
    : await workOut(units, workbook, readAll, ms).catch((error: unknown) => {
        // The workbook's text is read already: a value that can't be worked out shows as none.
        console.warn("workbook: formula values couldn't be worked out", {
          name: error instanceof Error ? error.name : typeof error,
          code: errorCodeOf(error),
        });
        return null;
      });
  if (!worked) {
    for (const unit of units) {
      const unsaved = unsavedRefs(unit);
      if (unit.label && unsaved.length > 0) unit.label.notWorked = unsaved;
    }
    return;
  }
  for (const { ref, unit, text, number, from } of worked) {
    const label = unit.label;
    if (!label) continue;
    if (text === undefined) {
      label.notWorked ??= [];
      label.notWorked.push(ref);
      continue;
    }
    label.worked ??= {};
    label.worked[ref] = text;
    if (number !== undefined) {
      label.workedNumbers ??= {};
      label.workedNumbers[ref] = number;
    }
    if (from.length > 0) {
      label.workedFrom ??= {};
      label.workedFrom[ref] = from;
    }
  }
}

/** The workbook read again with its hidden sheets, and where that reading was cut. */
interface Reading {
  sheets: Sheet[];
  facts?: Pick<WorkbookFacts, "cut">;
  sheetsNotRead?: readonly string[];
  damagedSheets?: readonly string[];
}

interface Worked {
  ref: string;
  unit: UnitText;
  /** The value as its cell shows it; undefined when it couldn't be worked out. */
  text?: string;
  /** The number it is, as `values` holds a stored cell's; none for a date, which reads as its text. */
  number?: number;
  from: string[];
}

/** Calculation-only Units for sheets that have no stored cells for `gridUnits` to emit. */
function bareSheetUnits(reading: Partial<Reading>, only?: readonly string[]): UnitText[] {
  const unread = new Set([...(reading.sheetsNotRead ?? []), ...(reading.damagedSheets ?? [])]);
  const units: UnitText[] = [];
  for (const sheet of reading.sheets ?? []) {
    if ((only && !only.includes(sheet.name)) || sheet.cells.length > 0) continue;
    const hasFormulas = (sheet.formulas?.size ?? 0) > 0;
    if (!hasFormulas && unread.has(sheet.name)) continue;
    units.push({
      page: 0,
      kind: "rows",
      text: "",
      label: {
        sheet: sheet.name,
        from: 1,
        to: 1,
        rows: [],
        column: 0,
        ...(hasFormulas && sheet.formulas && { formulas: Object.fromEntries(sheet.formulas) }),
        ...(sheet.saved && sheet.saved.size > 0 && { saved: Object.fromEntries(sheet.saved) }),
        ...(sheet.formats &&
          sheet.formats.size > 0 && { formats: Object.fromEntries(sheet.formats) }),
      },
    });
  }
  return units;
}

async function workOut(
  units: UnitText[],
  workbook: Pick<Workbook, "hiddenSheets"> & Partial<Reading>,
  readAll: () => Promise<Reading>,
  ms: number,
): Promise<Worked[]> {
  const hidden = workbook.hiddenSheets;
  const all = hidden.length === 0 ? null : await readAll();
  const extraUnits = [
    ...bareSheetUnits(workbook),
    ...(all
      ? [
          ...gridUnits(
            all.sheets.filter((sheet) => hidden.includes(sheet.name)),
            true,
          ),
          ...bareSheetUnits(all, hidden),
        ]
      : []),
  ];
  const model = workbookModel("", "", [...units, ...extraUnits]);
  if (!model) return [];
  const hiddenNames = new Set(hidden.map((name) => name.toUpperCase()));
  // A hidden sheet cut short or damaged in the second reading ends a formula reading past it.
  for (const cut of all?.facts?.cut ?? []) {
    const sheet = model.byName.get(cut.sheet.toUpperCase());
    if (sheet && hiddenNames.has(sheet.name.toUpperCase())) sheet.cutFrom = cut.from;
  }
  const targets: { key: number; ref: string; unit: UnitText }[] = [];
  for (const unit of units) {
    const sheet = model.byName.get((unit.label?.sheet ?? "").toUpperCase());
    if (!sheet || hiddenNames.has(sheet.name.toUpperCase())) continue;
    for (const ref of Object.keys(unit.label?.formulas ?? {})) {
      const at = parseCellRef(ref);
      const cell = at ? sheet.cells.get(cellIndex(at.row, at.column)) : undefined;
      if (cell?.unsaved) targets.push({ key: placeKey(sheet, cell.row, cell.column), ref, unit });
    }
  }
  if (targets.length === 0) return [];
  const engine = new WorkbookEngine(model);
  const run = await recalculate(
    engine,
    targets.map((target) => target.key),
    { signal: AbortSignal.timeout(ms) },
  ).catch((error: unknown) => {
    if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
      return null;
    throw error;
  });
  const readsHidden = hiddenReads(engine, run?.order ?? [], hiddenNames);
  return targets.map(({ key, ref, unit }) => {
    const result = run?.results.get(key);
    if (!result || result.worked === undefined || result.problem?.kind !== "no-saved-value")
      return { ref, unit, from: [] };
    const format = engine.cellAt(key)?.format;
    const text = workedText(result.worked, format, model.date1904);
    const number =
      typeof result.worked === "number" && !(format && isDateFormat(format))
        ? result.worked
        : undefined;
    return { ref, unit, text, number, from: [...(readsHidden.get(key) ?? [])] };
  });
}

/**
 * The hidden sheets each formula cell in `order` reads, itself or through the formulas it reads.
 * `order` has precedents first, so one pass suffices and a long chain needs no deep stack.
 */
function hiddenReads(
  engine: WorkbookEngine,
  order: readonly number[],
  hidden: ReadonlySet<string>,
): Map<number, ReadonlySet<string>> {
  const reads = new Map<number, ReadonlySet<string>>();
  if (hidden.size === 0) return reads;
  const none: ReadonlySet<string> = new Set();
  for (const key of order) {
    let names: Set<string> | undefined;
    const add = (name: string) => {
      names ??= new Set();
      names.add(name);
    };
    for (const read of engine.analysis(key).reads) {
      const sheet = engine.sheetNamed(read.sheet);
      if (sheet && hidden.has(sheet.name.toUpperCase())) add(sheet.name);
      for (const precedent of engine.formulaCellsIn(read))
        for (const name of reads.get(precedent) ?? none) add(name);
    }
    reads.set(key, names ?? none);
  }
  return reads;
}

/** The formulas a Unit holds that the file saved no result for: nothing shown or saved. */
function unsavedRefs(unit: UnitText): string[] {
  const { formulas, saved, rows = [], column: first = 0 } = unit.label ?? {};
  if (!formulas) return [];
  const lines = unit.text.split("\n");
  return Object.keys(formulas).filter((ref) => {
    if (saved?.[ref] !== undefined) return false;
    const at = parseCellRef(ref);
    const line = at ? lines[rows.indexOf(at.row)] : undefined;
    return !at || (line?.split("\t")[at.column - first] ?? "") === "";
  });
}
