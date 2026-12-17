/**
 * Reads a PDF's scanned pages from their pictures (#397), in the processing worker.
 */
import type { PDFPageProxy } from "pdfjs-dist/types/src/display/api";
import type { Anchor, TextUnit } from "../../../shared/units";
import type { ExtractedText, PageReading } from "../extract";
import { scannedUnit } from "./layout";
import { type CanvasFactory, pagePicture } from "./pages";
import { anchorsBack, readWithQuarterTurn } from "./rotation";

/** No scanned page can be read now: the text recognition model can't be downloaded or started. */
export class ReadingUnavailable extends Error {
  override name = "ReadingUnavailable";
}

/** The PDF whose pages are read, as pdf.js opened it. */
interface ScannedPdf {
  canvasFactory: unknown;
  getPage(number: number): Promise<PDFPageProxy>;
}

/**
 * Reads the scanned pages of a PDF into `pages`, in order: each kept page as
 * it was, the others from their pictures. A page that can't be read keeps
 * its text layer, marked unread; once the model can't be had, neither can
 * the pages after. Throws the signal's reason when the job is stopped.
 * `sayEarly` is given the pages before the first picture not kept is read, those still to read
 * marked pending, so the rest of the Document can be used meanwhile (#3289).
 */
export async function readScannedPages(
  document: ScannedPdf,
  pages: TextUnit[],
  scanned: readonly number[],
  reading: PageReading,
  fields: ReadonlyMap<number, { text: string; anchors: Anchor[] }>,
  keptBreaks: ReadonlyMap<number, ReadonlySet<number>>,
  sayEarly?: (pages: TextUnit[]) => Promise<void>,
): Promise<ExtractedText["unread"]> {
  const factory = document.canvasFactory as CanvasFactory;
  const unread: number[] = [];
  let message: string | null = null;
  let unavailable = false;
  // Said only when scanned pages follow them: otherwise the whole read is a moment away.
  const head = scanned.some((number) => number > (reading.head?.pages ?? Infinity))
    ? reading.head
    : undefined;
  const headScans = head ? scanned.filter((number) => number <= head.pages).length : -1;
  const sayHead = () => head?.read(pages.slice(0, head.pages), keptBreaks, pages.length);
  reading.progress(0, scanned.length, null);
  if (headScans === 0) sayHead();
  if (sayEarly && scanned.some((number) => !reading.keep.has(number))) {
    const scans = new Set(scanned);
    await sayEarly(
      pages.map((unit): TextUnit => {
        if (unit.page === null || !scans.has(unit.page)) return unit;
        const kept = reading.keep.get(unit.page);
        return kept
          ? withFormFields(kept, fields.get(unit.page))
          : { page: unit.page, kind: "page", label: { pending: true }, text: "", anchors: null };
      }),
    );
  }
  for (const [index, number] of scanned.entries()) {
    reading.signal.throwIfAborted();
    const at = number - 1;
    const layer = pages[at] as TextUnit;
    let unit = reading.keep.get(number) ?? null;
    if (!unit && !unavailable) {
      const page = await document.getPage(number);
      try {
        const picture = await pagePicture(page, factory);
        const oriented = await readWithQuarterTurn(picture, page.rotate, async (readingPicture) => {
          // The core answers no read for a job it has told to stop, so a read asked for now would wait for ever.
          reading.signal.throwIfAborted();
          return reading.read(number, readingPicture);
        });
        const scanned = scannedUnit(
          number,
          oriented.lines,
          oriented.picture,
          reading.reader,
          oriented.turn,
        );
        unit = {
          ...scanned,
          anchors: scanned.anchors ? anchorsBack(scanned.anchors, oriented.turn) : null,
        };
      } catch (error) {
        reading.signal.throwIfAborted();
        message ??= error instanceof Error ? error.message : String(error);
        if (error instanceof ReadingUnavailable) unavailable = true;
      } finally {
        page.cleanup();
      }
    }
    if (unit) unit = withFormFields(unit, fields.get(number));
    else {
      unread.push(number);
      unit = { ...layer, label: { scan: { reader: reading.reader, unread: true } } };
    }
    pages[at] = unit;
    reading.progress(index + 1, scanned.length, unit);
    if (index + 1 === headScans) sayHead();
  }
  return unread.length > 0 ? { pages: unread, message: message ?? "" } : null;
}

function withFormFields(unit: TextUnit, form: { text: string; anchors: Anchor[] } | undefined) {
  if (!form || unit.anchors?.some((anchor) => anchor.target.startsWith("form"))) return unit;
  const offset = unit.text.length + 1;
  return {
    ...unit,
    text: `${unit.text}\n${form.text}`,
    anchors: [
      ...(unit.anchors ?? []),
      ...form.anchors.map((anchor) => ({
        ...anchor,
        start: anchor.start + offset,
        end: anchor.end + offset,
      })),
    ],
  };
}
