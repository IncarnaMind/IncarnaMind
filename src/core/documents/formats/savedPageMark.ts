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

/** What hides or opens a part of a page (#5198): a page without any is read as it is written. */
const MAY_HIDE =
  /\shidden\b|\srole\s*=\s*["']?tab\b|display\s*:\s*none|visibility\s*:\s*hidden|\saria-(?:controls|labelledby)\s*=|\sdata-(?:bs-)?target\s*=/i;

/**
 * What picks the part of an .html file that is read: the article of a page a browser saved, and of
 * any other what its reader sees. Undefined for a file that is read as it is written.
 */
export async function pageReader(bytes: Uint8Array): Promise<ArticleOf | undefined> {
  if (bytes.byteLength > MOST_BYTES) return undefined;
  if (isSavedPage(bytes)) return (await import("./savedPage")).savedPage;
  return MAY_HIDE.test(new TextDecoder("latin1").decode(bytes))
    ? (await import("./savedPage")).shownPage
    : undefined;
}
