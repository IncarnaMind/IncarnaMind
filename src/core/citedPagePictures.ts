/** The picture of a cited page, as it is stored beside its row (`CitedPages`). */
import type { DrawnPage, PageText } from "../shared/citedPage";
import { isRecord } from "./errors";

/** The largest picture kept, in bytes. */
const MAX_BYTES = 32 * 1024 * 1024;

const EXTENSIONS: Readonly<Record<DrawnPage["type"], string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
};

const isBox = (value: unknown): boolean =>
  isRecord(value) &&
  ["x", "y", "width", "height"].every(
    (key) => typeof value[key] === "number" && Number.isFinite(value[key]),
  );

/** The text drawn on a picture, as stored: runs that aren't whole are left out. */
export function parseText(stored: string | null): PageText[] {
  if (stored === null) return [];
  const value: unknown = JSON.parse(stored);
  if (!Array.isArray(value)) return [];
  return value.filter(
    (run): run is PageText =>
      isRecord(run) &&
      typeof run.text === "string" &&
      (run.breakAfter === undefined || typeof run.breakAfter === "boolean") &&
      isBox(run.box),
  );
}

/** A drawing as it may be saved; throws otherwise. */
export function checkedPicture(page: DrawnPage): DrawnPage {
  const size = (value: number) => Number.isInteger(value) && value > 0;
  if (
    !(page.type in EXTENSIONS) ||
    !size(page.width) ||
    !size(page.height) ||
    page.data.byteLength === 0 ||
    page.data.byteLength > MAX_BYTES ||
    !Array.isArray(page.text)
  ) {
    throw new Error("The cited page wasn't drawn as a picture that can be saved.");
  }
  return page;
}

export const imageType = (stored: string | null): DrawnPage["type"] | null =>
  stored === "image/jpeg" || stored === "image/png" ? stored : null;

/** A picture's file is named by its page's row. */
export const fileName = (id: string, type: DrawnPage["type"]) => `${id}.${EXTENSIONS[type]}`;
