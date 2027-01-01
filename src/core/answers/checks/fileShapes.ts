/**
 * The shape of a checked file beyond its text, read again from the file: a PDF's tables (#1368), a
 * deck's slides (#3275) and a Word file's headings, lists and tables (#110, #4170). Its text, as read for the Library, still
 * makes the check when the file can't be read again: only the shape is lost.
 */

import { readFile } from "node:fs/promises";
import type { CellList } from "../../../shared/cellLists";
import type { Logger } from "../../adapters";
import type { Document } from "../../api";
import { type PagePart, pdfMetadata, pdfTablePages } from "../../documents/extract";
import { readWordDocument, type WordStructure } from "../../documents/formats/docxImport";
import { openWordPackage, reviewOf } from "../../documents/formats/docxPackage";
import { extractPptx, type SlideOutline } from "../../documents/formats/pptx";
import { HIDDEN_KEPT } from "../../documents/formats/wordControls";
import { wordHeadingNumbers } from "../../documents/formats/wordHeadingNumbers";
import { type UnreadWordPicture, wordPictures } from "../../documents/formats/wordPictures";
import { type SheetLeftOut, sheetsLeftOut } from "../../documents/formats/xlsxLeftOut";
import { cellLists } from "../../documents/formats/xlsxLists";
import { type DrawnPage, pdfDrawnPages } from "../../documents/largePictures";
import { readReference } from "../../referenceRecords/read";

/** A Word file's Blocks and package metadata, for checking and exporting back with comments (#110, #4170). */
export interface WordCheckSource {
  structure: WordStructure;
  /** Its large pictures, each by the words nearest it (#4992). */
  pictures: UnreadWordPicture[];
  /** The number Word draws before each heading, by Block id. */
  headingNumbers: Record<string, string>;
  part: string;
  size: number;
}

export interface FileShapesOptions {
  document(documentId: string): Pick<Document, "kind">;
  filePath(documentId: string): Promise<string>;
  /** The password a locked PDF opens with; undefined for one that has none. */
  pdfPassword(documentId: string): Promise<string | undefined>;
  log: Logger;
}

export function createFileShapes({ document, filePath, pdfPassword, log }: FileShapesOptions) {
  const readAgain = async <T>(
    documentId: string,
    event: string,
    read: (bytes: Uint8Array) => Promise<T>,
  ): Promise<T | null> => {
    try {
      return await read(await readFile(await filePath(documentId)));
    } catch (error) {
      log.warn(event, {
        documentId,
        message: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  return {
    readPdfTitle: async (documentId: string): Promise<string | null> =>
      document(documentId).kind === "pdf"
        ? readAgain(documentId, "verify.title_unread", async (bytes) => {
            const meta = await pdfMetadata(bytes, 0, await pdfPassword(documentId));
            return (
              readReference({
                kind: "pdf",
                info: { title: meta.title, author: meta.author },
                xmp: meta.xmpPacket,
                firstPages: [],
              }).title ?? null
            );
          })
        : null,
    /** A PDF's tables by page; none for another kind of file, or when it can't be read again. */
    readTables: async (documentId: string): Promise<ReadonlyMap<number, PagePart[]>> =>
      (document(documentId).kind === "pdf"
        ? await readAgain(documentId, "verify.tables_unread", async (bytes) =>
            pdfTablePages(bytes, await pdfPassword(documentId)),
          )
        : null) ?? new Map(),
    /** What a PDF's pages draw besides their text, but for those `leftOut`; none for another kind of file, or when it can't be read again. */
    readDrawnPages: async (
      documentId: string,
      leftOut: ReadonlySet<number>,
    ): Promise<ReadonlyMap<number, DrawnPage> | null> =>
      document(documentId).kind === "pdf"
        ? await readAgain(documentId, "verify.pictures_unread", async (bytes) =>
            pdfDrawnPages(bytes, leftOut, await pdfPassword(documentId)),
          )
        : new Map(),
    /** A deck's slides; null for another kind of file, or when it can't be read again. */
    readSlides: async (documentId: string): Promise<SlideOutline[] | null> =>
      document(documentId).kind === "pptx"
        ? readAgain(
            documentId,
            "verify.slides_unread",
            async (bytes) => (await extractPptx(bytes)).slides,
          )
        : null,
    /** What a workbook's sheets but the `hidden` ones hold besides their cells; null when it can't be read again. */
    readSheetsLeftOut: async (
      documentId: string,
      hidden: ReadonlySet<string>,
    ): Promise<SheetLeftOut[] | null> =>
      readAgain(documentId, "verify.sheets_left_out_unread", (bytes) =>
        sheetsLeftOut(bytes, hidden),
      ),
    /** The lists a workbook's cells are chosen from; none for another kind of file, or when it can't be read again. */
    readCellLists: async (documentId: string): Promise<CellList[]> =>
      (document(documentId).kind === "xlsx"
        ? await readAgain(documentId, "verify.cell_lists_unread", cellLists)
        : null) ?? [],
    /**
     * A Word file's Blocks and where each came from, as Word import reads them; null for another
     * kind of file, or when it can't be read again.
     */
    readWordBlocks: async (documentId: string): Promise<WordCheckSource | null> =>
      document(documentId).kind === "docx"
        ? readAgain(documentId, "verify.word_unread", async (bytes) => {
            const pkg = await openWordPackage(bytes);
            const read = await readWordDocument(pkg, await reviewOf(pkg), HIDDEN_KEPT);
            return {
              structure: read.structure,
              pictures: wordPictures(read),
              headingNumbers: await wordHeadingNumbers(pkg, read),
              part: pkg.part,
              size: bytes.byteLength,
            };
          })
        : null,
  };
}

export type FileShapes = ReturnType<typeof createFileShapes>;
