/** Which figures of a picture in a file are to be compared with it, before a check rests on one (#5038). */
import { describe, expect, test } from "vitest";
import type { RecognizedLine } from "../../src/core/adapters";
import { wordsOf } from "../../src/core/documents/pictures/pictureWords";

const SIZE = { width: 1_000, height: 600 };
type Drawn = [text: string, left: number, middle: number];

/** What is kept of a picture of `lines`, each read with full confidence. */
function readOn(
  lines: readonly Drawn[],
  { height = 40, ownPixels = 600_000, beside = "" } = {},
): ReturnType<typeof wordsOf> {
  const read: RecognizedLine[] = lines.map(([text, left, middle]) => {
    const [top, bottom] = [middle - height / 2, middle + height / 2];
    const right = left + text.length * height * 0.5;
    return {
      text,
      quad: [
        [left, top],
        [right, top],
        [right, bottom],
        [left, bottom],
      ],
      confidence: 0.99,
      characters: [...text].map((character, at) => ({ text: character, confidence: 0.99, at })),
    };
  });
  return wordsOf(
    { unit: 1, source: "image1.png", place: null, ownPixels },
    { lines: read, ...SIZE },
    "reader",
    beside,
  );
}

/** The words marked unsure on it. */
function unsureOf(...picture: Parameters<typeof readOn>): string[] {
  const words = readOn(...picture);
  return words.unsure.map(([from, to]) => words.text.slice(from, to));
}

describe("a row of a picture", () => {
  test.each([
    [
      "Visitors",
      ["1,180", "1,420", "1,655"],
      ["2023", "2024", "2025"],
      ["1,655", "1,420", "1,180", "2023", "2024", "2025"],
    ],
    [
      "参观人数",
      ["1,180人", "1,420人", "1,655人"],
      ["2023年", "2024年", "2025年"],
      ["1,655", "1,420", "1,180", "2023", "2024", "2025"],
    ],
  ])(
    "of a chart titled %s has no sure figure: its labels are on other rows",
    (title, values, years, unsure) => {
      const lines = [
        [title, 60, 40],
        ...values.map((value, at): Drawn => [value, 150 + at * 300, 300 - at * 80]),
        ...years.map((year, at): Drawn => [year, 150 + at * 300, 540]),
      ] as Drawn[];
      expect(unsureOf(lines)).toEqual(unsure);
    },
  );

  test.each([
    [
      ["Fee", "Amount"],
      ["Quarterly storage", "$1,240"],
      ["Crane hire", "$315"],
    ],
    [
      ["项目", "金额"],
      ["季度仓储", "1,240元"],
      ["吊车租用", "315元"],
    ],
  ])("of a fee table keeps its figures: %j", (...rows) => {
    const lines = rows.flatMap(([label = "", amount = ""], at): Drawn[] => [
      [label, 60, 60 + at * 90],
      [amount, 650, 60 + at * 90],
    ]);
    expect(unsureOf(lines)).toEqual([]);
  });

  test.each([
    "Adults 1,420",
    "成人 1,420人",
    "Q3 1,420",
    "12 May 2025",
    "42 stores opened in 2024",
  ])("with a word keeps its figures: %s", (text) => {
    expect(unsureOf([[text, 60, 60]])).toEqual([]);
  });

  test.each([
    ["2024  1,420", ["2024", "1,420"]],
    ["1,420人", ["1,420"]],
    ["$1,240", ["$1,240"]],
    ["45%", ["45%"]],
    ["12 km", ["12"]],
    ["3.5 million", ["3.5"]],
    ["462万元", ["462"]],
    ["9分钟", ["9"]],
    ["8 hours", ["8"]],
  ])("with a unit at most has none: %s", (text, unsure) => {
    expect(unsureOf([[text, 60, 60]])).toEqual(unsure);
  });
});

test("the figures of a line lower than 16 of the picture's own pixels are never sure", () => {
  const table: Drawn[] = [
    ["Crane hire", 60, 60],
    ["$315", 650, 60],
  ];
  expect(unsureOf(table, { height: 16 })).toEqual([]);
  expect(unsureOf(table, { height: 15 })).toEqual(["$315"]);
  // Enlarged before it is read, as a small picture is: its own pixels count.
  expect(unsureOf(table, { height: 30, ownPixels: 150_000 })).toEqual(["$315"]);
});

describe("a picture beside the page's own text", () => {
  const kept = (rows: readonly string[], beside: string) =>
    readOn(
      rows.map((text, at): Drawn => [text, 60, 60 + at * 90]),
      { beside },
    ).text;

  test.each([
    [["Crane hire $31"], "Crane hire $315 a day."],
    [["Crane hire 315"], "Crane hire 1,315 a day."],
    [["Crane hire $31"], "Crane hire $31 million a year."],
    [["Crane hire $3"], "Crane hire $3.15 a day."],
    [["Table 1"], "The fees are in Table 15."],
    [["fee"], "A coffee house stands on the quay."],
    [["吊车租用31"], "吊车租用315元。"],
    [["可转让"], "本合同不可转让。"],
    [["Crane hire $315", "Pilotage $88"], "Crane hire $315 a day."],
  ])("is kept where the text has not all of it whole: %j", (rows, beside) => {
    expect(kept(rows, beside)).toBe(rows.join("\n"));
  });

  test.each([
    [["Crane hire $315"], "Crane hire\n$315 a day."],
    [["CRANE HIRE", "$315"], "Crane hire is $315 a day."],
    [["Fees rise (by 3%)", "in spring."], "Fees rise (by 3%) in spring. They fall in autumn."],
    [["港口办公室每年春", "天公布费用。"], "港口办公室每年春天公布费用。"],
    [["fee fee"], "A coffee fee fee is due."],
  ])("is left out where the text says it already: %j", (rows, beside) => {
    expect(kept(rows, beside)).toBe("");
  });

  test("is told from it however much there is to read", () => {
    const row = "quarterly storage fees ".repeat(5).trim();
    const rows = Array.from({ length: 190 }, (_, at): Drawn => [row, 60, 10 + at * 3]);
    const all = rows.map(([text]) => text);
    const text = (beside: string) => readOn(rows, { height: 2, beside }).text;
    expect(text("The page describes a chart.")).toBe(all.join("\n"));
    expect(text(all.join(" "))).toBe("");
  });
});
