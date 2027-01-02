import { type RefObject, useEffect, useRef, useState } from "react";
import { plainText } from "../../../../shared/plainText";
import type { AllItem } from "../../allItems";
import { core } from "../../core";
import { logCaught } from "../../errorLog";
import { MiniPage, MiniSheet, MiniSlide, PdfPagePicture } from "./AllPreviewPage";
import { firstPagePicture, peekFirstPagePicture } from "./firstPagePicture";

/** As much of the first page as a card shows. */
const KEPT = 900;
const PREVIEW_BATCH = 8;
const MAX_PREVIEW_UNITS = 64;
const PDF_SETTLE_MS = 150;
const MAX_CACHED_WORDS = 500;

/** Each Document's first words, by version: read once, as its card first shows (#4169). */
const firstWords = new Map<string, Promise<string>>();

export function clearFirstWordsCache(): void {
  firstWords.clear();
}

const plainCells = (line: string) =>
  line
    .split("\t")
    .map((cell) => plainText(cell))
    .join("\t");

export function formatPreviewText(raw: string, sheet: boolean): string {
  return raw
    .split("\n")
    .map((line) => (sheet ? plainCells(line) : plainText(line)))
    .filter((line) => line.trim() !== "")
    .join("\n")
    .slice(0, KEPT);
}

/** Reads enough leading Units to fill the preview card; multi-part files don't stop at a title-only first part. */
export async function readPreviewWords(
  readVersionText: typeof core.readVersionText,
  documentId: string,
  contentHash: string,
  { sheet, multiPart }: { sheet: boolean; multiPart: boolean },
): Promise<string> {
  if (!multiPart) {
    const text = await readVersionText({ documentId, contentHash, pageFrom: 1, pageTo: 1 });
    return formatPreviewText((text?.pages ?? []).map((page) => page.text).join("\n"), sheet);
  }
  const chunks: string[] = [];
  let formatted = "";
  for (let from = 1; from <= MAX_PREVIEW_UNITS; from += PREVIEW_BATCH) {
    const to = Math.min(MAX_PREVIEW_UNITS, from + PREVIEW_BATCH - 1);
    const text = await readVersionText({ documentId, contentHash, pageFrom: from, pageTo: to });
    const pages = text?.pages ?? [];
    if (pages.length === 0) break;
    for (const page of pages) chunks.push(page.text);
    formatted = formatPreviewText(chunks.join("\n"), sheet);
    if (formatted.length >= KEPT || pages.length < to - from + 1) break;
  }
  return formatted;
}

function wordsOf(
  documentId: string,
  contentHash: string,
  sheet: boolean,
  multiPart: boolean,
): Promise<string> {
  const key = `${documentId}:${contentHash}:${sheet ? "s" : multiPart ? "m" : "t"}`;
  let words = firstWords.get(key);
  if (!words) {
    words = readPreviewWords(core.readVersionText, documentId, contentHash, {
      sheet,
      multiPart,
    }).catch((error: unknown) => {
      firstWords.delete(key);
      logCaught(error);
      return "";
    });
    firstWords.set(key, words);
    while (firstWords.size > MAX_CACHED_WORDS) {
      const oldest = firstWords.keys().next().value;
      if (oldest === undefined) break;
      firstWords.delete(oldest);
    }
  }
  return words;
}

function useFirstWords(item: AllItem): string {
  const documentId = item.ref.kind === "document" ? item.ref.id : null;
  const contentHash = item.status === "ready" ? item.contentHash : null;
  const sheet = item.kind === "xlsx" || item.kind === "csv";
  const multiPart = item.kind === "docx";
  const [preview, setPreview] = useState<{ contentHash: string; words: string } | null>(null);
  useEffect(() => {
    if (!documentId || !contentHash) return;
    let current = true;
    void wordsOf(documentId, contentHash, sheet, multiPart).then((words) => {
      if (current) setPreview({ contentHash, words });
    });
    return () => {
      current = false;
    };
  }, [documentId, contentHash, sheet, multiPart]);
  return preview?.contentHash === contentHash ? preview.words : "";
}

function useFirstPage(
  item: AllItem,
  boxRef: RefObject<HTMLDivElement | null>,
  scroller: HTMLElement | null,
): string | null {
  const documentId = item.ref.kind === "document" && item.kind === "pdf" ? item.ref.id : null;
  const contentHash = item.status === "ready" ? item.contentHash : null;
  const [state, setState] = useState<{ key: string; url: string | null } | null>(() => {
    if (!documentId || !contentHash) return null;
    const hit = peekFirstPagePicture(documentId, contentHash);
    return hit === undefined ? null : { key: `${documentId}:${contentHash}`, url: hit };
  });

  useEffect(() => {
    if (!documentId || !contentHash) return;
    const key = `${documentId}:${contentHash}`;
    const hit = peekFirstPagePicture(documentId, contentHash);
    if (hit !== undefined) {
      setState({ key, url: hit });
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | null = null;

    const cancel = () => {
      clearTimeout(timer);
      timer = undefined;
      controller?.abort();
      controller = null;
    };

    const schedule = () => {
      if (controller || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (!active) return;
        const next = new AbortController();
        controller = next;
        void firstPagePicture(documentId, contentHash, 240, next.signal).then((url) => {
          if (active && !next.signal.aborted) setState({ key, url });
        });
      }, PDF_SETTLE_MS);
    };

    const element = boxRef.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      schedule();
      return () => {
        active = false;
        cancel();
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) schedule();
        else cancel();
      },
      { root: scroller ?? null },
    );
    observer.observe(element);
    return () => {
      active = false;
      observer.disconnect();
      cancel();
    };
  }, [documentId, contentHash, boxRef, scroller]);

  if (!documentId || !contentHash) return null;
  const key = `${documentId}:${contentHash}`;
  return state?.key === key ? state.url : (peekFirstPagePicture(documentId, contentHash) ?? null);
}

/**
 * A card's picture of the item: a drawn first page for a local PDF, a small page with first lines
 * for a Note, Word file or text, a slide for a deck, or a 4-column grid for a workbook or CSV.
 */
export function AllPreview({
  item,
  snippet,
  scroller,
}: {
  item: AllItem;
  snippet: string | undefined;
  scroller: HTMLElement | null;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const words = useFirstWords(item);
  const picture = useFirstPage(item, boxRef, scroller);
  const text = item.ref.kind === "mind" ? (snippet ?? "") : words;
  const previewKind = picture
    ? "pdf-image"
    : item.kind === "pptx"
      ? "slide"
      : item.kind === "xlsx" || item.kind === "csv"
        ? "sheet"
        : "page";
  return (
    <div
      ref={boxRef}
      aria-hidden="true"
      data-testid="all-preview"
      data-preview-kind={previewKind}
      data-words={text.slice(0, 300)}
      className="min-h-0 flex-1 overflow-hidden border-b border-rule bg-wash pt-4"
    >
      {picture ? (
        <PdfPagePicture src={picture} />
      ) : item.kind === "pptx" ? (
        <MiniSlide text={text} kind={item.kind} />
      ) : item.kind === "xlsx" || item.kind === "csv" ? (
        <MiniSheet text={text} kind={item.kind} />
      ) : (
        <MiniPage text={text} name={item.name} kind={item.kind} />
      )}
    </div>
  );
}
