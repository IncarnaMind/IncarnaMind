import { createContext } from "react";

/** Where a Document's view was: what its kind of view needs to come back there. */
export interface ViewPlace {
  /** A PDF's page in view, and its zoom (null: fitted to the width). */
  pdf?: { page: number; zoom: number | null };
  /** Any other view's scroll: how far down as a share of its whole height, and across in pixels. */
  scroll?: { top: number; left: number };
  /** Which of a workbook's sheets shows, from 0. */
  sheet?: number;
}

/**
 * Keeps a view's place while its tab is open: while its Document's file is read again (a new
 * version, or the file back after it went), while another tab shows, and through a restart, so the
 * view comes back where it was rather than at the top. Only for the same open request: opening the
 * Document again at a place, or another one, starts afresh. See `DocumentTab`.
 */
export interface PlaceMemory {
  /** The place kept for this open request, if any. */
  recall(): ViewPlace | null;
  /** Keeps these parts of the place, the others as they were. */
  remember(place: ViewPlace): void;
}

export const PlaceMemoryContext = createContext<PlaceMemory>({
  recall: () => null,
  remember: () => undefined,
});
