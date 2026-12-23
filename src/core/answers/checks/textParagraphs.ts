/**
 * A text file's paragraphs (#5021). Its blank lines and short lines are its author's own, where a
 * PDF's are its page's: only a line broken at the file's width goes on in the next.
 */
import { goesOnIn, goesOnInItem, widthOf } from "../../../shared/wrappedLines";
import { type DocumentPage, HEADING, joinLines, type PageParagraph, SHORT } from "./claims";

export const isPlainText = (unit: DocumentPage): boolean =>
  unit.kind === "lines" || unit.kind === "text";

/** A line drawn in characters, or under a title. */
const RULE = /^[\s_=*~^+#.—–―─-]{3,}$/u;

/** The ">" a mail quotes a line with. */
const QUOTED = /^(?:>\s?)+/u;

const quoting = (line: string): string => QUOTED.exec(line)?.[0].replace(/\s/gu, "") ?? "";

/** The width the lines of a file are broken at: nine in ten of those another follows are no wider. */
export function textWidth(units: readonly DocumentPage[]): number {
  const widths = units.filter(isPlainText).flatMap(({ text }) => {
    const lines = text.split("\n").map((line) => line.trim());
    return lines.flatMap((line, index) => (line && lines[index + 1] ? [widthOf(line)] : []));
  });
  return widths.sort((a, b) => a - b)[Math.floor(widths.length * 0.9)] ?? 0;
}

const lineRunsOn = (line: string, next: string, width: number): boolean =>
  quoting(line) === quoting(next) &&
  goesOnIn(line.replace(QUOTED, ""), next.replace(QUOTED, ""), width);

/** The paragraphs of a Unit of a text file whose lines are broken at `width`. */
export function textParagraphs({ page, text }: DocumentPage, width: number): PageParagraph[] {
  const paragraphs: PageParagraph[] = [];
  let current: string[] = [];
  const end = () => {
    const lastLine = current.at(-1);
    if (lastLine === undefined) return;
    const words = current.reduce(joinLines);
    const heading = current.length === 1 && widthOf(words) < width * SHORT && HEADING.test(words);
    paragraphs.push({ page, text: words, heading, lastLine, full: width, underRule: false });
    current = [];
  };
  for (const each of text.split("\n")) {
    const line = each.trim();
    const isRule = RULE.test(line);
    const last = current.at(-1);
    const inItem = goesOnInItem(current[0] ?? "", each);
    if (line === "" || isRule || (last !== undefined && !inItem && !lineRunsOn(last, line, width)))
      end();
    if (line !== "" && !isRule) current.push(line);
  }
  end();
  return paragraphs;
}

/** Whether `unit` starts on the line after `before` ends: a long file is read in blocks of lines. */
export function followsOn(before: DocumentPage | undefined, unit: DocumentPage): boolean {
  const last = before?.label?.to;
  return unit.kind === "lines" && last !== undefined && unit.label?.from === last + 1;
}

/** Whether a paragraph at the end of one block of lines goes on in the next block's first. */
export const linesRunOn = (before: PageParagraph, after: PageParagraph): boolean =>
  !before.heading && !after.heading && lineRunsOn(before.lastLine, after.text, before.full);
