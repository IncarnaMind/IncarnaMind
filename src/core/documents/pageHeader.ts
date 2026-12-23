import type { Row } from "./tables";

/**
 * Whether a row above a table's body, which starts at `bodyFrom`, is the page's running header
 * (#5023). Set in two pieces or more it can start over the figure columns as a heading does, but it
 * is further above the table than the table's rows are from each other. The row right above the
 * body, where a tall heading may be, is one only when it is set smaller too.
 */
export function isPageHeader(lines: readonly Row[], row: number, bodyFrom: number): boolean {
  const gapBelow = (at: number) => (lines[at + 1]?.y ?? 0) - (lines[at]?.y ?? 0);
  const sizeOf = (at: number) => Math.max(...(lines[at]?.fragments ?? []).map((each) => each.size));
  const gaps = lines.slice(bodyFrom, -1).map((_, at) => gapBelow(bodyFrom + at));
  if (gaps.length === 0 || gapBelow(row) <= Math.max(...gaps) * 1.5) return false;
  return row < bodyFrom - 1 || sizeOf(row) < sizeOf(bodyFrom);
}
