import { normaliseText } from "./text";

/** A number as written: digits, with the points and commas between them. */
const NUMBER = /\d+(?:[.,]\d+)*/g;

/** The numbers written in digits in a text, compared without thousands separators ("1,240,000" is 1240000). */
export const writtenDigits = (text: string): string[] =>
  (normaliseText(text).match(NUMBER) ?? []).map((number) =>
    number.replace(/,(?=\d{3}(?!\d))/g, ""),
  );

/**
 * Whether every number written in digits in `text` is in one of `backing`, as written there: a
 * number in words, or in another unit, isn't taken for the same one.
 */
export function numbersBacked(text: string, ...backing: readonly string[]): boolean {
  const backed = new Set(backing.flatMap(writtenDigits));
  return writtenDigits(text).every((number) => backed.has(number));
}
