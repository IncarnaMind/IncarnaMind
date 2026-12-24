/** The pictures of a PDF, a deck or a Word file whose words are read on this computer (#5038). */
import type { PagePicture } from "../../adapters";
import type { DocumentKind } from "../../api";
import type { PictureCrop } from "../formats/drawnPicture";
import type { SlidePlace } from "../formats/pptx";

export type PicturedKind = Extract<DocumentKind, "pdf" | "pptx" | "docx">;
export const PICTURED_KINDS: readonly PicturedKind[] = ["pdf", "pptx", "docx"];

/** Smaller than this share of its page or slide is a logo, an icon or a rule (measured in #5038). */
const LEAST_SHARE = 1 / 100;
/** Smaller on either side, in pixels, holds no line that can be read. */
export const LEAST_SIDE = 64;
export const MOST_BYTES = 16 * 1024 * 1024;

export const largeEnough = ({ width, height }: Pick<SlidePlace, "width" | "height">): boolean =>
  width * height >= LEAST_SHARE;

/** A picture in a file, by where it shows it. */
export interface DocumentPicture {
  /** The number of its Unit: the PDF's page, the slide, the Word section. */
  unit: number;
  /**
   * Which picture of the file it is: a deck's, by its part of the package; a Word file's, by its
   * relationship; a PDF page's, by its order on the page.
   */
  source: string;
  /** Its place on its page or slide, as shares of their sides; null where the file gives none. */
  place: SlidePlace | null;
  crop?: PictureCrop;
}

/** A box of a page's own text, in the pixels of a picture cut out of the page. */
export interface TextBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** `ownPixels`: how many pixels its file has of it, which may be enlarged to be read; if known. */
export type PictureToRead = DocumentPicture & { ownPixels?: number } & (
    | { picture: PagePicture; ownText: TextBox[] }
    | { file: Uint8Array }
  );

/** What a look for the next picture found: one, none yet, or that there are no more. */
export type NextPicture = { found: PictureToRead } | { looking: true };
