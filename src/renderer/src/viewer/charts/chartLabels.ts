/**
 * Text-width and category-label spacing helpers for `OfficeChartView` and `axisChart` (#2079).
 * Measures text with the shared canvas context in the chart's own font and size when available,
 * falling back to proportional character-width estimates where no canvas exists (tests).
 */
import { measureCanvasText } from "../../measureText";

export const CHART_FONT = "'Calibri', 'Carlito', 'Helvetica Neue', Arial, sans-serif";

const WIDE_CHAR =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u2E80-\u2EFF\u3000-\u303F\u3100-\u312F\u3200-\u32FF\u3400-\u4DBF\uFE10-\uFE1F\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u;

const NARROW_LATIN = /^[ilIjtfr1.,:;'!|()[\] \-/]$/;
const WIDE_LATIN = /^[WMmw@%]$/;
const UPPER_LATIN = /^[A-Z]$/;

/** Clearance kept between skipped dense labels. */
const SKIP_GAP = 8;
/** Labels count as touching when their gap drops below half a pixel. */
const TOUCH_GAP = 0.5;
/** Gap kept when trimming two labels that would otherwise touch. */
const TRIM_GAP = 2;
/** Gap between horizontal bar category text (`x = plot.left - 6`) and the axis line. */
const BAR_LABEL_PAD = 6;

/** Fallback advance width for one character when no canvas 2D context is available. */
export function charWidth(char: string, size: number): number {
  if (char === "…") return size * 0.9;
  if (WIDE_CHAR.test(char)) return size;
  if (NARROW_LATIN.test(char)) return size * 0.34;
  if (WIDE_LATIN.test(char)) return size * 0.76;
  if (UPPER_LATIN.test(char)) return size * 0.58;
  return size * 0.5;
}

/** Measures `text` in CSS pixels in the chart's own font and size, with a pure test fallback. */
export function chartTextWidth(text: string, size: number, fontFamily = CHART_FONT): number {
  const measured = measureCanvasText(text, `${size}px ${fontFamily}`);
  if (measured !== null) return measured;
  let width = 0;
  for (const char of text) width += charWidth(char, size);
  return width;
}

/**
 * Measures `text` up to `maxWidth`: for very long labels (thousands of characters), measures a
 * prefix guaranteed to exceed `maxWidth` first so layout stays O(1) per label (#4925).
 */
export function boundedChartTextWidth(
  text: string,
  size: number,
  maxWidth: number,
  fontFamily = CHART_FONT,
): number {
  if (text.length === 0) return 0;
  if (!Number.isFinite(maxWidth)) return chartTextWidth(text, size, fontFamily);
  const maxChars = Math.ceil((Math.max(0, maxWidth) + size) / Math.max(1, size * 0.22)) + 8;
  if (text.length <= maxChars) return chartTextWidth(text, size, fontFamily);
  const prefixWidth = chartTextWidth(text.slice(0, maxChars), size, fontFamily);
  if (prefixWidth > maxWidth) return prefixWidth;
  return chartTextWidth(text, size, fontFamily);
}

/** Shortens `text` with an ellipsis only when its width exceeds `maxWidth`. */
export function fitLabel(
  text: string,
  maxWidth: number,
  size: number,
  fontFamily = CHART_FONT,
): string {
  if (!Number.isFinite(maxWidth)) return text;
  if (text.length === 0) return "";
  const maxChars = Math.ceil((Math.max(0, maxWidth) + size) / Math.max(1, size * 0.22)) + 8;
  let source = text;
  if (text.length > maxChars) {
    const sample = text.slice(0, maxChars);
    if (chartTextWidth(sample, size, fontFamily) > maxWidth + 0.01) {
      source = sample;
    }
  }
  if (source === text && chartTextWidth(text, size, fontFamily) <= maxWidth + 0.01) return text;
  const ellipsisWidth = chartTextWidth("…", size, fontFamily);
  const budget = Math.max(0, maxWidth - ellipsisWidth);
  const chars = [...source];
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = chars.slice(0, mid).join("");
    if (chartTextWidth(candidate, size, fontFamily) <= budget + 0.01) lo = mid;
    else hi = mid - 1;
  }
  const kept = Math.max(1, lo);
  const trimmed = chars.slice(0, kept).join("").trimEnd();
  return trimmed.length < text.length ? `${trimmed || chars[0] || ""}…` : text;
}

export interface CategoryLabelPlan {
  step: number;
  maxWidth: number;
  maxWidthFor?: (at: number) => number;
}

function horizontalStepFor(bandSize: number, size: number, explicitSkip?: number): number {
  const minHeight = size * 1.3;
  const minStep =
    bandSize < minHeight ? Math.max(1, Math.ceil(minHeight / Math.max(bandSize, 0.1))) : 1;
  if (explicitSkip !== undefined && explicitSkip >= 1) {
    return explicitSkip >= minStep
      ? explicitSkip
      : Math.ceil(minStep / explicitSkip) * explicitSkip;
  }
  return minStep;
}

/** Measures only the horizontal bar category labels that will be drawn, stopping at `maxWidth` (#4925). */
export function measureHorizontalCategoryWidth(
  categories: readonly string[],
  plotHeight: number,
  maxWidth: number,
  size: number,
  explicitSkip?: number,
): number {
  const count = categories.length;
  if (count === 0) return 0;
  const bandSize = Math.max(0.1, plotHeight / count);
  const step = horizontalStepFor(bandSize, size, explicitSkip);
  let widest = 0;
  for (let at = 0; at < count; at += step) {
    const w = boundedChartTextWidth(categories[at] ?? "", size, maxWidth);
    if (w > widest) widest = w;
    if (widest + 8 >= maxWidth) return maxWidth;
  }
  return Math.min(maxWidth, widest + 8);
}

function adjacentLabelsTouch(
  count: number,
  widthAt: (at: number) => number,
  step: number,
  bandSize: number,
): boolean {
  const stride = step * bandSize;
  for (let i = 0; i + step < count; i += step) {
    const wA = widthAt(i);
    const wB = widthAt(i + step);
    if (wA === 0 || wB === 0) continue;
    const needed = (wA + wB) / 2 + TOUCH_GAP;
    if (needed > stride + 0.01) return true;
  }
  return false;
}

function verticalMaxWidthFor(
  count: number,
  widthAt: (at: number) => number,
  step: number,
  bandSize: number,
  size: number,
  bounds?: { plotLeft: number; areaLeft: number; areaRight: number; reversed: boolean },
): (at: number) => number {
  /** The nearest drawn label that way, past any blank ones, and how far off it is. */
  const neighbour = (at: number, by: number) => {
    let index = at + by;
    while (index >= 0 && index < count && widthAt(index) === 0) index += by;
    if (index < 0 || index >= count) return [];
    return [{ width: widthAt(index), room: Math.abs(index - at) * bandSize }];
  };
  return (at: number) => {
    const w = widthAt(at);
    if (w === 0) return Number.POSITIVE_INFINITY;
    let limit = Number.POSITIVE_INFINITY;
    const neighbours = [...neighbour(at, -step), ...neighbour(at, step)];
    for (const { width, room } of neighbours) {
      if ((w + width) / 2 + TOUCH_GAP > room + 0.01) {
        limit = Math.min(limit, Math.max(size * 1.5, room - TRIM_GAP));
      }
    }
    if (bounds) {
      const idx = bounds.reversed ? count - 1 - at : at;
      const center = bounds.plotLeft + (idx + 0.5) * bandSize;
      const edgeRoom = 2 * Math.min(center - bounds.areaLeft, bounds.areaRight - center);
      const overrun = (w - edgeRoom) / 2;
      const canMoveInward =
        w <= bounds.areaRight - bounds.areaLeft &&
        neighbours.every(({ width, room }) => overrun + (w + width) / 2 + TRIM_GAP <= room);
      if (overrun > 0.005 && !canMoveInward)
        limit = Math.min(limit, Math.max(size * 1.5, edgeRoom));
    }
    return limit;
  };
}

function sampleMaxWidth(
  count: number,
  widthAt: (at: number) => number,
  cap: number,
  baseStep = 1,
): number {
  const slots = Math.ceil(count / baseStep);
  const stride = Math.max(1, Math.floor(slots / 64)) * baseStep;
  let maxW = 0;
  for (let at = 0; at < count; at += stride) {
    const w = widthAt(at);
    if (w > maxW) maxW = w;
    if (maxW >= cap) return cap;
  }
  return maxW;
}

/**
 * Picks the category-label skip interval (`step`) and per-label width budget so drawn labels
 * are cut ONLY when they would actually touch their neighbour or leave the chart, in both
 * vertical and horizontal bar directions.
 */
export function planCategoryLabels(
  categories: readonly string[],
  horizontal: boolean,
  bandSize: number,
  plotSpan: number,
  categoryLabelWidth: number,
  size: number,
  explicitSkip?: number,
  verticalBounds?: {
    plotLeft: number;
    areaLeft: number;
    areaRight: number;
    reversed: boolean;
  },
): CategoryLabelPlan {
  const count = categories.length;
  if (count === 0) return { step: 1, maxWidth: categoryLabelWidth };
  if (horizontal) {
    const step = horizontalStepFor(bandSize, size, explicitSkip);
    // The horizontal label ends at `plot.left - 6` (`area.left + categoryLabelWidth - 6`), so
    // only labels wider than `categoryLabelWidth - BAR_LABEL_PAD` would leave the chart edge.
    return { step, maxWidth: Math.max(size * 2, categoryLabelWidth - BAR_LABEL_PAD) };
  }

  const widthCap = Math.max(plotSpan, size * 10);
  const cache = new Map<number, number>();
  const widthAt = (at: number): number => {
    const hit = cache.get(at);
    if (hit !== undefined) return hit;
    const w = boundedChartTextWidth(categories[at] ?? "", size, widthCap);
    cache.set(at, w);
    return w;
  };
  const planFor = (step: number): CategoryLabelPlan => ({
    step,
    maxWidth: adjacentLabelsTouch(count, widthAt, step, bandSize)
      ? Math.max(size * 1.5, step * bandSize - TRIM_GAP)
      : Number.POSITIVE_INFINITY,
    maxWidthFor: verticalMaxWidthFor(count, widthAt, step, bandSize, size, verticalBounds),
  });
  const maxTarget = Math.max(size * 4, plotSpan / 3);
  if (explicitSkip !== undefined && explicitSkip >= 1) {
    if (!adjacentLabelsTouch(count, widthAt, explicitSkip, bandSize)) {
      return planFor(explicitSkip);
    }
    const sampled = sampleMaxWidth(count, widthAt, maxTarget, explicitSkip);
    const needed = Math.max(
      explicitSkip,
      Math.ceil((Math.min(sampled, maxTarget) + SKIP_GAP) / Math.max(bandSize, 0.1)),
    );
    const step = Math.ceil(needed / explicitSkip) * explicitSkip;
    return planFor(step);
  }
  if (!adjacentLabelsTouch(count, widthAt, 1, bandSize)) {
    return planFor(1);
  }
  const dense = count > 10 || bandSize < size * 3.5;
  if (!dense) {
    return planFor(1);
  }
  const sampled = sampleMaxWidth(count, widthAt, maxTarget, 1);
  const step = Math.max(
    1,
    Math.ceil((Math.min(sampled, maxTarget) + SKIP_GAP) / Math.max(bandSize, 0.1)),
  );
  return planFor(step);
}

/**
 * Picks category indices where a repeated date label changes, thinned so adjacent drawn labels
 * never collide (#4925).
 */
export function planDedupedCategoryIndices(
  categories: readonly string[],
  horizontal: boolean,
  bandSize: number,
  size: number,
): number[] {
  const kept: number[] = [];
  let prevIndex = -1;
  let prevWidth = 0;
  for (let at = 0; at < categories.length; at++) {
    const label = categories[at] ?? "";
    if (label === "") continue;
    if (at > 0 && label === categories[at - 1]) continue;
    const width = horizontal ? 0 : chartTextWidth(label, size);
    if (prevIndex >= 0) {
      const dist = (at - prevIndex) * bandSize;
      const minDist = horizontal ? size * 1.35 : (prevWidth + width) / 2 + SKIP_GAP;
      if (dist < minDist) continue;
    }
    kept.push(at);
    prevIndex = at;
    prevWidth = width;
  }
  return kept;
}
