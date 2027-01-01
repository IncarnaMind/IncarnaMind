import { writtenLike } from "./figureSchedule";
import { APPROXIMATE_BEFORE, type Figure, type Reading, readFigures } from "./figures";
import { memoized } from "./memo";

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

/** `read` of a cell's text, read once: a table's cells are read again for each of its columns. */
export const perText = <Read>(read: (text: string) => Read): ((text: string) => Read) =>
  memoized(20_000, (text) => text, read);

/** The one figure a cell is, or null where it holds other words, or no figure or several. */
export const figureOf = perText((text): Readonly<Figure> | null => {
  const written = text.trim();
  const figure = figureAlone(written) ?? figureInBrackets(written) ?? aboutFigure(written);
  return figure && { ...figure, chars: written };
});

function figureAlone(written: string): Figure | null {
  const read = NOTHING.test(written) ? "0" : written;
  const [only, ...others] = readFigures(read, { dates: YEAR.test(read) });
  if (!only || others.length > 0) return null;
  return `${read.slice(0, only.start)}${read.slice(only.end)}`.trim() === "" ? only : null;
}

const IN_BRACKETS = /^[(（]([^()（）]+)[)）]$/u;

/** "(20)" and "(¥9)", which the figure reader takes for a list's number, and "(2km)" (#2994). */
function figureInBrackets(written: string): Figure | null {
  const inner = IN_BRACKETS.exec(written)?.[1]?.trim();
  const only = inner === undefined ? null : figureAlone(inner);
  if (!only || only.value < 0) return null;
  const minus = { ...only, value: -only.value };
  return {
    ...minus,
    ambiguous: [...only.ambiguous, { kind: "sign", readings: [only, minus] }],
  };
}

/** "about 2000" and "2000左右", which the figure reader takes for a year (#2994). */
function aboutFigure(written: string): Figure | null {
  const from = written.search(/[\p{Sc}\d]/u);
  const before = written.slice(0, Math.max(from, 0));
  if (before !== "" && APPROXIMATE_BEFORE.exec(before)?.[0] !== before) return null;
  const amount = written.slice(before.length).replace(/(?:左右|上下| or so)$/u, "");
  const only = amount === written ? null : figureAlone(amount);
  return only && { ...only, approximate: true };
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
