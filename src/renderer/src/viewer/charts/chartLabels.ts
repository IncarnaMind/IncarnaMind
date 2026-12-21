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
/** Minimum gap so two adjacent un-skipped labels never visibly touch. */
const TOUCH_GAP = 2;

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

/** Shortens `text` with an ellipsis only when its width exceeds `maxWidth`. */
export function fitLabel(
  text: string,
  maxWidth: number,
  size: number,
  fontFamily = CHART_FONT,
): string {
  if (!Number.isFinite(maxWidth)) return text;
  if (chartTextWidth(text, size, fontFamily) <= maxWidth + 0.01) return text;
  const ellipsisWidth = chartTextWidth("…", size, fontFamily);
  const budget = Math.max(0, maxWidth - ellipsisWidth);
  const chars = [...text];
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
}

/**
 * Picks the category-label skip interval (`step`) and per-label width budget so drawn labels
 * never touch: honours explicit `tickLblSkip`, leaves labels whole whenever no two adjacent
 * labels would touch, auto-skips on dense axes, and shortens only when a slot still touches.
 */
export function planCategoryLabels(
  categories: readonly string[],
  horizontal: boolean,
  bandSize: number,
  plotSpan: number,
  categoryLabelWidth: number,
  size: number,
  explicitSkip?: number,
): CategoryLabelPlan {
  const count = categories.length;
  if (count === 0) return { step: 1, maxWidth: categoryLabelWidth };
  if (horizontal) {
    const minHeight = size * 1.3;
    const step =
      explicitSkip !== undefined && explicitSkip >= 1
        ? explicitSkip
        : bandSize < minHeight
          ? Math.max(1, Math.ceil(minHeight / Math.max(bandSize, 0.1)))
          : 1;
    return { step, maxWidth: Math.max(size * 2, categoryLabelWidth - SKIP_GAP) };
  }

  const widths = categories.map((label) => chartTextWidth(label, size));
  const maxNatural = Math.max(0, ...widths);
  if (explicitSkip !== undefined && explicitSkip >= 1) {
    return {
      step: explicitSkip,
      maxWidth: Math.max(size * 1.5, explicitSkip * bandSize - SKIP_GAP),
    };
  }
  let touches = false;
  for (let i = 0; i < count - 1; i++) {
    const needed = ((widths[i] ?? 0) + (widths[i + 1] ?? 0)) / 2 + TOUCH_GAP;
    if (needed > bandSize + 0.01) {
      touches = true;
      break;
    }
  }
  if (!touches) {
    return { step: 1, maxWidth: Number.POSITIVE_INFINITY };
  }
  const dense = count > 10 || bandSize < size * 3.5;
  if (!dense) {
    return { step: 1, maxWidth: Math.max(size * 1.5, bandSize - 4) };
  }
  const targetWidth = Math.min(maxNatural, Math.max(size * 4, plotSpan / 3));
  const step = Math.max(1, Math.ceil((targetWidth + SKIP_GAP) / Math.max(bandSize, 0.1)));
  return {
    step,
    maxWidth: Math.max(size * 1.5, step * bandSize - SKIP_GAP),
  };
}
