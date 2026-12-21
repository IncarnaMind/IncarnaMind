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
export const MIN_BESIDE_WIDTH_PX = 220;
const WIDEST_PX = 520;

export type ChangeBarPlace =
  | { kind: "beside"; x: number; y: number; maxWidth: number }
  | { kind: "under"; x: number; y: number; maxWidth: number; docked?: boolean }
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
 * Places the waiting-changes foot bar centred on the foot's text column (`column`), 8px above the
 * Note's input box or `bottomLimit`, never wider than the column and never cut off by the page.
 */
export function footBarPlace(
  page: ChangeBarBox,
  column: ChangeBarBox | null,
  input: ChangeBarBox | null,
  bar: { width: number; height: number },
  bottomLimit?: number,
): { x: number; y: number; maxWidth: number } {
  const pageSpan = Math.max(0, page.right - page.left - GAP_PX * 2);
  const across = column ?? input;
  const columnSpan = across ? Math.max(0, across.right - across.left) : pageSpan;
  const maxWidth = Math.floor(Math.min(columnSpan, pageSpan));
  const width = Math.min(bar.width, maxWidth);
  const center = across ? (across.left + across.right) / 2 : (page.left + page.right) / 2;
  const x = clamp(Math.round(center - width / 2), page.left + GAP_PX, page.right - GAP_PX - width);
  const baseBottom = input ? input.top : (bottomLimit ?? page.bottom);
  const y = clamp(
    Math.round(baseBottom - FOOT_ABOVE_INPUT_PX - bar.height),
    page.top + GAP_PX,
    page.bottom - GAP_PX - bar.height,
  );
  return { x, y, maxWidth };
}

export interface NarrowCardOptions {
  change: ChangeBarBox;
  paragraph: ChangeBarBox;
  changedBoxes: readonly ChangeBarBox[];
  checkBoxes: readonly ChangeBarBox[];
  textColumn: { left: number; right: number };
  page: ChangeBarBox;
  card: { width: number; height: number };
  bottomLimit: number;
}

function overlapArea(a: ChangeBarBox, b: ChangeBarBox): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

function totalOverlap(rect: ChangeBarBox, boxes: readonly ChangeBarBox[]): number {
  let area = 0;
  for (const box of boxes) area += overlapArea(rect, box);
  return area;
}

const boxAt = (x: number, y: number, width: number, height: number): ChangeBarBox => ({
  left: x,
  top: y,
  right: x + width,
  bottom: y + height,
});

/**
 * Places a narrow-window floating Change Card without moving the Note's text and without covering
 * any changed text when there is room: beside the right edge of the text column (clear of check
 * marks), under or above the change's paragraph, or in a clear band at the foot/top of the page.
 * When changed text fills the whole viewport, docks clear of the active change with the least
 * overlap against other changes.
 */
export function narrowCardPlace(options: NarrowCardOptions): ChangeBarPlace {
  const { change, paragraph, changedBoxes, checkBoxes, textColumn, page, card, bottomLimit } =
    options;
  const effectiveBottom = Math.min(bottomLimit, page.bottom);
  const minTop = Math.round(page.top + GAP_PX);
  const maxBottom = Math.round(effectiveBottom - GAP_PX);
  const allChanged = changedBoxes.length > 0 ? changedBoxes : [change];
  const allObstacles = [...allChanged, ...checkBoxes];
  const anchorTop = Math.min(change.top, paragraph.top);
  const anchorBottom = Math.max(change.bottom, paragraph.bottom);

  let rightOfChecks = textColumn.right;
  for (const check of checkBoxes) {
    if (check.left >= textColumn.right - 4) {
      rightOfChecks = Math.max(rightOfChecks, check.right);
    }
  }
  const besideLeft = Math.max(
    textColumn.right + MARGIN_GAP_PX,
    rightOfChecks > textColumn.right ? rightOfChecks + GAP_PX : textColumn.right + MARGIN_GAP_PX,
  );
  const besideRoom = Math.floor(page.right - GAP_PX - besideLeft);
  if (besideRoom >= MIN_BESIDE_WIDTH_PX && minTop + card.height <= maxBottom) {
    const maxWidth = Math.min(WIDEST_PX, besideRoom);
    const width = Math.min(card.width, maxWidth);
    const y = clamp(Math.round(anchorTop), minTop, Math.round(maxBottom - card.height));
    if (totalOverlap(boxAt(besideLeft, y, width, card.height), allObstacles) === 0) {
      return { kind: "beside", x: Math.round(besideLeft), y, maxWidth };
    }
  }

  const pageSpan = Math.max(0, page.right - page.left - GAP_PX * 2);
  const columnSpan = Math.max(0, textColumn.right - textColumn.left);
  const maxWidth = Math.min(WIDEST_PX, Math.floor(Math.min(pageSpan, columnSpan)));
  const width = Math.min(card.width, maxWidth);
  const minX = page.left + GAP_PX;
  const maxX = page.right - GAP_PX - width;
  const rightX = clamp(Math.round(textColumn.right - width), minX, maxX);
  const leftX = clamp(Math.round(textColumn.left), minX, maxX);
  const centerX = clamp(Math.round((textColumn.left + textColumn.right - width) / 2), minX, maxX);

  const tryClear = (
    kind: "under" | "above",
    y: number,
    xs: readonly number[],
  ): ChangeBarPlace | null => {
    if (y < minTop || y + card.height > maxBottom) return null;
    for (const x of xs) {
      if (totalOverlap(boxAt(x, y, width, card.height), allObstacles) === 0) {
        return { kind, x, y, maxWidth };
      }
    }
    return null;
  };

  const underY = Math.round(anchorBottom + UNDER_GAP_PX);
  const underClear = tryClear("under", underY, [rightX, leftX, centerX]);
  if (underClear) return underClear;

  const aboveY = Math.round(anchorTop - UNDER_GAP_PX - card.height);
  const aboveClear = tryClear("above", aboveY, [rightX, leftX, centerX]);
  if (aboveClear) return aboveClear;

  const footY = Math.round(maxBottom - card.height);
  const footClear = tryClear("under", footY, [centerX, rightX, leftX]);
  if (footClear) return footClear;

  const topClear = tryClear("above", minTop, [centerX, rightX, leftX]);
  if (topClear) return topClear;

  // Fallback: no room clear of every change. Stay clear of the active change with least overlap.
  const fallbacks: { kind: "under" | "above"; x: number; y: number }[] = [
    { kind: "under", x: centerX, y: footY },
    { kind: "under", x: rightX, y: underY },
    { kind: "above", x: rightX, y: aboveY },
    { kind: "above", x: centerX, y: minTop },
  ];
  let best: { kind: "under" | "above"; x: number; y: number; overlap: number } | null = null;
  for (const candidate of fallbacks) {
    if (candidate.y < minTop || candidate.y + card.height > maxBottom) continue;
    const rect = boxAt(candidate.x, candidate.y, width, card.height);
    if (overlapArea(rect, change) > 0) continue;
    const overlap = totalOverlap(rect, allChanged);
    if (!best || overlap < best.overlap) {
      best = { ...candidate, overlap };
    }
  }
  if (best) return { kind: best.kind, x: best.x, y: best.y, maxWidth };

  // Nowhere clear of the change: dock just above the input, or the bulk bar over it, covering the
  // change's last lines that show; text can be scrolled clear, the input and its buttons can't (#4111).
  const dockY = Math.round(effectiveBottom - UNDER_GAP_PX - card.height);
  return { kind: "under", x: centerX, y: Math.max(minTop, dockY), maxWidth, docked: true };
}
