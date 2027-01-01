import {
  FIGURE_STYLES,
  type FigureStyle,
  figureOf,
  inOneUnit,
  otherwiseThanSum,
  perText,
  readAlike,
  sumLike,
  withinRounding,
  YEAR,
} from "./columnFigures";
import {
  extendedLabelRole,
  type FigureFooting,
  type FootingEntry,
  figureFooting,
  isDeductionLabel,
  singleCellTotalRole,
} from "./figureFooting";
import { type Figure, readFigures } from "./figures";

/** One slot of a table laid out on its grid. */
export interface TotalSlot {
  text: string;
  header: boolean;
  /** Its cell starts in a column to the left (`across`), or in a row above (`down`). */
  across: boolean;
  down: boolean;
  /** How many columns its cell takes. */
  span: number;
}

export interface TotalRow {
  slots: readonly (TotalSlot | null)[];
  /** What the User said the row is, which its label doesn't change. */
  role?: "detail" | "total";
}

/** What the rows above a table's total add to. */
export interface TotalSum {
  row: number;
  column: number;
  heading: string;
  /** The total as written, and what the rows above it add to, written alike. */
  says: string;
  adds: string;
  /** What they add to, in base units. */
  sum: number;
  /** The total, in base units. */
  total: number;
  agrees: boolean;
  /** The rows added, as their label and figure. */
  rows: { row: number; label: string; figure: string; value: number }[];
}

export interface Cell {
  row: number;
  label: string;
  text: string;
  role: NonNullable<FootingEntry["role"]>;
  figure: Figure | null;
  /** Its figure may cover more than its own row and column. */
  merged: boolean;
}

const TOTAL_LABEL =
  /^(?:sub[- ]?|grand[- ]?)?totals?(?:\s|[:：(（]|$)|^(?:总计|合计|小计|共计|总额)|(?:总计|合计|小计)[:：]?$/iu;

/**
 * What a row's label makes it here, where a gap is only a question: a wider reading than
 * `labelRole`'s, so "Total sales" is a total too.
 */
export const totalRole = perText((label): NonNullable<FootingEntry["role"]> => {
  const role = extendedLabelRole(label);
  if (role !== "detail") return role;
  const bare = label.trim();
  if (!TOTAL_LABEL.test(bare)) return "detail";
  if (/^sub|小计/iu.test(bare)) return "subtotal";
  return /^grand|总计/iu.test(bare) ? "grand-total" : "total";
});

export interface Added {
  total: Cell;
  figure: Figure;
  parts: { cell: Cell; figure: Figure }[];
  footing: FigureFooting;
}

/** Each total of a column added up in one style, by the total's row; null for one with no sum. */
function addedUp(cells: readonly Cell[], style: FigureStyle): Map<number, Added | null> {
  const read = cells.map((cell) => (cell.figure ? readAlike(cell.figure, style) : null));
  const entries = cells.map((cell, index): FootingEntry => {
    const figure = read[index] ?? null;
    return {
      id: String(index),
      label: cell.label,
      role: cell.role,
      userMarked: false,
      // Units are compared over the parts of each total (`inOneUnit`), so they add up here.
      figure: figure && { ...figure, unit: { kind: "plain" }, scale: 1 },
    };
  });
  return new Map(
    figureFooting(entries).map((footing) => {
      const total = cells[Number(footing.id)];
      const figure = read[Number(footing.id)];
      const parts = footing.componentIds.flatMap((id) => {
        const cell = cells[Number(id)];
        const part = read[Number(id)];
        return cell && part ? [{ cell, figure: part }] : [];
      });
      const row = total?.row ?? -1;
      return [
        row,
        total &&
        figure &&
        footing.sum !== null &&
        inOneUnit([figure, ...parts.map((each) => each.figure)])
          ? { total, figure, parts, footing }
          : null,
      ];
    }),
  );
}

/**
 * Whether the arithmetic alone leaves it open that the rows are the total's parts: an average or a
 * share, a row left out, a rounded sum, a row counted within another. Then nothing is said.
 */
export function unsure(
  { total, figure, parts, footing }: Added,
  heading: string,
  summed: (row: number) => boolean,
): boolean {
  const figures = [figure, ...parts.map((each) => each.figure)];
  const values = parts.map((each) => each.figure.value);
  const gap = (footing.sum ?? 0) - figure.value;
  return (
    parts.length < 2 ||
    footing.excludedIds.length > 0 ||
    [total, ...parts.map((each) => each.cell)].some((cell) => cell.merged) ||
    parts.some(
      ({ cell }) => isDeductionLabel(cell.label) || (cell.role !== "detail" && !summed(cell.row)),
    ) ||
    figures.some((each) => each.approximate || each.rangeTo !== null) ||
    otherwiseThanSum(
      figure,
      parts.map((each) => each.figure),
      gap,
    ) ||
    /[%％]/u.test(heading) ||
    parts.every(({ cell }) => YEAR.test(cell.text)) ||
    withinRounding(figures, gap) ||
    (values.every((value) => value >= 0) && figure.value <= Math.max(...values)) ||
    Math.abs(gap - figure.value) <= (figure.precision ?? 0)
  );
}

/** The styles that read a column's figures apart, the usual one first. */
export function stylesOf(cells: readonly Cell[]): readonly FigureStyle[] {
  const has = (kind: string) =>
    cells.some((cell) => cell.figure?.ambiguous.some((each) => each.kind === kind));
  const separators = has("separator");
  const brackets = has("sign");
  return FIGURE_STYLES.filter(
    ({ comma, bracket }) => (separators || comma === "groups") && (brackets || bracket === "minus"),
  );
}

export type Slots = readonly (TotalSlot | null)[];

/** What a row says by itself, read once for all its columns: a wide table has as many as rows. */
export const perRow = <Read>(read: (slots: Slots) => Read): ((slots: Slots) => Read) => {
  const known = new WeakMap<Slots, { value: Read }>();
  return (slots) => {
    const kept = known.get(slots) ?? { value: read(slots) };
    known.set(slots, kept);
    return kept.value;
  };
};

/** A row's label for each column: its first words to the left, or the one that names a total. */
const labelsOf = perRow((slots): string[] => {
  let named: string | undefined;
  let own: string | undefined;
  let words: string | undefined;
  let left: string | undefined;
  return slots.map((slot) => {
    const label = named ?? own ?? words ?? left ?? "";
    const text = slot && !slot.across ? slot.text.trim() : "";
    if (text === "") return label;
    left ??= text;
    if (figureOf(text)) return label;
    words ??= text;
    if (slot?.down) return label;
    own ??= text;
    if (totalRole(text) !== "detail") named ??= text;
    return label;
  });
});

/** The whole of a row in one cell, as "Total: 400" across the table is. */
const wholeRow = perRow((slots): string | null => {
  const written = slots.filter((slot) => slot && !slot.across && !slot.down && slot.text.trim());
  const [only] = written;
  return written.length === 1 && only && only.span > 1 ? only.text.trim() : null;
});

const isBlank = perRow((slots) => slots.every((each) => !each?.text.trim()));

export interface Column {
  heading: string;
  cells: Cell[];
  /** The first row's figure where nothing marks that row as a heading: a part, or a year over the column. */
  first: Cell | null;
  /** The first row may be a part that can't be read, as "about 2000" is where nothing marks a heading. */
  unread: boolean;
}

export function columnOf(rows: readonly TotalRow[], column: number, only: boolean): Column {
  const marked = rows.some(({ slots }) => slots.some((slot) => slot?.header));
  let heading = "";
  let first: Cell | null = null;
  let unread = false;
  const cells: Cell[] = [];
  rows.forEach(({ slots, role }, row) => {
    const slot = slots[column] ?? null;
    if (slot?.header) {
      if (cells.length === 0 && slot.text.trim()) heading = slot.text.trim();
      return;
    }
    if (isBlank(slots)) return;
    const whole = wholeRow(slots);
    if (whole !== null) {
      const total = only ? singleCellTotalRole(whole) : null;
      const figure = total && role !== "detail" ? (readFigures(whole)[0] ?? null) : null;
      if (total && figure)
        cells.push({
          row,
          label: whole.slice(0, figure.start).trim(),
          text: figure.chars,
          role: total,
          figure,
          merged: false,
        });
      return;
    }
    const text = slot?.text.trim() ?? "";
    const figure = figureOf(text);
    if (cells.length === 0 && !figure && (text !== "" || row === 0)) {
      if (text) heading = text;
      if (row === 0) unread = marked ? text !== "" : /\d/u.test(text);
      return;
    }
    const label = labelsOf(slots)[column] ?? "";
    const cell: Cell = {
      row,
      label,
      text,
      role: role ?? totalRole(label),
      figure,
      merged: slot === null || slot.across || slot.down || slot.span > 1,
    };
    if (row === 0 && !marked) first = cell;
    else cells.push(cell);
  });
  return { heading, cells, first, unread };
}

/**
 * What the rows above each total of a table add to, where every one of them can be added: whether
 * the total says as much, or says otherwise with nothing in the arithmetic to explain it. Whether
 * those rows are the total's parts is for a reader to say (ADR-0028).
 *
 * A column's figures are read alike, and agree if any one way of reading them does. A first row
 * that isn't marked as a heading and holds a figure is tried as both, and a total that agrees only
 * without it is left unsaid: "Rent 2000" may be a row the total misses (#2994).
 */
export function totalSums(rows: readonly TotalRow[]): TotalSum[] {
  const width = Math.max(0, ...rows.map(({ slots }) => slots.length));
  const counts = Array.from({ length: width }, (_, column) =>
    rows.reduce(
      (count, { slots }) => count + (slots[column] && figureOf(slots[column].text) ? 1 : 0),
      0,
    ),
  );
  const figureColumns = counts.flatMap((count, column) =>
    column > 0 && count > 0 ? [column] : [],
  );
  return figureColumns.flatMap((column) => {
    const { heading, cells, first, unread } = columnOf(rows, column, figureColumns.length === 1);
    if (cells.every((cell) => cell.role === "detail")) return [];
    const ways = first
      ? [
          { heading, cells: [first, ...cells], skipsFirst: false },
          { heading: first.text, cells, skipsFirst: true },
        ]
      : [{ heading, cells, skipsFirst: unread }];
    const read = ways.flatMap((way) =>
      stylesOf(way.cells).map((style, at) => ({
        ...way,
        usual: at === 0,
        sums: addedUp(way.cells, style),
      })),
    );
    return cells.flatMap((cell): TotalSum[] => {
      if (cell.role === "detail") return [];
      const tried = read.map((way) => ({ ...way, added: way.sums.get(cell.row) ?? null }));
      const known = tried.flatMap((way) => (way.added ? [{ ...way, added: way.added }] : []));
      const agreeing = known.find(({ added }) => added.footing.agrees);
      const gapOf = (way: (typeof known)[number]) => Math.abs(way.added.footing.difference ?? 0);
      const [nearest] = known.filter((way) => way.usual).sort((a, b) => gapOf(a) - gapOf(b));
      const shown = agreeing ?? nearest;
      if (!shown) return [];
      const { added } = shown;
      if (agreeing?.skipsFirst) return [];
      if (
        !agreeing &&
        (known.length < tried.length ||
          unsure(added, shown.heading, (row) => (shown.sums.get(row) ?? null) !== null))
      )
        return [];
      return [
        {
          row: cell.row,
          column,
          heading: shown.heading,
          says: cell.text,
          adds: sumLike(added.figure, added.footing.sum ?? 0),
          sum: added.footing.sum ?? 0,
          total: added.figure.value,
          agrees: agreeing !== undefined,
          rows: added.parts.map((part) => ({
            row: part.cell.row,
            label: part.cell.label,
            figure: part.cell.text,
            value: part.figure.value,
          })),
        },
      ];
    });
  });
}
