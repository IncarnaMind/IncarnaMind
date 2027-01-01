import type * as Y from "yjs";
import { MIND_WORD_FIELD } from "../core/api";

/** Schema version of imported Word table tracked changes: 0 for Notes imported before #5192. */
export const WORD_TABLE_CHANGES_VERSION = 1;

export function wordTableChangesVersionOf(doc: Y.Doc): number {
  const v = doc.getMap<unknown>(MIND_WORD_FIELD).get("tableChangesVersion");
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0;
}

export function setWordTableChangesVersion(doc: Y.Doc, v = WORD_TABLE_CHANGES_VERSION): void {
  doc.getMap<unknown>(MIND_WORD_FIELD).set("tableChangesVersion", v);
}
