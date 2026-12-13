import { describe, expect, test } from "vitest";
import { mindColumnWidth, mindFolded } from "../../src/renderer/src/mindColumn";

describe("mindColumnWidth", () => {
  test("reads layout clientWidth so a spring-scaled bounding box under 760px does not fold a 760px column", () => {
    const column = {
      clientWidth: 760,
      getBoundingClientRect: () => ({ width: 758.4 }) as DOMRect,
    } as unknown as Element;

    expect(mindColumnWidth(column)).toBe(760);
    expect(mindFolded(mindColumnWidth(column))).toBe(false);
  });

  test("folds at 759px and falls back to getBoundingClientRect when clientWidth is zero in DOM stubs", () => {
    const narrow = {
      clientWidth: 759,
      getBoundingClientRect: () => ({ width: 759 }) as DOMRect,
    } as unknown as Element;
    const stub = {
      clientWidth: 0,
      getBoundingClientRect: () => ({ width: 900 }) as DOMRect,
    } as unknown as Element;

    expect(mindFolded(mindColumnWidth(narrow))).toBe(true);
    expect(mindColumnWidth(stub)).toBe(900);
    expect(mindFolded(mindColumnWidth(stub))).toBe(false);
  });
});
