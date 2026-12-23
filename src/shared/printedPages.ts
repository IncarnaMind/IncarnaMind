import type { DocumentText } from "../core/api";
import { isPrintedName } from "./units";

/** The names a PDF prints for its pages, by page, where they differ from the page's number (#901). */
export const printedPagesOf = (pages: DocumentText["pages"]): ReadonlyMap<number, string> =>
  new Map(
    pages.flatMap(({ page, label }) =>
      isPrintedName(label?.printed) && label.printed !== String(page)
        ? [[page, label.printed] as const]
        : [],
    ),
  );
