import { type DocxResult, extractDocx } from "../../../core/documents/formats/docx";
import { TooLargeDocumentError } from "./documentBytes";
import { readEarlierCheck } from "./docxEarlierNotes";
import { MOST_PARAGRAPHS } from "./drawLimits";

/** A Word file read for its view. */
export interface WordFile {
  bytes: Uint8Array;
  docx: DocxResult;
  /** The `w:id`s of the comments an earlier check's export left in it. */
  earlierCheck: ReadonlySet<string>;
}

/** Throws `TooLargeDocumentError` for a file of more paragraphs than its view draws. */
export async function readWordFile(bytes: Uint8Array): Promise<WordFile> {
  const docx = await extractDocx(bytes);
  if (docx.paragraphs > MOST_PARAGRAPHS) {
    throw new TooLargeDocumentError(`Not drawn: ${docx.paragraphs} paragraphs.`);
  }
  return { bytes, docx, earlierCheck: await readEarlierCheck(bytes) };
}
