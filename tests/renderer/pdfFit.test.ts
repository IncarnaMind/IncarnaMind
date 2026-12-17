import { describe, expect, test } from "vitest";
import {
  PAGE_PADDING,
  type PageScales,
  type PageSize,
  pageScales,
} from "../../src/renderer/src/viewer/pdfFit";

/** Pages as pdf.js gives them at scale 1, in points, with /Rotate applied. */
const LETTER = { width: 612, height: 792 };
const LETTER_TURNED = { width: 792, height: 612 };
const TABLOID_WIDE = { width: 1224, height: 792 };
const A4 = { width: 595.28, height: 841.89 };
const A3 = { width: 841.89, height: 1190.55 };

/** Each page's width in CSS pixels, as drawn: what has to fit `view` pixels less the padding. */
const drawnWidths = (scales: PageScales, pages: readonly PageSize[]) =>
  pages.map((page) => Math.floor(page.width * scales.of(page)));

describe("Fit width (#1464)", () => {
  const viewWidth = 900;
  const room = viewWidth - 2 * PAGE_PADDING;

  for (const [name, first, wide] of [
    ["portrait then /Rotate 90", LETTER, LETTER_TURNED],
    ["portrait then a wider MediaBox", LETTER, TABLOID_WIDE],
    ["A4 then A3", A4, A3],
  ] as const) {
    test(`${name}: the wider page is drawn smaller to fit, the others keep the first page's size`, () => {
      const scales = pageScales({ fit: true, viewWidth, first, zoom: 1 });
      for (const width of drawnWidths(scales, [first, wide, first])) {
        expect(width).toBeLessThanOrEqual(room);
        expect(width).toBeGreaterThanOrEqual(room - 1);
      }
      expect(scales.of(wide)).toBeLessThan(scales.of(first));
      expect(scales.of(first)).toBe(scales.base);
    });
  }

  test("a first page wider than the rest fits, and the narrower pages keep its size", () => {
    const scales = pageScales({ fit: true, viewWidth, first: LETTER_TURNED, zoom: 1 });
    const [firstWidth] = drawnWidths(scales, [LETTER_TURNED]);
    expect(firstWidth).toBeGreaterThanOrEqual(room - 1);
    expect(scales.of(LETTER)).toBe(scales.base);
  });

  test("with a manual zoom every page shares it", () => {
    const scales = pageScales({ fit: false, viewWidth, first: LETTER, zoom: 1.5 });
    expect(scales.of(LETTER)).toBe(scales.of(TABLOID_WIDE));
    expect(scales.of(A3)).toBe(1.5 * (96 / 72));
  });

  test("before the view has a width the pages show at 100%", () => {
    const scales = pageScales({ fit: true, viewWidth: 0, first: LETTER, zoom: 1 });
    expect(scales.of(TABLOID_WIDE)).toBe(96 / 72);
  });
});
