import type { Document, DocumentKind } from "../../core/api";
import type { MessageKey } from "../../shared/i18n";

/**
 * A Document's status in the Library. Its file comes first,
 * as on its sidebar row: "missing" or "unavailable" (`DocumentFileStatus`).
 * Otherwise its processing (`DocumentStatus`): "available" once it is ready,
 * "not-indexed" while it is queued or read (and, with embeddings on, waiting
 * for the embedding model or embedded), "failed", or "no-text" when the file
 * has no text to read.
 */
export type LibraryStatus =
  | "available"
  | "not-indexed"
  | "failed"
  | "no-text"
  | "missing"
  | "unavailable";

export function libraryStatus({
  fileStatus,
  status,
}: Pick<Document, "fileStatus" | "status">): LibraryStatus {
  if (fileStatus !== "available") return fileStatus;
  if (status === "ready") return "available";
  if (status === "failed" || status === "no-text") return status;
  return "not-indexed";
}

export const FORMAT_LABELS: Record<DocumentKind, MessageKey> = {
  pdf: "library.format.pdf",
  docx: "library.format.docx",
  pptx: "library.format.pptx",
  xlsx: "library.format.xlsx",
  csv: "library.format.csv",
  markdown: "library.format.markdown",
  text: "library.format.text",
  image: "library.format.image",
  rtf: "library.format.rtf",
  html: "library.format.html",
  web: "library.format.web",
  transcript: "library.format.transcript",
};
