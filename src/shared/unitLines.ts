import {
  currencyScaleMarker,
  FiguresNotRead,
  pageScale,
  readFigures,
  readStatedUnits,
} from "./figures";
import { memoized } from "./memo";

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

function readStatesUnitOrScale(text: string): boolean {
  const line = text.trim();
  if (line === "") return false;
  if (isUnitLine(line)) return true;
  try {
    const stated = readStatedUnits(line);
    const hasScale =
      stated.length > 0 || pageScale(line) !== null || currencyScaleMarker(line) !== null;
    if (!hasScale) return false;
    return readFigures(line).every((figure) =>
      stated.some((unit) => figure.start >= unit.start && figure.end <= unit.end),
    );
  } catch (error) {
    if (error instanceof FiguresNotRead) return false;
    throw error;
  }
}

/**
 * Whether a line states a unit or scale for figures below it without stating a figure of its own:
 * standalone unit lines ("单位：万元", "(in thousands)") and prose unit statements
 * ("All amounts below are in USD thousands.", "以下金额单位为千美元").
 */
export const statesUnitOrScale = memoized(512, (text: string) => text, readStatesUnitOrScale);
