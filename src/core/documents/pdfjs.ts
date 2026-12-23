import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let pdfjs: Promise<PdfJs> | undefined;

/** pdf.js's Node-compatible ("legacy") build, loaded on first use. */
export const loadPdfJs = () => {
  pdfjs ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjs;
};

/**
 * pdf.js reads character maps (for CJK fonts), standard font data, and the
 * decoders a scan's pictures may need (JPEG 2000, JBIG2) from its package folder.
 */
export function pdfjsDataUrls() {
  const packageDir = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  return {
    cMapUrl: `${join(packageDir, "cmaps")}/`,
    standardFontDataUrl: `${join(packageDir, "standard_fonts")}/`,
    wasmUrl: `${join(packageDir, "wasm")}/`,
  };
}
