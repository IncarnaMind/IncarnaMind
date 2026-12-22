import type { SlideOutline } from "../../../../core/documents/formats/pptx";

/** One string an outline sheet shows, with an id the highlight finds it by. */
interface Shown {
  id: string;
  text: string;
}

/** What an outline sheet shows, in order: the strings a quote is looked for in. */
export function shownStrings(slide: SlideOutline): Shown[] {
  const shown: Shown[] = [];
  if (slide.title) shown.push({ id: "title", text: slide.title });
  for (const [block, lines] of slide.blocks.entries()) {
    for (const [line, text] of lines.entries()) shown.push({ id: `block${block}.${line}`, text });
  }
  for (const [table, rows] of slide.tables.entries()) {
    for (const [row, cells] of rows.entries()) {
      for (const [cell, text] of cells.entries()) {
        shown.push({ id: `table${table}.${row}.${cell}`, text });
      }
    }
  }
  for (const [index, chart] of slide.charts.entries()) {
    for (const [line, text] of chart.split("\n").entries()) {
      shown.push({ id: `chart${index}.${line}`, text });
    }
  }
  for (const [line, text] of slide.notes.entries()) shown.push({ id: `notes${line}`, text });
  return shown;
}
