/**
 * Pure text-width and category-label spacing helpers for `OfficeChartView` and `axisChart` (#2079).
 */

const WIDE_CHAR =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u2E80-\u2EFF\u3000-\u303F\u3100-\u312F\u3200-\u32FF\u3400-\u4DBF\uFE10-\uFE1F\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u;

const LABEL_GAP = 8;

/** Advance width estimate for one character: 1 em for full-width/CJK, ~0.58 em for narrow. */
export function charWidth(char: string, size: number): number {
  if (char === "…") return size * 0.9;
  return WIDE_CHAR.test(char) ? size : size * 0.58;
}

/** Roughly how wide a label is, for spacing and truncation when a chart isn't measured in DOM. */
export function chartTextWidth(text: string, size: number): number {
  let width = 0;
  for (const char of text) width += charWidth(char, size);
  return width;
}

/** Shortens `text` with an ellipsis so its estimated width stays within `maxWidth`. */
export function fitLabel(text: string, maxWidth: number, size: number): string {
  if (chartTextWidth(text, size) <= maxWidth) return text;
  const ellipsis = charWidth("…", size);
  const budget = Math.max(0, maxWidth - ellipsis);
  let out = "";
  let width = 0;
  let count = 0;
  for (const char of text) {
    const cw = charWidth(char, size);
    if (count > 0 && width + cw > budget) break;
    out += char;
    width += cw;
    count++;
    if (width >= budget) break;
  }
  const trimmed = out.trimEnd();
  return trimmed.length < text.length ? `${trimmed || out.slice(0, 1)}…` : text;
}

export interface CategoryLabelPlan {
  step: number;
  maxWidth: number;
}

/**
 * Picks the category-label skip interval (`step`) and per-label width budget so drawn labels
 * never touch: honours explicit `tickLblSkip`, auto-skips on dense axes, and shortens only when
 * the slot still isn't wide enough.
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
    return { step, maxWidth: Math.max(size * 2, categoryLabelWidth - LABEL_GAP) };
  }

  const maxNatural = Math.max(0, ...categories.map((label) => chartTextWidth(label, size)));
  if (explicitSkip !== undefined && explicitSkip >= 1) {
    return {
      step: explicitSkip,
      maxWidth: Math.max(size * 1.5, explicitSkip * bandSize - LABEL_GAP),
    };
  }
  if (bandSize >= maxNatural + LABEL_GAP) {
    return { step: 1, maxWidth: bandSize - LABEL_GAP };
  }
  const dense = count > 10 || bandSize < size * 3.5;
  if (!dense) {
    return { step: 1, maxWidth: Math.max(size * 1.5, bandSize - LABEL_GAP) };
  }
  const targetWidth = Math.min(maxNatural, Math.max(size * 4, plotSpan / 3));
  const step = Math.max(1, Math.ceil((targetWidth + LABEL_GAP) / Math.max(bandSize, 0.1)));
  return {
    step,
    maxWidth: Math.max(size * 1.5, step * bandSize - LABEL_GAP),
  };
}
