/**
 * What a workbook's check says of its formulas (#3278, #4972): each whose saved result differs from
 * the one worked out, and each total that leaves out a figure beside its range, as the check card
 * lists it and as its cell's own card says it.
 */
import type { Language } from "../../../core/language";
import type { Translate } from "../../../shared/locations";
import type { WorkbookCheck } from "../../../shared/verification";
import { shownPair } from "../editor/formulaShown";
import type { FileCheckView, FileMarkState } from "../fileCheck";

export interface FormulaResult {
  /** Told apart from a sentence's result, which is named by its check. */
  checkId: string;
  state: Extract<FileMarkState, "look" | "contradicted">;
  /** Its cell as the workbook names it, "Costs!B5"; without the sheet in a check made before #3920. */
  address: string;
  /** Its cell as the table names it, "All stations · Build cost". */
  name: string;
  /** What is wrong with it, in one line. */
  text: string;
  page: number | null;
  /** The words its page is searched for, in a check made before the cells kept their addresses. */
  quote: string;
}

type Shown = Pick<FileCheckView, "cellNames" | "verification">;

export function formulaResults(file: Shown, t: Translate, language: Language): FormulaResult[] {
  const workbook: WorkbookCheck | undefined = file.verification?.workbook;
  if (!workbook) return [];
  const list = new Intl.ListFormat(language, { type: "conjunction" });
  const placeOf = ({ blockId, cell }: { blockId: string; cell: string }) => {
    const address = workbook.cells?.[blockId] ?? cell;
    return {
      address,
      name: file.cellNames[blockId] ?? address,
      page: file.verification?.pages[blockId] ?? null,
    };
  };
  return [
    ...workbook.differs.map((each): FormulaResult => {
      const place = placeOf(each);
      return {
        ...place,
        checkId: `differs:${each.blockId}`,
        state: "contradicted",
        text: t("verify.formulas.cell", {
          cell: place.name,
          ...shownPair(each.saved, each.worked, language),
        }),
        quote: each.saved,
      };
    }),
    ...(workbook.leftOut ?? []).map((each): FormulaResult => {
      const place = placeOf(each);
      return {
        ...place,
        checkId: `left-out:${each.blockId}`,
        state: "look",
        text: t(each.more > 0 ? "verify.formulas.leftOut.more" : "verify.formulas.leftOut", {
          cell: place.name,
          count: new Intl.NumberFormat(language).format(each.more),
          figures: list.format(
            each.figures.map((figure) => t("verify.formulas.leftOut.figure", figure)),
          ),
        }),
        quote: each.quote,
      };
    }),
  ];
}
