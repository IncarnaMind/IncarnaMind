/** Which figures of a picture in a file are to be compared with it, before a check rests on one (#5038). */
import { describe, expect, test } from "vitest";
import type { RecognizedLine } from "../../src/core/adapters";
import { wordsOf } from "../../src/core/documents/pictures/pictureWords";

const SIZE = { width: 1_000, height: 600 };
type Drawn = [text: string, left: number, middle: number];

/** The words marked unsure on a picture of `lines`, each read with full confidence. */
function unsureOf(lines: readonly Drawn[], { height = 40, ownPixels = 600_000 } = {}): string[] {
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
  const words = wordsOf(
    { unit: 1, source: "image1.png", place: null, ownPixels },
    { lines: read, ...SIZE },
    "reader",
    "",
  );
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
