import type { UnitTable } from "../../shared/units";
import type { PageTables } from "./tables";

const CONTINUED = /\bcontinued\b|\bcont(?:'|’)?d\b|[(（]续[)）]|续表|接上页/iu;
const pageNumbersFolded = (line: string) => line.toLowerCase().replace(/\d+/g, "#");

/**
 * Each page's tables, by page number, with a page's first table marked as going on from the last
 * one of the page before (#448): one with as many columns, headed as it is or not at all, with
 * nothing between them but lines more than one page prints (a running header or footer, the
 * register's own title) or a line that says it continues. A caption between them starts a table
 * of its own.
 */
export function continuedTables(pages: ReadonlyMap<number, PageTables>): Map<number, UnitTable[]> {
  const pagesWith = (shape: (line: string) => string, lines: (page: PageTables) => string[]) => {
    const seen = new Map<string, Set<number>>();
    for (const [page, layout] of pages) {
      for (const line of lines(layout)) {
        seen.set(shape(line), (seen.get(shape(line)) ?? new Set()).add(page));
      }
    }
    return (line: string) => (seen.get(shape(line))?.size ?? 0) > 1;
  };
  // A line printed as it is on another page is a running one; so is a page's first or last line
  // printed again with another number (a page's header or footer), but never the line just above
  // the table, where "Table 4" and "Table 5" differ only by their numbers.
  const repeated = pagesWith(
    (line) => line,
    (page) => [...page.before, ...page.after],
  );
  const edges = (page: PageTables) => [
    ...(page.before.length > 1 ? [page.before[0] ?? ""] : []),
    ...page.after.slice(-1),
  ];
  const renumbered = pagesWith(pageNumbersFolded, edges);
  const running = (line: string, edge: boolean) =>
    CONTINUED.test(line) || repeated(line) || (edge && renumbered(line));
  const tables = new Map<number, UnitTable[]>();
  for (const [page, layout] of [...pages].sort(([a], [b]) => a - b)) {
    if (layout.tables.length === 0) continue;
    const [first, ...rest] = layout.tables;
    const previous = pages.get(page - 1);
    const last = previous?.tables.at(-1);
    const unheaded = first?.headings.every((heading) => heading === "") ?? false;
    const goesOn =
      first &&
      last &&
      first.headings.length === last.headings.length &&
      (unheaded || first.headings.join("\t") === last.headings.join("\t")) &&
      (previous?.after ?? []).every((line, at, after) => running(line, at === after.length - 1)) &&
      layout.before.every((line, at, before) => running(line, at === 0 && at < before.length - 1));
    tables.set(page, [
      ...(first ? [goesOn ? { ...first, continues: true as const } : first] : []),
      ...rest,
    ]);
  }
  return tables;
}
