import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { describe, expect, test } from "vitest";
import {
  actualPictureSize,
  fitPictureSize,
  MIN_PICTURE_WIDTH,
  pictureMetrics,
  sizeFromCornerDrag,
  sizeFromStep,
} from "../../src/renderer/src/editor/pictureResize";

describe("picture resize calculations", () => {
  const start = { width: 420, height: 130 };
  const aspect = start.width / start.height;

  test("dragging each corner keeps the picture's aspect ratio", () => {
    const se = sizeFromCornerDrag("se", start, { dx: -100, dy: 0 }, 680);
    expect(se).toEqual({ width: 320, height: Math.round(320 / aspect) });

    const ne = sizeFromCornerDrag("ne", start, { dx: 80, dy: 0 }, 680);
    expect(ne).toEqual({ width: 500, height: Math.round(500 / aspect) });

    const sw = sizeFromCornerDrag("sw", start, { dx: 120, dy: 0 }, 680);
    expect(sw).toEqual({ width: 300, height: Math.round(300 / aspect) });

    const nw = sizeFromCornerDrag("nw", start, { dx: -60, dy: 0 }, 680);
    expect(nw).toEqual({ width: 480, height: Math.round(480 / aspect) });
  });

  test("vertical corner drags scale proportionally using the height axis", () => {
    const grown = sizeFromCornerDrag("se", start, { dx: 0, dy: 65 }, 680);
    expect(grown).toEqual({ width: 630, height: Math.round(630 / aspect) });
  });

  test("drag and keyboard steps clamp to minimum and available container width", () => {
    expect(sizeFromCornerDrag("se", start, { dx: -999, dy: 0 }, 680).width).toBe(MIN_PICTURE_WIDTH);
    expect(sizeFromCornerDrag("se", start, { dx: 999, dy: 0 }, 680).width).toBe(680);

    const smaller = sizeFromStep(start, aspect, -24, 680);
    expect(smaller).toEqual({ width: 396, height: Math.round(396 / aspect) });
    expect(sizeFromStep({ width: 60, height: 19 }, aspect, -40, 680).width).toBe(MIN_PICTURE_WIDTH);
    expect(sizeFromStep({ width: 670, height: 207 }, aspect, 40, 680).width).toBe(680);
    expect(sizeFromStep({ width: 650, height: 325 }, 2, 24, 602)).toEqual({
      width: 650,
      height: 325,
    });
    expect(sizeFromCornerDrag("se", { width: 650, height: 130 }, { dx: 40, dy: 0 }, 602)).toEqual({
      width: 650,
      height: 130,
    });
    expect(sizeFromCornerDrag("se", { width: 650, height: 130 }, { dx: -30, dy: 0 }, 602)).toEqual({
      width: 620,
      height: 124,
    });
    expect(
      sizeFromCornerDrag(
        "se",
        { width: 556, height: 111 },
        { dx: -20, dy: 0 },
        556,
        MIN_PICTURE_WIDTH,
        { width: 650, height: 130 },
      ),
    ).toEqual({
      width: 536,
      height: 107,
    });
    expect(
      sizeFromCornerDrag(
        "se",
        { width: 556, height: 111 },
        { dx: 40, dy: 0 },
        556,
        MIN_PICTURE_WIDTH,
        { width: 650, height: 130 },
      ),
    ).toEqual({
      width: 650,
      height: 130,
    });
    expect(sizeFromStep({ width: 10, height: 10 }, 1, 24, 602, MIN_PICTURE_WIDTH)).toEqual({
      width: MIN_PICTURE_WIDTH,
      height: MIN_PICTURE_WIDTH,
    });
    expect(
      sizeFromCornerDrag(
        "se",
        { width: 10, height: 10 },
        { dx: -20, dy: 0 },
        602,
        MIN_PICTURE_WIDTH,
      ),
    ).toEqual({
      width: 10,
      height: 10,
    });
  });

  test("fit to text and reset to actual size keep proportions within the column", () => {
    expect(fitPictureSize(aspect, 680)).toEqual({ width: 680, height: Math.round(680 / aspect) });
    expect(actualPictureSize({ width: 420, height: 130 }, 680)).toEqual({
      width: 420,
      height: 130,
    });
    expect(actualPictureSize({ width: 1200, height: 600 }, 680)).toEqual({
      width: 680,
      height: 340,
    });
  });

  test("keyboard and command resize keep the stored aspect ratio when width and height are both set", () => {
    const node = { attrs: { width: 300, height: 200 } } as unknown as ProseMirrorNode;
    const image = {
      naturalWidth: 600,
      naturalHeight: 200,
      clientWidth: 300,
      clientHeight: 200,
      getBoundingClientRect: () => ({ width: 300, height: 200 }),
      closest: (selector: string) =>
        selector === "[data-export-width]"
          ? { dataset: { exportWidth: "602" } }
          : { clientWidth: 680 },
    } as unknown as HTMLImageElement;
    const metrics = pictureMetrics(node, image);
    expect(metrics.maxWidth).toBe(602);
    expect(metrics.aspect).toBeCloseTo(1.5, 5);
    expect(sizeFromStep(metrics.current, metrics.aspect, 60, metrics.maxWidth)).toEqual({
      width: 360,
      height: 240,
    });
  });
});
