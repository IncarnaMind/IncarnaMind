import { describe, expect, test } from "vitest";
import {
  findInPageText,
  findRunsByPage,
  firstMatchFromPage,
  type PageTextItem,
} from "../../src/renderer/src/viewer/pdfFind";
import { foldString } from "../../src/shared/findFold";
import { normaliseText, withoutLineSoftHyphen } from "../../src/shared/text";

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

  // protects=findInPageText maps every match back to the exact source runs across accents, spaced Chinese, line-end hyphens, ligatures, and full-width forms; fails_when=a match's runs slice the wrong characters or miss an inserted phrase
  test("every match over 300 seeded pages reads back through its runs as the normalised query", () => {
    let seed = 20261226;
    const nextInt = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % max;
    };

    const fragments: { items: PageTextItem[]; queries: string[]; hyphenBreak?: boolean }[] = [
      { items: [{ str: "café" }], queries: ["cafe"] },
      { items: [{ str: "cafe\u0301" }], queries: ["cafe"] },
      { items: [{ str: "résumé" }], queries: ["resume"] },
      { items: [{ str: "İstanbul" }], queries: ["istanbul"] },
      { items: [{ str: "财 务 报 表" }], queries: ["财务报表", "財務報表"] },
      { items: [{ str: "財務 報表" }], queries: ["财务报表"] },
      { items: [{ str: "营 业 收 入" }], queries: ["营业收入", "營業收入"] },
      {
        items: [{ str: "inter-", hasEOL: true }, { str: "national" }],
        queries: ["international"],
        hyphenBreak: true,
      },
      {
        items: [{ str: "self-", hasEOL: true }, { str: "reported" }],
        queries: ["selfreported", "self-reported"],
        hyphenBreak: true,
      },
      {
        items: [{ str: "co\u00ad", hasEOL: true }, { str: "operation" }],
        queries: ["cooperation"],
        hyphenBreak: true,
      },
      { items: [{ str: "ﬁne" }], queries: ["fine"] },
      { items: [{ str: "oﬃce" }], queries: ["office"] },
      { items: [{ str: "ＲＥＶＥＮＵＥ" }], queries: ["revenue"] },
      { items: [{ str: "（１２３４）" }], queries: ["(1234)"] },
    ];
    const fillers: PageTextItem[] = [
      { str: " notes " },
      { str: " and ", hasEOL: true },
      { str: "，摘要 " },
      { str: " — ", hasEOL: true },
    ];

    const readMatch = (
      items: readonly PageTextItem[],
      runs: readonly { item: number; start: number; end: number }[],
    ) => {
      let text = "";
      for (let i = 0; i < runs.length; i++) {
        const run = runs[i];
        const entry = run ? items[run.item] : undefined;
        if (!run || !entry) continue;
        expect(run.start).toBeGreaterThanOrEqual(0);
        expect(run.end).toBeGreaterThan(run.start);
        expect(run.end).toBeLessThanOrEqual(entry.str.length);
        text += entry.str.slice(run.start, run.end);
        const next = runs[i + 1];
        if (next && next.item > run.item) {
          if (entry.hasEOL && !entry.str.endsWith("\n")) text += "\n";
          for (let mid = run.item + 1; mid < next.item; mid++) {
            const between = items[mid];
            if (!between) continue;
            text += between.str;
            if (between.hasEOL && !between.str.endsWith("\n")) text += "\n";
          }
        }
      }
      return text;
    };

    const norm = (s: string) => foldString(normaliseText(withoutLineSoftHyphen(s)));
    let totalMatches = 0;

    for (let page = 1; page <= 300; page++) {
      const items: PageTextItem[] = [];
      const chosen: (typeof fragments)[number][] = [];
      const count = 4 + nextInt(5);
      for (let i = 0; i < count; i++) {
        const frag = fragments[nextInt(fragments.length)];
        const filler = fillers[nextInt(fillers.length)];
        if (!frag || !filler) continue;
        chosen.push(frag);
        for (const item of frag.items) items.push({ ...item });
        items.push({ ...filler });
      }
      const source = { items };
      for (const frag of chosen) {
        for (const query of frag.queries) {
          const matches = findInPageText(page, source, query, 0);
          expect(matches.length, `page ${page} query ${query}`).toBeGreaterThanOrEqual(1);
          const wanted = norm(query);
          for (const match of matches) {
            const rawSlice = readMatch(items, match.runs);
            const got = norm(rawSlice);
            if (frag.hyphenBreak && query.includes("-")) {
              expect(got).toBe(wanted.replace(/-/g, ""));
            } else {
              expect(got, `page ${page} query ${query} slice ${JSON.stringify(rawSlice)}`).toBe(
                wanted,
              );
            }
            totalMatches++;
          }
        }
      }
    }
    expect(totalMatches).toBeGreaterThan(1000);
  });
});
