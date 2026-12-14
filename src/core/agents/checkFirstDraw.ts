import {
  alignWorkbookRowBoundary,
  hasWorkbookCells,
  WORKBOOK_CELL_PAGE_CAP,
} from "./workbookPageSize";

/** Default first-draw sentence cap on a shared Check until live measurements choose another (#4036). */
export const DEFAULT_CHECK_FIRST_DRAW = 3;

/** Full-page sentence cap after the first arriving draw on a shared prose Check (#3946). */
export const SHARED_CHECK_NEXT_DRAW = 10;

/** Most sentences handed on one conversation check page, beside the 32,000-byte result bound (#4057). */
export const CONVERSATION_CHECK_PAGE_SENTENCES = 90;

/** Smallest Notes that still finish in a single turn even when `checkFirstDraw` is below 3 (#4036). */
export const ONE_TURN_NOTE_MAX_SENTENCES = 3;

/** Smallest Notes that still finish in a single turn on a Note-conversation Check (#4036). */
export const CONVERSATION_ONE_TURN_MAX_SENTENCES = ONE_TURN_NOTE_MAX_SENTENCES;

export interface SharedDrawLimits {
  readonly proseMost: number;
  readonly workbookMost: number;
  readonly oneTurnUpTo?: number;
}

/**
 * Computes the sentence/cell caps for one draw of a shared Check (#4036, #4232).
 * By default (`firstSessionOnly` off), every session's first draw uses `checkFirstDraw` (default 3)
 * and later draws take full pages; with `firstSessionOnly` on, only the first arriving draw in the
 * share takes `checkFirstDraw` while parallel sibling sessions and recovery workers take full pages.
 * When `workbookCellPageCap` is raised above 10, sibling workbook workers still draw at the raised cap.
 */
export function sharedDrawLimits(options: {
  readonly isConnectionFirstDraw: boolean;
  readonly isShareFirstArrival: boolean;
  readonly firstSessionOnly?: boolean;
  readonly checkFirstDraw?: number;
  readonly workbookCellPageCap?: number;
}): SharedDrawLimits {
  const firstDraw = Math.max(1, Math.floor(options.checkFirstDraw ?? DEFAULT_CHECK_FIRST_DRAW));
  const workbookCap = Math.max(
    1,
    Math.floor(options.workbookCellPageCap ?? WORKBOOK_CELL_PAGE_CAP),
  );
  const useSmallFirstDraw = options.firstSessionOnly
    ? options.isShareFirstArrival
    : options.isConnectionFirstDraw;
  if (useSmallFirstDraw) {
    const workbookMost =
      workbookCap > SHARED_CHECK_NEXT_DRAW && !options.isShareFirstArrival
        ? workbookCap
        : Math.min(firstDraw, workbookCap);
    return {
      proseMost: firstDraw,
      workbookMost,
      oneTurnUpTo: Math.max(ONE_TURN_NOTE_MAX_SENTENCES, firstDraw),
    };
  }
  return {
    proseMost: SHARED_CHECK_NEXT_DRAW,
    workbookMost: workbookCap,
  };
}

/**
 * Claims the share's first-arrival slot if still open, computes the draw limits for this turn, and
 * returns `rollback` to release the first-arrival claim when the draw delivers nothing (#4036).
 */
export function claimSharedDraw(
  share: { firstDrawClaimed: boolean },
  draws: number,
  options: {
    readonly checkFirstDraw?: number;
    readonly checkFirstDrawFirstSessionOnly?: boolean;
    readonly workbookCellPageCap?: number;
  },
): {
  limits: SharedDrawLimits;
  taskLimits: { most: number; workbookMost: number; oneTurnUpTo?: number };
  rollback: () => void;
} {
  const claimedFirst = !share.firstDrawClaimed;
  if (claimedFirst) share.firstDrawClaimed = true;
  const limits = sharedDrawLimits({
    isConnectionFirstDraw: draws === 0,
    isShareFirstArrival: claimedFirst,
    firstSessionOnly: options.checkFirstDrawFirstSessionOnly,
    checkFirstDraw: options.checkFirstDraw,
    workbookCellPageCap: options.workbookCellPageCap,
  });
  return {
    limits,
    taskLimits: {
      most: limits.proseMost,
      workbookMost: limits.workbookMost,
      ...(limits.oneTurnUpTo !== undefined && { oneTurnUpTo: limits.oneTurnUpTo }),
    },
    rollback: () => {
      if (claimedFirst) share.firstDrawClaimed = false;
    },
  };
}

/**
 * Computes the sentence/cell page cap for one draw of a Check in the Note's conversation (#4036).
 * Page one takes `checkFirstDraw` (default 3) unless the waiting sentences fit inside
 * `CONVERSATION_ONE_TURN_MAX_SENTENCES` (finished in one turn); every later page takes up to
 * `CONVERSATION_CHECK_PAGE_SENTENCES` (90). Workbook pages keep a straddling first row whole up
 * to `MAX_WHOLE_WORKBOOK_ROW_CELLS` (same whole-row rule as #4232).
 */
export function conversationCheckPageCap(
  pending: readonly { cell?: string }[],
  firstPage: boolean,
  options: { readonly checkFirstDraw?: number },
): { pageCap: number; isWorkbookPage: boolean } {
  const isWorkbookPage = hasWorkbookCells(pending);
  const fullCap = Math.min(pending.length, CONVERSATION_CHECK_PAGE_SENTENCES);
  if (!firstPage) return { pageCap: fullCap, isWorkbookPage };
  const requested = options.checkFirstDraw ?? DEFAULT_CHECK_FIRST_DRAW;
  const firstDraw = Math.min(
    CONVERSATION_CHECK_PAGE_SENTENCES,
    Math.max(1, Math.floor(Number.isFinite(requested) ? requested : DEFAULT_CHECK_FIRST_DRAW)),
  );
  const oneTurnUpTo = Math.max(CONVERSATION_ONE_TURN_MAX_SENTENCES, firstDraw);
  if (pending.length <= oneTurnUpTo) return { pageCap: fullCap, isWorkbookPage };
  const rawCap = Math.min(firstDraw, fullCap);
  const pageCap = isWorkbookPage
    ? Math.min(fullCap, alignWorkbookRowBoundary(pending, rawCap, true))
    : rawCap;
  return { pageCap, isWorkbookPage };
}
