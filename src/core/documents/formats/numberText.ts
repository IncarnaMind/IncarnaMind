/**
 * A cell's number as it is read and quoted: as its format shows it in Excel ("£350,200", "4.2%",
 * "(1,250)", "14:30"), without what only lays it out. A date is an ISO date, and a format in
 * scientific notation or fractions gives the plain number. Pure.
 */
import { chooseSection, displayNumber, isMinute, parseSection, tokenize } from "./numberDisplay";
import {
  type DateIsoPrecision,
  generalNumber,
  isDateFormat,
  serialToIso,
  splitSections,
} from "./numbers";

const LITERAL = /"[^"]*"|[\\!_*].|\[[^\]]*\]/g;
const LITERAL_OR_PLACE = new RegExp(`${LITERAL.source}|\\?`, "g");
const LITERAL_OR_DECIMALS = new RegExp(`${LITERAL.source}|\\.#+(?![#0])`, "g");
/** Scientific notation, a fraction, or text: not a number's own digits. */
const UNREAD = /[eE][+-]|\/|@/;

/** Whether a section shows a time of day or a length of time, and no date. */
function showsTime(body: string): boolean {
  const tokens = tokenize(body);
  const parts = tokens.flatMap((token, index) =>
    token.kind === "date" ? [{ part: token.part, minute: isMinute(tokens, index) }] : [],
  );
  return (
    parts.length > 0 &&
    parts.every(({ part, minute }) => !/^[ymd]/i.test(part) || (/^m{1,2}$/i.test(part) && minute))
  );
}

/** Whether a date section omits the day (month-only "2025-01") or both month and day ("2025"). */
function datePrecision(body: string): DateIsoPrecision {
  const tokens = tokenize(body);
  let hasDay = false;
  let hasMonth = false;
  let hasYear = false;
  let hasTime = false;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token?.kind !== "date") continue;
    const part = token.part;
    if (/^d/i.test(part)) hasDay = true;
    else if (/^(?:\[?[hs]|am\/pm|a\/p|上午\/下午)/i.test(part)) hasTime = true;
    else if (/^m/i.test(part)) {
      if (part.length <= 2 && isMinute(tokens, index)) hasTime = true;
      else hasMonth = true;
    } else if (/^y/i.test(part)) hasYear = true;
  }
  if (hasDay || hasTime) return "full";
  if (hasMonth) return "month";
  if (hasYear) return "year";
  return "full";
}

/** A number as `code` shows it in Excel; the plain number for formats this doesn't know. */
export function formatNumber(value: number, code: string | undefined, date1904 = false): string {
  if (!code || /^(general|@)$/i.test(code.trim())) return generalNumber(value);
  const sections = splitSections(code).map(parseSection);
  const [{ body }] = chooseSection(sections, value);
  const time = showsTime(body);
  const firstBody = sections[0]?.body ?? "";
  if (!time && !showsTime(firstBody) && isDateFormat(code)) {
    const dateBody = tokenize(body).some((token) => token.kind === "date") ? body : firstBody;
    return serialToIso(value, date1904, datePrecision(dateBody));
  }
  // Excel can't show a time before midnight of its first day, either.
  const placeholders = body.replace(LITERAL, "");
  if (time ? value < 0 : UNREAD.test(placeholders)) return generalNumber(value);
  // "?" keeps a space for a digit that isn't there.
  const shown = code.replace(LITERAL_OR_PLACE, (part) => (part === "?" ? "#" : part));
  const as = (format: string) =>
    displayNumber(value, format, { date1904, generalWidth: Number.POSITIVE_INFINITY }).text;
  const text = as(shown);
  if (!/\.[#?]/.test(placeholders)) return text;
  // Excel keeps the point of "0.##" after a whole number ("5.").
  const whole = as(shown.replace(LITERAL_OR_DECIMALS, (part) => (/^\.#/.test(part) ? "" : part)));
  const bare = [...text.matchAll(/\./g)].some(
    ({ index }) => text.slice(0, index) + text.slice(index + 1) === whole,
  );
  return bare ? whole : text;
}
