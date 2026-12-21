import * as Y from "yjs";
import {
  CUSTOM_NUMBERING_ATTRIBUTE,
  type CustomListNumbering,
  customNumberingMarker,
  parseCustomListNumbering,
} from "../shared/customNumbering";
import {
  isNumberingScheme,
  itemLevel,
  type NumberingScheme,
  nextNumbers,
  numberingMarker,
  startingNumbers,
} from "../shared/numbering";

export interface OuterList {
  scheme: NumberingScheme;
  level: number;
  numbers: readonly number[];
  custom?: CustomListNumbering;
}

const startOf = (element: Y.XmlElement) =>
  Math.max(Math.trunc(Number(element.getAttribute("start"))) || 1, 1);

/**
 * A numbered list's scheme, its items' level, and the numbers before its first item, as the
 * editor draws them: nested, its outer list's scheme one level deeper; outermost, its own scheme
 * from the level it starts at, going on from the numbered list before when it continues.
 */
export function numberingOf(
  element: Y.XmlElement,
  outer: OuterList | undefined,
): {
  scheme: NumberingScheme;
  level: number;
  numbers: number[];
  custom?: CustomListNumbering;
} {
  if (outer) {
    const level = Math.min(outer.level, 8);
    return {
      scheme: outer.scheme,
      level,
      numbers: startingNumbers({ start: startOf(element), level, from: outer.numbers }),
      ...(outer.custom && { custom: outer.custom }),
    };
  }
  const scheme = element.getAttribute("numbering");
  const custom = parseCustomListNumbering(element.getAttribute(CUSTOM_NUMBERING_ATTRIBUTE));
  const level = itemLevel(0, Number(element.getAttribute("startLevel")) || 0);
  const before =
    (element.getAttributes() as Record<string, unknown>).continues === true
      ? lastNumbersBefore(element)
      : null;
  return {
    scheme: isNumberingScheme(scheme) ? scheme : "default",
    level,
    numbers: startingNumbers({
      start: startOf(element),
      level,
      from: before ?? custom?.ancestors ?? null,
      continues: before !== null,
    }),
    ...(custom && { custom }),
  };
}

/**
 * The number a numbered list's first item is drawn with: `nested` in a numbered list's item, its
 * own start; else as its own numbering counts it, going on from the list before when it continues.
 */
export function firstNumberOf(element: Y.XmlElement, nested: boolean): number {
  if (nested) return startOf(element);
  const { level, numbers } = numberingOf(element, undefined);
  return (numbers[level] ?? 0) + 1;
}

/** Formats one item's marker using its custom Word level definitions when present, else its scheme. */
export function orderedListMarker(
  numbering: { scheme: NumberingScheme; level: number; custom?: CustomListNumbering },
  numbers: readonly number[],
): string {
  return (
    (numbering.custom &&
      customNumberingMarker(numbering.custom.levels, numbering.level, numbers)) ??
    numberingMarker(numbering.scheme, numbering.level, numbers)
  );
}

/** The numbers the closest earlier numbered list among `element`'s siblings ended with, or null. */
function lastNumbersBefore(element: Y.XmlElement): number[] | null {
  for (let at = element.prevSibling; at; at = at.prevSibling) {
    if (!(at instanceof Y.XmlElement) || at.nodeName !== "orderedList") continue;
    const { level, numbers } = numberingOf(at, undefined);
    let ended = numbers;
    for (const item of at.toArray()) {
      if (item instanceof Y.XmlElement) ended = nextNumbers(ended, level);
    }
    return ended;
  }
  return null;
}
