import { FiguresNotRead, figureContextOf, readFigures } from "../../shared/figures";
import { groupedWorkbookFigure } from "../../shared/workbookTable";
import type { TextLanguage } from "../documents/textLanguage";

/** Below this both languages write a figure in the same digits, which the sentence's own search has. */
const SAME_DIGITS_BELOW = 1e4;
/** What a table's heading can state its figures in: thousands, 万, millions. */
const TABLE_SCALES = [1e3, 1e4, 1e6];
/** Below this a table holds amounts in full. */
const TABLE_IN_FULL_BELOW = 1e5;
const TEN_THOUSANDS: Readonly<Record<TextLanguage, readonly [wan: string, yi: string]>> = {
  Chinese: ["万", "亿"],
  Japanese: ["万", "億"],
};

const digitsOf = (value: number): string => String(Number(value.toPrecision(9)));
const bothWays = (value: number): string[] => {
  const digits = digitsOf(value);
  const grouped = groupedWorkbookFigure(digits);
  return grouped ? [grouped, digits] : [digits];
};

/** `value` in words of scale, as `language` writes an amount that large in a sentence. */
function spelt(value: number, language: TextLanguage): string[] {
  const units = TEN_THOUSANDS[language];
  if (units) {
    const [scale, unit] = value >= 1e8 ? [1e8, units[1]] : [1e4, units[0]];
    return bothWays(value / scale).map((digits) => `${digits}${unit}`);
  }
  if (language !== "English") return [];
  if (value < 1e6) return Number.isInteger(value / 1e3) ? [`${value / 1e3}k`] : [];
  return value >= 1e9 ? [`${digitsOf(value / 1e9)} billion`] : [`${digitsOf(value / 1e6)} million`];
}

/** The figures a table under a heading that states its scale would hold for `value`. */
const inTables = (value: number): string[] =>
  value < TABLE_IN_FULL_BELOW
    ? []
    : TABLE_SCALES.map((scale) => Number((value / scale).toPrecision(9)))
        .filter((cell) => cell >= 1_000 || (cell >= 10 && !Number.isInteger(cell)))
        .flatMap(bothWays);

/**
 * The amounts of `text` as Documents in `languages` write them, to search those by: a report's
 * 12.4亿美元 shares no word with the "$1.24 billion" it was taken from. "" when it has none.
 */
export function figuresIn(text: string, languages: readonly TextLanguage[]): string {
  if (languages.length === 0) return "";
  try {
    const forms = readFigures(text, figureContextOf(text)).flatMap(({ unit, value }) => {
      const amount = Math.abs(value);
      if (unit.kind === "percent" || unit.kind === "points" || amount < SAME_DIGITS_BELOW)
        return [];
      const whole = amount < 1e6 ? bothWays(amount) : [];
      return [...languages.flatMap((each) => spelt(amount, each)), ...whole, ...inTables(amount)];
    });
    return [...new Set(forms)].join(" ");
  } catch (error) {
    // The search by the sentence's own words still runs.
    if (error instanceof FiguresNotRead) return "";
    throw error;
  }
}
