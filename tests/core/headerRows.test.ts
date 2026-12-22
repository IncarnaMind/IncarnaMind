import { expect, test } from "vitest";
import { distinctStatements, type HeaderRead, readHeader } from "../../src/shared/figures";
import { readHeaderOver, readHeaderRow } from "../../src/shared/headerRows";

/** Pieces of headings and cells whose units, brackets and line ends could reach into each other. */
const PIECES = [
  ..."收入 北京 （万元） (£m) 万元 人民币百万 单位： 单位：万元 编制单位： 千 万 元 宝 吨位 吨标准煤 公司".split(
    " ",
  ),
  ..."( （ ) ） (3) $ £ € USD TEUR % (%) 1,234 5 Port inter- thou- sand 2025 2024 本期 上期".split(
    " ",
  ),
  ..."| ｜ 、 ， kg m bn (bn) 以千元列示 所 以 ¥ 元） 除每股外 dollars 港币千元 港币 币种： ½ ① '000 000s".split(
    " ",
  ),
  ...[
    "in thousands",
    "in millions of tonnes",
    "thousand tonnes",
    "Unit:",
    "(in £",
    "USD k",
    "Mio. €",
  ],
  ...[
    "except share counts",
    "per cent",
    "100million USD",
    "of New Taiwan dollars",
    "\t",
    "\n",
    " ",
  ],
];

function randomFrom(seed: number): () => number {
  let at = seed;
  return () => {
    at = (at + 0x6d2b79f5) | 0;
    let mixed = Math.imul(at ^ (at >>> 15), 1 | at);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const stated = ({ statements, periodColumns }: HeaderRead) => ({
  statements: distinctStatements(statements).map(
    ({ exponent, scaleWord, unit, unplacedCurrency }) => [
      exponent,
      scaleWord,
      unit,
      unplacedCurrency,
    ],
  ),
  periodColumns,
});

test("a heading over a row read once states what the two read together state", () => {
  const random = randomFrom(4972);
  const words = (most: number) =>
    Array.from(
      { length: Math.floor(random() * (most + 1)) },
      () => PIECES[Math.floor(random() * PIECES.length)] + (random() < 0.4 ? " " : ""),
    ).join("");
  const contexts = [{}, { language: "zh" }, { language: "en-GB" }, { language: "zh-TW" }];
  let statedOnes = 0;
  for (let index = 0; index < 8_000; index++) {
    const context = contexts[index % contexts.length];
    const heading = words(3);
    const cells = Array.from({ length: 1 + Math.floor(random() * 5) }, () => words(2)).join(" | ");
    const row = [random() < 0.2 ? words(2) : "", cells].filter(Boolean).join("\n");
    const together = stated(readHeader([heading, row].filter(Boolean).join("\n"), context));
    if (together.statements.length > 0) statedOnes++;
    expect(
      stated(readHeaderOver(heading, readHeaderRow(row, context), context)),
      JSON.stringify([heading, row]),
    ).toEqual(together);
  }
  expect(statedOnes).toBeGreaterThan(2_000);
});
