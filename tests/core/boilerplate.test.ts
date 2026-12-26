import { describe, expect, test, vi } from "vitest";
import { stripBoilerplate, wordsAlone } from "../../src/core/documents/boilerplate";
import * as text from "../../src/shared/text";

/** Body lines that differ from page to page in their words, not only their numbers. */
const BODIES = [
  "Tides rise twice a day.",
  "Spring tides follow the full moon.",
  "Neap tides are the smallest.",
  "Harbours publish tide tables.",
  "Sailors read them every morning.",
  "Storm surges add to the tide.",
  "The Moon pulls on the oceans.",
  "The Sun pulls on them too.",
  "Estuaries amplify the range.",
  "Some seas barely have tides.",
  "Tidal power turns turbines.",
  "Charts give heights above datum.",
];

const wholeWords = (written: string) =>
  ` ${(
    text
      .normaliseText(written)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(" ")} `;

describe("Running headers, footers and page numbers", () => {
  test("compares running lines as whole-text normalisation does across seeded text", () => {
    const seed = 0x5247;
    console.info(`Running-line text seed: ${seed}`);
    let state = seed;
    const next = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state;
    };
    const alphabet = [
      "a",
      "B",
      "é",
      "“",
      "”",
      "’",
      "–",
      "—",
      "…",
      "•",
      "-",
      "\u2010",
      "\u2011",
      "\u00ad",
      "\u0000",
      "Ａ",
      "中",
      "\n",
      "\r",
      " ",
      "\u00a0",
    ];
    for (let index = 0; index < 8000; index++) {
      const length = (next() >>> 8) % 80;
      const written = Array.from({ length }, () => alphabet[(next() >>> 8) % alphabet.length]).join(
        "",
      );
      expect(wordsAlone(written), `seed ${seed}, case ${index}: ${JSON.stringify(written)}`).toBe(
        wholeWords(written),
      );
    }
  });

  test.each([
    "inter-\nnational",
    "inter‐\nnational",
    "inter‑\nnational",
    "inter—\nnational",
    "中\n文",
    "A\n\u00ad中",
    "中\u0000\nB",
  ])("keeps whole-text comparisons across an unsafe line break: %s", (written) => {
    expect(wordsAlone(written)).toBe(wholeWords(written));
  });

  test("plain typography compares like normalisation, including at line breaks", () => {
    const latin = Array.from({ length: 0x100 - 0xc0 }, (_, index) =>
      String.fromCharCode(index + 0xc0),
    ).filter((character) => /[\p{L}]/u.test(character));
    const punctuation = ["‘", "’", "“", "”", "–", "—", "…", "•", "\u00a0"];
    for (const character of [...latin, ...punctuation]) {
      for (const written of [`A${character}b`, `A${character}\nb`, `A\n${character}b`]) {
        expect(wordsAlone(written), JSON.stringify(written)).toBe(wholeWords(written));
      }
    }
  });

  test("handles ordinary typography without normalising the whole document", () => {
    const bodies = Array.from(
      { length: 4 },
      (_, index) =>
        `${index === 0 ? "Annual Report 2026 " : ""}${BODIES[index]} café “harbour” — • steady…`,
    );
    const pages = bodies.map((body, index) => ({
      page: index + 1,
      text: `Annual Report 2026\n${body}`,
    }));
    const normalize = vi.spyOn(text, "normaliseText");
    try {
      expect(stripBoilerplate(pages).map((page) => page.text)).toEqual(bodies);
      expect(normalize).not.toHaveBeenCalledWith(bodies.join("\n"));
    } finally {
      normalize.mockRestore();
    }
  });

  test("only normalises the line with an invisible character", () => {
    const written = "First café — sentence.\nharbour\u00adside\nAnother “line”…";
    const expected = wholeWords(written);
    const normalize = vi.spyOn(text, "normaliseText");
    try {
      expect(wordsAlone(written)).toBe(expected);
      expect(normalize).toHaveBeenCalledWith("harbour\u00adside");
      expect(normalize).not.toHaveBeenCalledWith(written);
    } finally {
      normalize.mockRestore();
    }
  });

  test("does not compare the whole body when only page numbers repeat", () => {
    const bodies = BODIES.slice(0, 4).map((body) => `${body} Ａ`);
    const pages = bodies.map((body, index) => ({
      page: index + 1,
      text: `${body}\nPage ${index + 1} of 4`,
    }));
    const normalize = vi.spyOn(text, "normaliseText");
    try {
      expect(stripBoilerplate(pages).map((page) => page.text)).toEqual(bodies);
      expect(normalize).not.toHaveBeenCalledWith(bodies.join("\n"));
    } finally {
      normalize.mockRestore();
    }
  });

  test("finds an ASCII running line already in a long body without normalising the whole body", () => {
    const bodies = Array.from({ length: 4 }, (_, index) =>
      `${index === 0 ? "Annual Report 2026 " : ""}${`Page ${index + 1} has its own harbour notes. `.repeat(12)}`.trimEnd(),
    );
    const pages = bodies.map((body, index) => ({
      page: index + 1,
      text: `Annual Report 2026\n${body}`,
    }));
    const normalize = vi.spyOn(text, "normaliseText");
    try {
      expect(stripBoilerplate(pages).map((page) => page.text)).toEqual(bodies);
      expect(normalize).not.toHaveBeenCalledWith(bodies.join("\n"));
    } finally {
      normalize.mockRestore();
    }
  });

  test.each([
    "Annual Re-\nport 2026",
    "Annual Re\u00adport 2026",
    "Annual\u0000 Report 2026",
    "Ａｎｎｕａｌ Ｒｅｐｏｒｔ ２０２６",
  ])("recognises a running line already in the body after text normalisation: %s", (written) => {
    const bodies = Array.from({ length: 4 }, (_, index) =>
      `${index === 0 ? `${written} ` : ""}${`Page ${index + 1} has its own harbour notes. `.repeat(12)}`.trimEnd(),
    );
    const pages = bodies.map((body, index) => ({
      page: index + 1,
      text: `Annual Report 2026\n${body}`,
    }));
    expect(stripBoilerplate(pages).map((page) => page.text)).toEqual(bodies);
  });

  test.each(["Annual Re-Port 2026", "Annual Re-\nPort 2026"])(
    "keeps a running line whose words differ from a hyphenated body: %s",
    (written) => {
      const bodies = Array.from({ length: 4 }, (_, index) =>
        `${index === 0 ? `${written} ` : ""}${`Page ${index + 1} has its own harbour notes. `.repeat(12)}`.trimEnd(),
      );
      const pages = bodies.map((body, index) => ({
        page: index + 1,
        text: `Annual Report 2026\n${body}`,
      }));
      expect(stripBoilerplate(pages).map((page) => page.text)).toEqual([
        `Annual Report 2026\n${bodies[0]}`,
        ...bodies.slice(1),
      ]);
    },
  );
  test("lines repeated at the edges of enough pages are read once, and page numbers not at all", () => {
    const pages = [1, 2, 3, 4].map((number) => ({
      page: number,
      text: [
        "Annual Report 2026",
        BODIES[number] as string,
        "Every page has this line in its middle.",
        BODIES[number + 4] as string,
        `Page ${number} of 4`,
      ].join("\n"),
    }));

    expect(stripBoilerplate(pages)).toEqual(
      [1, 2, 3, 4].map((number) => ({
        page: number,
        text: `${number === 1 ? "Annual Report 2026\n" : ""}${BODIES[number]}\nEvery page has this line in its middle.\n${BODIES[number + 4]}`,
        ...(number === 1 && { label: { running: ["Annual Report 2026"] } }),
      })),
    );
  });

  test("several header and footer lines are peeled from each edge, and bare or roman page numbers go too", () => {
    const romans = ["i", "ii", "iii", "iv"];
    const pages = romans.map((roman, index) => ({
      page: index + 1,
      text: [
        "ACME Corp",
        "Confidential",
        BODIES[index] as string,
        "INTRODUCTION",
        "APPENDICES",
        roman,
      ].join("\n"),
    }));

    expect(stripBoilerplate(pages).map((each) => each.text)).toEqual([
      `ACME Corp\nConfidential\n${BODIES[0]}\nINTRODUCTION\nAPPENDICES`,
      ...BODIES.slice(1, 4),
    ]);
  });

  test("nothing is removed from Documents with too few pages, long lines, or text without pages", () => {
    const twoPages = [1, 2].map((number) => ({
      page: number,
      text: `Header\n${BODIES[number]}\n${number}`,
    }));
    expect(stripBoilerplate(twoPages)).toEqual(twoPages);

    const long =
      "This long sentence repeats at the top of every page, but it is far too long to be a running header or footer of any kind, so it stays where it is, as body text does, on each and every page it appears on.";
    expect(long.length).toBeGreaterThan(200);
    const longLines = [1, 2, 3].map((number) => ({
      page: number,
      text: `${long}\n${BODIES[number]}`,
    }));
    expect(stripBoilerplate(longLines)).toEqual(longLines);

    const text = [{ page: null, text: "Notes\nNotes\nNotes" }];
    expect(stripBoilerplate(text)).toEqual(text);
  });

  test("a page that says nothing but such a line keeps it", () => {
    const pages = Array.from({ length: 6 }, (_, index) => ({
      page: index + 1,
      text: index === 2 ? `Page 3 of 6\n${BODIES[2]}` : `Page ${index + 1} of 6`,
    }));

    expect(stripBoilerplate(pages).map((each) => each.text)).toEqual([
      "Page 1 of 6",
      "Page 2 of 6",
      BODIES[2],
      "Page 4 of 6",
      "Page 5 of 6",
      "Page 6 of 6",
    ]);
  });

  const read = (texts: readonly string[]) =>
    stripBoilerplate(texts.map((text, index) => ({ page: index + 1, text }))).map(
      (each) => each.text,
    );

  // protects=a figure at a page's edge is read, though every page has one after the same words (#5198); fails_when=any two lines that differ only in their numbers are taken for one running line
  test("a line whose other figures differ is the page's own text", () => {
    const texts = [1204.5, 88.2, 9310, 455.75].map((total, index) =>
      [
        `Invoice no. ${4410 + index * 7}`,
        BODIES[index],
        `Total £${total.toFixed(2)}`,
        `${index + 1}`,
      ].join("\n"),
    );
    expect(read(texts)).toEqual(texts.map((text) => text.replace(/\n\d$/, "")));
    const dated = ["2026年3月4日", "2026年3月18日", "2026年4月2日"].map(
      (day, index) => `${BODIES[index]}\n${day}\n合计 ${52_033 + index * 911}`,
    );
    expect(read(dated)).toEqual(dated);
  });

  // protects=a running line's words and figures are read once, and cut no sentence that runs over a page (#5198); fails_when=every copy is dropped, or the one kept stands between a sentence's two halves
  test("a running line stays on the first page where it cuts no sentence", () => {
    const foot = "Total 500.00 for the year";
    expect(
      read([
        `The harbour was closed\n${foot}\nPage 1 of 4`,
        `for the winter.\n${foot}\nPage 2 of 4`,
        `${BODIES[2]}\n${foot}\nPage 3 of 4`,
        `${BODIES[3]}\n${foot}\nPage 4 of 4`,
      ]),
    ).toEqual(["The harbour was closed", `for the winter.\n${foot}`, BODIES[2], BODIES[3]]);
  });

  test("a running line goes on through chapters and over facing pages", () => {
    const texts = BODIES.map((body, index) => {
      const number = index + 41;
      const chapter = index < 6 ? 3 : 4;
      return `${index % 2 === 0 ? `${number} Tidal almanac` : `Chapter ${chapter} ${number}`}\n${body}`;
    });
    expect(read(texts)).toEqual(
      texts.map((text, index) => ([0, 1, 7].includes(index) ? text : BODIES[index])),
    );
  });

  // protects=each chapter's heading is read once, where it first stands, one with a "#" in it too (#5198); fails_when=the chapter that follows the next page's is taken for the page's own number, and both stay in the text
  test("a chapter's number that goes up by one between two pages is no page number", () => {
    const texts = BODIES.map((body, at) => `Chapter ${at < 6 ? 1 : 2} of book #7\n${body}`);
    expect(read(texts)).toEqual(
      texts.map((text, at) => (at === 0 || at === 6 ? text : BODIES[at])),
    );
  });

  test("a line repeated on only a few of many pages stays", () => {
    const pages = BODIES.map((body, index) => ({
      page: index + 1,
      text: index < 3 ? `Chapter One\n${body}` : body,
    }));

    expect(stripBoilerplate(pages)).toEqual(pages);
  });
});
