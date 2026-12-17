/**
 * What a workbook's formulas work out to where the file saved no result (#3963), as a script that
 * writes formulas leaves them. Worked out once, while the workbook is read in the documents
 * worker, from the same Units it is stored as and, where a formula reads one, its hidden sheets.
 * The values go in each Unit's label, never in its text: what a Citation quotes stays as the
 * file holds it.
 */
import { parseCellRef, type UnitText } from "../../shared/units";
import { gridUnits, type Sheet } from "../documents/formats/grid";
import { formatNumber } from "../documents/formats/numbers";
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
 * again with its `hidden` sheets (`readAll`), so a formula that reads them can be; each Unit
 * names the hidden sheets its values read.
 */
export async function putWorkedValues(
  units: UnitText[],
  hidden: readonly string[],
  readAll: () => Promise<{ sheets: Sheet[] }>,
  ms = WORKED_MS,
): Promise<void> {
  if (!units.some((unit) => unsavedIn(unit))) return;
  const hiddenUnits =
    hidden.length === 0
      ? []
      : gridUnits(
          (await readAll()).sheets.filter((sheet) => hidden.includes(sheet.name)),
          true,
        );
  const model = workbookModel("", "", [...units, ...hiddenUnits]);
  if (!model) return;
  const hiddenNames = new Set(hidden.map((name) => name.toUpperCase()));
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
  if (targets.length === 0) return;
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
  const readsHidden = hiddenReader(engine, hiddenNames);
  for (const { key, ref, unit } of targets) {
    const label = unit.label;
    if (!label) continue;
    const result = run?.results.get(key);
    const cell = engine.cellAt(key);
    if (!result || result.worked === undefined || result.problem?.kind !== "no-saved-value") {
      label.notWorked = [...(label.notWorked ?? []), ref];
      continue;
    }
    label.worked = {
      ...label.worked,
      [ref]: workedText(result.worked, cell?.format, model.date1904),
    };
    for (const name of readsHidden(key))
      if (!label.workedFrom?.includes(name)) label.workedFrom = [...(label.workedFrom ?? []), name];
  }
}

/** The hidden sheets a formula cell reads, itself or through the formulas it reads. */
function hiddenReader(engine: WorkbookEngine, hidden: ReadonlySet<string>) {
  const known = new Map<number, Set<string>>();
  const of = (key: number, seen: Set<number>): Set<string> => {
    const found = known.get(key);
    if (found) return found;
    const names = new Set<string>();
    if (seen.has(key)) return names;
    seen.add(key);
    for (const read of engine.analysis(key).reads) {
      const sheet = engine.sheetNamed(read.sheet);
      if (sheet && hidden.has(sheet.name.toUpperCase())) names.add(sheet.name);
      for (const precedent of engine.formulaCellsIn(read))
        for (const name of of(precedent, seen)) names.add(name);
    }
    known.set(key, names);
    return names;
  };
  return (key: number): string[] => (hidden.size === 0 ? [] : [...of(key, new Set())]);
}

/** Whether a Unit holds a formula the file saved no result for: one with nothing shown or saved. */
function unsavedIn(unit: UnitText): boolean {
  const { formulas, saved } = unit.label ?? {};
  if (!formulas) return false;
  const lines = unit.text.split("\n");
  const rows = unit.label?.rows ?? [];
  const first = unit.label?.column ?? 0;
  return Object.keys(formulas).some((ref) => {
    if (saved?.[ref] !== undefined) return false;
    const at = parseCellRef(ref);
    const line = at ? lines[rows.indexOf(at.row)] : undefined;
    return !at || (line?.split("\t")[at.column - first] ?? "") === "";
  });
}
