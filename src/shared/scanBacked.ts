import type { GivenVerdict } from "../core/api";
import { numbersBacked } from "./numbersBacked";

/** What a verdict stands on beside its quotes: the words it gives and how it worked a figure out. */
export type VerdictWords = Pick<
  GivenVerdict,
  "verdict" | "says" | "unsupported" | "calculation" | "change" | "correction"
> & {
  /** The verdict's one line of working, where it worked a figure out from its quotes. */
  workedOut?: string;
};

/**
 * Whether `quotes` alone back a verdict given beside a quote its scan was unsure of (#4346), by its
 * numbers: Supported, when they hold every number of the sentence; any other verdict, every number
 * of what it says the Documents say instead, since the sentence's own is the one it calls wrong. A
 * number the verdict worked out counts when every input of it is backed. With no number, the
 * verdict stands on its quotes. A number in digits written otherwise in a quote (in words, in
 * another unit) isn't taken for it; one in words or Chinese numerals is read, and one that can't be
 * read for certain is never backed. Each only leaves the sentence Not checked until the page is
 * confirmed.
 */
export function verdictBackedBy(
  sentence: string,
  given: VerdictWords,
  quotes: readonly string[],
): boolean {
  if (quotes.length === 0) return false;
  const figure = given.calculation?.figure;
  const worked = figure?.inputs.every((input) => input.citation.check === "found")
    ? [figure.shown]
    : [];
  const backing = [...quotes, ...worked, ...(given.workedOut ? [given.workedOut] : [])];
  if (given.verdict === "supported") return numbersBacked(sentence, ...backing);
  const said = [
    given.says,
    given.unsupported?.reason,
    given.change?.with,
    ...(given.correction?.choices.map((choice) => choice.wording) ?? []),
  ].filter((words): words is string => typeof words === "string");
  return said.every((words) => numbersBacked(words, ...backing));
}
