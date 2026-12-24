import type { WorkbookFacts } from "../../../shared/units";
import { descendants, textOf, type XmlElement } from "./xml";

/** A workbook's defined names, but Excel's own (print areas, filters: "_xlnm."). */
export function definedNames(
  workbook: XmlElement,
  sheets: readonly XmlElement[],
): NonNullable<WorkbookFacts["names"]> {
  return descendants(workbook, "definedName").flatMap((each) => {
    const name = each.attrs.name ?? "";
    const refersTo = textOf(each).trim();
    if (name === "" || refersTo === "" || /^_xlnm\./i.test(name)) return [];
    const local = each.attrs.localSheetId;
    const sheet = local === undefined ? null : (sheets[Number(local)]?.attrs.name ?? null);
    return [{ name, sheet, refersTo }];
  });
}
