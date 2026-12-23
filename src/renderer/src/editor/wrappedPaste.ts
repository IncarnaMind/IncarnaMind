import { isSpaceless } from "../../../shared/text";
import { goesOnIn, goesOnInItem, stopsInSentence, widthOf } from "../../../shared/wrappedLines";

const QUOTED = /^(?:>\s?)+/u;
const quoting = (line: string): string => QUOTED.exec(line)?.[0].replace(/\s/gu, "") ?? "";

/** Text in narrower lines than this wasn't wrapped by a program: a verse, an address. */
const NARROWEST = 60;
/** How much of the width a line fills at least to go on: "Dear Ada," doesn't. */
const HALF = 0.5;

/** The width a text's lines are broken at: nine in ten of those another follows are no wider. */
function wrapWidth(lines: readonly string[]): number {
  const widths = lines
    .filter((line, at) => line !== "" && (lines[at + 1] ?? "") !== "")
    .map(widthOf)
    .sort((a, b) => a - b);
  return widths[Math.floor(widths.length * 0.9)] ?? 0;
}

/**
 * Plain text with the lines a mail or a PDF viewer broke at its width whole again; every other line
 * stays its own: an address, a signature, a verse, a row of figures, an indented line of code.
 */
export function withoutWraps(text: string): string {
  const lines = text.split(/\r\n?|\n/).map((line) => line.trimEnd());
  const width = wrapWidth(lines);
  const read: string[] = [];
  let last = "";
  for (const line of lines) {
    const own = line.replace(QUOTED, "").trimStart();
    const before = read.at(-1);
    const inItem = goesOnInItem(before ?? "", line);
    const wrapped =
      (width >= NARROWEST || stopsInSentence(last, own)) &&
      !/^\s/u.test(line) &&
      !/^\s/u.test(last) &&
      quoting(last) === quoting(line) &&
      widthOf(last) >= width * HALF &&
      goesOnIn(last.replace(QUOTED, ""), own, width);
    if (before !== undefined && (inItem || wrapped)) {
      const joint = isSpaceless(before.slice(-1)) && isSpaceless(own.slice(0, 1)) ? "" : " ";
      read[read.length - 1] = `${before}${joint}${own}`;
    } else read.push(line);
    last = line;
  }
  return read.join("\n");
}
