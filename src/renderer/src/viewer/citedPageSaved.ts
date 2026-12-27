import { useEffect } from "react";
import { core } from "../core";

/** Calls `onSaved` whenever the core finishes saving the cited page for this place (#133). */
export function useOnCitedPageSaved(
  place: {
    documentId: string;
    contentHash: string;
    pageFrom: number;
    pageTo: number;
  } | null,
  onSaved: () => void,
): void {
  const documentId = place?.documentId ?? null;
  const contentHash = place?.contentHash ?? null;
  const pageFrom = place ? Math.min(place.pageFrom, place.pageTo) : null;
  const pageTo = place ? Math.max(place.pageFrom, place.pageTo) : null;
  useEffect(() => {
    if (!documentId || !contentHash || pageFrom === null || pageTo === null) return;
    return core.on("citedPage.saved", (saved) => {
      if (
        saved.documentId === documentId &&
        saved.contentHash === contentHash &&
        saved.pageFrom === pageFrom &&
        saved.pageTo === pageTo
      ) {
        onSaved();
      }
    });
  }, [documentId, contentHash, pageFrom, pageTo, onSaved]);
}
