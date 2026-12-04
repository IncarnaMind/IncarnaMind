/**
 * Writes src/core/documents/commonCharacters.ts, the character frequencies a text file's
 * encoding is told by (#4032): `node scripts/commonCharacters.ts <folder>`, the folder
 * Unihan.zip of https://www.unicode.org/Public/UCD/latest/ucd/ unpacks to.
 *
 * - Han characters by how often modern Chinese uses them: kHanyuPinlu's counts, from
 *   《现代汉语频率词典》, summed over each character's readings. Unihan gives them for the
 *   simplified and the traditional form both.
 * - kJoyoKanji: Japan's 2,136 kanji for general use, by how often Chinese uses each, or its
 *   traditional form (kJapaneseOldVariant): Unihan has no Japanese counts.
 * - Hangul syllables by how often Chinese uses the characters they read (kHangul): Korean's
 *   Sino-Korean words, from Unihan's counts again.
 * - The Hangul syllables Korean uses most: the hundred chardet's EUC-KR detector counts, as
 *   ICU's charset detector, where they come from, has them.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Where the counts change from one rank to the next, for the generated file's buckets. */
const BUCKET_ENDS = [10, 20, 50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 2500, 3000];
const KANJI_BUCKET_ENDS = [50, 100, 200, 300, 500, 750, 1000, 1500];
const HANGUL_BUCKET_ENDS = [10, 20, 50, 100, 200, 300, 400];

interface Unihan {
  version: string;
  fields: Map<string, Map<string, string>>;
}

function readUnihan(folder: string): Unihan {
  const fields = new Map<string, Map<string, string>>();
  let version = "";
  for (const file of ["Unihan_Readings.txt", "Unihan_OtherMappings.txt", "Unihan_Variants.txt"]) {
    for (const line of readFileSync(join(folder, file), "utf8").split("\n")) {
      version ||= /^# Unicode Version (\S+)/.exec(line)?.[1] ?? "";
      if (!line.startsWith("U+")) continue;
      const [point = "", key = "", value = ""] = line.split("\t");
      const char = fromPoint(point);
      const values = fields.get(key) ?? new Map<string, string>();
      values.set(char, value);
      fields.set(key, values);
    }
  }
  return { version, fields };
}

/** Each character's kHanyuPinlu count, summed over its readings. */
function hanCounts(unihan: Unihan): Map<string, number> {
  return new Map(
    [...(unihan.fields.get("kHanyuPinlu") ?? [])].map(([char, value]) => [
      char,
      [...value.matchAll(/\((\d+)\)/g)].reduce((sum, match) => sum + Number(match[1]), 0),
    ]),
  );
}

/**
 * The characters, most counted first, with each run's share of `total`: the runs end at `ends`
 * and at the last character counted.
 */
function ranked(
  counts: Map<string, number>,
  bucketEnds: number[],
  total: number,
): { chars: string[]; ends: number[]; shares: number[] } {
  const counted = [...counts]
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const ends = [...bucketEnds.filter((end) => end < counted.length), counted.length];
  const shares = ends.map((end, index) => {
    const start = index === 0 ? 0 : (ends[index - 1] as number);
    return counted.slice(start, end).reduce((sum, [, count]) => sum + count, 0) / total;
  });
  return { chars: counted.map(([char]) => char), ends, shares };
}

function hanByFrequency(counts: Map<string, number>) {
  // Unihan counts a character under its simplified and its traditional form both: shares are
  // of the simplified forms' total, GB2312's, so a text in either form sums to about one.
  const simplified = gb2312();
  const total = [...counts].reduce((sum, [char, count]) => sum + (simplified.has(char) ? count : 0), 0);
  return ranked(counts, BUCKET_ENDS, total);
}

function joyoByFrequency(unihan: Unihan, counts: Map<string, number>) {
  const old = unihan.fields.get("kJapaneseOldVariant") ?? new Map<string, string>();
  const joyo = new Map(
    joyoKanji(unihan).map((kanji) => {
      const forms = [kanji, ...(old.get(kanji) ?? "").split(" ").filter(Boolean).map(fromPoint)];
      return [kanji, Math.max(...forms.map((form) => counts.get(form) ?? 0))];
    }),
  );
  const total = [...joyo.values()].reduce((sum, count) => sum + count, 0);
  return ranked(joyo, KANJI_BUCKET_ENDS, total);
}

function hangulByHanja(unihan: Unihan, counts: Map<string, number>) {
  const syllables = new Map<string, number>();
  for (const [char, value] of unihan.fields.get("kHangul") ?? []) {
    const readings = value.split(" ").map((reading) => reading.split(":")[0] ?? "");
    for (const reading of readings) {
      syllables.set(reading, (syllables.get(reading) ?? 0) + (counts.get(char) ?? 0) / readings.length);
    }
  }
  const total = [...syllables.values()].reduce((sum, count) => sum + count, 0);
  return ranked(syllables, HANGUL_BUCKET_ENDS, total);
}

const fromPoint = (point: string) => String.fromCodePoint(Number.parseInt(point.slice(2), 16));

function gb2312(): Set<string> {
  const bytes: number[] = [];
  for (let lead = 0xb0; lead <= 0xf7; lead++) {
    for (let trail = 0xa1; trail <= 0xfe; trail++) bytes.push(lead, trail);
  }
  return new Set(new TextDecoder("gb18030").decode(new Uint8Array(bytes)));
}

function joyoKanji(unihan: Unihan): string[] {
  // A kJoyoKanji value of a code point names the character a variant stands for; years are the list's own.
  return [...(unihan.fields.get("kJoyoKanji") ?? [])]
    .filter(([, value]) => !value.startsWith("U+"))
    .map(([char]) => char)
    .sort();
}

/** The Hangul syllables chardet's EUC-KR detector counts as Korean's most common. */
export function commonHangul(): string {
  const require = createRequire(import.meta.url);
  const { euc_kr } = require("chardet/lib/encoding/mbcs.js") as {
    euc_kr: new () => { commonChars: number[] };
  };
  const decoder = new TextDecoder("euc-kr");
  return new euc_kr().commonChars
    .map((code) => decoder.decode(new Uint8Array([code >> 8, code & 0xff])))
    .join("");
}

const lines = (chars: string[]): string =>
  Array.from({ length: Math.ceil(chars.length / 64) }, (_, at) =>
    `  "${chars.slice(at * 64, at * 64 + 64).join("")}",`,
  ).join("\n");

const runs = (ends: number[], shares: number[]): string =>
  ends.map((end, index) => `  [${end}, ${(shares[index] as number).toPrecision(4)}],`).join("\n");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2];
  if (!folder) throw new Error("Give the folder Unihan.zip unpacks to.");
  const unihan = readUnihan(folder);
  const counts = hanCounts(unihan);
  const han = hanByFrequency(counts);
  const joyo = joyoByFrequency(unihan, counts);
  const hangul = hangulByHanja(unihan, counts);
  writeFileSync(
    join(root, "src", "core", "documents", "commonCharacters.ts"),
    `/**
 * How often Chinese, Japanese and Korean text uses its characters, for telling a text file's
 * encoding (#4032). Generated by scripts/commonCharacters.ts from the Unicode Han Database
 * (Unihan) of Unicode ${unihan.version}, under the Unicode License v3 (resources/notices/unicode.txt), and
 * from chardet. Don't edit it by hand.
 */

/** A list's runs: where each ends, and its characters' share of the text they were counted in. */
export type Runs = readonly (readonly [end: number, share: number])[];

/**
 * ${han.chars.length} Han characters, the most used in modern Chinese first: kHanyuPinlu's counts, from
 * 《现代汉语频率词典》, simplified and traditional forms both.
 */
export const HAN_BY_FREQUENCY = [
${lines(han.chars)}
].join("");

/** HAN_BY_FREQUENCY's runs: a run holds both forms of a character, each counted as the whole. */
export const HAN_SHARES: Runs = [
${runs(han.ends, han.shares)}
];

/**
 * Japan's ${joyo.chars.length} kanji for general use (kJoyoKanji) that Chinese uses, the most used
 * first, by the counts of HAN_BY_FREQUENCY for the kanji or its traditional form.
 */
export const JOYO_BY_FREQUENCY = [
${lines(joyo.chars)}
].join("");

export const JOYO_SHARES: Runs = [
${runs(joyo.ends, joyo.shares)}
];

/** All ${joyoKanji(unihan).length} kanji for general use. */
export const JOYO_KANJI = [
${lines(joyoKanji(unihan))}
].join("");

/**
 * ${hangul.chars.length} Hangul syllables, the most used first, by the counts of HAN_BY_FREQUENCY
 * for the characters each reads (kHangul): the syllables of Korean's Sino-Korean words.
 */
export const HANGUL_BY_HANJA = [
${lines(hangul.chars)}
].join("");

export const HANGUL_SHARES: Runs = [
${runs(hangul.ends, hangul.shares)}
];

/** The hundred Hangul syllables Korean uses most, as chardet's EUC-KR detector counts them. */
export const COMMON_HANGUL = "${commonHangul()}";
`,
  );
  console.log(
    `${han.chars.length} Han characters, ${joyo.chars.length} kanji, ${hangul.chars.length} syllables, Unicode ${unihan.version}`,
  );
}
