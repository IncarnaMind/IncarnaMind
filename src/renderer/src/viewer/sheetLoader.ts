/**
 * Loads Excel workbooks and CSV files for `SheetView`, retaining raw bytes for lazy chart-part
 * reading (#2079) and hashing them to bind worked formula values (#3963).
 */
import { extractCsv } from "../../../core/documents/formats/csv";
import { gridUnits, type Workbook } from "../../../core/documents/formats/grid";
import { shortDatePattern } from "../../../core/documents/formats/numberDisplay";
import { noSheetRead, readWorkbook } from "../../../core/documents/formats/xlsx";
import type { FontStyle } from "../../../core/documents/formats/xlsxStyles";
import type { TextUnit } from "../../../shared/units";
import { sha256Hex } from "./documentBytes";
import { officeFontName } from "./officeFontNames";
import { fullFont } from "./sheetAutoFit";

export interface LoadedSheetFile {
  workbook: Workbook;
  units: TextUnit[];
  /** SHA-256 of the bytes read into `workbook` (for xlsx); binds worked values to what is drawn (#3963). */
  bytesHash?: string;
  /** Raw workbook bytes kept for lazy chart-part reading when a sheet is laid out (#2079). */
  bytes?: Uint8Array;
}

/** A font as the canvas takes it: concrete families, as `var()` means nothing there. */
export function canvasFont(font: FontStyle, fallbackPoints: number): string {
  const size = ((font.size ?? fallbackPoints) * 4) / 3;
  const family = font.name ? `"${officeFontName(font.name).replace(/["\\]/g, "")}", ` : "";
  return `${font.italic ? "italic " : ""}${font.bold ? 700 : 400} ${size}px ${family}system-ui, sans-serif`;
}

let measuring: CanvasRenderingContext2D | null = null;

export function measureSheetText(text: string, font: string): number {
  if (!measuring) measuring = globalThis.document.createElement("canvas").getContext("2d");
  if (!measuring) return text.length * 7;
  measuring.font = font;
  return measuring.measureText(text).width;
}

/** How many lines text wraps to in `width` pixels, breaking at spaces as Excel does. */
export function wrappedSheetLines(text: string, font: string, width: number): number {
  let lines = 0;
  for (const paragraph of text.split("\n")) {
    lines++;
    let line = 0;
    for (const word of paragraph.split(/(?<=\s)/)) {
      const size = measureSheetText(word, font);
      if (line > 0 && line + measureSheetText(word.trimEnd(), font) > width) {
        lines++;
        line = size;
      } else line += size;
    }
  }
  return Math.max(1, lines);
}

export const readXlsxFile = async (
  bytes: Uint8Array,
  readHiddenSheets: boolean,
): Promise<LoadedSheetFile> => {
  const [workbook, bytesHash] = await Promise.all([
    readWorkbook(
      bytes,
      undefined,
      { shortDate: shortDatePattern(navigator.language) },
      readHiddenSheets,
    ),
    sha256Hex(bytes),
  ]);
  if (workbook.unreadable.length > 0) {
    console.warn("viewer.xlsx.partsNotRead", workbook.unreadable.join(", "));
  }
  // As the Library reads it: no sheet read whole is a damaged file, not an empty one (#3963).
  if (noSheetRead(workbook)) throw new Error("No sheet of the workbook could be read whole.");
  // The workbook's fonts, loaded before text is measured to fit rows and spill over cells.
  const fonts = new Set(
    (workbook.layout?.styles ?? [])
      .slice(0, 64)
      .map((style) => canvasFont(fullFont(style, workbook.layout ?? null), 11)),
  );
  await Promise.allSettled([...fonts].map((font) => globalThis.document.fonts.load(font)));
  return { workbook, units: gridUnits(workbook.sheets, true), bytesHash, bytes };
};

export const readCsvFile = (
  bytes: Uint8Array,
  textEncoding: string | null,
  documentId: string,
): LoadedSheetFile => extractCsv(bytes, undefined, textEncoding, documentId);
