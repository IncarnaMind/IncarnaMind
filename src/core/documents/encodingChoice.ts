/**
 * Telling the encoding of a text file that has no byte-order mark and isn't UTF-8 (#4032). Pure,
 * with no Node imports: the Document viewer runs it too.
 *
 * Every encoding the file's bytes decode in strictly is a candidate. A Chinese, Japanese or
 * Korean reading is weighed by its likelihood as text of its language, from how often the
 * language uses each of its characters (`commonCharacters.ts`): readings of the same bytes
 * compare by it directly, in bits. A single-byte reading must read as words of a language its
 * encoding writes (letters of one script, in words of plausible case, with a letter set one
 * language has), and chardet's letter-sequence score is its evidence. A reading is sure only when
 * it leads every other reading that decodes cleanly by a margin; otherwise the best one is read,
 * flagged, and bytes that are valid GB18030 keep that reading unless another leads it by the
 * margin, as they always read before.
 */
import { analyse } from "chardet";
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

export interface EncodingChoice {
  encoding: string;
  text: string;
  sure: boolean;
}

/** How much of the file, from its first byte that isn't ASCII, the evidence is taken from. */
const SAMPLE_BYTES = 64 * 1024;
const CONTEXT_BYTES = 256;

const MULTIBYTE = ["gb18030", "big5", "shift_jis", "euc-jp", "euc-kr", "utf-16le", "utf-16be"];
const SINGLE_BYTE = [
  "windows-1252",
  "windows-1250",
  "windows-1251",
  "koi8-r",
  "windows-1253",
  "windows-1254",
  "windows-1255",
  "windows-874",
  "windows-1256",
  "windows-1257",
  "windows-1258",
];

/** chardet's names for the single-byte encodings, with the label each is decoded by. */
const DETECTED: Readonly<Record<string, string>> = {
  "ISO-8859-1": "windows-1252",
  "windows-1252": "windows-1252",
  "ISO-8859-2": "windows-1250",
  "windows-1250": "windows-1250",
  "windows-1251": "windows-1251",
  "KOI8-R": "koi8-r",
  "ISO-8859-7": "windows-1253",
  "windows-1253": "windows-1253",
  "ISO-8859-9": "windows-1254",
  "windows-1254": "windows-1254",
  "ISO-8859-8": "windows-1255",
  "windows-1255": "windows-1255",
  "windows-874": "windows-874",
  "windows-1256": "windows-1256",
  "windows-1257": "windows-1257",
  "windows-1258": "windows-1258",
};

/** Bits of likelihood a multibyte reading must lead every other by to be sure. */
const MARGIN_BITS = 5;
/**
 * Bits GB18030's reading must be led by to be replaced, as files that decode in it have always
 * read in it: on the interface's own Chinese, another reading leads it by less than 8.
 */
const GB18030_MARGIN_BITS = 10;
/** chardet's score, from 0 to 100, a single-byte reading must lead the next one by to be sure. */
const MARGIN_SCORE = 25;
/** chardet's score at which a single-byte reading is evidence on its own. */
const CONFIDENT_SCORE = 50;
/** chardet's score enough for the one single-byte reading that reads as words at all. */
const LONE_SCORE = 25;

interface Reading {
  encoding: string;
  sample: string;
  /** Multibyte readings: log2 of the sample's likelihood as text of the encoding's language. */
  likelihood: number;
  /** Multibyte readings: bits by which that beats as many of the encoding's characters at random. */
  bits: number;
  /** Single-byte readings: they read as words of a language the encoding writes. */
  fits: boolean;
  /** chardet's score for the encoding, from 0 to 100. */
  score: number;
}

/** The encoding the bytes are most likely text in, with how sure that is. */
export function chooseEncoding(bytes: Uint8Array): EncodingChoice {
  // From a little before the first byte beyond ASCII: the word it is in is evidence too.
  const first = Math.max(0, bytes.findIndex((byte) => byte >= 0x80) - CONTEXT_BYTES);
  const start = first - (first % 2);
  const sample = bytes.subarray(start, start + SAMPLE_BYTES);
  const whole = sample.length === bytes.length - start;
  const scores = detectorScores(sample);
  const multibyte: Reading[] = [];
  const singleByte: Reading[] = [];
  for (const encoding of [...MULTIBYTE, ...SINGLE_BYTE]) {
    const text = decodedStrictly(encoding, sample, whole);
    if (text === null) continue;
    const known = [...multibyte, ...singleByte].find((reading) => reading.sample === text);
    if (known) {
      known.score = Math.max(known.score, scores.get(encoding) ?? 0);
      continue;
    }
    const score = scores.get(encoding) ?? 0;
    if (MULTIBYTE.includes(encoding)) {
      const { likelihood, bits } = weighed(encoding, text);
      if (Number.isFinite(likelihood)) {
        multibyte.push({ encoding, sample: text, likelihood, bits, fits: false, score });
      }
      continue;
    }
    const fits = readsAsWords(encoding, text);
    singleByte.push({ encoding, sample: text, likelihood: 0, bits: 0, fits, score });
  }
  const chosen = choose(multibyte, singleByte);
  return {
    encoding: chosen.encoding,
    text: new TextDecoder(chosen.encoding).decode(bytes),
    sure: chosen.sure,
  };
}

function choose(multibyte: Reading[], singleByte: Reading[]): { encoding: string; sure: boolean } {
  const gb = multibyte.find((reading) => reading.encoding === "gb18030");
  let best = [...multibyte].sort((a, b) => b.likelihood - a.likelihood)[0];
  if (best && gb && best.likelihood - gb.likelihood < GB18030_MARGIN_BITS) best = gb;

  const fitting = singleByte.filter((reading) => reading.fits);
  const single = [...(fitting.length > 0 ? fitting : singleByte)].sort(
    (a, b) => b.score - a.score,
  )[0];
  const singleShown = single?.fits === true && single.score >= CONFIDENT_SCORE;
  // The one reading that reads as words needs less of chardet: the others' letters told it apart.
  const singleLeads =
    fitting.length === 1
      ? (single?.score ?? 0) >= LONE_SCORE
      : singleShown &&
        fitting.every(
          (other) =>
            other === single ||
            (single !== undefined && single.score - other.score >= MARGIN_SCORE),
        );

  // A multibyte reading clearly less likely than as many of its characters at random isn't
  // text; GB18030's must be more clearly so, or a single-byte reading's language clear.
  const unlikely =
    best === undefined ||
    best.bits <= -(best === gb && !singleShown ? GB18030_MARGIN_BITS : MARGIN_BITS);
  if (single?.fits && unlikely) {
    const unrivalled = multibyte.every((reading) => reading.bits < MARGIN_BITS);
    return { encoding: single.encoding, sure: singleLeads && unrivalled };
  }
  if (best) {
    const leads = multibyte.every(
      (other) => other === best || best.likelihood - other.likelihood >= MARGIN_BITS,
    );
    // Likelier than random characters, or, with no single-byte reading to rival it, not clearly less.
    const separated = best.bits > 0 || (best.bits > -MARGIN_BITS && fitting.length === 0);
    return { encoding: best.encoding, sure: leads && separated && !singleShown };
  }
  // Text in no encoding that reads as a language: the detector's best single-byte match.
  return { encoding: single?.encoding ?? "windows-1252", sure: false };
}

/** The bytes decoded, or null when they aren't valid in the encoding. */
function decodedStrictly(encoding: string, sample: Uint8Array, whole: boolean): string | null {
  try {
    // Streamed when the sample ends inside the file, so a character it cuts isn't a broken one.
    return new TextDecoder(encoding, { fatal: true }).decode(sample, { stream: !whole });
  } catch {
    return null;
  }
}

function detectorScores(sample: Uint8Array): Map<string, number> {
  const scores = new Map<string, number>();
  for (const match of analyse(sample)) {
    const encoding = DETECTED[match.name];
    if (encoding && match.confidence > (scores.get(encoding) ?? 0)) {
      scores.set(encoding, match.confidence);
    }
  }
  return scores;
}

// Multibyte readings ---------------------------------------------------------------------------

type Language = "zh-Hans" | "zh-Hant" | "ja" | "ko";

const LANGUAGES: Readonly<Record<string, readonly Language[]>> = {
  gb18030: ["zh-Hans"],
  big5: ["zh-Hant"],
  shift_jis: ["ja"],
  "euc-jp": ["ja"],
  "euc-kr": ["ko"],
  "utf-16le": ["zh-Hans", "zh-Hant", "ja", "ko"],
  "utf-16be": ["zh-Hans", "zh-Hant", "ja", "ko"],
};

/** log2 of how many characters beyond ASCII each encoding has: a character of it at random. */
const REPERTOIRE_BITS: Readonly<Record<string, number>> = {
  gb18030: Math.log2(7445),
  big5: Math.log2(13_060),
  shift_jis: Math.log2(6879),
  "euc-jp": Math.log2(6879),
  "euc-kr": Math.log2(8224),
  "utf-16le": Math.log2(63_000),
  "utf-16be": Math.log2(63_000),
};

/** ASCII is in every reading alike: what matters is a reading that takes some for a second byte. */
const ASCII_BITS = -6;

/**
 * A multibyte reading's log2 likelihood as text of its language (its best one, for UTF-16), and
 * the bits by which it beats as many characters of the encoding at random. Minus infinity when it
 * has a character no text has: a private-use or control character.
 */
function weighed(encoding: string, text: string): { likelihood: number; bits: number } {
  const chars = [...text];
  let likelihood = Number.NEGATIVE_INFINITY;
  let beyond = 0;
  for (const language of LANGUAGES[encoding] ?? []) {
    let sum = 0;
    beyond = 0;
    for (let at = 0; at < chars.length && sum > Number.NEGATIVE_INFINITY; at++) {
      const char = chars[at] as string;
      if (char < "\u0080") {
        sum += ASCII_BITS;
        continue;
      }
      beyond++;
      sum += charLikelihood(char, language, chars[at - 1], chars[at + 1]);
    }
    likelihood = Math.max(likelihood, sum);
  }
  const ascii = (chars.length - beyond) * ASCII_BITS;
  return { likelihood, bits: likelihood - ascii + beyond * (REPERTOIRE_BITS[encoding] ?? 16) };
}

/**
 * How often each language's text has each kind of character. A character's likelihood mixes its
 * share in a frequency list (Unihan's counts, from a 1980s corpus of 1.8 million characters, and
 * so for Japanese and Korean by proxy) with its share by its standard's levels of common use, as
 * the list lacks a quarter of GB2312's common characters.
 */
const SHARES = {
  /** Chinese: Han characters, from the list or from GB2312's or Big5's levels. */
  han: 0.85,
  hanListed: 0.7,
  firstLevel: 0.995,
  secondLevel: 0.004,
  otherHan: 0.001 / 20_000,
  /** Japanese: kanji, from the list or as jōyō, other first-level JIS and other kanji. */
  kanji: 0.4,
  kanjiListed: 0.5,
  joyo: 0.97 / 2136,
  jisFirstLevel: 0.025 / 1030,
  otherKanji: 0.005 / 3400,
  hiragana: 0.4 / 86,
  katakana: 0.08 / 96,
  halfWidthKana: 0.01 / 63,
  /**
   * Korean: Hangul, as its hundred commonest syllables, Sino-Korean ones, or any of KS X 1001's
   * by how often those two lists use its letters.
   */
  hangul: 0.95,
  commonHangul: 0.45 / 100,
  hangulListed: 0.35,
  ksHangul: 0.2,
  hanja: 0.005 / 4888,
  /**
   * A Chinese or Korean text quoting a Japanese word (#4032): how often a run of kana starts,
   * each of its kana then as often as in Japanese.
   */
  kanaRun: 1e-4,
  punctuation: 0.005,
  fullWidthAscii: 1e-4,
  symbol: 1e-5,
  /** Letters of other scripts a CJK encoding has rows of: Latin with accents, Greek, Cyrillic. */
  foreign: 1e-6,
  never: 1e-8,
};

/** log2 of how often text of the language has the character. */
function charLikelihood(
  char: string,
  language: Language,
  before: string | undefined,
  after: string | undefined,
): number {
  const code = char.codePointAt(0) ?? 0;
  if (isDamage(code)) return Number.NEGATIVE_INFINITY;
  if (isHan(code)) {
    // One Han character inside a Latin word: a pair of accented letters read as one (#4032).
    if (isAsciiLetter(before) && isAsciiLetter(after)) return Math.log2(SHARES.never);
    if (language === "zh-Hans" || language === "zh-Hant")
      return Math.log2(hanShare(char, language));
    if (language === "ja") return Math.log2(kanjiShare(char));
    return Math.log2(SHARES.hanja);
  }
  if (isKana(code)) {
    const share = code < 0x30a0 ? SHARES.hiragana : SHARES.katakana;
    if (language === "ja") return Math.log2(share);
    const continued = before !== undefined && isKana(before.codePointAt(0) ?? 0);
    return Math.log2(share * (continued ? 1 : SHARES.kanaRun));
  }
  if (code >= 0xff61 && code <= 0xff9f) {
    return Math.log2(language === "ja" ? SHARES.halfWidthKana : SHARES.never);
  }
  if (isHangul(code)) return Math.log2(language === "ko" ? hangulShare(char) : SHARES.never);
  if (isCjkPunctuation(code)) return Math.log2(SHARES.punctuation);
  if ((code >= 0xff10 && code <= 0xff19) || (code >= 0xff21 && code <= 0xff5a)) {
    return Math.log2(SHARES.fullWidthAscii);
  }
  if (code >= 0x2000 && code <= 0x2bff) return Math.log2(SHARES.symbol);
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

/**
 * Each KS X 1001 syllable's share of those syllables by its letters: the product of how often
 * the commonest and the Sino-Korean syllables have its first consonant, its vowel and its last
 * consonant. A syllable of rare letters (횅, 쑹, 숌) is a rare one.
 */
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
  // Every letter some share, as Korean has words of letters neither list has.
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

/** A character's share of text by its run of a frequency list; 0 when the list lacks it. */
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

const isHan = (code: number) =>
  (code >= 0x3400 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff) || code >= 0x20000;
const isKana = (code: number) => code >= 0x3041 && code <= 0x30ff;
const isHangul = (code: number) => code >= 0xac00 && code <= 0xd7a3;
const isCjkPunctuation = (code: number) =>
  (code >= 0x3000 && code <= 0x303f) ||
  (code >= 0xff01 && code <= 0xff0f) ||
  (code >= 0xff1a && code <= 0xff20) ||
  (code >= 0xff3b && code <= 0xff40) ||
  (code >= 0xff5b && code <= 0xff60) ||
  (code >= 0x2010 && code <= 0x2027) ||
  code === 0x00b7;
const isDamage = (code: number) =>
  (code >= 0x80 && code <= 0x9f) || (code >= 0xe000 && code <= 0xf8ff) || code === 0xfffd;
const isAsciiLetter = (char: string | undefined) => char !== undefined && /^[A-Za-z]$/.test(char);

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

/** The characters of a table's rows, decoded by the platform: the table needs no copy here. */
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
/** GB2312's or Big5's first and second levels of Han characters. */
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

// Single-byte readings -------------------------------------------------------------------------

/** The letters beyond ASCII each language writes, lower case, by the encodings that write it. */
const LATIN_LANGUAGES: Readonly<Record<string, string>> = {
  fr: "àâæçéèêëîïôœùûüÿ",
  de: "äöüß",
  es: "áéíñóúü",
  pt: "áâãàçéêíóôõú",
  it: "àèéìíîòóùú",
  nl: "áéëïóöü",
  ca: "àçèéíïòóúü",
  sv: "åäöé",
  da: "æøåé",
  fi: "äöåšž",
  pl: "ąćęłńóśźż",
  cs: "áčďéěíňóřšťúůýž",
  sk: "áäčďéíĺľňóôŕšťúýž",
  hu: "áéíóöőúüű",
  sl: "čšž",
  hr: "čćđšž",
  ro: "ăâîşţșț",
  tr: "çğıöşüâîû",
  lt: "ąčęėįšųūž",
  lv: "āčēģīķļņšūž",
  et: "äöõüšž",
};

const WRITES: Readonly<Record<string, readonly string[]>> = {
  "windows-1252": ["fr", "de", "es", "pt", "it", "nl", "ca", "sv", "da", "fi"],
  "windows-1250": ["pl", "cs", "sk", "hu", "sl", "hr", "ro", "de"],
  "windows-1254": ["tr", "fr", "de", "es", "pt", "it", "nl", "ca", "sv", "da", "fi"],
  "windows-1257": ["lt", "lv", "et", "de", "sv", "fi", "da"],
  "windows-1258": ["fr", "de", "es", "pt", "it", "nl", "ca", "sv", "da", "fi"],
};

const OTHER_ALPHABETS: Readonly<Record<string, readonly string[]>> = {
  "windows-1251": [
    "абвгдеёжзийклмнопрстуфхцчшщъыьэюя",
    "абвгґдеєжзиіїйклмнопрстуфхцчшщьюя",
    "абвгдеёжзійклмнопрстуўфхцчшыьэюя",
    "абвгдежзийклмнопрстуфхцчшщъьюяѝ",
    "абвгдђежзијклљмнњопрстћуфхцчџш",
    "абвгдѓежзѕијклљмнњопрстќуфхцчџш",
  ],
  "koi8-r": ["абвгдеёжзийклмнопрстуфхцчшщъыьэюя"],
  "windows-1253": ["αβγδεζηθικλμνξοπρσςτυφχψωάέήίόύώϊϋΐΰ"],
};

const SCRIPT_OF: Readonly<Record<string, RegExp>> = {
  "windows-1251": /\p{Script=Cyrillic}/u,
  "koi8-r": /\p{Script=Cyrillic}/u,
  "windows-1253": /\p{Script=Greek}/u,
  "windows-1255": /\p{Script=Hebrew}/u,
  "windows-874": /\p{Script=Thai}/u,
  "windows-1256": /\p{Script=Arabic}/u,
};

const LETTER = /[\p{L}\p{M}]/u;
const UPPER = /\p{Lu}/u;
const LOWER = /\p{Ll}/u;
const LATIN = /\p{Script=Latin}/u;
/** Marks inside a word that real words have: apostrophes, a middle dot, a hyphen. */
const IN_WORD = new Set(["'", "’", "·", "‐", "-"]);

/**
 * Whether a single-byte reading reads as words of one language its encoding writes: its letters
 * beyond ASCII are of the encoding's script, never inside a word of another script or next to a
 * symbol inside a word; its words are lower case, capitalised or upper case; a Latin text's
 * letters are mostly ASCII ones; and its letters beyond ASCII are all a single language's.
 */
function readsAsWords(encoding: string, text: string): boolean {
  const script = SCRIPT_OF[encoding] ?? LATIN;
  const chars = [...text];
  const letters = new Set<string>();
  let all = 0;
  let beyond = 0;
  for (let at = 0; at < chars.length; at++) {
    const char = chars[at] as string;
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x80 && code <= 0x9f) return false;
    if (!LETTER.test(char)) {
      const touches = isLetter(chars[at - 1]) || isLetter(chars[at + 1]);
      const inside = isLetter(chars[at - 1]) && isLetter(chars[at + 1]);
      if (code >= 0x80 && !IN_WORD.has(char) && (inside || (touches && isSymbol(char)))) {
        return false;
      }
      continue;
    }
    all++;
    if (code < 0x80) continue;
    beyond++;
    if (/\p{M}/u.test(char) && !isLetter(chars[at - 1])) return false;
    if (!script.test(char) && !/\p{M}/u.test(char)) return false;
    if (script !== LATIN && (isAsciiLetter(chars[at - 1]) || isAsciiLetter(chars[at + 1]))) {
      return false;
    }
    letters.add(char.toLowerCase());
  }
  if (beyond === 0) return true;
  if (script === LATIN && beyond * 2 > all) return false;
  if (!wordsHaveCase(chars)) return false;
  if (encoding === "windows-1253" && /ς[\p{L}]/u.test(text)) return false;
  if (encoding === "windows-874" && !thaiSpelled(chars)) return false;
  const alphabets =
    OTHER_ALPHABETS[encoding] ??
    (WRITES[encoding] ?? []).map((language) => LATIN_LANGUAGES[language] ?? "");
  if (alphabets.length === 0) return true;
  return alphabets.some((alphabet) =>
    [...letters].every((letter) => /\p{M}/u.test(letter) || alphabet.includes(letter)),
  );
}

const isLetter = (char: string | undefined) => char !== undefined && LETTER.test(char);

const isThaiConsonant = (char: string | undefined) =>
  char !== undefined && char >= "\u0e01" && char <= "\u0e2e";
/** Thai vowels written above or below a consonant, and the tone marks written over either. */
const isThaiVowelMark = (char: string | undefined) =>
  char !== undefined &&
  (char === "\u0e31" || char === "\u0e47" || (char >= "\u0e34" && char <= "\u0e3a"));
const isThaiToneMark = (char: string | undefined) =>
  char !== undefined && char >= "\u0e48" && char <= "\u0e4e";

/**
 * Thai spelled as Thai is, by the order the Thai input standard (WTT 2.0) checks: a vowel above
 * or below follows a consonant, a tone mark follows either, a vowel after a consonant follows one
 * or a mark, and a vowel written before a consonant is followed by one.
 */
function thaiSpelled(chars: string[]): boolean {
  return chars.every((char, at) => {
    const before = chars[at - 1];
    if (isThaiVowelMark(char)) return isThaiConsonant(before);
    if (isThaiToneMark(char)) return isThaiConsonant(before) || isThaiVowelMark(before);
    if (char === "\u0e30" || char === "\u0e32" || char === "\u0e33" || char === "\u0e45") {
      return isThaiConsonant(before) || isThaiVowelMark(before) || isThaiToneMark(before);
    }
    if (char >= "\u0e40" && char <= "\u0e44") return isThaiConsonant(chars[at + 1]);
    return true;
  });
}
/** A symbol no word is written against: box drawing, ©, ±; a degree sign is written after a number. */
const isSymbol = (char: string) => /[\p{S}\p{No}]/u.test(char) && char !== "°";

/**
 * Each word with a letter beyond ASCII is lower case, capitalised or upper case, as a text read
 * in a near encoding often isn't: KOI8-R and Windows-1251 swap the cases of the same letters.
 */
function wordsHaveCase(chars: string[]): boolean {
  let upper = 0;
  let lower = 0;
  let firstUpper = false;
  let beyond = false;
  let length = 0;
  for (const char of [...chars, " "]) {
    if (LETTER.test(char)) {
      if (UPPER.test(char)) {
        upper++;
        if (length === 0) firstUpper = true;
      } else if (LOWER.test(char)) lower++;
      if (char >= "\u0080") beyond = true;
      length++;
      continue;
    }
    if (beyond && upper > 0 && lower > 0 && !(upper === 1 && firstUpper)) return false;
    upper = 0;
    lower = 0;
    firstUpper = false;
    beyond = false;
    length = 0;
  }
  return true;
}
