import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Logger } from "../adapters";
import type { ScannedQuote, ScannedQuoteInput } from "../api";
import { loadPdfJs, pdfjsDataUrls } from "./pdfjs";
import { MIN_PICTURE_SHARE, pictureShare, shownCharacters } from "./scan/pages";

/** Some scanners draw a page number or a stamp of their own in letters that show. */
const HIDDEN_AT_LEAST = 0.75;

export interface ScannersTextOptions {
  isPdf(documentId: string): boolean;
  filePath(documentId: string): Promise<string>;
  /** The password a locked PDF opens with; undefined for one that has none. */
  password(documentId: string): Promise<string | undefined>;
  readScannedQuote(input: ScannedQuoteInput): ScannedQuote | null;
  log: Logger;
}

/**
 * Whether a quote stands on a PDF page that is a picture with a scanner's own hidden text behind
 * it (#5038): what it says may not be what the page shows. Read from the file when a card asks;
 * false when the file is gone or is another version by now.
 */
export function createScannersText(options: ScannersTextOptions) {
  const known = new Map<string, Promise<boolean>>();

  async function readPages(input: ScannedQuoteInput, pages: readonly number[]): Promise<boolean> {
    // Asking for a file takes in what changed in it, such as a call's newest lines, which would put
    // the check whose card shows the quote out of date (#5040).
    if (!options.isPdf(input.documentId)) return false;
    const bytes = await readFile(await options.filePath(input.documentId));
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (input.contentHash !== null && input.contentHash !== hash) return false;
    const password = await options.password(input.documentId);
    const { getDocument, OPS } = await loadPdfJs();
    const task = getDocument({
      data: new Uint8Array(bytes),
      ...(password !== undefined && { password }),
      ...pdfjsDataUrls(),
      verbosity: 0,
    });
    try {
      const document = await task.promise;
      for (const number of pages) {
        if (number > document.numPages) continue;
        const page = await document.getPage(number);
        const { hidden, visible } = await shownCharacters(page, OPS);
        if (
          hidden > 0 &&
          hidden / (hidden + visible) >= HIDDEN_AT_LEAST &&
          (await pictureShare(page, OPS)) >= MIN_PICTURE_SHARE
        ) {
          return true;
        }
      }
      return false;
    } finally {
      await task.destroy();
    }
  }

  async function ask(key: string, input: ScannedQuoteInput, pages: number[]): Promise<boolean> {
    try {
      return await readPages(input, pages);
    } catch (error) {
      known.delete(key);
      options.log.warn("documents.scannersTextUnread", {
        documentId: input.documentId,
        message: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  return async function isScannersText(input: ScannedQuoteInput): Promise<boolean> {
    const { documentId, contentHash, pageFrom, pageTo } = input;
    if (pageFrom === null || options.readScannedQuote(input) !== null) return false;
    const pages = pageTo !== null && pageTo > pageFrom ? [pageFrom, pageFrom + 1] : [pageFrom];
    const key = `${documentId}:${contentHash}:${pages.join("-")}`;
    const asked = known.get(key) ?? ask(key, input, pages);
    if (contentHash !== null) known.set(key, asked);
    return asked;
  };
}
