/**
 * The number Word draws before each paragraph of a Word file's body, for its text to be read with
 * (#5023): "5.2", "第五条", "(a)". Only one that is certain: a bullet is no number, and a number that
 * depends on whether a tracked deletion, a hidden paragraph or a text box counts is left out.
 */
import {
  deletedMark,
  levelOf,
  paragraphNumbers,
  readWordNumbering,
  type WordNumbering,
} from "./wordNumbering";
import type { WordStyleTable } from "./wordStyleTable";
import { child, descendants, onOff, type XmlElement } from "./xml";

function hiddenMark(p: XmlElement): boolean {
  const pPr = child(p, "w:pPr");
  const rPr = pPr && child(pPr, "w:rPr");
  return onOff(rPr && child(rPr, "w:vanish")) === true;
}

const numbersOf = (numbering: WordNumbering, styles: WordStyleTable, all: readonly XmlElement[]) =>
  new Map(
    paragraphNumbers(numbering, styles, all).flatMap((number, index): [XmlElement, string][] => {
      const p = all[index];
      if (!p || !number?.text) return [];
      const { format, text } = levelOf(numbering, number.list.numId, number.list.level);
      return format !== "bullet" && /%[1-9]/.test(text) ? [[p, number.text.trim()]] : [];
    }),
  );

export function drawnNumbers(
  body: XmlElement,
  numberingRoot: XmlElement,
  styles: WordStyleTable,
): Map<XmlElement, string> {
  const numbering = readWordNumbering(numberingRoot, styles);
  if (numbering.nums.size === 0) return new Map();
  const all = descendants(body, "w:p");
  const numbers = numbersOf(numbering, styles, all);
  const inBoxes = new Set(
    descendants(body, "w:txbxContent").flatMap((box) => descendants(box, "w:p")),
  );
  const sure = all.filter((p) => !inBoxes.has(p) && !deletedMark(p) && !hiddenMark(p));
  if (numbers.size === 0 || sure.length === all.length) return numbers;
  const without = numbersOf(numbering, styles, sure);
  return new Map([...numbers].filter(([p, number]) => without.get(p) === number));
}
