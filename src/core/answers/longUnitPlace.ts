/**
 * Where to look first for a quote in one long Unit (#4595): its Passage's place, or the quote's
 * known place, so that citing it matches a few windows of the Unit rather than all of it.
 */
import type { TextRange } from "../../shared/quoteMatch";
import { WHOLE_TEXT } from "../../shared/quoteWindows";
import type { PageText } from "../documents/passages";

/** How far around a Passage, or a quote's known place, its quote is looked for first. */
const NEAR_MARGIN = 2_000;

/**
 * Where to look first for a quote at `from`–`to` of one long Unit's text: there, when the Unit's
 * Location and unsure words don't hang on where in it the quote stands, so a place there cites as
 * its first place would. Otherwise none, and the whole Unit is read a window at a time.
 */
export function nearIn(
  units: readonly PageText[],
  from: number,
  to: number,
): TextRange | undefined {
  const [unit, more] = units;
  if (!unit || more || unit.text.length <= WHOLE_TEXT || unit.label?.scan) return undefined;
  const kind = unit.kind ?? "page";
  const anywhere =
    kind === "lines" ? !unit.text.includes("\n") : ["page", "slide", "text"].includes(kind);
  if (!anywhere) return undefined;
  return {
    start: Math.max(0, from - NEAR_MARGIN),
    end: Math.min(unit.text.length, to + NEAR_MARGIN),
  };
}

/**
 * `nearIn` the Passage's own place in its one Unit, or `at` within it, when its text stands there
 * once: a Passage repeated in its Unit, as a log's lines are, has no place to look first.
 */
export function nearPassage(
  units: readonly PageText[],
  passageText: string,
  at?: { start: number; end: number },
): TextRange | undefined {
  const [unit, more] = units;
  if (!unit || more || unit.text.length <= WHOLE_TEXT || passageText === "") return undefined;
  const place = unit.text.indexOf(passageText);
  if (place < 0 || unit.text.indexOf(passageText, place + 1) >= 0) return undefined;
  return at
    ? nearIn(units, place + at.start, place + at.end)
    : nearIn(units, place, place + passageText.length);
}
