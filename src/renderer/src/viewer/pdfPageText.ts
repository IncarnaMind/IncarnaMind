/**
 * A PDF page's text as its text layer lays it: the file's own runs, a scanned page's lines (#397),
 * or the file's own and then the lines read from the pictures on it (#5038).
 */
import type { PDFDocumentProxy } from "pdfjs-dist";
import { drawnApart } from "../../../shared/drawnApart";
import { readPdfPageText } from "../../../shared/pdfFormText";
import type { TextPiece } from "../../../shared/quoteMatch";
import type { PageTextSource } from "./pdfFind";
import { type ScannedPage, scannedTextLayer } from "./scannedText";

type Signatures = Awaited<ReturnType<PDFDocumentProxy["getSignatures"]>>;

const ownPieces = new WeakMap<PDFDocumentProxy, Map<number, TextPiece[]>>();
const combinedPieces = new WeakMap<ScannedPage, WeakMap<TextPiece[], TextPiece[]>>();
const pieceSources = new WeakMap<readonly TextPiece[], PageTextSource>();

/** Maps a cached page piece list to a stable `PageTextSource` so PDF Find reuses its prepared page. */
export function sourceForPieces(pieces: readonly TextPiece[]): PageTextSource {
  const cached = pieceSources.get(pieces);
  if (cached) return cached;
  const source: PageTextSource = {
    items: pieces.map((piece) => ({ str: piece.text, hasEOL: piece.breakAfter })),
  };
  pieceSources.set(pieces, source);
  return source;
}

async function ownPiecesOf(
  pdf: PDFDocumentProxy,
  page: number,
  signatures: Signatures,
): Promise<TextPiece[]> {
  let pages = ownPieces.get(pdf);
  if (!pages) {
    pages = new Map();
    ownPieces.set(pdf, pages);
  }
  const known = pages.get(page);
  if (known) return known;
  const { content } = await readPdfPageText(await pdf.getPage(page), signatures);
  const runs = content.items.flatMap((entry) => ("str" in entry ? [entry] : []));
  const pieces = runs.map((run, index) => {
    const next = runs[index + 1];
    return {
      text: run.str,
      breakAfter: run.hasEOL || (next !== undefined && next.str !== "" && drawnApart(run, next)),
    };
  });
  const last = pieces.at(-1);
  if (last) last.breakAfter = true;
  pages.set(page, pieces);
  return pieces;
}

/** A page's pieces, counted as its text layer counts its runs. */
export interface PagePieces {
  /** Without what was read from the pictures on a page with text of its own. */
  own: TextPiece[];
  all: TextPiece[];
}

export async function pagePieces(
  pdf: PDFDocumentProxy,
  page: number,
  scanned: ScannedPage | undefined,
  signatures: Signatures,
): Promise<PagePieces> {
  if (scanned && !scanned.beside) return { own: scanned.pieces, all: scanned.pieces };
  const own = await ownPiecesOf(pdf, page, signatures);
  if (!scanned) return { own, all: own };
  let byOwn = combinedPieces.get(scanned);
  if (!byOwn) {
    byOwn = new WeakMap();
    combinedPieces.set(scanned, byOwn);
  }
  let all = byOwn.get(own);
  if (!all) {
    all = [...own, ...scanned.pieces];
    byOwn.set(own, all);
  }
  return { own, all };
}

/** What pages are searched for words the core found in them: their own text first, as the core does. */
export function ownThenAll(pages: readonly PagePieces[]): TextPiece[][][] {
  const own = pages.map((page) => page.own);
  return pages.some((page) => page.all !== page.own) ? [own, pages.map((page) => page.all)] : [own];
}

export interface TextRuns {
  divs: readonly HTMLElement[];
  strings: readonly string[];
}

/**
 * A page's own text layer with the lines read from its pictures over it, as one: both turn and
 * scale apart, as pdf.js turns its own with a page's `/Rotate`.
 */
export function withPictureLines(
  own: HTMLElement,
  runs: TextRuns,
  scanned: ScannedPage | undefined,
  size: { width: number; height: number },
): { container: HTMLElement; runs: TextRuns } {
  if (!scanned?.beside) return { container: own, runs };
  const read = scannedTextLayer(scanned, size.width, size.height);
  read.container.dataset.pictureLines = "";
  const container = document.createElement("div");
  container.className = "textLayer";
  container.append(own, read.container);
  return {
    container,
    runs: { divs: [...runs.divs, ...read.divs], strings: [...runs.strings, ...read.strings] },
  };
}
