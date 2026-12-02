/**
 * GB18030 self-plausibility gate and multibyte candidate scoring (#4032). Pure, with no Node
 * imports: processing and the Document viewer share it.
 *
 * The swallowed-ASCII-letter rule runs for GB18030 only — never for Big5 or Shift_JIS, whose
 * second bytes include ASCII letters (0x40..0x7E) by design.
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
  halfWidthCount: number;
}

const MULTIBYTE = [
  "gb18030",
  "big5",
  "shift_jis",
  "euc-jp",
  "euc-kr",
  "utf-16le",
  "utf-16be",
] as const;

export const GATE_SEVERE_MIN_HAN = 6;
export const GATE_SEVERE_FLOOR = -16.0;

export const GATE_PROSE_MIN_HAN = 20;
export const GATE_PROSE_FLOOR = -12.8;

export const GATE_MIN_KANA_CJK = 5;
export const GATE_HIRAGANA_SHARE = 0.16;

const UNASSIGNED = /\p{Cn}/u;

const isHan = (code: number) =>
  (code >= 0x3400 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff) || code >= 0x20000;
const isBmpAssignedHan = (code: number) => code >= 0x4e00 && code <= 0x9fa5;
const isHiragana = (code: number) => code >= 0x3041 && code <= 0x309f;
const isKatakana = (code: number) => code >= 0x30a0 && code <= 0x30ff;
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

const isLowerAscii = (char: string | undefined): boolean =>
  char !== undefined && char >= "a" && char <= "z";

const isSandwichedInLatin = (chars: readonly string[], at: number): boolean =>
  isAsciiLetter(chars[at - 1]) &&
  isAsciiLetter(chars[at + 1]) &&
  (isLowerAscii(chars[at - 1]) || isLowerAscii(chars[at + 1]));

const zhHansLogP = new Map<string, number>();
function hanLogP(char: string): number {
  let cached = zhHansLogP.get(char);
  if (cached === undefined) {
    cached = Math.log2(hanShare(char, "zh-Hans"));
    zhHansLogP.set(char, cached);
  }
  return cached;
}

/**
 * Decides whether a strict GB18030 sample is plausible on its own text alone (#4032).
 * Returning false only unlocks scoring rival encodings; it never flags M by itself.
 */
export function gb18030Plausible(text: string, sample: Uint8Array): boolean {
  if (gb18030SwallowedAscii(sample)) return false;

  const [gbL1, gbL2] = levels("zh-Hans");
  const [tradL1] = levels("zh-Hant");
  const chars = [...text];
  let han = 0;
  let extHan = 0;
  let tradHan = 0;
  let hanSevereSum = 0;
  let hanProseSum = 0;
  let hiragana = 0;
  let katakana = 0;

  for (let at = 0; at < chars.length; at++) {
    const char = chars[at] as string;
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) continue;
    if (isBmpAssignedHan(code)) {
      han++;
      const inL1 = gbL1.has(char);
      const inL2 = !inL1 && gbL2.has(char);
      if (!inL1 && !inL2) {
        extHan++;
        if (tradL1.has(char)) tradHan++;
      }
      if (!inL1 && isSandwichedInLatin(chars, at)) return false;
      const logP = hanLogP(char);
      hanSevereSum += Math.max(logP, -18);
      hanProseSum += inL2 ? Math.max(logP, -14.5) : Math.max(logP, -18);
      continue;
    }
    if (isDamageCode(code) || UNASSIGNED.test(char)) return false;
    if (isHan(code)) {
      han++;
      const inL1 = gbL1.has(char);
      const inL2 = !inL1 && gbL2.has(char);
      if (!inL1 && !inL2) {
        extHan++;
        if (tradL1.has(char)) tradHan++;
      }
      if (!inL1 && isSandwichedInLatin(chars, at)) return false;
      const logP = hanLogP(char);
      hanSevereSum += Math.max(logP, -18);
      hanProseSum += inL2 ? Math.max(logP, -14.5) : Math.max(logP, -18);
    } else if (isHiragana(code)) {
      hiragana++;
    } else if (isKatakana(code)) {
      katakana++;
    }
  }

  if (han >= 3 && extHan === han && tradHan * 2 < han) return false;

  const cjk = han + hiragana + katakana;
  if (cjk >= GATE_MIN_KANA_CJK && hiragana >= 1 && hiragana / cjk >= GATE_HIRAGANA_SHARE) {
    return false;
  }

  if (han >= GATE_SEVERE_MIN_HAN && hanSevereSum / han < GATE_SEVERE_FLOOR) {
    return false;
  }
  if (han >= GATE_PROSE_MIN_HAN && hanProseSum / han < GATE_PROSE_FLOOR) {
    return false;
  }

  return true;
}

const isAsciiLowerByte = (b: number | undefined) => b !== undefined && b >= 0x61 && b <= 0x7a;
const isAsciiUpperByte = (b: number | undefined) => b !== undefined && b >= 0x41 && b <= 0x5a;
const isAsciiLetterByte = (b: number | undefined) => isAsciiLowerByte(b) || isAsciiUpperByte(b);

function gb18030SwallowedAscii(sample: Uint8Array): boolean {
  let i = 0;
  let prevAscii: number | undefined;
  while (i < sample.length) {
    const b0 = sample[i] as number;
    if (b0 < 0x80) {
      prevAscii = b0;
      i++;
      continue;
    }
    if (b0 === 0x80) {
      prevAscii = undefined;
      i++;
      continue;
    }
    if (i + 1 >= sample.length) break;
    const b1 = sample[i + 1] as number;
    if (b1 >= 0x30 && b1 <= 0x39) {
      prevAscii = undefined;
      i += 4;
      continue;
    }
    const next = i + 2 < sample.length ? sample[i + 2] : undefined;
    const nextAscii = next !== undefined && next < 0x80 ? next : undefined;
    if (
      (isAsciiLowerByte(b1) && (isAsciiLetterByte(prevAscii) || isAsciiLowerByte(nextAscii))) ||
      (isAsciiUpperByte(b1) && (isAsciiUpperByte(prevAscii) || isAsciiUpperByte(nextAscii)))
    ) {
      return true;
    }
    prevAscii = undefined;
    i += 2;
  }
  return false;
}

/** Scores all strict-valid multibyte encodings on `sample` (only called after the gate fails). */
export function scoreMultibyte(
  sample: Uint8Array,
  whole: boolean,
  includeGb18030: boolean,
): MultibyteReading[] {
  const readings: MultibyteReading[] = [];
  for (const encoding of MULTIBYTE) {
    if (encoding === "gb18030" && !includeGb18030) continue;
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

type Language = "zh-Hans" | "zh-Hant" | "ja" | "ko";

const LANGUAGES: Readonly<Record<string, readonly Language[]>> = {
  gb18030: ["zh-Hans", "zh-Hant"],
  big5: ["zh-Hant"],
  shift_jis: ["ja"],
  "euc-jp": ["ja"],
  "euc-kr": ["ko"],
  "utf-16le": ["zh-Hans", "zh-Hant", "ja", "ko"],
  "utf-16be": ["zh-Hans", "zh-Hant", "ja", "ko"],
};

const REPERTOIRE_BITS: Readonly<Record<string, number>> = {
  gb18030: Math.log2(7445),
  big5: Math.log2(13_060),
  shift_jis: Math.log2(6879),
  "euc-jp": Math.log2(6879),
  "euc-kr": Math.log2(8224),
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
  halfWidthCount: number;
} {
  const chars = [...text];
  const utf16 = encoding.startsWith("utf-16");
  let hasFullWidth = false;
  let cjkCount = 0;
  let halfWidthCount = 0;
  for (const char of chars) {
    const code = char.codePointAt(0) ?? 0;
    if (isHan(code) || isKana(code) || isHangul(code)) {
      hasFullWidth = true;
      cjkCount++;
    } else if (code >= 0xff61 && code <= 0xff9f) {
      halfWidthCount++;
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
    halfWidthCount,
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
