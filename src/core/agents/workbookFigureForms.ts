import { groupedWorkbookFigure } from "../../shared/workbookTable";

/** One figure and nothing else but signs and a currency's code: "(1,200)", "$1,200.00", "GBP 500,000". */
const LONE_FIGURE =
  /^[^\p{L}\p{N}]*(?:[A-Z]{3}[^\p{L}\p{N}]*)?(\d[\d,]*(?:\.\d+)?)\s*([%％]?)[^\p{L}\p{N}]*(?:[A-Z]{3})?$/u;
const PERCENT_SIGN = "\\s*(?:[%％]|per\\s?cent(?![a-z])|pct(?![a-z]))";
/** Figures so common in any text that a Passage holding one says nothing about the cell. */
const COMMON_FIGURE = /^(?:0|1|100|(?:19|20)\d{2})$/;

interface FigureForm {
  readonly value: string;
  readonly percent: boolean;
}

export interface WorkbookFigure {
  /** The ways to write the figure other than the cell's own, for a search; empty when there are none. */
  readonly otherForms: readonly string[];
  /** Where `text` first writes the figure in any of its forms, or null. */
  find(text: string): { start: number; end: number } | null;
}

const withoutTrailingZeros = (value: string): string =>
  value.includes(".") ? value.replace(/\.?0+$/, "") : value;

/** `value` with its decimal point moved by `places`, as digits, so 0.07 gives 7 and not 7.000000000000001. */
function shifted(value: string, places: 2 | -2): string {
  const [whole = "", fraction = ""] = value.split(".");
  const digits = `${places < 0 ? "00" : ""}${whole}${fraction}${places > 0 ? "00" : ""}`;
  const at = (places < 0 ? 2 : 0) + whole.length + places;
  const moved = `${digits.slice(0, at)}.${digits.slice(at)}`.replace(/^0+(?=\d)/, "");
  return withoutTrailingZeros(moved);
}

function formPattern({ value, percent }: FigureForm): string {
  const [whole = "", fraction] = value.split(".");
  const digits = whole.replace(/\B(?=(?:\d{3})+$)/g, ",?");
  const rest = fraction === undefined ? "(?:\\.0+)?" : `\\.${fraction}0*`;
  const end = percent ? PERCENT_SIGN : `(?!${PERCENT_SIGN})`;
  return `(?<!\\d[.,]?)${digits}${rest}(?!\\d|[.,]\\d)${end}`;
}

/**
 * The figure a workbook cell holds, in the forms a Document may write it (#4232): 1,200 and 1200,
 * 12% and 0.12. Null for a cell that isn't one figure, and for 0, 1, 100 and years.
 */
export function workbookFigureOf(text: string): WorkbookFigure | null {
  const match = LONE_FIGURE.exec(text.trim());
  if (!match) return null;
  const written = match[1] ?? "";
  const value = withoutTrailingZeros(written.replaceAll(",", ""));
  const percent = match[2] !== "";
  const share = percent ? shifted(value, -2) : null;
  if (COMMON_FIGURE.test(share ?? value)) return null;
  const forms: FigureForm[] = [{ value, percent }];
  if (share?.includes(".")) forms.push({ value: share, percent: false });
  if (!percent && /^\d\./.test(value)) forms.push({ value: shifted(value, 2), percent: true });
  const spelt = forms.flatMap((form) => {
    const grouped = groupedWorkbookFigure(form.value);
    const sign = form.percent ? "%" : "";
    return [`${form.value}${sign}`, ...(grouped ? [`${grouped}${sign}`] : [])];
  });
  const pattern = new RegExp(forms.map(formPattern).join("|"), "i");
  return {
    otherForms: spelt.filter((each) => each !== `${written}${percent ? "%" : ""}`),
    find: (passage) => {
      const found = pattern.exec(passage);
      return found && { start: found.index, end: found.index + found[0].length };
    },
  };
}
