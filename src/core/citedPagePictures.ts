/** The picture of a cited page, as it is stored beside its row (`CitedPages`). */
import { randomUUID } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type DrawnPage, type PageText, pageAreaOf, parsePageArea } from "../shared/citedPage";
import { parseLocation } from "../shared/locations";
import { parseColumnSpan } from "../shared/rowsCited";
import type { Logger } from "./adapters";
import type { CitationFields } from "./answers/citedVersions";
import { RECENTLY_DELETED_DAYS } from "./api";
import { isGone } from "./documents/files";
import { isRecord, NotFoundError } from "./errors";
import { isHeldToReplace } from "./heldFile";
import type { Database } from "./storage";

/** The largest picture kept, in bytes. */
const MAX_BYTES = 32 * 1024 * 1024;

const EXTENSIONS: Readonly<Record<DrawnPage["type"], string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
};

/** A Citation's place, as saved pages are kept by. */
export interface Place {
  documentId: string;
  /** Null for a Citation that doesn't say which version it quotes: every version. */
  contentHash: string | null;
  pageFrom: number;
  pageTo: number;
  /** `areaOf` its Location, as stored; null for a Citation made before Locations. */
  area: string | null;
  /** True when `area` carries column bounds and lives in `cited_page_slices` (#3963). */
  sliced: boolean;
}

const isUnit = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

export function placeOf(citation: CitationFields): Place | null {
  const { documentId, contentHash, pageFrom, pageTo } = citation;
  if (typeof documentId !== "string" || documentId === "" || !isUnit(pageFrom)) return null;
  const to = isUnit(pageTo) ? pageTo : pageFrom;
  const location = parseLocation(citation.location);
  if (location?.kind === "screen") return null;
  if (location?.kind === "properties" || location?.kind === "library") return null;
  const area = location ? pageAreaOf(location) : null;
  return {
    documentId,
    contentHash: typeof contentHash === "string" && contentHash !== "" ? contentHash : null,
    pageFrom: Math.min(pageFrom, to),
    pageTo: Math.max(pageFrom, to),
    area: area ? JSON.stringify(area) : null,
    sliced: area?.kind === "rows" && area.columns !== undefined,
  };
}

/** What one saved page is for: Citations with the same key share it. Null if a Citation can't have one. */
export function citedPageKey(citation: CitationFields): string | null {
  const place = placeOf(citation);
  if (!place?.contentHash || place.area === null) return null;
  const { documentId, contentHash, pageFrom, pageTo, area } = place;
  return JSON.stringify({ documentId, contentHash, pageFrom, pageTo, area });
}

export const parseArea = (stored: string) => parsePageArea(stored, parseColumnSpan);

export function reasonOf(error: unknown): string {
  if (isRecord(error) && typeof error.code === "string") return error.code;
  return error instanceof Error ? error.message : "unknown";
}

/** The file doesn't have the version cited, isn't there, or changed while drawn: no failure counted. */
export class NotTheVersionCited extends Error {}

/** The file is held by another program or unreadable right now: wait until it can be read without counting a failure. */
export class FileHeld extends Error {
  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super("The Document's file is in use.", { cause });
  }
}

/** Classifies a source-file read error during page drawing (#2161). */
export function fileAccessError(path: string, error: unknown): never {
  if (isHeldToReplace(error)) throw new FileHeld(path, error);
  if (error instanceof NotFoundError || isGone(error)) {
    throw new NotTheVersionCited("The Document's file isn't there.", { cause: error });
  }
  if (error instanceof Error && error.message === "The Document changed since it was cited.") {
    throw new NotTheVersionCited(error.message, { cause: error });
  }
  throw error;
}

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

export interface PageStoreRef {
  readonly table: "cited_pages" | "cited_page_slices";
  readonly folder: string;
}

/** Writes `page.data` atomically under `<folder>/<id>.<ext>`, removing any partial file on failure. */
export async function writeCitedPageFile(
  folder: string,
  id: string,
  page: DrawnPage,
): Promise<void> {
  await mkdir(folder, { recursive: true });
  const name = fileName(id, page.type);
  const writing = join(folder, `${name}.${randomUUID()}.writing`);
  try {
    await writeFile(writing, page.data, { flush: true });
    await rename(writing, join(folder, name));
  } catch (error) {
    await rm(writing, { force: true }).catch(() => {});
    throw error;
  }
}

/** Removes files no saved page names: gone pages and half-written files left by a quit. */
export function sweepCitedPageFiles(
  db: Database,
  stores: readonly PageStoreRef[],
  log: Logger,
): void {
  for (const store of stores) {
    let names: string[];
    try {
      names = readdirSync(store.folder);
    } catch (error) {
      if (!isGone(error)) log.warn("citedPage.sweep", { reason: reasonOf(error) });
      continue;
    }
    const named = new Set<string>();
    for (const row of db.all<{ id: string; image_type: string | null }>(
      `SELECT id, image_type FROM ${store.table} WHERE deleted_at IS NULL AND image_type IS NOT NULL`,
    )) {
      const type = imageType(row.image_type);
      if (type) named.add(fileName(row.id, type));
    }
    for (const name of names) {
      if (named.has(name)) continue;
      try {
        rmSync(join(store.folder, name), { force: true });
      } catch (error) {
        log.warn("citedPage.sweep", { reason: reasonOf(error) });
      }
    }
  }
}

/** Forgets pages gone longer than `RECENTLY_DELETED_DAYS`: a later sync has had that long. */
export function forgetGoneCitedPages(
  db: Database,
  stores: readonly PageStoreRef[],
  now: () => string,
): void {
  const before = new Date(
    Date.parse(now()) - RECENTLY_DELETED_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  for (const store of stores) {
    db.run(`DELETE FROM ${store.table} WHERE deleted_at IS NOT NULL AND deleted_at < ?`, [before]);
  }
}
