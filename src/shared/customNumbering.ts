/**
 * Word list levels no built-in scheme writes (#1037): "1、", "（1）", "第一条", "1.1", "第一条（二）".
 * Stored on an outermost `orderedList` so the editor, exports, and Markdown context all draw the
 * exact label the Word file defined, without turning the label into paragraph text.
 */
import { DEEPEST_LEVEL, wordNumberText } from "./numbering";

export const CUSTOM_NUMBERING_ATTRIBUTE = "customNumbering";

export interface CustomListLevel {
  format: string;
  text: string;
  legal?: true;
}

export interface CustomListNumbering {
  /** Level definitions from Word level 0 up to the highest level used or defined (at most 9). */
  levels: readonly CustomListLevel[];
  /**
   * Ancestor counters (levels 0..startLevel-1) when an outermost list starts below level 0 after
   * a break in the Word file (for example `[2]` for "2.1" or "第二条（一）" under item 2).
   */
  ancestors?: readonly number[];
}

const MAX_LEVELS = DEEPEST_LEVEL + 1;

function isCustomLevel(value: unknown): value is CustomListLevel {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.format === "string" &&
    record.format !== "" &&
    typeof record.text === "string" &&
    (record.legal === undefined || record.legal === true)
  );
}

export function isCustomListNumbering(value: unknown): value is CustomListNumbering {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (
    !Array.isArray(record.levels) ||
    record.levels.length === 0 ||
    record.levels.length > MAX_LEVELS
  ) {
    return false;
  }
  if (!record.levels.every(isCustomLevel)) return false;
  if (record.ancestors !== undefined) {
    if (
      !Array.isArray(record.ancestors) ||
      record.ancestors.length > MAX_LEVELS ||
      !record.ancestors.every(
        (each) => typeof each === "number" && Number.isInteger(each) && each >= 1,
      )
    ) {
      return false;
    }
  }
  return true;
}

export function parseCustomListNumbering(raw: unknown): CustomListNumbering | null {
  if (isCustomListNumbering(raw)) return raw;
  if (typeof raw !== "string" || raw === "") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isCustomListNumbering(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Formats an item's marker at `level` (from 0) from its Word level definitions and current
 * counters, or null when the level draws no custom label (bullet, none, or empty template).
 */
export function customNumberingMarker(
  levels: readonly CustomListLevel[],
  level: number,
  numbers: readonly number[],
): string | null {
  const own = level >= 0 && level < levels.length ? levels[level] : undefined;
  if (!own || own.format === "none" || own.format === "bullet") return null;
  const template = own.text.trim();
  if (template === "") return null;
  return template.replace(/%([1-9])/g, (_, digit: string) => {
    const of = Number(digit) - 1;
    const n = numbers[of] ?? 1;
    const format = own.legal ? "decimal" : (levels[of]?.format ?? own.format);
    return wordNumberText(format, n) ?? String(n);
  });
}

export function sameCustomNumbering(
  a: CustomListNumbering | null | undefined,
  b: CustomListNumbering | null | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b || a.levels.length !== b.levels.length) return false;
  return a.levels.every((level, at) => {
    const other = b.levels[at];
    return (
      other !== undefined &&
      level.format === other.format &&
      level.text === other.text &&
      level.legal === other.legal
    );
  });
}
