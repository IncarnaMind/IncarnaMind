import type { SourceUnit } from "../../../core/documents/formats/text";
import type { OutlineEntry } from "../components/OutlinePanel";

/** A Markdown file's headings, for the outline: each section's, keyed by the heading's index. */
export function headingsOf(units: readonly SourceUnit[]): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  for (const [unit, heading] of headingIndexes(units)) {
    if (heading < 0) continue;
    const path = unit.label?.path ?? [];
    entries.push({ key: heading, title: path.at(-1) ?? "", depth: Math.max(0, path.length - 1) });
  }
  return entries;
}

/**
 * The heading each section starts at, by its index among the file's headings
 * (-1 for the text before the first), for the Units that start a section.
 */
export function headingIndexes(units: readonly SourceUnit[]): Map<SourceUnit, number> {
  const indexes = new Map<SourceUnit, number>();
  let heading = -1;
  for (const unit of units) {
    if (unit.label?.part) continue;
    if ((unit.label?.path ?? []).length > 0) heading++;
    indexes.set(unit, heading);
  }
  return indexes;
}
