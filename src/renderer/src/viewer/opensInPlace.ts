import type { FileCheckView } from "../fileCheck";
import type { ListKind } from "./FileCheckList";

/** Whether the file's own text has each result beside it. */
export const marksBesideText = (kind: ListKind): boolean =>
  kind === "word" || kind === "pdf" || kind === "web";

/** Whether the file itself opens a result's card: not a Canvas or plain text, nor a workbook checked before its cells kept their addresses. */
export const opensInPlace = (kind: ListKind, { verification }: FileCheckView): boolean =>
  marksBesideText(kind) ||
  kind === "deck" ||
  (kind === "workbook" && !!verification?.workbook?.cells);
