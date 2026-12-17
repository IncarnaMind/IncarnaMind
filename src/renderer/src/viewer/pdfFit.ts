import { MAX_ZOOM } from "./zoom";

/** CSS pixels per PDF point: at 100% a page shows at its printed size. */
export const CSS_UNITS = 96 / 72;
/** Space around the pages, in CSS pixels. */
export const PAGE_PADDING = 24;
/**
 * Fitted to the width, a page may be smaller than the smallest step, e.g. in
 * a narrow viewer with the outline beside it: it fits what width there is.
 */
const MIN_FIT_ZOOM = 0.05;

/** A page's size at 100% scale, in PDF points. */
export interface PageSize {
  width: number;
  height: number;
}

export interface PageScales {
  /** The scale shared by the pages: the zoom, or under Fit width the first page's fit. */
  base: number;
  /** A page's own scale. */
  of(page: PageSize): number;
}

/**
 * The scale each page is drawn at. Under Fit width the first page fits the view, and a page wider
 * than it is drawn smaller so it fits too (#1464); the rest keep the first page's scale, so one
 * wide appendix doesn't shrink the text of the whole file, and nothing refits as the User scrolls.
 */
export function pageScales({
  fit,
  viewWidth,
  first,
  zoom,
}: {
  fit: boolean;
  viewWidth: number;
  first: PageSize;
  zoom: number;
}): PageScales {
  const fitting = fit && viewWidth > 0;
  const fitOf = (page: PageSize) =>
    Math.min(
      Math.max((viewWidth - 2 * PAGE_PADDING) / page.width, MIN_FIT_ZOOM * CSS_UNITS),
      MAX_ZOOM * CSS_UNITS,
    );
  const base = fitting ? fitOf(first) : fit ? CSS_UNITS : zoom * CSS_UNITS;
  return {
    base,
    of: (page) => (fitting && page.width > first.width ? Math.min(base, fitOf(page)) : base),
  };
}
