import type { SourceGrid } from "./charts";
import { figureOf } from "./columnFigures";
import { holdsFigures } from "./figures";
import { isPeriod } from "./periods";
import { hasWords, isClaim } from "./sentences";

const RUNNING_NUMBER =
  /^[^\p{L}\p{N}]*(?:no\.?|第)?\s*(?:\p{N}[\p{N}.-]*|[一二三四五六七八九十]{1,3}|[a-z]|[ivx]{1,5})\s*[项号条]?[^\p{L}\p{N}]*$/iu;

export const isRunningNumber = (text: string): boolean => RUNNING_NUMBER.test(text);

type NameSlot = { text: string; header: boolean; across?: boolean; down?: boolean };

/** The first non-figure name, preferring a cell that starts on this row. */
export function rowNameColumn(slots: readonly (NameSlot | null)[]): number | undefined {
  const names = slots.flatMap((slot, column) => {
    const text = slot?.across || slot?.header ? "" : (slot?.text.trim() ?? "");
    return text && !figureOf(text) && !isRunningNumber(text)
      ? [{ column, down: slot?.down ?? false }]
      : [];
  });
  return (names.find(({ down }) => !down) ?? names[0])?.column;
}

/** A short row name, including an undated period such as 第一季度, beside another readable cell. */
export function isShortRowName(grid: SourceGrid, row: number, cell: number): boolean {
  const slots = grid[row] ?? [];
  const column = slots.flatMap((slot, at) => (slot && !slot.continued ? [at] : []))[cell];
  const current = column === undefined ? null : slots[column];
  if (!current || current.header || column === undefined) return false;
  const names = slots.map((slot) => slot && { ...slot, across: slot.continued });
  return (
    rowNameColumn(names) === column &&
    (!isClaim(current.text) || isPeriod(current.text)) &&
    !/\p{N}/u.test(current.text) &&
    !holdsFigures(current.text) &&
    !current.figures?.length &&
    !current.citation &&
    !current.citations?.length &&
    slots.some(
      (slot, at) => at !== column && slot && !slot.header && !slot.continued && hasWords(slot.text),
    )
  );
}
