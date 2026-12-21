/**
 * Shared offscreen canvas 2D text measurement for UI and charts.
 * Returns `null` when no canvas 2D context exists (SSR or DOM-less tests) so callers can use
 * a deterministic fallback estimate.
 */

let context: CanvasRenderingContext2D | null = null;
let unavailable = false;

export function measureCanvasText(text: string, font: string): number | null {
  if (text.length === 0) return 0;
  if (unavailable) return null;
  if (!context) {
    if (typeof document === "undefined") return null;
    try {
      context = document.createElement("canvas").getContext("2d");
    } catch {
      context = null;
    }
    if (!context) {
      unavailable = true;
      return null;
    }
  }
  context.font = font;
  const width = context.measureText(text).width;
  return Number.isFinite(width) && width > 0 ? width : null;
}
