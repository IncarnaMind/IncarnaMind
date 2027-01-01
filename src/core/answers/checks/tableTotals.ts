import type * as Y from "yjs";
import { amountInWords } from "../../../shared/amountInWords";
import { doesntAddUp, isConfirmed } from "../../../shared/checkedSums";
import { figureOf, sumLike } from "../../../shared/columnFigures";
import { readFigures } from "../../../shared/figures";
import type { Place, TableWorking } from "../../../shared/tableWorkings";
import { type TotalSum, totalRole } from "../../../shared/totalSum";
import type { Verification } from "../../../shared/verification";
import type { WorkedFigures } from "../../../shared/workedFigures";
import type { CheckedSum } from "../../api";
import { type BillTable, billTableOf, restsOn, tableBefore } from "./billTables";
import { isPerCellWorkbook } from "./standing";

/** A total that says otherwise than the rows above it add to, as a check asks about it (#2994). */
export interface SumGap {
  id: number;
  /** Its column's heading, where it has one. */
  column?: string;
  total: string;
  /** The rows added, each with its figure, and what they add to. */
  rows: string[];
  addsTo: string;
}

/** A figure that others beside or above it work out, as a check asks whether it is meant to be that (#5150). */
export interface GivenWorking {
  id: number;
  figure: string;
  working: string;
  comesTo: string;
  agrees: boolean;
}

/** The figures a line states that others in its table work out. */
export interface LineSums {
  gaps?: SumGap[];
  workings?: GivenWorking[];
  /** The other figures of a row too few to say how they belong together. */
  beside?: string;
  /** What the line's result keeps, given the ids its AI said don't add up and those it confirmed. */
  checked(told?: readonly number[], meant?: readonly number[]): KeptSums;
  /** All its figures as they work out, whoever confirmed them, and what they are worked out from. */
  now(): { figures: CheckedSum[]; table: BillTable; from: Place[]; read: string };
}

export interface GivenSums {
  sums?: SumGap[];
  workings?: GivenWorking[];
}

/** What a line's figures come to, as its item gives it to an AI. */
export const sumsGiven = (read: LineSums | undefined): GivenSums => ({
  ...(read?.gaps && { sums: read.gaps }),
  ...(read?.workings && { workings: read.workings }),
});

export interface KeptSums {
  sums: CheckedSum[];
  /** Of all the line's totals, so its result needs a new check once a row of them changes. */
  read?: string;
  /** Of the figures confirmed, so it needs one only once they no longer work out. */
  work?: WorkedFigures;
}

/**
 * Whether what an AI says of a line without a source is of figures it confirmed, which its result
 * then shows: "nothing to check", or a verdict without a quote where one of them doesn't add up, or
 * where it calls supported a line that is them alone.
 */
export const needsNoSource = (
  { verdict, evidenceProblem }: { verdict: string; evidenceProblem?: string },
  sums: KeptSums | undefined,
): boolean =>
  sums !== undefined &&
  isConfirmed(sums) &&
  (verdict === "nothing-to-check" ||
    (evidenceProblem === "no-cite" &&
      (doesntAddUp(sums) || (verdict === "supported" && sums.work?.alone === true))));

type Line = { element: Y.XmlElement; text: string };

/** A figure of a line, worked out in `table`. */
type LineFigure = Omit<TableWorking, keyof Place> & { words?: true };

interface LineRead {
  table: BillTable;
  figures: LineFigure[];
  /** Its totals as they were read before other figures were worked out: what `sum` is made of. */
  sums: TotalSum[];
  /** The line says nothing beside its figures. */
  alone: boolean;
  beside?: string;
}

/**
 * How long the rows named on one line may be together: a gap whose rows go past it is left unsaid,
 * as the AI can only be sure of rows it is shown, and the line still has to fit on a page.
 */
const ROWS_NAMED = 3_000;

const rowsNamed = (rows: TotalSum["rows"]): string[] =>
  rows.map(({ label, figure }) => (label ? `${label}: ${figure}` : figure));

function workingOf({ of, sum, words }: LineFigure): string {
  if (words) return `the total in figures, ${of}`;
  if (of !== undefined) return of;
  const rows = sum?.rows ?? [];
  const [first, last] = [rows[0]?.label, rows.at(-1)?.label];
  return `the sum of the ${rows.length} rows above it${first && last ? `, ${first} to ${last}` : ""}`;
}

/** An amount in words against the figure beside it, else the table's last total. */
function amountOf(line: Line, table: BillTable | null, at?: Place): LineFigure | null {
  const amount = amountInWords(line.text);
  if (amount === null) return null;
  const row = at ? (table?.rows[at.row]?.slots ?? []) : [];
  const own = [...readFigures(line.text).filter(({ chars }) => /\d/u.test(chars))];
  const inRow = row.flatMap((slot, column) => {
    const figure = slot && figureOf(slot.text);
    return figure && at ? [{ figure, label: "", from: [{ row: at.row, column }] }] : [];
  });
  const total = table?.total;
  const [only, ...others] =
    own.length > 0
      ? own.map((figure) => ({ figure, label: "", from: [] }))
      : inRow.length > 0
        ? inRow
        : total
          ? [{ ...total, from: [{ row: total.row, column: total.column }] }]
          : [];
  if (!only || others.length > 0 || only.figure.approximate) return null;
  const { figure, label, from } = only;
  return {
    heading: "",
    says: sumLike(figure, amount),
    gives: figure.chars,
    of: label ? `${label}: ${figure.chars}` : figure.chars,
    agrees: Math.abs(amount - figure.value) < 0.005,
    from,
    words: true,
  };
}

const nothing = (table: BillTable): LineRead => ({ table, figures: [], sums: [], alone: false });

/** What a row's cells say beside its total: nothing, where it only names one. */
function namesTotal(table: BillTable, row: number, figures: readonly Place[]): boolean {
  const rest = (table.rows[row]?.slots ?? []).flatMap((slot, column) =>
    slot && !slot.across && slot.text.trim() && !figures.some((each) => each.column === column)
      ? [slot.text]
      : [],
  );
  return (
    rest.every((text) => !/\d/u.test(text)) && rest.some((text) => totalRole(text) !== "detail")
  );
}

function readerOf(isWord: boolean, isWorkbook: boolean) {
  return (line: Line, wholeRow = isWord): LineRead | null => {
    const found = billTableOf(line.element);
    if (!found) {
      const table = amountInWords(line.text) === null ? null : tableBefore(line.element);
      const amount = amountOf(line, table);
      return amount && table ? { ...nothing(table), figures: [amount], alone: true } : null;
    }
    const { table, at } = found;
    const isOwn = (each: Place) =>
      each.row === at.row &&
      (wholeRow || (each.column >= at.column && each.column < at.column + at.span));
    const own = (table.workings.get(at.row) ?? []).filter(isOwn);
    const figures: LineFigure[] = [...own];
    const texts = wholeRow
      ? (table.rows[at.row]?.slots ?? []).flatMap((slot) => (slot && !slot.across ? slot.text : []))
      : [line.text];
    const text = texts.find((each) => amountInWords(each) !== null);
    const amount = text === undefined ? null : amountOf({ ...line, text }, table, at);
    if (amount) figures.push(amount);
    const read: LineRead = {
      table,
      figures,
      sums: table.sums.filter(isOwn),
      alone: wholeRow ? namesTotal(table, at.row, own) : true,
    };
    const beside = isWorkbook && figures.length === 0 ? besideIn(table, at) : null;
    return figures.length > 0 || read.sums.length > 0 || beside
      ? { ...read, ...(beside && { beside }) }
      : null;
  };
}

/** A row with more figures than this is no line of a bill. */
const FIGURES_BESIDE = 10;

/** The figures beside one in a table of a row or two, where no rows show how they belong together. */
function besideIn({ rows, few }: BillTable, at: Place): string | null {
  const { slots = [] } = few.includes(at.row) ? (rows[at.row] ?? {}) : {};
  if (!figureOf(slots[at.column]?.text ?? "")) return null;
  const beside = slots.flatMap((slot, column) => {
    if (!slot || column === at.column || !figureOf(slot.text)) return [];
    const heading = rows[0]?.slots[column]?.text;
    return [heading && heading !== slot.text ? `${heading}: ${slot.text}` : slot.text];
  });
  return beside.length > FIGURES_BESIDE ? null : beside.join(" | ");
}

const kept = ({ heading, says, gives, of, agrees, words }: LineFigure): CheckedSum => ({
  column: heading,
  says,
  adds: gives,
  ...(!agrees && { differs: true as const }),
  ...(words ? { words: true as const } : of !== undefined && { of }),
});

/**
 * The figures of each line of a Note, a Word file or a workbook that others in its table work out:
 * a cell its own, a Word file's row all of its row's, as each is checked. Other files keep their
 * tables' rows less surely.
 */
export function lineSumsReader(
  verification: Verification | null,
): (line: Line, wholeRow?: boolean) => LineSums | null {
  const isWorkbook = isPerCellWorkbook(verification);
  const isWord =
    verification !== null &&
    !verification.workbook &&
    !verification.sheets &&
    !verification.slides &&
    !verification.canvas &&
    Object.keys(verification.pages).length === 0;
  if (verification !== null && !isWord && !isWorkbook) return () => null;
  const read = readerOf(isWord, isWorkbook);
  return (line, wholeRow) => {
    const known = read(line, wholeRow);
    if (!known) return null;
    const { table, figures, sums, alone, beside } = known;
    const given = table.isWithheld ? [] : figures;
    let left = ROWS_NAMED;
    let id = 0;
    const gaps: { figure: LineFigure; gap: SumGap }[] = [];
    const workings: { figure: LineFigure; given: GivenWorking }[] = [];
    for (const figure of given.filter((each) => !each.agrees && each.sum)) {
      const rows = rowsNamed(figure.sum?.rows ?? []);
      const size = rows.join().length;
      if (size > left) continue;
      left -= size;
      const { heading, says, gives } = figure;
      gaps.push({
        figure,
        gap: { id: ++id, ...(heading && { column: heading }), total: says, rows, addsTo: gives },
      });
    }
    for (const figure of given.filter((each) => each.agrees || !each.sum))
      workings.push({
        figure,
        given: {
          id: ++id,
          figure: figure.says,
          working: workingOf(figure),
          comesTo: figure.gives,
          agrees: figure.agrees,
        },
      });
    return {
      ...(gaps.length > 0 && { gaps: gaps.map(({ gap }) => gap) }),
      ...(workings.length > 0 && { workings: workings.map(({ given }) => given) }),
      ...(!table.isWithheld && beside && { beside }),
      now: () => ({
        figures: figures.map(kept),
        table,
        from: figures.flatMap(({ from }) => from),
        read: sums.length > 0 ? sumsRead(sums) : "",
      }),
      checked: (told = [], meant = []) => {
        const confirmed = [
          ...gaps.filter(({ gap }) => told.includes(gap.id)),
          ...workings.filter(({ given }) => (given.agrees ? meant : told).includes(given.id)),
        ].map(({ figure }) => figure);
        const others = isWorkbook
          ? []
          : sums.filter((sum) => !confirmed.some((figure) => figure.sum?.column === sum.column));
        const isAll = alone && confirmed.length === figures.length;
        const { broken } = restsOn(
          table,
          confirmed.flatMap(({ from }) => from),
        );
        return {
          sums: figures
            .filter(
              (figure) =>
                confirmed.includes(figure) ||
                (figure.agrees && figure.sum && others.includes(figure.sum)),
            )
            .map((figure) => ({
              ...kept(figure),
              ...(isAll && figure.agrees && { meant: true as const }),
            })),
          ...(others.length > 0 && { read: sumsRead(sums) }),
          ...(confirmed.length > 0 && {
            work: { figures: confirmed.map(kept), broken, ...(isAll && { alone: true as const }) },
          }),
        };
      },
    };
  };
}

/** What a line's totals add up, as a result kept before its other figures were worked out holds it. */
const sumsRead = (sums: readonly TotalSum[]): string =>
  JSON.stringify(
    sums.map(({ says, heading, rows }) => [
      says,
      heading,
      ...rows.map(({ label, figure }) => [label, figure]),
    ]),
  );
