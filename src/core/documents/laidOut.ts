/**
 * A Document's extracted Units laid out as they are stored, and the Passages built from them: in
 * the processing worker, for the whole read, for its first pages (#2308) and for the text that can
 * be used while its scanned pages are read (#3289).
 */
import { pageScale } from "../../shared/figures";
import type { TextUnit, UnitLabel } from "../../shared/units";
import type { DocumentKind } from "../api";
import { BOILERPLATE_PARAMETERS, stripBoilerplate } from "./boilerplate";
import { addDepositionAnchors, hasPrintedLines } from "./deposition";
import type { ExtractedText } from "./extract";
import { joinCjkLineWraps } from "./lineWrap";
import { buildPassagesWithKeywords } from "./ownText";
import { buildPassages } from "./passages";
import { type DocumentHead, type Processed, REFERENCE_PAGES } from "./processing";
import { unreadMessage } from "./unreadMessage";

/** A PDF's page with text of its own, not read from its picture. */
export const ownText = (unit: { label?: UnitLabel | null; text: string }) =>
  !unit.label?.scan && !unit.label?.pending && unit.text.trim() !== "";

export function processedOf(
  kind: DocumentKind,
  extracted: ExtractedText,
): { processed: Processed; firstPages: string[]; unreadable: readonly string[] } {
  const firstPages = extracted.units.slice(0, REFERENCE_PAGES).map((unit) => unit.text);
  const pages = laidOutPages(kind, extracted.units, extracted.keptBreaks);
  const { pageCount, unread, parts, unreadable = [] } = extracted;
  const passages = buildPassagesWithKeywords(pages);
  if (passages.length === 0) {
    // A scan none of whose pages could be read: it has text to find, once they can be.
    const processed: Processed = unread
      ? {
          outcome: "failed",
          reason: unread.forms ? "forms-unread" : "pages-unread",
          message: unreadMessage(unread),
        }
      : { outcome: "no-text", pageCount, parts };
    return { processed, firstPages, unreadable };
  }
  return {
    processed: {
      outcome: "ready",
      pageCount,
      passages,
      pages,
      unread,
      parts,
      ...(extracted.textEncoding !== undefined && { textEncoding: extracted.textEncoding }),
      ...(extracted.fileAnnotations && { fileAnnotations: extracted.fileAnnotations }),
    },
    firstPages,
    unreadable,
  };
}

/** The extracted Units as Passages are built from them, and as they are stored. */
function laidOutPages(
  kind: DocumentKind,
  units: readonly TextUnit[],
  keptBreaks: ReadonlyMap<number, ReadonlySet<number>> | undefined,
) {
  // The running headers go while a page's lines are the ones extraction joined as they
  // always were; the wider join comes after, where it reaches the model.
  const starts: number[] = [];
  const stripped =
    kind === "pdf" ? withoutRunningLines(addDepositionAnchors(units), starts) : units;
  // Only a page pdf.js read has lines that break a sentence; a scanned page's rows are its
  // layout, as a transcript's numbered lines are, and joining two of them would merge a
  // table's rows or a deposition's lines (and move their anchors).
  const laid =
    kind === "pdf"
      ? stripped.map((unit, index) => {
          if (unit.label?.scan || hasPrintedLines(unit)) return unit;
          const kept = unit.page === null ? undefined : keptBreaks?.get(unit.page);
          return { ...unit, text: joinCjkLineWraps(unit.text, moved(kept, starts[index] ?? 0)) };
        })
      : stripped;
  // The running header a page had before it was stripped, or a Word section's header or footer,
  // kept as its scale marker: a page that wrote "(£'000)" there scaled its amounts, which the
  // stored text doesn't show (#1001, #2365).
  const markerOf = (written: string) => pageScale(written) ?? "";
  return laid.map(({ runningText, ...unit }, index) => {
    const scaleMarker = markerOf(runningText ?? "") || markerOf(units[index]?.text ?? "");
    return { ...unit, scaleMarker };
  });
}

/**
 * The pages without their running headers and footers. The pages with text of their own find
 * theirs among themselves alone: they are all there while the scanned pages are still read, and
 * what is stored of them then must not change when the scanned pages land (#3289).
 */
function withoutRunningLines<Page extends TextUnit>(pages: readonly Page[], starts: number[]) {
  const stripped = stripBoilerplate(pages, BOILERPLATE_PARAMETERS, starts);
  const own = pages.flatMap((page, index) => (ownText(page) ? [index] : []));
  if (own.length === pages.length || own.length === 0) return stripped;
  const ownStarts: number[] = [];
  const ownStripped = stripBoilerplate(
    own.map((index) => pages[index] as Page),
    BOILERPLATE_PARAMETERS,
    ownStarts,
  );
  own.forEach((index, at) => {
    stripped[index] = ownStripped[at] as Page;
    starts[index] = ownStarts[at] ?? 0;
  });
  return stripped;
}

/**
 * A PDF's first pages as the Library reads them (`DocumentHead`). Its first `passages` Passages
 * are given only once a further one shows they are whole, or the first pages are all of it.
 */
export function headOf(
  contentHash: string,
  units: readonly TextUnit[],
  keptBreaks: ReadonlyMap<number, ReadonlySet<number>>,
  passages: number,
  pageCount: number,
): DocumentHead {
  const pages = laidOutPages("pdf", units, keptBreaks);
  const built = buildPassages(pages);
  const whole = built.length > passages || pages.length >= pageCount;
  return {
    contentHash,
    pageCount,
    passages: whole ? built.slice(0, passages).map((passage) => passage.text) : [],
    units: pages.map(({ page, kind, label, text }) => ({ page, kind, label, text })),
  };
}

/** The page's kept newlines after the text before them was cut off: the ones cut away are gone. */
function moved(
  kept: ReadonlySet<number> | undefined,
  cut: number,
): ReadonlySet<number> | undefined {
  if (kept === undefined || cut === 0) return kept;
  return new Set([...kept].map((at) => at - cut).filter((at) => at >= 0));
}
