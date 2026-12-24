import type { Document, SaveWebPageInput } from "../../api";
import { InvalidInputError, isRecord } from "../../errors";
import type { FetchedPdf } from "./fetch";

const PICTURE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
};

/** Where a picture's file is, as the snapshot names it beside itself. */
export const pictureName = (picture: { pictureHash: string; mediaType: string }): string =>
  `${picture.pictureHash}.${PICTURE_EXTENSIONS[picture.mediaType] ?? "bin"}`;

export function parseSaveInput(input: unknown): SaveWebPageInput {
  if (!isRecord(input) || typeof input.address !== "string") {
    throw new InvalidInputError("saveWebPage expects an address.");
  }
  const { address, html, folderId, keepLook, localModeOnce } = input;
  if (keepLook !== undefined && typeof keepLook !== "boolean") {
    throw new InvalidInputError({ key: "error.webPage.keepLookNotBoolean" });
  }
  if (localModeOnce !== undefined && typeof localModeOnce !== "boolean") {
    throw new InvalidInputError({ key: "error.webPage.localModeOnceNotBoolean" });
  }
  if (html !== undefined && typeof html !== "string") {
    throw new InvalidInputError("A web page's HTML must be text.");
  }
  if (folderId !== undefined && folderId !== null && typeof folderId !== "string") {
    throw new InvalidInputError("A Folder id must be text, or null.");
  }
  return {
    address,
    ...(html === undefined ? {} : { html }),
    folderId: folderId ?? null,
    ...(keepLook === undefined ? {} : { keepLook }),
    ...(localModeOnce === undefined ? {} : { localModeOnce }),
  };
}

/** Where a PDF at an address the User adds goes: kept as the file it is, not as a page (#5152). */
export interface PdfKeeper {
  /** The Document already kept from this address. */
  at(address: string): Document | null;
  keep(pdf: FetchedPdf, address: string): Promise<Document>;
}

/**
 * Which page saved already a save may give back: only those `reusable` takes, any when it is left
 * out. A save under way is shared only with saves of the same `key`.
 */
export interface PageReuse {
  key: string;
  reusable?(documentId: string): boolean;
}

/**
 * The key of a save for one side of the Folder wall (`wallId`, null: outside every wall): a page
 * under way is shared only on that side, so whoever joins it never takes, or files, a page across
 * the wall (#2243).
 */
export const wallKey = (wallId: string | null): string => `wall:${wallId ?? "none"}`;
