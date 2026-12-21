import { hasWorkbookCells, WORKBOOK_CELL_PAGE_CAP, workbookRowKeyOf } from "./workbookPageSize";

/** Default first-draw sentence cap on a shared Check until live measurements choose another (#4036). */
export const DEFAULT_CHECK_FIRST_DRAW = 3;

/** Full-page sentence cap after the first arriving draw on a shared prose Check (#3946). */
export const SHARED_CHECK_NEXT_DRAW = 10;

/** Most prose sentences handed on one Note-conversation check page (#4036). */
export const CONVERSATION_CHECK_PAGE_SENTENCES = 10;

/** Most workbook cells (or write-check sentences) handed on one Note-conversation check page (#4057, #4036). */
export const CONVERSATION_WORKBOOK_PAGE_SENTENCES = 90;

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
 * Aligns a conversation Check first-page cap so any straddling workbook row stays whole whenever
 * it fits within `maxPage` (#4036): the page ends before the row or holds all of it, and only a
 * single row wider than `maxPage` starting at index 0 splits at `maxPage`.
 */
function alignConversationWorkbookFirstPage(
  pending: readonly { cell?: string }[],
  count: number,
  maxPage: number,
): number {
  if (count <= 0 || count >= pending.length) return count;
  const lastRow = workbookRowKeyOf(pending[count - 1]?.cell);
  if (lastRow === null) return count;
  const nextRow = workbookRowKeyOf(pending[count]?.cell);
  if (lastRow !== nextRow) return count;

  let rowStart = count - 1;
  while (rowStart > 0 && workbookRowKeyOf(pending[rowStart - 1]?.cell) === lastRow) {
    rowStart -= 1;
  }
  let rowEnd = count;
  while (rowEnd < pending.length && workbookRowKeyOf(pending[rowEnd]?.cell) === lastRow) {
    rowEnd += 1;
  }
  if (rowEnd <= maxPage) {
    const hasPrecedingCell = rowStart > 0 && hasWorkbookCells(pending.slice(0, rowStart));
    if (!hasPrecedingCell || count - rowStart >= rowEnd - count) return rowEnd;
    return rowStart;
  }
  return rowStart > 0 ? rowStart : maxPage;
}

/**
 * Computes the sentence/cell page cap for one draw of a Check in the Note's conversation (#4036).
 * - Requests that changed this Note (`writeCheck`) keep the 90-sentence cap on every page.
 * - `only` draws take up to 10 prose sentences (or 90 workbook cells) per page with no 3-sentence
 *   first-page shrink.
 * - Otherwise, page one takes `checkFirstDraw` (default 3) unless the waiting sentences fit inside
 *   `CONVERSATION_ONE_TURN_MAX_SENTENCES` (finished in one turn); every later prose page takes up
 *   to `CONVERSATION_CHECK_PAGE_SENTENCES` (10), while workbook pages keep whole rows up to
 *   `CONVERSATION_WORKBOOK_PAGE_SENTENCES` (90).
 */
export function conversationCheckPageCap(
  pending: readonly { cell?: string }[],
  firstPage: boolean,
  options: {
    readonly checkFirstDraw?: number;
    readonly writeCheck?: boolean;
    readonly only?: boolean;
  },
): { pageCap: number; isWorkbookPage: boolean } {
  const isWorkbookPage = hasWorkbookCells(pending);
  const maxCap =
    options.writeCheck || isWorkbookPage
      ? CONVERSATION_WORKBOOK_PAGE_SENTENCES
      : CONVERSATION_CHECK_PAGE_SENTENCES;
  const fullCap = Math.min(pending.length, maxCap);
  if (!firstPage || options.writeCheck || options.only) {
    return { pageCap: fullCap, isWorkbookPage };
  }
  const requested = options.checkFirstDraw ?? DEFAULT_CHECK_FIRST_DRAW;
  const firstDraw = Math.min(
    maxCap,
    Math.max(1, Math.floor(Number.isFinite(requested) ? requested : DEFAULT_CHECK_FIRST_DRAW)),
  );
  const oneTurnUpTo = Math.max(CONVERSATION_ONE_TURN_MAX_SENTENCES, firstDraw);
  if (pending.length <= oneTurnUpTo) return { pageCap: fullCap, isWorkbookPage };
  const rawCap = Math.min(firstDraw, fullCap);
  const pageCap = isWorkbookPage
    ? alignConversationWorkbookFirstPage(pending, rawCap, fullCap)
    : rawCap;
  return { pageCap, isWorkbookPage };
}

/**
 * Freezes `firstPage` once before a conversation draw's too-long retry loop and returns the
 * per-iteration page cap calculator (#4036).
 */
export function conversationCheckDraw(
  conversation: {
    readonly handed: boolean;
    readonly writeCheck?: boolean;
    readonly only?: boolean;
  },
  share: { readonly landed: ReadonlySet<string> },
  options: { readonly checkFirstDraw?: number },
): (pending: readonly { cell?: string }[]) => { pageCap: number; isWorkbookPage: boolean } {
  const firstPage =
    !conversation.handed &&
    !conversation.writeCheck &&
    !conversation.only &&
    share.landed.size === 0;
  return (pending) =>
    conversationCheckPageCap(pending, firstPage, {
      ...options,
      ...(conversation.writeCheck && { writeCheck: true }),
      ...(conversation.only && { only: true }),
    });
}
