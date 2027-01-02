/**
 * Names shared by the main process and the renderer for the Document viewer.
 *
 * The main process serves each live Document's file at
 * `incarnamind-document://<documentId>/`, streamed from where the User keeps
 * it, so whole files never cross IPC. A Document whose file is missing or
 * can't be reached gets a 404; its kept text comes from `readDocumentText`.
 */

import type { DocumentPlace, TabCitation } from "../core/api";

export const DOCUMENT_SCHEME = "incarnamind-document";

/** The URL the main process serves a Document's file at. */
export const documentFileUrl = (documentId: string): string =>
  `${DOCUMENT_SCHEME}://${encodeURIComponent(documentId)}/`;

/** The URL a card uses to draw a PDF's first page without downloading cloud files or large files. */
export const documentPreviewUrl = (documentId: string): string =>
  `${documentFileUrl(documentId)}?preview=1`;

/** The Document id and preview flag a `documentFileUrl` / `documentPreviewUrl` names, or null. */
export function documentRequestFromUrl(
  url: string,
): { documentId: string; preview: boolean } | null {
  const parsed = URL.parse(url);
  if (parsed?.protocol !== `${DOCUMENT_SCHEME}:` || !parsed.hostname) return null;
  if ((parsed.pathname !== "/" && parsed.pathname !== "") || parsed.hash) {
    return null;
  }
  if (parsed.search !== "" && parsed.search !== "?preview=1") return null;
  return {
    documentId: decodeURIComponent(parsed.hostname),
    preview: parsed.search === "?preview=1",
  };
}

/** The Document id a `documentFileUrl` names, or null if the URL isn't one. */
export function documentIdFromUrl(url: string): string | null {
  const parsed = documentRequestFromUrl(url);
  return parsed && !parsed.preview ? parsed.documentId : null;
}

/**
 * The URL the main process serves a picture a Document shows at: a Markdown
 * file's from beside it, by the path written in the file, or a saved web
 * page's (#756), by its path in the snapshot, under the Document's own URL.
 */
export const documentImageUrl = (documentId: string, path: string): string =>
  `${documentFileUrl(documentId)}${path.split("/").map(encodeURIComponent).join("/")}`;

/** What starts the path of a picture found through a vault note's embed, never one written in a file. */
export const EMBEDDED_PICTURE = "vault:";

/** The Document and the picture's path a `documentImageUrl` names, or null if it isn't one. */
export function documentImageFromUrl(url: string): { documentId: string; path: string } | null {
  const parsed = URL.parse(url);
  if (parsed?.protocol !== `${DOCUMENT_SCHEME}:` || !parsed.hostname) return null;
  if (parsed.pathname === "/" || parsed.pathname === "" || parsed.search || parsed.hash) {
    return null;
  }
  try {
    const path = parsed.pathname.slice(1).split("/").map(decodeURIComponent).join("/");
    return { documentId: decodeURIComponent(parsed.hostname), path };
  } catch {
    return null;
  }
}

/**
 * Where to open a Document in the viewer. Citations open it at their page range
 * and quote; a click in the sidebar opens it at the top.
 */
export interface DocumentLocation extends DocumentPlace {
  documentId: string;
}

/** What the viewer knows of the Citation it was opened from. */
export type ViewerCitation = TabCitation & {
  /** The line of a checked file it was opened for was put right since: nothing is marked (#5002). */
  settled?: true;
};

/** The most quotes one opening of a Document marks: those of the Citations one chip stands for. */
export const MOST_QUOTES_AT_ONCE = 50;
