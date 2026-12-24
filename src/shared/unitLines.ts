import { readStatedUnits } from "./figures";

/** The words that label a table's unit, as a line above it does. */
export const UNIT_LABEL_WORDS =
  "\\b(?:unit|units|scale|round|rounded|figures|amounts|basis|currency)\\b|单位|币种|金额";

const LABELS = new RegExp(UNIT_LABEL_WORDS, "giu");
const LABELLED = new RegExp(`${UNIT_LABEL_WORDS}|^[（(【[]|^in\\b|^以`, "iu");
/** "(in thousands, except per share data)", "单位：万元，另有说明者除外". */
const EXCEPTION = /[,，;；]?\s*(?:except|unless|除|另有)[^.。;；\d]*$/iu;
const PER = /[/／]\s?\p{L}{1,12}/gu;
const LONGEST = 120;

/**
 * A line that only gives a table's unit ("单位：万元", "(in thousands)", "CNY '000"): it states
 * nothing of its own, so no check reads it, and its table's rows are still read with it (#5023).
 * `inTable`: a cell of a unit alone ("USD million") may be its row's label, so it isn't one.
 */
export function isUnitLine(text: string, inTable = false): boolean {
  const line = text.trim();
  if (line.length === 0 || line.length > LONGEST) return false;
  // Before the units are read: a long sheet asks this of every cell, many times over (#1741).
  if (inTable && !LABELLED.test(line)) return false;
  const units = readStatedUnits(line);
  if (units.length === 0) return false;
  let rest = line;
  for (const { start, end } of [...units].reverse())
    rest = `${rest.slice(0, start)} ${rest.slice(end)}`;
  if (units.some((unit) => unit.except)) rest = rest.replace(EXCEPTION, "");
  rest = rest.replace(LABELS, "").replace(PER, "");
  return !/[\p{L}\p{N}]/u.test(rest);
}
