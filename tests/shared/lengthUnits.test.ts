import { describe, expect, test } from "vitest";
import {
  formatLength,
  formatLengthValue,
  lengthUnitFor,
  PX_PER_CM,
  PX_PER_INCH,
  parseLength,
  pxToTwips,
  pxToUnit,
  twipsToExactPx,
  unitToPx,
} from "../../src/shared/lengthUnits";

describe("lengthUnits", () => {
  test("chooses inches for US/LR/MM and centimetres elsewhere", () => {
    expect(lengthUnitFor("US")).toBe("in");
    expect(lengthUnitFor("en-US")).toBe("in");
    expect(lengthUnitFor("LR")).toBe("in");
    expect(lengthUnitFor("MM")).toBe("in");
    expect(lengthUnitFor("GB")).toBe("cm");
    expect(lengthUnitFor("en-GB")).toBe("cm");
    expect(lengthUnitFor("CN")).toBe("cm");
    expect(lengthUnitFor("zh-CN")).toBe("cm");
    expect(lengthUnitFor("DE")).toBe("cm");
    expect(lengthUnitFor("")).toBe("cm");
  });

  test("converts between canonical 96-DPI pixels and cm/in", () => {
    expect(pxToUnit(PX_PER_INCH, "in")).toBeCloseTo(1, 5);
    expect(pxToUnit(PX_PER_CM, "cm")).toBeCloseTo(1, 5);
    expect(unitToPx(2, "in")).toBe(192);
    expect(unitToPx(2.54, "cm")).toBeCloseTo(96, 1);
    expect(formatLengthValue(192, "in")).toBe("2");
    expect(formatLength(144, "in")).toBe("1.5 in");
    expect(formatLength(PX_PER_CM * 4.25, "cm")).toBe("4.25 cm");
  });

  test("round-trips every integer Word twip value losslessly via 2-decimal px", () => {
    for (const twips of [15, 240, 720, 1440, 2000, 2600, 4513, 6426, 7638, 9026, 11906]) {
      const px = twipsToExactPx(twips);
      expect(pxToTwips(px)).toBe(twips);
    }
  });

  test("parses bare numbers in the default unit and explicit English/Chinese unit suffixes", () => {
    expect(parseLength("2", "in")).toBe(192);
    expect(parseLength("2.54", "cm")).toBeCloseTo(96, 1);
    expect(parseLength("2,5", "in")).toBe(240);
    expect(parseLength("2 in", "cm")).toBe(192);
    expect(parseLength('1.5"', "cm")).toBe(144);
    expect(parseLength("2.54 cm", "in")).toBeCloseTo(96, 1);
    expect(parseLength("25.4 mm", "in")).toBeCloseTo(96, 1);
    expect(parseLength("72 pt", "cm")).toBe(96);
    expect(parseLength("120 px", "cm")).toBe(120);
    expect(parseLength("2.54 厘米", "in")).toBeCloseTo(96, 1);
    expect(parseLength("2 英寸", "cm")).toBe(192);
    expect(parseLength("", "cm")).toBeNull();
    expect(parseLength("0", "cm")).toBeNull();
    expect(parseLength("-3", "cm")).toBeNull();
    expect(parseLength("abc", "cm")).toBeNull();
  });
});
