import type { FileCheckView } from "../fileCheck";
import type { ListKind } from "./FileCheckList";

/** Whether the file itself opens a result's card: not a Canvas or plain text, nor a workbook checked before its cells kept their addresses. */
export const opensInPlace = (kind: ListKind | null, { verification }: FileCheckView): boolean =>
  kind === null ||
  kind === "word" ||
  kind === "deck" ||
  (kind === "workbook" && !!verification?.workbook?.cells);
