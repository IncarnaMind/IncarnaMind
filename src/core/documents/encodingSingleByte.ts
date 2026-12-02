/**
 * Single-byte encoding evaluation (#4032). Pure, with no Node imports: imports only chardet's
 * pure SBCS recognisers (`chardet/lib/encoding/sbcs`) without touching `node:fs`.
 */
import * as sbcs from "chardet/lib/encoding/sbcs";
import { decodedStrictly } from "./encodingUtf8";

export interface SingleByteReading {
  encoding: string;
  sample: string;
  fits: boolean;
  letters: number;
  beyond: number;
  score: number;
}

const SINGLE_BYTE = [
  "windows-1252",
  "iso-8859-15",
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
] as const;

const RECOGNISERS = [
  new sbcs.ISO_8859_1(),
  new sbcs.ISO_8859_2(),
  new sbcs.ISO_8859_5(),
  new sbcs.ISO_8859_6(),
  new sbcs.ISO_8859_7(),
  new sbcs.ISO_8859_8(),
  new sbcs.ISO_8859_9(),
  new sbcs.windows_1251(),
  new sbcs.windows_1256(),
  new sbcs.windows_1257(),
  new sbcs.windows_1258(),
  new sbcs.windows_874(),
  new sbcs.KOI8_R(),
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
  "iso-8859-15": ["fr", "de", "es", "pt", "it", "nl", "ca", "sv", "da", "fi"],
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

export const NON_LATIN_SCRIPT_OF: Readonly<Record<string, RegExp>> = {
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
const COMBINING = /\p{M}/u;
const VIETNAMESE_VOWEL = /[aeiouyăâêôơư]/iu;
const FORMAT_CHAR = /\p{Cf}/u;
const SYMBOL = /[\p{S}\p{No}]/u;
const IN_WORD = new Set(["'", "’", "·", "‐", "-"]);
const isAsciiUpper = (code: number) => code >= 0x41 && code <= 0x5a;
const isAsciiLower = (code: number) => code >= 0x61 && code <= 0x7a;
const isAsciiLetterCode = (code: number) => isAsciiUpper(code) || isAsciiLower(code);
const isAsciiLetter = (char: string | undefined) =>
  char !== undefined && char.length === 1 && isAsciiLetterCode(char.charCodeAt(0));
const isLetter = (char: string | undefined) => {
  if (char === undefined) return false;
  const code = char.charCodeAt(0);
  return code < 0x80 ? isAsciiLetterCode(code) : LETTER.test(char);
};
const isSymbol = (char: string) => SYMBOL.test(char) && char !== "°";

/** Runs only chardet's pure SBCS recognisers (no `node:fs` import). */
function sbcsScores(sample: Uint8Array): Map<string, number> {
  const byteStats = new Array<number>(256).fill(0);
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i] as number;
    byteStats[b] = (byteStats[b] ?? 0) + 1;
  }
  let c1Bytes = false;
  for (let b = 0x80; b <= 0x9f; b++) {
    if ((byteStats[b] ?? 0) !== 0) {
      c1Bytes = true;
      break;
    }
  }
  const context = {
    byteStats,
    c1Bytes,
    rawInput: sample,
    rawLen: sample.length,
    inputBytes: sample,
    inputLen: sample.length,
  };
  const scores = new Map<string, number>();
  for (const recogniser of RECOGNISERS) {
    const match = recogniser.match(context);
    if (!match) continue;
    const encoding = DETECTED[match.name];
    if (encoding && match.confidence > (scores.get(encoding) ?? 0)) {
      scores.set(encoding, match.confidence);
    }
  }
  return scores;
}

/** Evaluates all single-byte candidate encodings on `sample`, deduplicating identical decoded text. */
export function scoreSingleByte(sample: Uint8Array, whole: boolean): SingleByteReading[] {
  const scores = sbcsScores(sample);
  // ISO-8859-15 is identical to ISO-8859-1 except for 8 positions (€, Š, š, Ž, ž, Œ, œ, Ÿ);
  // only distinguish it when one of those 8 bytes appears and 0x80..0x9F (1252-only) does not.
  let hasIso15Byte = false;
  let has1252Only = false;
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i] as number;
    if (b >= 0x80 && b <= 0x9f) has1252Only = true;
    else if (
      b === 0xa4 ||
      b === 0xa6 ||
      b === 0xa8 ||
      b === 0xb4 ||
      b === 0xb8 ||
      b === 0xbc ||
      b === 0xbd ||
      b === 0xbe
    ) {
      hasIso15Byte = true;
    }
  }

  const results: SingleByteReading[] = [];
  for (const encoding of SINGLE_BYTE) {
    if (encoding === "iso-8859-15" && (!hasIso15Byte || has1252Only)) continue;
    const text = decodedStrictly(encoding, sample, whole);
    if (text === null) continue;
    const score =
      encoding === "iso-8859-15" ? (scores.get("windows-1252") ?? 0) : (scores.get(encoding) ?? 0);
    const wordCheck = inspectSingleByte(encoding, text);
    const known = results.find((reading) => reading.sample === text);
    if (known) {
      if (wordCheck.fits) {
        if (!known.fits) {
          known.encoding = encoding;
          known.fits = true;
          known.letters = wordCheck.letters;
          known.beyond = wordCheck.beyond;
          known.score = score;
        } else if (score > known.score) {
          known.encoding = encoding;
          known.score = score;
        }
      } else if (!known.fits && score > known.score) {
        known.encoding = encoding;
        known.score = score;
      }
      continue;
    }
    results.push({
      encoding,
      sample: text,
      fits: wordCheck.fits,
      letters: wordCheck.letters,
      beyond: wordCheck.beyond,
      score,
    });
  }
  return results;
}

/**
 * Whether a single-byte reading reads as words of one language its encoding writes: letters
 * beyond ASCII match the encoding's script, never mix with symbols inside words, have normal
 * casing, and belong to a single language's alphabet.
 */
function inspectSingleByte(
  encoding: string,
  text: string,
): { fits: boolean; letters: number; beyond: number } {
  const script = NON_LATIN_SCRIPT_OF[encoding] ?? LATIN;
  const letters = new Set<string>();
  let all = 0;
  let beyond = 0;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code < 0x80) {
      if (isAsciiLetterCode(code)) {
        all++;
        continue;
      }
      if (
        code === 0x00 ||
        (code >= 0x02 && code <= 0x08) ||
        (code >= 0x0e && code <= 0x1a) ||
        code === 0x7f
      ) {
        return { fits: false, letters: 0, beyond: 0 };
      }
      continue;
    }
    const char = text[at] as string;
    if ((code >= 0x80 && code <= 0x9f) || FORMAT_CHAR.test(char)) {
      return { fits: false, letters: 0, beyond: 0 };
    }
    // Reject generic currency sign ¤ in Latin-1 when it sits standalone (ISO-8859-15 € is 0xA4).
    if (encoding === "windows-1252" && code === 0xa4) {
      return { fits: false, letters: 0, beyond: 0 };
    }
    if (!LETTER.test(char)) {
      const prev = at > 0 ? text[at - 1] : undefined;
      const next = at + 1 < text.length ? text[at + 1] : undefined;
      const touches = isLetter(prev) || isLetter(next);
      const inside = isLetter(prev) && isLetter(next);
      if (!IN_WORD.has(char) && (inside || (touches && isSymbol(char)))) {
        return { fits: false, letters: 0, beyond: 0 };
      }
      continue;
    }
    all++;
    beyond++;
    const prev = at > 0 ? text[at - 1] : undefined;
    const next = at + 1 < text.length ? text[at + 1] : undefined;
    if (COMBINING.test(char)) {
      if (!isLetter(prev)) return { fits: false, letters: 0, beyond: 0 };
      if (encoding === "windows-1258" && !(prev !== undefined && VIETNAMESE_VOWEL.test(prev))) {
        return { fits: false, letters: 0, beyond: 0 };
      }
    }
    if (!script.test(char) && !COMBINING.test(char)) return { fits: false, letters: 0, beyond: 0 };
    if (script !== LATIN && (isAsciiLetter(prev) || isAsciiLetter(next))) {
      return { fits: false, letters: 0, beyond: 0 };
    }
    letters.add(char.toLowerCase());
  }
  if (beyond === 0) {
    return { fits: script === LATIN, letters: all, beyond: 0 };
  }
  if (script === LATIN && (beyond === all || (all >= 12 && beyond * 4 > all * 3))) {
    return { fits: false, letters: all, beyond };
  }
  if (!wordsHaveCase(text)) return { fits: false, letters: all, beyond };
  if (encoding === "windows-1253" && /ς[\p{L}]/u.test(text)) {
    return { fits: false, letters: all, beyond };
  }
  if (encoding === "windows-874" && !thaiSpelled(text)) {
    return { fits: false, letters: all, beyond };
  }
  const alphabets =
    OTHER_ALPHABETS[encoding] ??
    (WRITES[encoding] ?? []).map((language) => LATIN_LANGUAGES[language] ?? "");
  if (alphabets.length === 0) return { fits: true, letters: all, beyond };
  const fits = alphabets.some((alphabet) =>
    [...letters].every((letter) => COMBINING.test(letter) || alphabet.includes(letter)),
  );
  return { fits, letters: all, beyond };
}

const isThaiConsonant = (char: string | undefined) =>
  char !== undefined && char >= "\u0e01" && char <= "\u0e2e";
const isThaiVowelMark = (char: string | undefined) =>
  char !== undefined &&
  (char === "\u0e31" || char === "\u0e47" || (char >= "\u0e34" && char <= "\u0e3a"));
const isThaiToneMark = (char: string | undefined) =>
  char !== undefined && char >= "\u0e48" && char <= "\u0e4e";

function thaiSpelled(text: string): boolean {
  for (let at = 0; at < text.length; at++) {
    const char = text[at] as string;
    const before = at > 0 ? text[at - 1] : undefined;
    if (isThaiVowelMark(char) && !isThaiConsonant(before)) return false;
    if (isThaiToneMark(char) && !(isThaiConsonant(before) || isThaiVowelMark(before))) return false;
    if (
      (char === "\u0e30" || char === "\u0e32" || char === "\u0e33" || char === "\u0e45") &&
      !(isThaiConsonant(before) || isThaiVowelMark(before) || isThaiToneMark(before))
    ) {
      return false;
    }
    if (char >= "\u0e40" && char <= "\u0e44" && !isThaiConsonant(text[at + 1])) return false;
  }
  return true;
}

function wordsHaveCase(text: string): boolean {
  let upper = 0;
  let lower = 0;
  let firstUpper = false;
  let beyond = false;
  let length = 0;
  for (let at = 0; at <= text.length; at++) {
    if (at < text.length) {
      const code = text.charCodeAt(at);
      if (code < 0x80) {
        if (isAsciiUpper(code)) {
          upper++;
          if (length === 0) firstUpper = true;
          length++;
          continue;
        }
        if (isAsciiLower(code)) {
          lower++;
          length++;
          continue;
        }
      } else {
        const char = text[at] as string;
        if (LETTER.test(char)) {
          if (UPPER.test(char)) {
            upper++;
            if (length === 0) firstUpper = true;
          } else if (LOWER.test(char)) lower++;
          beyond = true;
          length++;
          continue;
        }
      }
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
