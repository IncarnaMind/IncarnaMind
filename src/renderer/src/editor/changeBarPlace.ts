export interface ChangeBarBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const MARGIN_GAP_PX = 12;
export const UNDER_GAP_PX = 4;
export const GAP_PX = 8;
export const FOOT_ABOVE_INPUT_PX = 8;
const WIDEST_PX = 520;

export type ChangeBarPlace =
  | { kind: "beside"; x: number; y: number; maxWidth: number }
  | { kind: "under"; x: number; y: number; maxWidth: number }
  | { kind: "above"; x: number; y: number; maxWidth: number };

export interface ChangeBarLimits {
  bottom?: number;
  textColumnLeft?: number;
  preferInline?: boolean;
}

const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(value, Math.max(low, high)));

/**
 * Places a single change's control beside the change's first line in the right
 * margin when it fits without overflowing the page or bottom limit; otherwise
 * directly under the change's last line, or above its first line when placing
 * it below would overlap the input box or foot bar.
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
  if (!limits?.preferInline && room >= card.width && top <= highest) {
    return {
      kind: "beside",
      x: Math.round(marginX),
      y: Math.round(clamp(top, page.top + GAP_PX, highest)),
      maxWidth: Math.min(WIDEST_PX, Math.max(0, Math.floor(room))),
    };
  }
  const pageSpan = Math.max(0, page.right - page.left - GAP_PX * 2);
  const columnSpan =
    limits?.textColumnLeft !== undefined
      ? Math.max(0, textColumnRight - limits.textColumnLeft)
      : pageSpan;
  const maxWidth = Math.min(WIDEST_PX, Math.floor(Math.min(pageSpan, columnSpan)));
  const width = Math.min(card.width, maxWidth);
  const x = clamp(
    Math.round(textColumnRight - width),
    page.left + GAP_PX,
    page.right - GAP_PX - width,
  );
  const underY = Math.round(change.bottom + UNDER_GAP_PX);
  if (underY <= highest) {
    return { kind: "under", x, y: underY, maxWidth };
  }
  const aboveY = Math.round(Math.min(change.top - UNDER_GAP_PX - card.height, highest));
  return {
    kind: "above",
    x,
    y: Math.max(page.top + GAP_PX, aboveY),
    maxWidth,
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
