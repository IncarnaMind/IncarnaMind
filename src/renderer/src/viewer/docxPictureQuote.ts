/**
 * A quote read from a picture in a Word file (#5038): the page drawn doesn't show those words, so
 * the picture is outlined whole, as a saved web page's is.
 */
import { type RefObject, useEffect, useState } from "react";
import type { Document, ScannedText } from "../../../core/api";
import { quoteInUnits } from "../../../shared/locations";
import { core } from "../core";
import { logCaught } from "../errorLog";
import type { ViewerTarget } from "../store";
import { quotesOf } from "./citedPlace";
import type { DrawnWord } from "./docxDraw";
import { addQuote, quoteSelector, startOf } from "./quoteSteps";
import { scrollToElement } from "./viewScroll";

interface ReadPicture {
  unit: ScannedText["pages"][number];
  /** Where its words are in the Unit's. */
  start: number;
  end: number;
  source: string;
}

async function readPictures(documentId: string, word: DrawnWord): Promise<ReadPicture[]> {
  const { pages } = await core.readScannedText(documentId);
  const read: ReadPicture[] = [];
  for (const unit of pages) {
    for (const figure of unit.label?.figures ?? []) {
      const anchor = unit.anchors.find(({ target }) => target === `figure${figure.number}`);
      const source = anchor && figure.source ? await word.pictureSource(figure.source) : null;
      if (anchor && source) read.push({ unit, start: anchor.start, end: anchor.end, source });
    }
  }
  return read;
}

function pictureOf(
  body: HTMLElement,
  range: Range | null,
  pictures: readonly ReadPicture[],
  { pageFrom, pageTo = pageFrom }: Pick<ViewerTarget, "pageFrom" | "pageTo">,
  quote: string,
): HTMLElement | null {
  for (const { unit, start, end, source } of pictures) {
    if (pageFrom !== undefined && (unit.page < pageFrom || unit.page > (pageTo ?? pageFrom))) {
      continue;
    }
    const at = quoteInUnits([unit], quote)?.[0];
    if (!at || at.start < start || at.start >= end) continue;
    const drawn = [...body.querySelectorAll("img")].filter((image) => image.src === source);
    const image = drawn.find((each) => range?.intersectsNode(each)) ?? drawn[0];
    // A cropped picture is clipped, and an outline with it: its frame isn't.
    const frame = image?.parentElement;
    if (image) return frame instanceof HTMLDivElement ? frame : image;
  }
  return null;
}

/**
 * Outlines the pictures the target's quotes were read from, where the text drawn doesn't have
 * them. Call it after the effect that marks the quotes in the text.
 */
export function useQuotedPictures({
  document,
  word,
  body,
  scroller,
  target,
  section,
  outlined,
}: {
  /** Null for an earlier version, whose pictures' words aren't read here. */
  document: Document | null;
  /** The file as drawn; null before it is. */
  word: DrawnWord | null;
  body: RefObject<HTMLElement | null>;
  scroller: RefObject<HTMLElement | null>;
  target: ViewerTarget;
  section(): { range: Range } | null;
  /** The outlines changed: every highlight and outline there is now. */
  outlined(highlights: HTMLElement[]): void;
}): void {
  const [pictures, setPictures] = useState<readonly ReadPicture[]>([]);
  const id = document?.id ?? null;
  const told = document?.status === "ready" ? document : null;
  const asked = target.quote !== undefined || (target.quotes?.length ?? 0) > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again as the core tells of it, as when its pictures have been read
  useEffect(() => {
    if (!id || !word || !asked) return;
    let current = true;
    readPictures(id, word).then(
      (read) => {
        if (current) setPictures((before) => (before.length + read.length === 0 ? before : read));
      },
      // Without them, the Citation opens at its section, as before they were read.
      logCaught,
    );
    return () => {
      current = false;
    };
  }, [id, word, asked, told]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each open request goes there again
  useEffect(() => {
    const root = body.current;
    if (!root || !word) return;
    const before = root.querySelectorAll<HTMLElement>("[data-cited]");
    for (const { dataset } of before) {
      delete dataset.cited;
      delete dataset.quoteHighlight;
      delete dataset.quoteIndex;
    }
    let opening: HTMLElement | null = null;
    let found = false;
    for (const [index, quote] of quotesOf(target).entries()) {
      if (root.querySelector(quoteSelector(index))) continue;
      const picture = pictureOf(root, section()?.range ?? null, pictures, target, quote);
      if (!picture) continue;
      picture.dataset.cited = "";
      picture.dataset.quoteHighlight = "";
      addQuote(picture, index);
      found = true;
      if (index === startOf(target)) opening = picture;
    }
    if (!found && before.length === 0) return;
    outlined([...root.querySelectorAll<HTMLElement>("[data-quote-highlight]")]);
    const view = scroller.current;
    if (view && opening) scrollToElement(view, opening, view.clientHeight / 3);
  }, [pictures, word, target.request, target.quote, target.quotes]);
}
