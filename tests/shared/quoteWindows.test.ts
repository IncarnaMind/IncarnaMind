/**
 * Finding a quote a window at a time gives what finding it in the whole text gives (#4392): the
 * same place, or none, for every reading and needle, at every window's edge.
 */
import { describe, expect, it } from "vitest";
import { findQuoteOnce } from "../../src/core/agents/reportFileQuoteMatch";
import { ligatureCounts, lostLigatures } from "../../src/shared/lostLigatures";
import { findQuote, type MatchOptions } from "../../src/shared/quoteMatch";
import {
  findQuoteInWindows,
  QUOTE_WINDOW,
  runSteps,
  WHOLE_TEXT,
  WINDOW_READS_PAST,
} from "../../src/shared/quoteWindows";
import { madeOptions, madeQuote, madeText, refusing, seeded } from "../helpers/quoteTexts";

const FILLER = "The garden path runs along the river bank past the old mill. ";

/** A text of `length` characters of words found nowhere else, with `placed` written at their places. */
function textWith(length: number, placed: readonly (readonly [number, string])[]): string {
  let text = FILLER.repeat(Math.ceil(length / FILLER.length)).slice(0, length);
  for (const [at, words] of placed)
    text = text.slice(0, at) + words + text.slice(at + words.length);
  return text;
}

const windowed = (
  text: string,
  quote: string,
  options: MatchOptions = {},
  near?: { start: number; end: number },
) => runSteps(findQuoteInWindows(text, quote, options, near));

/** Both searches, which must agree; what they found. */
function both(text: string, quote: string, options: MatchOptions = {}) {
  const whole = findQuote(text, quote, options);
  expect(windowed(text, quote, options), quote).toEqual(whole);
  return whole;
}

describe("a quote found a window at a time (#4392)", () => {
  // protects=each reading and needle goes through every window before the next is tried, as findQuote tries them (#4392); fails_when=a looser reading's earlier place is taken over a stricter reading's later one
  it("takes a stricter reading's later place over a looser reading's earlier one", () => {
    const late = 3 * QUOTE_WINDOW + 5_000;
    const cases: [string, string, string, MatchOptions][] = [
      ["Jun: 1560 sold", "Jun: 1,560 sold", "Jun: 1,560 sold", { numbers: "if-needed" }],
      ["the fnance report", "the finance report", "the finance report", { lostLigatures: true }],
      ["sold 4\t812 units", "sold 4812 units", "sold 4 812 units", { numbers: true }],
    ];
    for (const [early, stricter, quote, options] of cases) {
      const text = textWith(late + 10_000, [
        [5_000, early],
        [late, stricter],
      ]);
      expect(both(text, quote, options)?.[0]?.start).toBe(late);
    }
    // The quote as given before the quote with "&lt;" read as "<".
    const text = textWith(late + 10_000, [
      [5_000, "see <document id"],
      [late, "see &lt;document id"],
    ]);
    const found = findQuoteOnce(text, "see &lt;document id", {}, []);
    expect(found?.quote).toBe("see &lt;document id");
    expect(found?.ranges[0]?.start).toBe(late);
  });

  // protects=a window never finds a match its cut makes, inside a number, a word, a surrogate pair or a joined letter, nor misses one across it (#4392); fails_when=51 is found at the cut of 511, or a quote across a cut is not found
  it("finds nothing at a window's cut that the whole text doesn't hold, and misses nothing across it", () => {
    const cases: [string, string, MatchOptions][] = [
      ["511 units", "51", { numbers: true }],
      ["international trade", "international trade", {}],
      ["inter-\nnational trade", "international trade", {}],
      ["the 𝒳 marks", "𝒳 marks", {}],
      ["ﬁnance desk", "finance desk", {}],
      ["sold 1,240.501", "1,240.50", { numbers: true }],
      ["see note¹ here", "note1 here", {}],
    ];
    for (const [words, quote, options] of cases) {
      const edges = [
        QUOTE_WINDOW - 1_000,
        QUOTE_WINDOW - 500,
        QUOTE_WINDOW,
        QUOTE_WINDOW + WINDOW_READS_PAST - 500,
        QUOTE_WINDOW + WINDOW_READS_PAST,
      ];
      const shifts = [0, -1, -(words.length >> 1), 1 - words.length];
      for (const edge of edges) {
        for (const shift of shifts) {
          const text = textWith(2 * QUOTE_WINDOW + 5_000, [
            [edge + shift, words],
            [2 * QUOTE_WINDOW, " 51 and international trade, 𝒳 marks, finance desk "],
          ]);
          both(text, quote, options);
        }
      }
    }
  });

  // protects=a match that starts in a window and runs through a long run of spaces to the end of what the window read is taken only as the whole text reads that end (#4392); fails_when=a window takes "inter-" at its end where the whole text joins "inter-\nnational"
  it("reads a match to the end of what a window read as the whole text reads it", () => {
    const cases: [string, string, MatchOptions][] = [
      ["inter-\nnational trade", "inter-", {}],
      ["inter-\nnational trade", "international trade", {}],
      ["511 units", "51", { numbers: true }],
      ["sold 1,240.501", "1,240.50", { numbers: true }],
      ["the 𝒳 marks", "𝒳 marks", {}],
    ];
    const lead = "ledger";
    const readTo = QUOTE_WINDOW + WINDOW_READS_PAST;
    for (const [words, quote, options] of cases) {
      for (let shift = -2; shift <= words.length + 2; shift += 1) {
        const at = readTo - shift;
        const text = textWith(2 * QUOTE_WINDOW + 5_000, [
          [QUOTE_WINDOW - lead.length, lead + " ".repeat(at - QUOTE_WINDOW)],
          [at, words],
        ]);
        both(text, `${lead} ${quote}`, options);
      }
    }
  });

  // protects=a quote with an ellipsis whose parts stand further apart than any window's overlap is found part by part, as findQuote finds it (#4392); fails_when=its second part is looked for only near the first
  it("finds the parts of a quote with an ellipsis however far apart they stand", () => {
    const first = "the north garden opened its gates in the spring";
    const second = "and the south garden closed them in the winter";
    const text = textWith(4 * QUOTE_WINDOW, [
      [QUOTE_WINDOW - 20, first],
      [3 * QUOTE_WINDOW + 7, second],
      [3 * QUOTE_WINDOW + 900, first],
      [3 * QUOTE_WINDOW + 2_000, second],
    ]);
    const quote = `${first} ... ${second}`;
    const found = both(text, quote);
    expect(found?.map((range) => range.start)).toEqual([QUOTE_WINDOW - 20, 3 * QUOTE_WINDOW + 7]);
    // The first chain refused: the next, as findNeedle tries them.
    both(text, quote, { acceptMatch: refusing([QUOTE_WINDOW - 20]) });
  });

  // protects=a quote standing twice is found at its first place in the whole text, across a window's overlap too, and a refused place is a place in the whole text (#4392); fails_when=the second place is taken, or a refused start is read as a window's own offset
  it("finds a quote that stands twice at its first place, and the next once that is refused", () => {
    const quote = "the river bank past the mill race";
    const twice = [QUOTE_WINDOW - 10, 2 * QUOTE_WINDOW + 3];
    const text = textWith(3 * QUOTE_WINDOW, [
      [twice[0] as number, quote],
      [twice[1] as number, quote],
    ]);
    expect(both(text, quote)?.[0]?.start).toBe(twice[0]);
    const refused = { acceptMatch: refusing([twice[0] as number]) };
    expect(both(text, quote, refused)?.[0]?.start).toBe(twice[1]);
    expect(both(text, quote, { acceptMatch: refusing(twice) })).toBeNull();
  });

  // protects=whether a text lost its f-ligatures is counted over the whole text, a stretch at a time, never from one window (#4392); fails_when=counts of stretches don't add up to the whole text's
  it("counts a text's ligatures in stretches as in one", () => {
    const random = seeded(7);
    for (const shape of ["english", "pdf", "mixed"] as const) {
      const text = `${madeText(shape, 200_000, random.int(1_000))}f`;
      const whole = ligatureCounts(text);
      for (let round = 0; round < 20; round += 1) {
        const cuts = [
          0,
          ...Array.from({ length: 5 }, () => random.int(text.length)),
          text.length,
        ].sort((a, b) => a - b);
        const sum = { before: 0, ligatures: 0 };
        for (let index = 1; index < cuts.length; index += 1) {
          const each = ligatureCounts(text, cuts[index - 1], cuts[index]);
          sum.before += each.before;
          sum.ligatures += each.ligatures;
        }
        expect(sum).toEqual(whole);
      }
    }
    // An "f" just before a cut is counted with the letter after it.
    const fi = "fi".repeat(10);
    expect(ligatureCounts(fi, 0, 9)).toEqual({ before: 5, ligatures: 5 });
    expect(lostLigatures(fi)).toBe(false);
  });

  // protects=a very long quote, and one as long as the Document, is found as findQuote finds it (#4392); fails_when=a window too short for it misses it
  it("finds a very long quote, and one as long as the text", () => {
    const text = madeText("mixed", 3 * QUOTE_WINDOW, 11);
    for (const [from, length] of [
      [QUOTE_WINDOW - 7_000, 20_000],
      [5, 2 * QUOTE_WINDOW + 3],
      [0, text.length],
    ] as const) {
      const quote = text.slice(from, from + length);
      expect(both(text, quote)).not.toBeNull();
      both(text, `${quote.slice(0, 200)} ... ${quote.slice(-200)}`);
    }
  });

  // protects=on made texts of English, Chinese and a PDF's text, and their quotes as models change them, both searches find the same places (#4392); fails_when=any quote is found at another place or not at all
  it("finds what the whole search finds, quote for quote, on made texts", {
    timeout: 240_000,
  }, () => {
    const differ: string[] = [];
    let searched = 0;
    for (const [shape, seed, length, count] of [
      ["english", 1, 90_000, 150],
      ["chinese", 2, 90_000, 150],
      ["pdf", 3, 90_000, 150],
      ["mixed", 4, 90_000, 150],
      ["mixed", 5, 250_000, 8],
    ] as const) {
      const text = madeText(shape, length, seed);
      expect(text.length).toBeGreaterThan(WHOLE_TEXT);
      const random = seeded(seed * 97);
      // By their options, all of one search before the other: the units each reads stay kept.
      const byOptions = new Map<string, { quote: string; options: MatchOptions }[]>();
      for (let n = 0; n < count; n += 1) {
        const near = random.next() < 0.5 ? QUOTE_WINDOW * (1 + random.int(4)) : undefined;
        const quote = madeQuote(text, random, near);
        const options = madeOptions(random);
        const key = JSON.stringify(options);
        byOptions.set(key, [...(byOptions.get(key) ?? []), { quote, options }]);
      }
      for (const searches of byOptions.values()) {
        const wholes = searches.map(({ quote, options }) => findQuote(text, quote, options));
        const refused = searches.flatMap(({ quote, options }, index) => {
          const start = wholes[index]?.[0]?.start;
          return start === undefined
            ? []
            : [{ quote, options: { ...options, acceptMatch: refusing([start]) } }];
        });
        const all = [...searches, ...refused];
        const expected = [
          ...wholes,
          ...refused.map(({ quote, options }) => findQuote(text, quote, options)),
        ];
        all.forEach(({ quote, options }, index) => {
          searched += 1;
          const got = windowed(text, quote, options);
          if (JSON.stringify(got) !== JSON.stringify(expected[index])) {
            differ.push(
              JSON.stringify({
                shape,
                quote: quote.slice(0, 80),
                options,
                whole: expected[index],
                got,
              }),
            );
          }
        });
      }
    }
    for (const line of differ) console.log(`[quote-windows-differ] ${line}`);
    console.log(`[quote-windows] ${JSON.stringify({ searched, differ: differ.length })}`);
    expect(differ).toEqual([]);
  });

  // protects=a quote that must stand once is found a window at a time as findQuote finds it: its place, or none when it stands twice, an ellipsis's parts too (#4595); fails_when=a quote standing twice is taken at its first place
  it("finds a quote that must stand once as findQuote does", { timeout: 240_000 }, () => {
    const quote = "the river bank past the mill race";
    const once = textWith(3 * QUOTE_WINDOW, [[2 * QUOTE_WINDOW + 3, quote]]);
    expect(both(once, quote, { unique: true })?.[0]?.start).toBe(2 * QUOTE_WINDOW + 3);
    const twice = textWith(3 * QUOTE_WINDOW, [
      [QUOTE_WINDOW - 10, quote],
      [2 * QUOTE_WINDOW + 3, quote],
    ]);
    expect(both(twice, quote, { unique: true })).toBeNull();
    const first = "the north garden opened its gates in the spring";
    const second = "and the south garden closed them in the winter";
    for (const placed of [
      [
        [QUOTE_WINDOW - 20, first],
        [3 * QUOTE_WINDOW + 7, second],
      ],
      [
        [QUOTE_WINDOW - 20, first],
        [2 * QUOTE_WINDOW, second],
        [3 * QUOTE_WINDOW + 7, second],
      ],
      [
        [QUOTE_WINDOW - 20, first],
        [2 * QUOTE_WINDOW, first],
        [3 * QUOTE_WINDOW + 7, second],
      ],
    ] as const) {
      both(textWith(4 * QUOTE_WINDOW, placed), `${first} ... ${second}`, { unique: true });
    }
    const random = seeded(31);
    for (const [shape, seed] of [
      ["english", 6],
      ["chinese", 7],
      ["pdf", 8],
      ["mixed", 9],
    ] as const) {
      const text = madeText(shape, 90_000, seed);
      for (let n = 0; n < 40; n += 1) {
        const options = { ...madeOptions(random), unique: true };
        both(text, madeQuote(text, random), options);
      }
    }
  });

  // protects=a quote looked for near a place is found at a place the whole text holds, its first when that is there, and another place before it is passed over (#4595); fails_when=a window near the place finds what the whole text doesn't hold there
  it("finds a quote near a place as the whole text holds it there", { timeout: 240_000 }, () => {
    const quote = "the river bank past the mill race";
    const text = textWith(4 * QUOTE_WINDOW, [
      [5_000, quote],
      [3 * QUOTE_WINDOW + 11, quote],
    ]);
    const near = { start: 3 * QUOTE_WINDOW - 2_000, end: 3 * QUOTE_WINDOW + 2_000 };
    expect(windowed(text, quote, {}, near)?.[0]?.start).toBe(3 * QUOTE_WINDOW + 11);
    expect(windowed(text, quote)?.[0]?.start).toBe(5_000);
    expect(windowed(text, "the river bank past the mill pond", {}, near)).toBeNull();
    const random = seeded(43);
    let compared = 0;
    for (const [shape, seed] of [
      ["english", 12],
      ["pdf", 13],
      ["mixed", 14],
    ] as const) {
      const made = madeText(shape, 150_000, seed);
      for (let n = 0; n < 60; n += 1) {
        const options = madeOptions(random);
        const quote = madeQuote(made, random, QUOTE_WINDOW * (1 + random.int(4)));
        const whole = findQuote(made, quote, options);
        const first = whole?.[0];
        const last = whole?.at(-1);
        if (!first || !last) continue;
        const around = { start: first.start - 50, end: last.end + 50 };
        expect(windowed(made, quote, options, around), quote).toEqual(whole);
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(60);
  });
});
