/** Excel's number formats: the built-in ones, their sections, and dates as serial numbers. Pure. */

const BUILT_IN: Readonly<Record<number, string>> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  12: "# ?/?",
  13: "# ??/??",
  14: "yyyy-mm-dd",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "yyyy-mm-dd h:mm",
  27: 'yyyy"年"m"月"',
  28: 'm"月"d"日"',
  29: 'm"月"d"日"',
  30: "m-d-yy",
  31: 'yyyy"年"m"月"d"日"',
  32: 'h"时"mm"分"',
  33: 'h"时"mm"分"ss"秒"',
  34: '上午/下午h"时"mm"分"',
  35: '上午/下午h"时"mm"分"ss"秒"',
  36: 'yyyy"年"m"月"',
  37: "#,##0 ;(#,##0)",
  38: "#,##0 ;(#,##0)",
  39: "#,##0.00;(#,##0.00)",
  40: "#,##0.00;(#,##0.00)",
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss.0",
  48: "##0.0E+0",
  49: "@",
  50: 'yyyy"年"m"月"',
  51: 'm"月"d"日"',
  52: 'yyyy"年"m"月"',
  53: 'm"月"d"日"',
  54: 'm"月"d"日"',
  55: '上午/下午h"时"mm"分"',
  56: '上午/下午h"时"mm"分"ss"秒"',
  57: 'yyyy"年"m"月"',
  58: 'm"月"d"日"',
};

/** The format code of a built-in number format id, or undefined. */
export const builtInFormat = (id: number): string | undefined => BUILT_IN[id];

/** The code without its literal text, escapes and bracketed parts (colours, conditions, locales). */
const bare = (code: string) => code.replace(/"[^"]*"|[\\!_*].|\[[^\]]*\]/g, "");

/** Whether a format shows a date or time: d, m, y, h or s outside literals and brackets. */
export function isDateFormat(code: string): boolean {
  const first = splitSections(code)[0] ?? "";
  return /[dmyhs]/i.test(bare(first)) && !/^general$/i.test(first.trim());
}

export type DateIsoPrecision = "full" | "month" | "year";

/** A date serial as an ISO date at `precision`: full day (with time if present), year-month, or year. */
export function serialToIso(
  serial: number,
  date1904: boolean,
  precision: DateIsoPrecision = "full",
): string {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const ms =
    precision === "full" ? Math.round(serial * 86_400_000) : Math.floor(serial + 1e-9) * 86_400_000;
  const date = new Date(epoch + ms);
  if (Number.isNaN(date.getTime())) return String(serial);
  const iso = date.toISOString();
  if (precision === "year") return iso.slice(0, 4);
  if (precision === "month") return iso.slice(0, 7);
  return Number.isInteger(serial) ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
}

const ISO_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:Z|([+-]\d{2}):?(\d{2}))?)?$/;

/** An ISO 8601 date/time string ("2025-01-15", "2025-01-15T12:30:00Z") as an Excel serial number. */
export function isoDateToSerial(text: string, date1904: boolean): number | null {
  const match = ISO_DATE_RE.exec(text.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  const frac = match[7] ? Number(`0.${match[7]}`) * 1000 : 0;
  let ms = Date.UTC(year, month - 1, day, hour, minute, second, Math.round(frac));
  if (match[8]) {
    const offHour = Math.abs(Number(match[8]));
    const offMin = Number(match[9] ?? 0);
    if (offHour > 23 || offMin > 59) return null;
    const sign = match[8].startsWith("-") ? -1 : 1;
    ms -= sign * (offHour * 60 + offMin) * 60_000;
  }
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  return Number.isFinite(ms) ? (ms - epoch) / 86_400_000 : null;
}

/** A number as Excel's General format shows it: at most 15 significant digits. */
export function generalNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  return String(Number(value.toPrecision(15)));
}

/** What gives the next character another meaning: shown as it is, a space as wide, a fill. */
export const ESCAPES: ReadonlySet<string> = new Set(["\\", "!", "_", "*"]);

/** The sections of a format, split at ";" outside literals and brackets. */
export function splitSections(code: string): string[] {
  const sections: string[] = [];
  let current = "";
  for (let at = 0; at < code.length; at++) {
    const char = code[at] as string;
    if (char === '"') {
      const end = code.indexOf('"', at + 1);
      const stop = end < 0 ? code.length : end;
      current += code.slice(at, stop + 1);
      at = stop;
    } else if (ESCAPES.has(char)) {
      current += code.slice(at, at + 2);
      at++;
    } else if (char === "[") {
      const end = code.indexOf("]", at);
      const stop = end < 0 ? code.length : end;
      current += code.slice(at, stop + 1);
      at = stop;
    } else if (char === ";") {
      sections.push(current);
      current = "";
    } else current += char;
  }
  sections.push(current);
  return sections;
}

/** Groups an integer's digits in threes with commas. */
export const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * `value` with `places` decimals, rounded as Excel rounds: half away from zero, by the 15 digits it
 * keeps and not by the binary number under them, whose 1.005 is a little less.
 */
export function roundedTo(value: number, places: number): string {
  const [digits = "", exponent = "0"] = value.toExponential(14).split("e");
  const units = Math.round(Number(`${digits}e${Number(exponent) + places}`));
  if (Number.isInteger(value) || !Number.isSafeInteger(units)) return value.toFixed(places);
  const written = String(units).padStart(places + 1, "0");
  return places === 0 ? written : `${written.slice(0, -places)}.${written.slice(-places)}`;
}
