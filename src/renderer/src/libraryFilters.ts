import type { DocumentKind } from "../../core/api";
import type { MessageKey } from "../../shared/i18n";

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
