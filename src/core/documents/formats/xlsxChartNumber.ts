/**
 * Inverts Excel number formatting on worked formula display strings for chart series (#2079).
 * Pure.
 */
import { isDateFormat, splitSections } from "./numbers";
import { parseNumericDisplay } from "./xlsxChartRef";

export type ParsedCellValue =
  | { kind: "number"; value: number }
  | { kind: "blank" }
  | { kind: "unreadable" };

const ERROR_VALUE = /^#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|GETTING_DATA|SPILL!|CALC!)$/i;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/;
const GROUPED_NUMBER = /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)$/;

interface ParsedSection {
  prefix: string;
  suffix: string;
  hasPattern: boolean;
  hasZeroDigit: boolean;
  percent: boolean;
  scale: number;
}

function parseFormatSection(section: string): ParsedSection | null {
  let prefix = "";
  let suffix = "";
  let pattern = "";
  let inPattern = false;
  let afterPattern = false;
  let percent = false;
  for (let at = 0; at < section.length; at++) {
    const char = section[at] as string;
    let literal: string | null = null;
    if (char === '"') {
      const end = section.indexOf('"', at + 1);
      const stop = end < 0 ? section.length : end;
      literal = section.slice(at + 1, stop);
      at = stop;
    } else if (char === "\\") {
      literal = section[at + 1] ?? "";
      at++;
    } else if (char === "_") {
      literal = " ";
      at++;
    } else if (char === "*") {
      at++;
      continue;
    } else if (char === "[") {
      const end = section.indexOf("]", at);
      const inside = section.slice(at + 1, end < 0 ? section.length : end);
      at = end < 0 ? section.length : end;
      const currency = /^\$([^-]*)/.exec(inside);
      if (currency) literal = currency[1] ?? "";
      else continue;
    } else if ("0#?.,".includes(char) && !afterPattern) {
      pattern += char;
      inPattern = true;
      continue;
    } else if (char === "%") {
      percent = true;
      literal = "%";
    } else if (/[eE/@]/.test(char)) {
      return null;
    } else {
      literal = char;
    }
    if (inPattern) afterPattern = true;
    if (afterPattern) suffix += literal;
    else prefix += literal;
  }
  const point = pattern.indexOf(".");
  const integerPart = point < 0 ? pattern : pattern.slice(0, point);
  const trailing = (part: string) => /,+$/.exec(part)?.[0].length ?? 0;
  const scale = trailing(integerPart) + (point < 0 ? 0 : trailing(pattern.slice(point + 1)));
  return {
    prefix,
    suffix,
    hasPattern: pattern.length > 0,
    hasZeroDigit: pattern.includes("0"),
    percent,
    scale,
  };
}

function stripAffixes(
  raw: string,
  prefix: string,
  suffix: string,
  allowOuterSign: boolean,
): { core: string; outerSign: 1 | -1 } | null {
  const tryMatch = (text: string, pre: string, suf: string): string | null => {
    if (!text.startsWith(pre) || !text.endsWith(suf)) return null;
    if (text.length < pre.length + suf.length) return null;
    return text.slice(pre.length, text.length - suf.length);
  };
  const candidates: [string, string, string][] = [
    [raw, prefix, suffix],
    [raw.trim(), prefix.trimStart(), suffix.trimEnd()],
    [raw.trim(), prefix.trim(), suffix.trim()],
  ];
  for (const [text, pre, suf] of candidates) {
    const direct = tryMatch(text, pre, suf);
    if (direct !== null) return { core: direct.trim(), outerSign: 1 };
    if (allowOuterSign && (text.startsWith("-") || text.startsWith("+"))) {
      const sign: 1 | -1 = text.startsWith("-") ? -1 : 1;
      const signed = tryMatch(text.slice(1).trimStart(), pre, suf);
      if (signed !== null) return { core: signed.trim(), outerSign: sign };
    }
  }
  return null;
}

function parseThroughFormat(text: string, formatCode: string): number | null {
  const sections = splitSections(formatCode);
  const limit = Math.min(sections.length, 3);
  const trimmed = text.trim();
  for (let idx = 0; idx < limit; idx++) {
    const parsed = parseFormatSection(sections[idx] as string);
    if (!parsed) continue;
    if (!parsed.hasPattern) {
      const literal = parsed.prefix + parsed.suffix;
      if (idx === 2 && (text === literal || trimmed === literal.trim())) return 0;
      continue;
    }
    const stripped = stripAffixes(
      text,
      parsed.prefix,
      parsed.suffix,
      idx === 0 && sections.length === 1,
    );
    if (!stripped) continue;
    const { core, outerSign } = stripped;
    if (core === "") {
      if (!parsed.hasZeroDigit && (parsed.prefix.trim() !== "" || parsed.suffix.trim() !== "")) {
        return 0;
      }
      continue;
    }
    if (!GROUPED_NUMBER.test(core)) continue;
    const rawNum = Number(core.replace(/,/g, ""));
    if (!Number.isFinite(rawNum)) continue;
    const hasInnerSign = core.startsWith("-") || core.startsWith("+");
    let value = rawNum;
    if (idx === 1 && !hasInnerSign) value = -Math.abs(value);
    else if (outerSign < 0 && !hasInnerSign) value = -Math.abs(value);
    if (parsed.scale > 0) value *= 1000 ** parsed.scale;
    if (parsed.percent) value /= 100;
    return value;
  }
  return null;
}

function isoToSerial(text: string, date1904: boolean): number | null {
  const match = ISO_DATE.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  return Number.isFinite(ms) ? (ms - epoch) / 86_400_000 : null;
}

/**
 * Parses a displayed/worked cell string back into a chart number using the cell's number format.
 * Pure text without digits becomes `0` (as in Excel); text holding a digit that still cannot be
 * read through the format or as a plain number is reported as `unreadable` rather than `0`.
 */
export function parseCellNumber(
  text: string,
  formatCode: string | null,
  date1904 = false,
): ParsedCellValue {
  const trimmed = text.trim();
  if (!trimmed) return { kind: "number", value: 0 };
  if (/^#N\/A$/i.test(trimmed)) return { kind: "blank" };
  if (ERROR_VALUE.test(trimmed)) return { kind: "number", value: 0 };
  if (formatCode && !/^(general|@)$/i.test(formatCode.trim())) {
    if (isDateFormat(formatCode)) {
      const serial = isoToSerial(trimmed, date1904);
      if (serial !== null) return { kind: "number", value: serial };
    } else {
      const fromFormat = parseThroughFormat(text, formatCode);
      if (fromFormat !== null) return { kind: "number", value: fromFormat };
    }
  }
  const plain = parseNumericDisplay(trimmed);
  if (plain !== null) return { kind: "number", value: plain };
  if (/\d/.test(trimmed)) return { kind: "unreadable" };
  return { kind: "number", value: 0 };
}
