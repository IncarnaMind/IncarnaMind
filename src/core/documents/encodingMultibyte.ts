/**
 * Tier B multibyte candidate scoring and damaged-GBK detection (#4032). Pure, with no Node
 * imports: processing and the Document viewer share it.
 */
import {
  COMMON_HANGUL,
  HAN_BY_FREQUENCY,
  HAN_SHARES,
  HANGUL_BY_HANJA,
  HANGUL_SHARES,
  JOYO_BY_FREQUENCY,
  JOYO_KANJI,
  JOYO_SHARES,
  type Runs,
} from "./commonCharacters";
import { decodedStrictly, isDamageCode } from "./encodingUtf8";

export interface MultibyteReading {
  encoding: string;
  sample: string;
  likelihood: number;
  bits: number;
  hasFullWidth: boolean;
  cjkCount: number;
}

const MULTIBYTE = ["shift_jis", "utf-16le", "utf-16be"] as const;
const UTF16 = ["utf-16le", "utf-16be"] as const;

export const DAMAGED_GB_MIN_HAN = 3;
export const DAMAGED_GB_MIN_BITS = 8;

const UNASSIGNED = /\p{Cn}/u;

const isHan = (code: number) =>
  (code >= 0x3400 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff) || code >= 0x20000;
const isKana = (code: number) => code >= 0x3041 && code <= 0x30ff;
const isHangul = (code: number) => code >= 0xac00 && code <= 0xd7a3;
const isAsciiLetterCode = (code: number) =>
  (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
const isAsciiLetter = (char: string | undefined) =>
  char !== undefined && char.length === 1 && isAsciiLetterCode(char.charCodeAt(0));

const isNeutralBlock = (code: number) =>
  (code >= 0x2000 && code <= 0x27bf) ||
  (code >= 0x3000 && code <= 0x303f) ||
  (code >= 0xff00 && code <= 0xffef);

const GB18030_REPERTOIRE_BITS = Math.log2(7445);

function scoreGbSegment(slice: Uint8Array): { han: number; bits: number } {
  const text = new TextDecoder("gb18030").decode(slice);
  let han = 0;
  let bits = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) continue;
    if (code === 0xfffd || isDamageCode(code) || UNASSIGNED.test(char)) {
      bits -= 4;
      continue;
    }
    if (isHan(code)) {
      han++;
      bits += Math.log2(hanShare(char, "zh-Hans")) + GB18030_REPERTOIRE_BITS;
    } else if (isNeutralBlock(code)) {
      bits += 1;
    } else {
      bits -= 2;
    }
  }
  return { han, bits };
}

/**
 * Recognises a damaged GBK/GB18030 file (one bad byte, or cut mid-character) in Tier B so it reads
 * as GB18030 with U+FFFD, flagged, instead of falling to a single-byte reading of Chinese (#4032).
 * Scores each high-byte run at both byte alignments so a single corrupted byte shifting one line's
 * 2-byte phase does not hide the Chinese characters on that line.
 */
export function isDamagedGb18030(sample: Uint8Array): boolean {
  let totalHan = 0;
  let totalBits = 0;
  let start = 0;
  const finish = (end: number) => {
    if (end <= start) return;
    const seg = sample.subarray(start, end);
    let hasHigh = false;
    for (let k = 0; k < seg.length; k++) {
      if ((seg[k] as number) >= 0x80) {
        hasHigh = true;
        break;
      }
    }
    if (!hasHigh) return;
    let best = scoreGbSegment(seg);
    if (seg.length > 2) {
      const shifted = scoreGbSegment(seg.subarray(1));
      if (shifted.bits - 4 > best.bits) best = { han: shifted.han, bits: shifted.bits - 4 };
    }
    totalHan += best.han;
    totalBits += best.bits;
  };
  for (let i = 0; i < sample.length; i++) {
    const byte = sample[i] as number;
    if (byte < 0x40 || byte === 0x7f || byte === 0xff) {
      finish(i);
      if (byte === 0xff) totalBits -= 4;
      start = i + 1;
    }
  }
  finish(sample.length);
  return totalHan >= DAMAGED_GB_MIN_HAN && totalBits >= DAMAGED_GB_MIN_BITS;
}

/** Scores all strict-valid Tier B multibyte encodings on `sample`. */
export function scoreMultibyte(
  sample: Uint8Array,
  whole: boolean,
  encodings: readonly string[] = MULTIBYTE,
): MultibyteReading[] {
  const readings: MultibyteReading[] = [];
  for (const encoding of encodings) {
    const text = decodedStrictly(encoding, sample, whole);
    if (text === null) continue;
    if (readings.some((known) => known.sample === text)) continue;
    const weighedResult = weighed(encoding, text);
    if (Number.isFinite(weighedResult.likelihood)) {
      readings.push({
        encoding,
        sample: text,
        ...weighedResult,
      });
    }
  }
  return readings;
}

/** Scores unmarked UTF-16LE and UTF-16BE on even-length bytes containing zero bytes. */
export const scoreUtf16 = (sample: Uint8Array, whole: boolean): MultibyteReading[] =>
  scoreMultibyte(sample, whole, UTF16);

type Language = "zh-Hans" | "zh-Hant" | "ja" | "ko";

const LANGUAGES: Readonly<Record<string, readonly Language[]>> = {
  shift_jis: ["ja"],
  "utf-16le": ["zh-Hans", "zh-Hant", "ja", "ko"],
  "utf-16be": ["zh-Hans", "zh-Hant", "ja", "ko"],
};

const REPERTOIRE_BITS: Readonly<Record<string, number>> = {
  shift_jis: Math.log2(6879),
  "utf-16le": Math.log2(63_000),
  "utf-16be": Math.log2(63_000),
};

const ASCII_BITS = -6;

const SHARES = {
  han: 0.85,
  hanListed: 0.7,
  firstLevel: 0.995,
  secondLevel: 0.004,
  otherHan: 0.001 / 20_000,
  kanji: 0.4,
  kanjiListed: 0.5,
  joyo: 0.97 / 2136,
  jisFirstLevel: 0.025 / 1030,
  otherKanji: 0.005 / 3400,
  hiragana: 0.4 / 86,
  katakana: 0.08 / 96,
  halfWidthKana: 0.05 / 63,
  hangul: 0.95,
  commonHangul: 0.45 / 100,
  hangulListed: 0.35,
  ksHangul: 0.2,
  hanja: 0.005 / 4888,
  punctuation: 0.005,
  fullWidthAscii: 1e-4,
  symbol: 1e-5,
  foreign: 1e-6,
  never: 1e-8,
};

function weighed(
  encoding: string,
  text: string,
): {
  likelihood: number;
  bits: number;
  hasFullWidth: boolean;
  cjkCount: number;
} {
  const chars = [...text];
  const utf16 = encoding.startsWith("utf-16");
  let hasFullWidth = false;
  let cjkCount = 0;
  for (const char of chars) {
    const code = char.codePointAt(0) ?? 0;
    if (isHan(code) || isKana(code) || isHangul(code)) {
      hasFullWidth = true;
      cjkCount++;
    } else if (code >= 0xff61 && code <= 0xff9f) {
      cjkCount++;
    }
  }

  let likelihood = Number.NEGATIVE_INFINITY;
  let beyondTwoByte = 0;
  let halfCount = 0;
  let asciiCount = 0;

  for (const language of LANGUAGES[encoding] ?? []) {
    let sum = 0;
    beyondTwoByte = 0;
    halfCount = 0;
    asciiCount = 0;
    for (let at = 0; at < chars.length && sum > Number.NEGATIVE_INFINITY; at++) {
      const char = chars[at] as string;
      const code = char.codePointAt(0) ?? 0;
      if (code < 0x80) {
        asciiCount++;
        sum += ASCII_BITS;
        continue;
      }
      if (code >= 0xff61 && code <= 0xff9f) {
        halfCount++;
        if (isAsciiLetter(chars[at - 1]) || isAsciiLetter(chars[at + 1])) {
          sum = Number.NEGATIVE_INFINITY;
          break;
        }
        const halfShare = !hasFullWidth ? 0.8 / 63 : SHARES.halfWidthKana;
        sum += Math.log2(language === "ja" ? halfShare : SHARES.never);
        continue;
      }
      beyondTwoByte++;
      sum += charLikelihood(char, code, language, utf16);
    }
    likelihood = Math.max(likelihood, sum);
  }

  const ascii = asciiCount * ASCII_BITS;
  const randomBits = beyondTwoByte * (REPERTOIRE_BITS[encoding] ?? 16) + halfCount * Math.log2(128);
  return {
    likelihood,
    bits: likelihood - ascii + randomBits,
    hasFullWidth,
    cjkCount,
  };
}

function charLikelihood(char: string, code: number, language: Language, utf16: boolean): number {
  if (isDamageCode(code) || UNASSIGNED.test(char)) return Number.NEGATIVE_INFINITY;
  if (isHan(code)) {
    if (language === "zh-Hans" || language === "zh-Hant")
      return Math.log2(hanShare(char, language));
    if (language === "ja") return Math.log2(kanjiShare(char));
    return Math.log2(SHARES.hanja);
  }
  if (isKana(code)) {
    const share = code < 0x30a0 ? SHARES.hiragana : SHARES.katakana;
    if (language === "ja") return Math.log2(share);
    if (language === "zh-Hans" || language === "zh-Hant") {
      return Math.log2(code < 0x30a0 ? SHARES.foreign : share);
    }
    return Math.log2(SHARES.foreign);
  }
  if (isHangul(code)) return Math.log2(language === "ko" ? hangulShare(char) : SHARES.never);
  if (isNeutralBlock(code)) {
    if ((code >= 0xff10 && code <= 0xff19) || (code >= 0xff21 && code <= 0xff5a)) {
      return Math.log2(SHARES.fullWidthAscii);
    }
    return Math.log2(SHARES.punctuation);
  }
  if (code >= 0x2000 && code <= 0x2bff) return Math.log2(SHARES.symbol);
  if (utf16) return Number.NEGATIVE_INFINITY;
  return Math.log2(SHARES.foreign);
}

function hanShare(char: string, language: "zh-Hans" | "zh-Hant"): number {
  const [first, second] = levels(language);
  const standard = first.has(char)
    ? SHARES.firstLevel / first.size
    : second.has(char)
      ? SHARES.secondLevel / second.size
      : SHARES.otherHan;
  const listed = listedShare(char, HAN_BY_FREQUENCY, HAN_SHARES);
  return SHARES.han * (SHARES.hanListed * listed + (1 - SHARES.hanListed) * standard);
}

function kanjiShare(char: string): number {
  const standard = joyo().has(char)
    ? SHARES.joyo
    : jisFirstLevel().has(char)
      ? SHARES.jisFirstLevel
      : SHARES.otherKanji;
  const listed = listedShare(char, JOYO_BY_FREQUENCY, JOYO_SHARES);
  return SHARES.kanji * (SHARES.kanjiListed * listed + (1 - SHARES.kanjiListed) * standard);
}

function hangulShare(char: string): number {
  const listed = SHARES.hangulListed * listedShare(char, HANGUL_BY_HANJA, HANGUL_SHARES);
  const common = COMMON_HANGUL.includes(char) ? SHARES.commonHangul : 0;
  const standard = SHARES.ksHangul * (ksHangul().get(char) ?? 0);
  return SHARES.hangul * Math.max(common + listed + standard, SHARES.never);
}

function syllableShares(syllables: Set<string>): Map<string, number> {
  const letters = [new Map<number, number>(), new Map<number, number>(), new Map<number, number>()];
  const parts = (syllable: string) => {
    const index = (syllable.codePointAt(0) ?? 0) - 0xac00;
    return [Math.floor(index / 588), Math.floor(index / 28) % 21, index % 28];
  };
  const count = (syllable: string, weight: number) =>
    parts(syllable).forEach((part, at) => {
      letters[at]?.set(part, (letters[at]?.get(part) ?? 0) + weight);
    });
  for (const syllable of COMMON_HANGUL) count(syllable, SHARES.commonHangul);
  for (const syllable of HANGUL_BY_HANJA) {
    count(syllable, SHARES.hangulListed * listedShare(syllable, HANGUL_BY_HANJA, HANGUL_SHARES));
  }
  const unseen = 0.002;
  const weights = new Map(
    [...syllables].map((syllable) => [
      syllable,
      parts(syllable).reduce(
        (product, part, at) => product * ((letters[at]?.get(part) ?? 0) + unseen),
        1,
      ),
    ]),
  );
  const total = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
  return new Map([...weights].map(([syllable, weight]) => [syllable, weight / total]));
}

function listedShare(char: string, list: string, runs: Runs): number {
  const rank = ranking(list).get(char);
  if (rank === undefined) return 0;
  let start = 0;
  for (const [end, share] of runs) {
    if (rank < end) return share / (end - start);
    start = end;
  }
  return 0;
}

const rankings = new Map<string, Map<string, number>>();
function ranking(list: string): Map<string, number> {
  let known = rankings.get(list);
  if (!known) {
    known = new Map([...list].map((char, rank) => [char, rank]));
    rankings.set(list, known);
  }
  return known;
}

let joyoSet: Set<string> | undefined;
function joyo(): Set<string> {
  joyoSet ??= new Set(JOYO_KANJI);
  return joyoSet;
}

function rows(encoding: string, first: number, last: number, trails = [[0xa1, 0xfe]]): Set<string> {
  const bytes: number[] = [];
  for (let lead = first; lead <= last; lead++) {
    for (const [from = 0, to = 0] of trails) {
      for (let trail = from; trail <= to; trail++) bytes.push(lead, trail);
    }
  }
  const chars = new Set(new TextDecoder(encoding).decode(new Uint8Array(bytes)));
  chars.delete("\ufffd");
  return chars;
}

const BIG5_TRAILS = [
  [0x40, 0x7e],
  [0xa1, 0xfe],
];
const standardLevels = new Map<string, [Set<string>, Set<string>]>();
function levels(language: "zh-Hans" | "zh-Hant"): [Set<string>, Set<string>] {
  let known = standardLevels.get(language);
  if (!known) {
    known =
      language === "zh-Hans"
        ? [rows("gb18030", 0xb0, 0xd7), rows("gb18030", 0xd8, 0xf7)]
        : [rows("big5", 0xa4, 0xc6, BIG5_TRAILS), rows("big5", 0xc9, 0xf9, BIG5_TRAILS)];
    standardLevels.set(language, known);
  }
  return known;
}

let jisLevel1: Set<string> | undefined;
function jisFirstLevel(): Set<string> {
  jisLevel1 ??= rows("euc-jp", 0xb0, 0xcf);
  return jisLevel1;
}

let ksSyllables: Map<string, number> | undefined;
function ksHangul(): Map<string, number> {
  ksSyllables ??= syllableShares(rows("euc-kr", 0xb0, 0xc8));
  return ksSyllables;
}
