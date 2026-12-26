import { describe, expect, test } from "vitest";
import {
  findInPageText,
  findRunsByPage,
  firstMatchFromPage,
} from "../../src/renderer/src/viewer/pdfFind";

describe("pdfFind", () => {
  test("finds case-insensitive matches within and across adjacent text runs", () => {
    const matches = findInPageText(
      3,
      {
        items: [
          { str: "Winter solstice " },
          { str: "tide", hasEOL: true },
          { str: "alert for Kestrel Bay. Second Tide Alert confirmed." },
        ],
      },
      "tide alert",
      0,
    );

    expect(matches).toEqual([
      {
        page: 3,
        index: 0,
        runs: [
          { item: 1, start: 0, end: 4 },
          { item: 2, start: 0, end: 5 },
        ],
      },
      {
        page: 3,
        index: 1,
        runs: [{ item: 2, start: 30, end: 40 }],
      },
    ]);
  });

  test("picks the first match at or after the current page and wraps when none follow", () => {
    const matches = [
      { page: 2, index: 0, runs: [] },
      { page: 167, index: 1, runs: [] },
      { page: 170, index: 2, runs: [] },
    ];
    expect(firstMatchFromPage(matches, 1)).toBe(0);
    expect(firstMatchFromPage(matches, 167)).toBe(1);
    expect(firstMatchFromPage(matches, 168)).toBe(2);
    expect(firstMatchFromPage(matches, 175)).toBe(0);
    expect(firstMatchFromPage([], 1)).toBe(-1);
  });

  test("matches across full-width and half-width forms as well as Chinese", () => {
    const matches = findInPageText(
      2,
      {
        items: [{ str: "潮汐警报：第１６７页（ＴＩＤＥ）" }],
      },
      "167页(tide)",
      0,
    );
    expect(matches).toEqual([
      {
        page: 2,
        index: 0,
        runs: [{ item: 0, start: 6, end: 16 }],
      },
    ]);
  });

  test("groups runs by page with match indices", () => {
    const grouped = findRunsByPage([
      { page: 1, index: 0, runs: [{ item: 0, start: 0, end: 4 }] },
      { page: 5, index: 1, runs: [{ item: 2, start: 1, end: 5 }] },
    ]);
    expect(grouped.get(1)).toEqual([{ item: 0, start: 0, end: 4, matchIndex: 0 }]);
    expect(grouped.get(5)).toEqual([{ item: 2, start: 1, end: 5, matchIndex: 1 }]);
  });

  test("matches line-end hyphens both ways, spaced Chinese, accents, ligatures, and traditional/simplified", () => {
    const hyphenSource = {
      items: [
        { str: "An inter-", hasEOL: true },
        { str: "national and self-", hasEOL: true },
        { str: "reported study.", hasEOL: false },
      ],
    };
    expect(findInPageText(1, hyphenSource, "international", 0)).toEqual([
      {
        page: 1,
        index: 0,
        runs: [
          { item: 0, start: 3, end: 9 },
          { item: 1, start: 0, end: 8 },
        ],
      },
    ]);
    for (const q of ["self-reported", "selfreported"]) {
      expect(findInPageText(1, hyphenSource, q, 0), q).toEqual([
        {
          page: 1,
          index: 0,
          runs: [
            { item: 1, start: 13, end: 18 },
            { item: 2, start: 0, end: 8 },
          ],
        },
      ]);
    }

    const cjkSpaced = { items: [{ str: "报告显示 财 务 报 表 已发布。" }] };
    expect(findInPageText(1, cjkSpaced, "財務報表", 0)).toEqual([
      { page: 1, index: 0, runs: [{ item: 0, start: 5, end: 12 }] },
    ]);

    const foldedLen = { items: [{ str: "ﬁne cafe\u0301 bar" }] };
    expect(findInPageText(1, foldedLen, "fine", 0)).toEqual([
      { page: 1, index: 0, runs: [{ item: 0, start: 0, end: 3 }] },
    ]);
    expect(findInPageText(1, foldedLen, "cafe", 0)).toEqual([
      { page: 1, index: 0, runs: [{ item: 0, start: 4, end: 9 }] },
    ]);
    expect(findInPageText(1, foldedLen, "bar", 0)).toEqual([
      { page: 1, index: 0, runs: [{ item: 0, start: 10, end: 13 }] },
    ]);
    // Surrogate pairs fold as complete code points, and explicit "-" still matches a line-end hyphen.
    expect(findInPageText(1, { items: [{ str: "𐐀" }] }, "𐐀", 0)).toEqual([
      { page: 1, index: 0, runs: [{ item: 0, start: 0, end: 2 }] },
    ]);
    expect(findInPageText(1, hyphenSource, "-", 0)).toHaveLength(2);

    // Invisible characters beside spaces and repeated searches on the cached page source.
    const spacedInvisible = {
      items: [{ str: "  alpha \u200bbeta\u200b gamma  " }],
    };
    expect(findInPageText(1, spacedInvisible, "alpha beta", 0)).toEqual([
      { page: 1, index: 0, runs: [{ item: 0, start: 2, end: 13 }] },
    ]);
    expect(findInPageText(1, spacedInvisible, "beta gamma", 0)).toEqual([
      { page: 1, index: 0, runs: [{ item: 0, start: 9, end: 20 }] },
    ]);
  });
});
