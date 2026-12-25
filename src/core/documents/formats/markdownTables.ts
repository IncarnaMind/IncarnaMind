/** The tables written in a Markdown file with bars: a heading row, a rule under it, and rows. */
import { cellTable } from "../tableCells";
import type { TextTable } from "./unitTables";

const RULE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const BAR = /(?<!\\)\|/;

const cellsOf = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());

/** `lines`: the file's, those in fenced code blank. A table's rule is not one of its rows. */
export function pipeTables(lines: readonly string[]): TextTable[] {
  const tables: TextTable[] = [];
  for (let at = 1; at < lines.length; at++) {
    const [heading = "", rule = ""] = [lines[at - 1], lines[at]];
    if (!BAR.test(heading) || !BAR.test(rule) || !RULE.test(rule)) continue;
    const headings = cellsOf(heading);
    if (headings.length !== cellsOf(rule).length) continue;
    const held = [at - 1];
    let row = at + 1;
    for (; row < lines.length && BAR.test(lines[row] ?? ""); row++) held.push(row);
    const [, ...body] = held;
    const read = cellTable([headings, ...body.map((line) => cellsOf(lines[line] ?? ""))]);
    // The rule says which row heads the table, whatever its words look like.
    const rows = body.map((line) =>
      headings.map((_, column) => cellsOf(lines[line] ?? "")[column] ?? ""),
    );
    tables.push({ lines: held, read: read && { headings, rows } });
    at = row;
  }
  return tables;
}
