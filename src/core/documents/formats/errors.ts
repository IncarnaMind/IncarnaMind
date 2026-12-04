import type { ContentKind, DocumentFailureReason } from "../../api";

/** Why a file's text couldn't be extracted. */
export class ExtractionError extends Error {
  override name = "ExtractionError";
  constructor(
    readonly reason: DocumentFailureReason,
    message: string,
    /** "misnamed": what the file really is (#4032). */
    readonly contentKind?: ContentKind,
  ) {
    super(message);
  }
}
