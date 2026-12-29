import type { DocumentKind } from "../api";

/**
 * Pure document-processing version constants kept apart from `./processing` (whose PDF reader
 * pulls in ESM-only `pdfjs`) so CommonJS upgrade checks can inspect them directly.
 */
export const PROCESSING_VERSION = 47;

export const CURRENT_SINCE: Readonly<Record<DocumentKind, number>> = {
  pdf: 47,
  text: 34,
  markdown: 44,
  docx: 47,
  pptx: 47,
  xlsx: 47,
  csv: 44,
  image: 22,
  rtf: 31,
  html: 44,
  web: 44,
  transcript: 7,
};

export const MISNAMED_CURRENT_SINCE = 34;

export const HAN_CURRENT_SINCE = 6;

export const SCAN_CURRENT_SINCE = 41;

export const PICTURES_CURRENT_SINCE = 10;
