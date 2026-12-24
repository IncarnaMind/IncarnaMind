/**
 * What the figures of a bill work out to from the figures beside and above them (#5150): a line's
 * total from its quantity and price, a tax or a discount from the total it is taken on. Read from
 * the figures alone, never from what a column is called; whether a figure is meant to be that is
 * for a reader to say (ADR-0028).
 */
import { type FigureStyle, figureOf, perText, readAlike } from "./columnFigures";
import { writtenLike } from "./figureSchedule";
import { type Figure, readFigures } from "./figures";
import { added, runningSums } from "./runningSums";
import {
  type Cell,
  columnOf,
  type TotalRow,
  type TotalSum,
  totalRole,
  totalSums,
} from "./totalSum";

export interface Place {
  row: number;
  column: number;
}

export interface TableWorking extends Place {
  heading: string;
  /** The figure as written, and what it works out to, written alike. */
  says: string;
  gives: string;
  /** How: "30 × 64.00"; none for a total of the rows above it. */
  of?: string;
  agrees: boolean;
  /** The figures it is worked out from. */
  from: Place[];
  /** The rows of a total. */
  sum?: TotalSum;
}

const STYLES: readonly FigureStyle[] = [
  { comma: "groups", bracket: "minus" },
  { comma: "decimal", bracket: "minus" },
];
const LEAST_ROWS = 3;
const SLACK = 1 + 1e-6;

type Grid = (Figure | null)[][];

const exact = (figure: Figure | null): Figure | null =>
  figure && !figure.approximate && figure.rangeTo === null && figure.scaleWord === null
    ? figure
    : null;

/** "30", "24个" and "30 pcs": a quantity may stand with what it counts. */
const amountOf = perText((text): Figure | null => {
  const alone = figureOf(text);
  if (alone) return alone;
  const [only, ...others] = readFigures(text.trim());
  return only &&
    others.length === 0 &&
    only.start === 0 &&
    /^\s?[\p{L}.²³]{1,12}$/u.test(text.trim().slice(only.end))
    ? { ...only, chars: text.trim() }
    : null;
});

const gridOf = (rows: readonly TotalRow[], style: FigureStyle): Grid =>
  rows.map(({ slots, role }) => {
    const label = slots.find((slot) => slot && !figureOf(slot.text) && slot.text.trim());
    if (role === "total" || (label && role !== "detail" && totalRole(label.text) !== "detail"))
      return [];
    return slots.map((slot) => {
      if (!slot || slot.header || slot.across || slot.down || slot.span > 1) return null;
      const figure = amountOf(slot.text);
      return figure && exact(readAlike(figure, style));
    });
  });

const isPercent = (figure: Figure) => figure.unit.kind === "percent";
const isFactor = ({ value }: Figure) => value !== 0 && Math.abs(value) !== 1;
const half = (figure: Figure) => ((figure.precision ?? 0) / 2) * SLACK;
const times = (one: Figure, other: Figure) => `${one.chars} × ${other.chars}`;

/** The line's own total in a column, as the product of two others in it. */
interface Line {
  row: number;
  one: Figure;
  other: Figure;
  total: Figure;
  gap: number;
}

const comesOut = ({ gap, total }: Line) => Math.abs(gap) <= half(total);

/** Whether a price rounded as written explains the gap: 3 × 3.33 may be 10.00. */
const byRounding = ({ one, other, gap, total }: Line) =>
  Math.abs(gap) <=
  half(total) +
    (one.decimals > 0 ? half(one) * Math.abs(other.value) : 0) +
    (other.decimals > 0 ? half(other) * Math.abs(one.value) : 0);

function linesOf(grid: Grid, a: number, b: number, c: number): Line[] {
  const lines: Line[] = [];
  let right = 0;
  for (const [row, figures] of grid.entries()) {
    const [one, other, total] = [figures[a], figures[b], figures[c]];
    if (!one || !other || !total || !isFactor(one) || !isFactor(other) || isPercent(total))
      continue;
    const line = { row, one, other, total, gap: one.value * other.value - total.value };
    lines.push(line);
    if (comesOut(line)) right++;
    // Columns that have nothing to do with each other are told by their first rows.
    if (lines.length === 12 && right < LEAST_ROWS) return [];
  }
  return right > 0 ? lines : [];
}

function products(rows: readonly TotalRow[], grid: Grid): TableWorking[] {
  const width = Math.max(0, ...grid.map((figures) => figures.length));
  const columns = Array.from({ length: width }, (_, column) => column).filter((column) =>
    grid.some((figures) => figures[column]),
  );
  return columns.flatMap((c) => {
    let best: { a: number; b: number; lines: Line[]; right: number } | null = null;
    for (const b of columns)
      for (const a of columns) {
        if (a >= b || a === c || b === c) continue;
        const lines = linesOf(grid, a, b, c);
        const right = lines.filter(comesOut).length;
        // Of two that do as well, the nearer: a row's number may be its quantity by chance.
        if (right > 0 && right >= (best?.right ?? 0)) best = { a, b, lines, right };
      }
    if (!best) return [];
    const { a, b, lines, right } = best;
    const telling = lines.filter((line) => comesOut(line) && isTelling(line.total)).length;
    const known =
      lines.length >= LEAST_ROWS &&
      right > lines.length / 2 &&
      (right >= LEAST_ROWS || telling === right);
    if (!known && lines.length >= LEAST_ROWS && right < lines.length) return [];
    const heading = columnOf(rows, c, false).heading;
    return lines.flatMap((line): TableWorking[] => {
      const { row, one, other, total } = line;
      const agrees = comesOut(line);
      const shared = (grid[row] ?? []).some(
        (each, column) => each && isPercent(each) && ![a, b, c].includes(column),
      );
      if (agrees ? !known && !isTelling(total) : !known || shared || byRounding(line)) return [];
      return [
        {
          row,
          column: c,
          heading,
          says: total.chars,
          gives: amountLike(total, one.value * other.value, agrees),
          of: times(one, other),
          agrees,
          from: [
            { row, column: a },
            { row, column: b },
          ],
        },
      ];
    });
  });
}

/** An amount written as a figure is: one that agrees with the decimals the figure rounds off, where they are few. */
function amountLike(figure: Figure, amount: number, agrees: boolean): string {
  const { decimals } = figure;
  const shown = (agrees ? [0, 1, 2] : [])
    .map((more) => decimals + more)
    .find((each) => Math.abs(Number(amount.toFixed(each)) - amount) < 1e-6);
  return writtenLike(figure, amount, shown ?? decimals);
}

/** Whether a product that comes out is no accident: 1,020.00 is, 6 may be one. */
const isTelling = (total: Figure) => total.decimals === 2 || Math.abs(total.value) >= 100;

interface Rate {
  figure: Figure;
  column: number;
  /** The row's label names it, "VAT at 20%"; else a cell of its own holds it. */
  named: boolean;
}

const percentagesIn = perText((text) => readFigures(text).filter(isPercent));

/** The one percentage a row gives beside its figure in `column`. */
function rateOf(row: TotalRow | undefined, column: number): Rate | null {
  const rates = (row?.slots ?? []).flatMap((slot, at): Rate[] =>
    !slot || slot.across || slot.down || at === column
      ? []
      : percentagesIn(slot.text).map((figure) => ({
          figure,
          column: at,
          named: figureOf(slot.text) === null,
        })),
  );
  const [only, ...others] = rates;
  return only && others.length === 0 && exact(only.figure) && isFactor(only.figure) ? only : null;
}

interface Base {
  value: number;
  /** What it is, as the working writes it. */
  text(rate: string): string;
  from: Cell[];
}

function basesOf(above: readonly Cell[], amountIn: (cell: Cell) => number | null) {
  const totals = above.filter((cell) => cell.role !== "detail" && amountIn(cell) !== null);
  const on = (cell: Cell, name = ""): Base => ({
    value: amountIn(cell) ?? 0,
    text: (rate) => `${rate} × ${cell.text}${name}`,
    from: [cell],
  });
  const nearest = totals.at(-1);
  const since = above.slice(nearest ? above.lastIndexOf(nearest) : 0);
  const values = since.map(amountIn);
  const all: Base[] =
    since.length > 0 && values.every((value) => value !== null)
      ? [
          {
            value: values.reduce<number>((sum, value) => sum + (value ?? 0), 0),
            text: (rate) =>
              since.length === 1
                ? `${rate} × ${since[0]?.text}`
                : `${rate} × (${since.map((cell) => cell.text).join(" + ")})`,
            from: since,
          },
        ]
      : [];
  const first = nearest ? on(nearest) : all[0];
  return {
    first,
    others: [
      ...all,
      ...totals
        .slice(0, -1)
        .reverse()
        .map((cell) => on(cell, ` (${cell.label})`)),
    ],
  };
}

/** The rows of a column that take a percentage of a total above them. */
function shares(rows: readonly TotalRow[], column: number, style: FigureStyle): TableWorking[] {
  const { heading, first, cells: after } = columnOf(rows, column, false);
  const cells = first ? [first, ...after] : after;
  const read = new Map(cells.map((cell) => [cell, cell.figure && readAlike(cell.figure, style)]));
  const amountIn = (cell: Cell) => read.get(cell)?.value ?? null;
  return cells.flatMap((cell, at): TableWorking[] => {
    const figure = exact(read.get(cell) ?? null);
    const rate = cell.role === "detail" ? rateOf(rows[cell.row], column) : null;
    if (!figure || !rate || cell.merged || isPercent(figure) || figure.value === 0) return [];
    const above = cells.slice(0, at);
    const { first: usual, others } = basesOf(above, amountIn);
    if (!usual) return [];
    const share = Math.abs(rate.figure.value);
    // A tax rounded line by line may be half a unit off for each.
    const apart = half(figure) * (above.filter((each) => each.role === "detail").length + 1);
    const fits = (amount: number) => Math.abs(Math.abs(amount) - Math.abs(figure.value)) <= apart;
    const included: Base = {
      value: usual.value / (1 + share),
      text: (percent) => `${percent} ÷ (100% + ${percent}) × ${usual.from[0]?.text ?? ""}`,
      from: usual.from,
    };
    const base = [usual, ...others, ...(usual.from.length === 1 ? [included] : [])].find((each) =>
      fits(each.value * share),
    );
    const isBill = usual.from[0]?.role !== "detail" || after.at(-1)?.role !== "detail";
    if (!base && !(rate.named && isBill)) return [];
    const { text, from, value } = base ?? usual;
    const taken = figure.value < 0 ? "−" : "";
    const amount = Math.sign(figure.value) * Math.abs(value * share);
    return [
      {
        row: cell.row,
        column,
        heading,
        says: cell.text,
        gives: amountLike(figure, amount, base !== undefined),
        of: `${taken}${text(rate.figure.chars.replace(/^[-−(（]|[)）]$/gu, ""))}`,
        agrees: base !== undefined,
        from: [
          { row: cell.row, column: rate.column },
          ...from.map((each) => ({ row: each.row, column })),
        ],
      },
    ];
  });
}

const ofSum = (sum: TotalSum, of?: string): TableWorking => ({
  row: sum.row,
  column: sum.column,
  heading: sum.heading,
  says: sum.says,
  gives: sum.adds,
  ...(of !== undefined && { of }),
  agrees: sum.agrees,
  from: sum.rows.map(({ row }) => ({ row, column: sum.column })),
  sum,
});

export interface Workings {
  /** The totals as `totalSums` gives them, which a result's record is made from (#2994). */
  sums: TotalSum[];
  workings: TableWorking[];
}

/** Every figure of a table that others in it work out, one working each. */
export function tableWorkings(rows: readonly TotalRow[]): Workings {
  const sums = totalSums(rows);
  const running = runningSums(rows, sums);
  const isAt = (at: Place) => (each: Place) => each.row === at.row && each.column === at.column;
  const totals = [
    ...running.map((sum) => ofSum(sum, added(sum))),
    ...sums.filter((sum) => !running.some(isAt(sum))).map((sum) => ofSum(sum)),
  ];
  const width = Math.max(0, ...rows.map(({ slots }) => slots.length));
  const read = STYLES.map((style) => {
    const lines = products(rows, gridOf(rows, style));
    const columns = Array.from({ length: Math.max(0, width - 1) }, (_, at) => at + 1);
    const taken = columns.flatMap((column) => shares(rows, column, style));
    return [...lines, ...taken.filter((each) => !lines.some(isAt(each)))];
  });
  const right = (each: TableWorking[]) => each.filter(({ agrees }) => agrees).length;
  const [usual = [], other = []] = read;
  const rest = right(other) > right(usual) ? other : usual;
  return { sums, workings: [...totals, ...rest.filter((each) => !totals.some(isAt(each)))] };
}

export interface LastTotal extends Place {
  label: string;
  figure: Figure;
}

/** A table's last total: of its last row with one, the figure furthest right. */
export function lastTotalOf(rows: readonly TotalRow[]): LastTotal | null {
  const width = Math.max(0, ...rows.map(({ slots }) => slots.length));
  let last: LastTotal | null = null;
  for (let column = 1; column < width; column++) {
    const total = columnOf(rows, column, false).cells.findLast(
      ({ role, figure }) => role !== "detail" && figure !== null,
    );
    if (total?.figure && total.row >= (last?.row ?? 0))
      last = { row: total.row, column, label: total.label, figure: total.figure };
  }
  return last;
}
