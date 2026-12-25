/**
 * A cell's number as it is read and quoted: as its format shows it in Excel ("£350,200", "4.2%",
 * "(1,250)", "14:30"), without what only lays it out. A date is an ISO date, and a format in
 * scientific notation or fractions gives the plain number. Pure.
 */
import { chooseSection, displayNumber, isMinute, parseSection, tokenize } from "./numberDisplay";
import { generalNumber, isDateFormat, serialToIso, splitSections } from "./numbers";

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

/** A number as `code` shows it in Excel; the plain number for formats this doesn't know. */
export function formatNumber(value: number, code: string | undefined, date1904 = false): string {
  if (!code || /^(general|@)$/i.test(code.trim())) return generalNumber(value);
  const sections = splitSections(code).map(parseSection);
  const [{ body }] = chooseSection(sections, value);
  const time = showsTime(body);
  if (!time && !showsTime(sections[0]?.body ?? "") && isDateFormat(code))
    return serialToIso(value, date1904);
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
