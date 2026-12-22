import type { Document } from "../../../core/api";

/** The kinds of file a check reads: not a picture, nor a meeting's transcript. */
export const checksFile = (document: Document): boolean =>
  document.kind !== "image" && document.kind !== "transcript";
