import { WORKBOOK_CELL_PAGE_CAP } from "./workbookPageSize";

/** Default first-draw sentence cap on a shared Check until live measurements choose another (#4036). */
export const DEFAULT_CHECK_FIRST_DRAW = 3;

/** Full-page sentence cap after the first arriving draw on a shared prose Check (#3946). */
export const SHARED_CHECK_NEXT_DRAW = 10;

/** Smallest Notes that still finish in a single turn even when `checkFirstDraw` is below 3 (#4036). */
export const ONE_TURN_NOTE_MAX_SENTENCES = 3;

export interface SharedDrawLimits {
  readonly proseMost: number;
  readonly workbookMost: number;
  readonly oneTurnUpTo?: number;
}

/**
 * Computes the sentence/cell caps for one draw of a shared Check (#4036, #4232).
 * Only the first arriving draw in the share takes the small first draw; every later draw — parallel
 * sessions racing beside it, recovery workers, and follow-up pages — takes a full page.
 */
export function sharedDrawLimits(options: {
  readonly isFirstArrival: boolean;
  readonly checkFirstDraw?: number;
  readonly workbookCellPageCap?: number;
}): SharedDrawLimits {
  const firstDraw = Math.max(1, Math.floor(options.checkFirstDraw ?? DEFAULT_CHECK_FIRST_DRAW));
  const workbookCap = Math.max(
    1,
    Math.floor(options.workbookCellPageCap ?? WORKBOOK_CELL_PAGE_CAP),
  );
  if (options.isFirstArrival) {
    return {
      proseMost: firstDraw,
      workbookMost: Math.min(firstDraw, workbookCap),
      oneTurnUpTo: Math.max(ONE_TURN_NOTE_MAX_SENTENCES, firstDraw),
    };
  }
  return {
    proseMost: SHARED_CHECK_NEXT_DRAW,
    workbookMost: workbookCap,
  };
}
