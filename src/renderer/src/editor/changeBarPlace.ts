/** A rectangle in viewport pixels, as a change or the page view measures one. */
export interface ChangeBarBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Gap between the end of the text and the change control in the right margin. */
export const MARGIN_GAP_PX = 12;
/** Gap between the change's last line and the control when placed underneath it. */
export const UNDER_GAP_PX = 4;
/** Minimum inset from the page view's edges. */
export const GAP_PX = 8;
/** Gap between the foot bar and the Note's input box beneath it. */
export const FOOT_ABOVE_INPUT_PX = 8;
/** Maximum width of a single change's control bar. */
const WIDEST_PX = 420;

export type ChangeBarPlace =
  | { kind: "beside"; x: number; y: number; maxWidth: number }
  | { kind: "under"; x: number; y: number; maxWidth: number };

export interface ChangeBarLimits {
  bottom: number;
}

const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(value, Math.max(low, high)));

/**
 * Places a single change's control:
 * - Level with the change's first line, 12px past the end of the text in the
 *   right margin when it fits there without overflowing the page or foot limit.
 * - Otherwise directly under the change's last line, right-aligned to the text
 *   column (or directly above its first line if there is no room below), never
 *   covering the change itself and never docked at the page's foot.
 */
export function changeBarPlace(
  change: ChangeBarBox,
  textRight: number,
  textColumnRight: number,
  page: ChangeBarBox,
  card: { width: number; height: number },
  lineHeight: number,
  limits?: ChangeBarLimits,
): ChangeBarPlace {
  const height = change.bottom - change.top;
  const lines = Math.max(1, Math.ceil(height / Math.max(1, lineHeight)));
  const leading = Math.max(0, (lineHeight - (height - (lines - 1) * lineHeight)) / 2);
  const top = change.top - leading;
  const bottom = Math.min(limits?.bottom ?? page.bottom, page.bottom);
  const highest = bottom - GAP_PX - card.height;
  const marginX = textRight + MARGIN_GAP_PX;
  const room = page.right - GAP_PX - marginX;
  if (room >= card.width && top <= highest) {
    return {
      kind: "beside",
      x: Math.round(marginX),
      y: Math.round(clamp(top, page.top + GAP_PX, highest)),
      maxWidth: Math.min(WIDEST_PX, Math.max(0, Math.floor(room))),
    };
  }
  const span = Math.max(0, page.right - page.left - GAP_PX * 2);
  const width = Math.min(card.width, span);
  const x = clamp(
    Math.round(textColumnRight - width),
    page.left + GAP_PX,
    page.right - GAP_PX - width,
  );
  const underY = Math.round(change.bottom + UNDER_GAP_PX);
  const aboveY = Math.round(change.top - UNDER_GAP_PX - card.height);
  const y =
    underY + card.height <= bottom - GAP_PX
      ? underY
      : aboveY >= page.top + GAP_PX
        ? aboveY
        : clamp(underY, page.top + GAP_PX, highest);
  return {
    kind: "under",
    x,
    y: Math.round(y),
    maxWidth: Math.min(WIDEST_PX, Math.floor(span)),
  };
}

/**
 * Places the waiting-changes foot bar centred over the Note's input box, 8px
 * above it, never wider than the input and never cut off by the page's edges.
 */
export function footBarPlace(
  page: ChangeBarBox,
  input: ChangeBarBox | null,
  bar: { width: number; height: number },
  bottomLimit?: number,
): { x: number; y: number; maxWidth: number } {
  const pageSpan = Math.max(0, page.right - page.left - GAP_PX * 2);
  const inputSpan = input ? Math.max(0, input.right - input.left) : pageSpan;
  const maxWidth = Math.floor(Math.min(inputSpan, pageSpan));
  const width = Math.min(bar.width, maxWidth);
  const center = input ? (input.left + input.right) / 2 : (page.left + page.right) / 2;
  const x = clamp(Math.round(center - width / 2), page.left + GAP_PX, page.right - GAP_PX - width);
  const baseBottom = input ? input.top : (bottomLimit ?? page.bottom);
  const y = clamp(
    Math.round(baseBottom - FOOT_ABOVE_INPUT_PX - bar.height),
    page.top + GAP_PX,
    page.bottom - GAP_PX - bar.height,
  );
  return { x, y, maxWidth };
}
