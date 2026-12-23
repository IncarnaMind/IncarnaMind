import type { Language } from "../../../core/language";
import { formulaResults } from "../../../shared/formulaResults";
import type { Translate } from "../../../shared/locations";
import type { FileCheckView } from "../fileCheck";
import type { ListKind } from "./FileCheckList";
import { countsAsLook } from "./fileClaims";
import { cellMarksOf } from "./sheetCells";

/** Whether the file itself opens a result's card: not a Canvas or plain text, nor a workbook checked before its cells kept their addresses. */
export const opensInPlace = (kind: ListKind | null, { verification }: FileCheckView): boolean =>
  kind === null ||
  kind === "word" ||
  kind === "deck" ||
  (kind === "workbook" && !!verification?.workbook?.cells);

/** The file's first result that needs a look, and the words its page is searched for. */
export function firstToLook(
  file: FileCheckView,
  t: Translate,
  language: Language,
): { checkId: string; page: number | null; words: string } | null {
  const formulas = formulaResults(file, t, language);
  const all = [
    ...file.marks.map((mark) => ({ ...mark, words: mark.text })),
    ...formulas.map((formula) => ({ ...formula, words: formula.quote })),
  ];
  const inCells = cellMarksOf(file, false, () => "", formulas).results.find(countsAsLook);
  const first = inCells
    ? all.find((each) => each.checkId === inCells.checkId)
    : all.find(countsAsLook);
  return first ? { checkId: first.checkId, page: first.page, words: first.words } : null;
}
