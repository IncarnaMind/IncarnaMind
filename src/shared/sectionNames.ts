/** Whether a section is the one a Location names by its heading. */
import { LIST_NUMBER_END, withoutListNumbers } from "./listNumbers";
import type { UnitText } from "./units";

export const simplify = (text: string) =>
  text.toLowerCase().replace(/[§›>]/g, " ").replace(/\s+/g, " ").trim();

/**
 * Whether a section Unit is the one a heading names: its heading, its path, or
 * its number ("2.1"). `loose` reads a trailing "(2)" as a second section of
 * that name rather than as part of the heading.
 */
export function sectionMatches(unit: UnitText, heading: string, loose = true): boolean {
  const named = simplify(heading);
  const wanted = loose ? named.replace(/\s*\(\d+\)$/, "") : named;
  const path = unit.label?.path ?? [];
  if (unit.label?.notes) return /^(notes|footnotes|endnotes)$/.test(wanted);
  if (path.length === 0) return /^(start|beginning|introduction)$/.test(wanted);
  const own = simplify(path.at(-1) as string);
  if (own === wanted || simplify(path.join(" ")) === wanted) return true;
  // Named without the numbers Word draws, as Citations stored before they were read are (#5023).
  const words = path.map(withoutListNumbers);
  if ([words.at(-1), words.join(" ")].some((name) => simplify(name ?? "") === wanted)) return true;
  const number = path.at(-1)?.split(LIST_NUMBER_END);
  if (number?.length === 2 && simplify(number[0] ?? "") === wanted) return true;
  // "2.1", for a heading numbered "2.1 Sensitivity".
  return /^[\d.]+$/.test(wanted) && own.startsWith(`${wanted} `);
}
