import { useCallback, useEffect, useState } from "react";
import type { CitationLocation, DocumentVersionText } from "../../../core/api";
import type { DrawnPage } from "../../../shared/citedPage";
import { core } from "../core";

export interface CitedPagePlace {
  documentId: string;
  contentHash: string;
  pageFrom: number;
  pageTo: number;
  location: CitationLocation | null;
}

export type LoadedCitedVersion =
  | { kind: "loading"; page?: DrawnPage }
  /** `page`: the picture saved of the cited place (#133), with its text drawn on it, when there is one. */
  | { kind: "ready"; version: DocumentVersionText; page: DrawnPage | null }
  /** That version's text isn't kept: the Document is shown as it is now, as before #2159. */
  | { kind: "none" }
  | { kind: "failed"; error: unknown };

/**
 * Listens for `citedPage.saved` for `place`, reads the saved picture, and passes it to `onPage`.
 * Stale completions after `place` changes or unmount are discarded.
 */
export function useOnCitedPageSaved(
  place: CitedPagePlace | null,
  onPage: (page: DrawnPage) => void,
): void {
  const documentId = place?.documentId ?? null;
  const contentHash = place?.contentHash ?? null;
  const pageFrom = place?.pageFrom ?? null;
  const pageTo = place?.pageTo ?? null;
  const location = place?.location ?? null;
  useEffect(() => {
    if (!documentId || !contentHash || pageFrom === null || pageTo === null) return;
    let current = true;
    const from = Math.min(pageFrom, pageTo);
    const to = Math.max(pageFrom, pageTo);
    const off = core.on("citedPage.saved", (saved) => {
      if (
        saved.documentId !== documentId ||
        saved.contentHash !== contentHash ||
        saved.pageFrom !== from ||
        saved.pageTo !== to
      ) {
        return;
      }
      void core.readCitedPage({ documentId, contentHash, pageFrom, pageTo, location }).then(
        (page) => {
          if (current && page) onPage(page);
        },
        (error: unknown) => console.error(error),
      );
    });
    return () => {
      current = false;
      off();
    };
  }, [documentId, contentHash, pageFrom, pageTo, location, onPage]);
}

/**
 * Loads a saved cited page and updates live when the core finishes drawing it.
 * Stale completions after `place` changes or unmount are discarded.
 */
export function useCitedPage(place: CitedPagePlace | null): DrawnPage | null {
  const [page, setPage] = useState<DrawnPage | null>(null);
  const documentId = place?.documentId ?? null;
  const contentHash = place?.contentHash ?? null;
  const pageFrom = place?.pageFrom ?? null;
  const pageTo = place?.pageTo ?? null;
  const location = place?.location ?? null;
  useEffect(() => {
    setPage(null);
    if (!documentId || !contentHash || pageFrom === null || pageTo === null) return;
    let current = true;
    void core.readCitedPage({ documentId, contentHash, pageFrom, pageTo, location }).then(
      (drawn) => {
        if (current && drawn) setPage(drawn);
      },
      (error: unknown) => console.error(error),
    );
    return () => {
      current = false;
    };
  }, [documentId, contentHash, pageFrom, pageTo, location]);
  useOnCitedPageSaved(place, setPage);
  return page;
}

/**
 * Loads the kept version text and saved page picture for `CitedVersionView`, and swaps in
 * the picture live when `citedPage.saved` arrives for that exact place.
 */
export function useCitedVersion(options: {
  documentId: string;
  version: string | null;
  pageFrom: number | null;
  pageTo: number | null;
  location: CitationLocation | null;
  attempt: number;
}): LoadedCitedVersion {
  const { documentId, version, pageFrom, pageTo, location, attempt } = options;
  const [loaded, setLoaded] = useState<LoadedCitedVersion>({ kind: "loading" });

  // biome-ignore lint/correctness/useExhaustiveDependencies: read again at Try again, or when the Document changes again.
  useEffect(() => {
    if (!version) {
      setLoaded({ kind: "none" });
      return;
    }
    let current = true;
    setLoaded({ kind: "loading" });
    Promise.all([
      core.readVersionText({ documentId, contentHash: version, pageFrom, pageTo }),
      // A Citation made before Units has no page of its own: its text, and nothing else, is kept.
      pageFrom === null
        ? Promise.resolve(null)
        : core
            .readCitedPage({
              documentId,
              contentHash: version,
              pageFrom,
              pageTo,
              location,
            })
            .catch((error: unknown) => {
              console.error(
                "The page saved of the version this Citation quotes couldn't be read.",
                error,
              );
              return null;
            }),
    ]).then(
      ([text, page]) => {
        if (!current) return;
        setLoaded((prev) =>
          text
            ? {
                kind: "ready",
                version: text,
                page: page ?? (prev.kind === "loading" ? (prev.page ?? null) : null),
              }
            : { kind: "none" },
        );
      },
      (error: unknown) => {
        if (!current) return;
        console.error("The text of the version this Citation quotes couldn't be read.", error);
        setLoaded({ kind: "failed", error });
      },
    );
    return () => {
      current = false;
    };
  }, [documentId, version, pageFrom, pageTo, location, attempt]);

  const onSavedPage = useCallback((page: DrawnPage) => {
    setLoaded((prev) =>
      prev.kind === "ready"
        ? { ...prev, page }
        : prev.kind === "loading"
          ? { kind: "loading", page }
          : prev,
    );
  }, []);
  useOnCitedPageSaved(
    version && pageFrom !== null
      ? {
          documentId,
          contentHash: version,
          pageFrom,
          pageTo: pageTo ?? pageFrom,
          location,
        }
      : null,
    onSavedPage,
  );
  return loaded;
}
