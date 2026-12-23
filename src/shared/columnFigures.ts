import { writtenLike } from "./figureSchedule";
import { type Figure, type Reading, readFigures } from "./figures";

/** How a column's figures are read alike, where each alone could be read more than one way. */
export interface FigureStyle {
  comma: "groups" | "decimal";
  bracket: "minus" | "plus";
}

export const FIGURE_STYLES: readonly FigureStyle[] = (["groups", "decimal"] as const).flatMap(
  (comma) => (["minus", "plus"] as const).map((bracket) => ({ comma, bracket })),
);

const NOTHING = /^(?:[-–—‒―]{1,2}|nil|无)$/iu;
export const YEAR = /^(?:19|20)\d{2}$/u;

/** "(20)" alone, which the figure reader takes for a list's number. */
const SMALL_IN_BRACKETS = /^[(（]\s*(\d{1,2})\s*[)）]$/u;

/** The one figure a cell is, or null where it holds other words, or no figure or several. */
export function figureOf(text: string): Figure | null {
  const written = text.trim();
  const small = SMALL_IN_BRACKETS.exec(written)?.[1];
  const read = NOTHING.test(written) ? "0" : (small ?? written);
  const [only, ...others] = readFigures(read, { dates: YEAR.test(read) });
  if (!only || others.length > 0) return null;
  if (`${read.slice(0, only.start)}${read.slice(only.end)}`.trim() !== "") return null;
  if (small === undefined) return { ...only, chars: written };
  const minus = { ...only, value: -only.value };
  return { ...minus, chars: written, ambiguous: [{ kind: "sign", readings: [only, minus] }] };
}

export function readAlike(figure: Figure, { comma, bracket }: FigureStyle): Figure | null {
  let reading: Reading = figure;
  for (const { kind, readings } of figure.ambiguous) {
    if (kind === "currency" || kind === "scale") continue;
    if (kind === "separator") {
      const [low, high] = [...readings].sort((a, b) => Math.abs(a.value) - Math.abs(b.value));
      if (!low || !high) continue;
      const groups = figure.chars.includes(",") === (comma === "groups");
      reading = { ...(groups ? high : low) };
    } else if (kind === "sign") {
      const size = Math.abs(reading.value);
      reading = { ...reading, value: bracket === "minus" ? -size : size };
    } else return null;
  }
  return { ...figure, ...reading, ambiguous: [] };
}

/** Whether the figures are in one unit and scale: "$150" and "250" are, "$150" and "€90" aren't. */
export function inOneUnit(figures: readonly Figure[]): boolean {
  const counted = figures.filter((each) => each.value !== 0);
  const units = new Set(
    counted.flatMap(({ unit }) =>
      unit.kind === "plain" ? [] : [unit.kind === "currency" ? unit.code : JSON.stringify(unit)],
    ),
  );
  const scales = new Set(counted.map((each) => each.scale));
  return units.size <= 1 && (scales.size <= 1 || counted.every((each) => each.scaleWord !== null));
}

const isShare = ({ unit }: Figure) =>
  unit.kind === "percent" || unit.kind === "points" || unit.kind === "times";

/** Whether a total and its parts, each rounded as written, can be `gap` apart. */
export function withinRounding(figures: readonly Figure[], gap: number): boolean {
  const place = Math.max(...figures.map((each) => each.precision ?? 0));
  return Math.abs(gap) <= (figures.length / 2) * place * (1 + 1e-9);
}

/** The parts that are what the parts beside them add to, as a region above or below its countries is. */
function parentsIn(values: readonly number[]): number[] {
  return values.filter((value, at) =>
    [1, -1].some((step) => {
      let sum = 0;
      for (let next = at + step, count = 1; values[next] !== undefined; next += step, count++) {
        sum += values[next] ?? 0;
        if (count > 1 && value !== 0 && Math.abs(sum - value) < Math.abs(value) * 1e-9) return true;
      }
      return false;
    }),
  );
}

/** Whether parts counted within others are the whole `gap`: 30 beside 10 and 20 may be chance. */
function countedTwice(values: readonly number[], gap: number): boolean {
  const parents = parentsIn(values);
  return [...parents, parents.reduce((sum, value) => sum + value, 0)].some(
    (value) => value !== 0 && Math.abs(gap - value) < Math.abs(value) * 1e-9,
  );
}

/**
 * Whether a total's `gap`, its parts' sum less the total, has another reason than a wrong total:
 * shares or rates, which don't add up, rounded decimals, or a part counted within another (#2994).
 */
export function otherwiseThanSum(total: Figure, parts: readonly Figure[], gap: number): boolean {
  const figures = [total, ...parts];
  return (
    figures.some(isShare) ||
    (figures.some((each) => each.decimals > 0) && withinRounding(figures, gap)) ||
    countedTwice(
      parts.map((each) => each.value),
      gap,
    )
  );
}

/** A sum written as its total is, with the decimals it needs. */
export function sumLike(total: Figure, sum: number): string {
  const unit = total.scale || 1;
  let decimals = total.decimals;
  while (
    decimals < 6 &&
    Math.abs(Number((sum / unit).toFixed(decimals)) - sum / unit) > Math.abs(sum / unit) * 1e-9
  )
    decimals++;
  return writtenLike(total, sum, decimals);
}
