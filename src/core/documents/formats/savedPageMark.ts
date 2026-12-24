/**
 * Whether an .html file is a page a browser saved, told from the file alone (#5152): the note a
 * browser or the SingleFile extension writes in it, or the "page_files" folder saved beside it.
 */
import type { ArticleOf } from "./html";

const SAVED_BY_BROWSER = /<!--\s*(?:saved from url=|Page saved with SingleFile)/i;
const FILES_BESIDE =
  /\s(?:src|href)\s*=\s*(?:(["'])(?:\.\/)?[^"'>/]+_files\/[^"'>/]+\1|(?:\.\/)?[^"'\s>/]+_files\/[^"'\s>/]+[\s>])/i;
/** Programs that write their own reports with such a folder: all of the page is the report. */
const WRITTEN_AS_A_FILE =
  /<meta\b(?=[^>]*\bname\s*=\s*["']?(?:generator|progid)\b)[^>]*(?:microsoft|word(?!press)|excel|pandoc|quarto|rmarkdown|jupyter|libreoffice)/i;

/** The largest page an article is looked for in; a larger one is read whole. */
const MOST_BYTES = 10 * 1024 * 1024;

export function isSavedPage(bytes: Uint8Array): boolean {
  if (bytes.byteLength > MOST_BYTES) return false;
  const source = new TextDecoder("latin1").decode(bytes);
  if (SAVED_BY_BROWSER.test(source.slice(0, 20_000))) return true;
  return FILES_BESIDE.test(source) && !WRITTEN_AS_A_FILE.test(source.slice(0, 20_000));
}

/** What reads the article of a page a browser saved; undefined for any other .html file. */
export const savedPageReader = async (bytes: Uint8Array): Promise<ArticleOf | undefined> =>
  isSavedPage(bytes) ? (await import("./savedPage")).articleOf : undefined;
