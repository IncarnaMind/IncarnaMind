/**
 * Reads a PDF's scanned pages from their pictures (#397), in the processing worker.
 */
import type { PDFPageProxy } from "pdfjs-dist/types/src/display/api";
import type { Anchor, TextUnit } from "../../../shared/units";
import type { PagePicture } from "../../adapters";
import type { ExtractedText, PageReading } from "../extract";
import { throughColouredInk } from "./colouredInk";
import { scannedUnit } from "./layout";
import { picturesWordsWin } from "./lostText";
import { type CanvasFactory, pagePicture } from "./pages";
import { anchorsBack, readWithQuarterTurn, turnPicture } from "./rotation";

/** No scanned page can be read now: the text recognition model can't be downloaded or started. */
export class ReadingUnavailable extends Error {
  override name = "ReadingUnavailable";
}

/** The processing worker transfers what it reads: a picture still needed is read from a copy. */
const copyOf = (picture: PagePicture): PagePicture => ({
  ...picture,
  pixels: new Uint8Array(picture.pixels),
});

/** The PDF whose pages are read, as pdf.js opened it. */
interface ScannedPdf {
  canvasFactory: unknown;
  getPage(number: number): Promise<PDFPageProxy>;
}

/**
 * Reads the scanned pages of a PDF into `pages`, in order: each kept page as
 * it was, the others from their pictures. A page that can't be read keeps
 * the text an older reader gave it, or its text layer, marked unread; once
 * the model can't be had, neither can the pages after. Throws the signal's reason when the job is stopped.
 * `sayEarly` is given the pages before the first picture not kept is read, those still to read
 * marked pending, so the rest of the Document can be used meanwhile (#3289). A page of `lost` has
 * text of its own that is or may be no use, and keeps it unless its picture gives clearly more
 * words. One that only may be is a page of text meanwhile, and isn't unread when it can't be read.
 */
export async function readScannedPages(
  document: ScannedPdf,
  pages: TextUnit[],
  scanned: readonly number[],
  lost: ReadonlyMap<number, "lost" | "maybe">,
  reading: PageReading,
  fields: ReadonlyMap<number, { text: string; anchors: Anchor[] }>,
  sayEarly?: (pages: TextUnit[]) => Promise<void>,
): Promise<ExtractedText["unread"]> {
  const factory = document.canvasFactory as CanvasFactory;
  const unread: number[] = [];
  let message: string | null = null;
  let failure = "";
  const stood = new Map<string, number[]>();
  let unavailable = false;
  // Said only when scanned pages follow them: otherwise the whole read is a moment away.
  const head = scanned.some((number) => number > (reading.head?.pages ?? Infinity))
    ? reading.head
    : undefined;
  const headScans = head ? scanned.filter((number) => number <= head.pages).length : -1;
  const sayHead = () => head?.read();
  reading.progress(0, scanned.length, null);
  if (headScans === 0) sayHead();
  if (sayEarly && scanned.some((number) => !reading.keep.has(number))) {
    const scans = new Set(scanned);
    await sayEarly(
      pages.map((unit): TextUnit => {
        if (unit.page === null || !scans.has(unit.page)) return unit;
        const kept = reading.keep.get(unit.page);
        if (kept) return withFormFields(kept, fields.get(unit.page));
        const meanwhile =
          reading.older.get(unit.page) ?? (lost.get(unit.page) === "maybe" ? unit : null);
        return meanwhile
          ? { ...meanwhile, label: { ...meanwhile.label, pending: true } }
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
        const { picture, colouredInk } = await pagePicture(page, factory);
        const read = async (readingPicture: PagePicture) => {
          // The core answers no read for a job it has told to stop, so a read asked for now would wait for ever.
          reading.signal.throwIfAborted();
          return reading.read(number, readingPicture);
        };
        const oriented = await readWithQuarterTurn(picture, page.rotate, read);
        const turnedInk = colouredInk && {
          without: turnPicture(colouredInk.without, oriented.turn),
          ink: turnPicture(colouredInk.ink, oriented.turn),
          print: turnPicture(colouredInk.print, oriented.turn),
          hidesLines: colouredInk.hidesLines,
        };
        const lines = await throughColouredInk(oriented.lines, turnedInk, (without) =>
          read(copyOf(without)),
        );
        const scanned = scannedUnit(number, lines, oriented.picture, reading.reader, oriented.turn);
        unit = {
          ...scanned,
          anchors: scanned.anchors ? anchorsBack(scanned.anchors, oriented.turn) : null,
        };
        if (lost.has(number) && !picturesWordsWin(layer.text, unit)) unit = layer;
      } catch (error) {
        reading.signal.throwIfAborted();
        failure = error instanceof Error ? error.message : String(error);
        message ??= failure;
        if (error instanceof ReadingUnavailable) unavailable = true;
      } finally {
        page.cleanup();
      }
    }
    if (!unit) {
      unit = reading.older.get(number) ?? (lost.get(number) === "maybe" ? layer : null);
      if (unit) stood.set(failure, [...(stood.get(failure) ?? []), number]);
    }
    if (unit && unit !== layer) unit = withFormFields(unit, fields.get(number));
    else if (!unit) {
      unread.push(number);
      unit = { ...layer, label: { scan: { reader: reading.reader, unread: true } } };
    }
    pages[at] = unit;
    reading.progress(index + 1, scanned.length, unit);
    if (index + 1 === headScans) sayHead();
  }
  for (const [why, pages] of stood) {
    reading.log("documents.pagesKeptAsRead", { pages: pages.join(", "), message: why });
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
