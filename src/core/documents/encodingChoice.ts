/**
 * Telling the encoding of a text file that has no byte-order mark (#4032). Pure, with no Node
 * imports: processing and the Document viewer share it.
 *
 * Order of trust:
 * - Main's reading (strict UTF-8, else strict GB18030, else lossy UTF-8) is the default, never one
 *   candidate among equals.
 * - Another reading replaces main's only when BOTH hold (the two-sided test): main's reading is
 *   implausible on its own text, AND the other reading is plausible and leads by the measured
 *   margin. When only one holds, main's reading stays; if a rival is close, main's stays flagged.
 * - Multibyte readings (GB18030, Big5, Shift-JIS, EUC-JP, EUC-KR, unmarked UTF-16) are weighed in
 *   bits from Unihan character frequencies (`commonCharacters.ts`). A Han character whose two bytes
 *   are both high is never doubted for its Latin neighbours; a non-kana two-byte character whose
 *   trail byte is an ASCII letter inside a Latin word is penalised as a swallowed letter; kana in
 *   Chinese text counts as Chinese text; half-width katakana alone never outweighs a single-byte
 *   reading; unmarked UTF-16 is never chosen where a single-byte reading gives words.
 * - Single-byte readings must read as words of one language their encoding writes, and chardet's
 *   letter-sequence score separates near code pages only when there is enough text to trust it.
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
export const SAMPLE_BYTES = 64 * 1024;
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
/**
 * Minimum letter evidence before chardet's score may declare one fitting single-byte code page
 * sure over another fitting one: below this, 1–3 word phrases in 1250/1252/1254/1251/1253/1255
 * produce false high-confidence leads.
 */
const COMPETING_SINGLE_MIN_LETTERS = 24;
const COMPETING_LATIN_MIN_BEYOND = 4;

interface Reading {
  encoding: string;
  sample: string;
  /** Multibyte readings: log2 of the sample's likelihood as text of the encoding's language. */
  likelihood: number;
  /** Multibyte readings: bits by which that beats as many of the encoding's characters at random. */
  bits: number;
  /** Multibyte readings: at least one non-kana character swallowed an ASCII letter as its trail byte. */
  swallowed: boolean;
  /** Multibyte readings: has at least one full-width CJK character (not half-width katakana alone). */
  hasFullWidth: boolean;
  /** Single-byte readings: they read as words of a language the encoding writes. */
  fits: boolean;
  /** Single-byte readings: total letter count in the sample. */
  letters: number;
  /** Single-byte readings: non-ASCII letter count in the sample. */
  beyond: number;
  /** chardet's score for the encoding, from 0 to 100. */
  score: number;
}

/** Sample window around the first byte beyond ASCII, aligned to an even offset for UTF-16. */
export function sampleWindow(bytes: Uint8Array): {
  sample: Uint8Array;
  start: number;
  whole: boolean;
} {
  let first = -1;
  for (let i = 0; i < bytes.length; i++) {
    if ((bytes[i] as number) >= 0x80) {
      first = i;
      break;
    }
  }
  const rawStart = first < 0 ? 0 : Math.max(0, first - CONTEXT_BYTES);
  const start = rawStart - (rawStart % 2);
  const end = Math.min(bytes.length, start + SAMPLE_BYTES);
  const sample = bytes.subarray(start, end);
  return { sample, start, whole: end === bytes.length };
}

/**
 * Whether strict-valid UTF-8 text is implausible on its own (mixed scripts inside one word,
 * orphan/medieval combining marks, C1 controls, private use, or obscure 2-byte phonetic/archaic
 * characters produced by GBK bytes that happen to be valid UTF-8). Pure, fast on normal UTF-8.
 */
export function utf8Implausible(text: string): boolean {
  // Fast exit when no 2-byte non-ASCII or control/PUA codepoint appears: normal CJK and ASCII pass.
  let hasSuspectRange = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0x80 && code <= 0x07ff) || (code >= 0xe000 && code <= 0xf8ff) || code === 0xfffd) {
      hasSuspectRange = true;
      break;
    }
  }
  if (!hasSuspectRange) return false;

  const chars = [...text];
  let wordScripts = new Set<string>();
  let wordLetters = 0;
  let wordHasVowel = false;
  let totalNonAsciiLetters = 0;

  const finishWord = (): boolean => {
    const bad =
      wordScripts.size >= 2 ||
      (wordLetters === 2 &&
        totalNonAsciiLetters === 2 &&
        !wordHasVowel &&
        wordScripts.has("Cyrillic"));
    wordScripts = new Set();
    wordLetters = 0;
    wordHasVowel = false;
    return bad;
  };

  for (let at = 0; at < chars.length; at++) {
    const char = chars[at] as string;
    const code = char.codePointAt(0) ?? 0;
    if (isDamage(code) || UNASSIGNED.test(char)) return true;
    if (isObscureUtf8Collision(code)) return true;
    if ((code === 0x03aa || code === 0x03ab) && wordLetters === 0) return true;
    if (/\p{M}/u.test(char)) {
      const before = chars[at - 1];
      if (!before || !LETTER.test(before)) return true;
      // Medieval superscript Latin combining letters (U+0363..036F) and Hebrew/Arabic marks on other scripts.
      if (code >= 0x0363 && code <= 0x036f) return true;
      const beforeScript = wordScriptOf(before);
      if (code >= 0x0591 && code <= 0x05c7 && beforeScript !== "Hebrew") return true;
      if (code >= 0x064b && code <= 0x065f && beforeScript !== "Arabic") return true;
      continue;
    }
    if (!LETTER.test(char)) {
      if (finishWord()) return true;
      // Vulgar fraction or Latin-1 symbol glued to a 2-byte UTF-8 letter (e.g. GBK "目录" -> "Ŀ¼", "录为" -> "¼Ϊ").
      if (
        isGluedSymbol(code) &&
        (isTwoByteUtf8Letter(chars[at - 1]) || isTwoByteUtf8Letter(chars[at + 1]))
      ) {
        return true;
      }
      continue;
    }
    wordLetters++;
    if (code >= 0x80) totalNonAsciiLetters++;
    const script = wordScriptOf(char);
    if (script !== null) wordScripts.add(script);
    if (CYRILLIC_VOWELS.has(char.toLowerCase())) wordHasVowel = true;
  }
  if (finishWord()) return true;
  return false;
}

const UNASSIGNED = /\p{Cn}/u;
const CYRILLIC_VOWELS = new Set(["а", "е", "ё", "и", "о", "у", "ы", "э", "ю", "я", "і", "ї", "є"]);

const isTwoByteUtf8Letter = (char: string | undefined): boolean => {
  if (char === undefined) return false;
  const code = char.codePointAt(0) ?? 0;
  return code >= 0x80 && code <= 0x07ff && LETTER.test(char);
};

/** Latin-1 symbols/fractions (0xA1..0xBF, excluding ordinary punctuation like ·, §, «, », °, ±). */
const isGluedSymbol = (code: number): boolean =>
  code >= 0xa1 &&
  code <= 0xbf &&
  code !== 0xa7 &&
  code !== 0xab &&
  code !== 0xb0 &&
  code !== 0xb1 &&
  code !== 0xb7 &&
  code !== 0xbb;

/** Script bucket for mixed-script-in-word detection on strict UTF-8. */
function wordScriptOf(char: string): string | null {
  const code = char.codePointAt(0) ?? 0;
  if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) return "Latin";
  if (code < 0x80) return null;
  if (LATIN.test(char)) return "Latin";
  if (code >= 0x0370 && code <= 0x03ff) return "Greek";
  if (code >= 0x0400 && code <= 0x052f) return "Cyrillic";
  if (code >= 0x0530 && code <= 0x058f) return "Armenian";
  if (code >= 0x0590 && code <= 0x05ff) return "Hebrew";
  if (code >= 0x0600 && code <= 0x06ff) return "Arabic";
  if (isHan(code) || isKana(code) || isHangul(code)) return null;
  return "Other";
}

/**
 * 2-byte UTF-8 codepoints (U+0180..07FF) that GBK byte pairs frequently collide with (IPA, spacing
 * modifiers, archaic Greek, non-Slavic Cyrillic Extended, Catalan L-dot, Syriac/Thaana/NKo, Hebrew
 * cantillation/punctuation) while excluding real Vietnamese, Romanian and Ukrainian letters.
 */
function isObscureUtf8Collision(code: number): boolean {
  if (code === 0x013f || code === 0x0140) return true;
  if (code >= 0x0180 && code <= 0x02ff) {
    // Keep Vietnamese Ơ/ơ/Ư/ư and Romanian Ș/ș/Ț/ț.
    if (
      code === 0x01a0 ||
      code === 0x01a1 ||
      code === 0x01af ||
      code === 0x01b0 ||
      (code >= 0x0218 && code <= 0x021b)
    ) {
      return false;
    }
    return true;
  }
  if (code >= 0x0370 && code <= 0x037f) return true;
  if (code >= 0x03f0 && code <= 0x03ff) return true;
  if (code >= 0x0460 && code <= 0x052f) {
    // Keep Ukrainian Ґ/ґ.
    if (code === 0x0490 || code === 0x0491) return false;
    return true;
  }
  if (code >= 0x0590 && code <= 0x05cf) return true;
  if (code === 0x05f3 || code === 0x05f4) return true;
  if (code >= 0x0700 && code <= 0x07ff) return true;
  return false;
}

/**
 * Two-sided test for strict-valid UTF-8 that looks implausible (e.g. two-character GBK that by
 * chance is valid UTF-8, or a Han character between Latin letters). Returns GB18030 (sure only
 * with the margin over other multibyte readings) when GB18030 reads as plausible Chinese;
 * otherwise keeps UTF-8, flagged.
 */
export function resolveImplausibleUtf8(bytes: Uint8Array, utf8Text: string): EncodingChoice {
  const { sample, whole } = sampleWindow(bytes);
  const gbSample = decodedStrictly("gb18030", sample, whole);
  if (gbSample === null) {
    return { encoding: "utf-8", text: utf8Text, sure: false };
  }
  const gbEval = weighed("gb18030", gbSample, sample);
  if (!Number.isFinite(gbEval.likelihood) || gbEval.bits <= -MARGIN_BITS || gbEval.swallowed) {
    return { encoding: "utf-8", text: utf8Text, sure: false };
  }
  // Check other multibyte rivals to decide whether GB18030 is sure or flagged.
  let sure = gbEval.bits > 0;
  for (const encoding of MULTIBYTE) {
    if (encoding === "gb18030" || encoding.startsWith("utf-16")) continue;
    const rivalSample = decodedStrictly(encoding, sample, whole);
    if (rivalSample === null || rivalSample === gbSample) continue;
    const rival = weighed(encoding, rivalSample, sample);
    if (Number.isFinite(rival.likelihood) && gbEval.likelihood - rival.likelihood < MARGIN_BITS) {
      sure = false;
      break;
    }
  }
  const fullGb = decodedStrictly("gb18030", bytes, true);
  if (fullGb === null) {
    return { encoding: "utf-8", text: utf8Text, sure: false };
  }
  return { encoding: "gb18030", text: fullGb, sure };
}

/**
 * Whether a non-strict-UTF-8 byte stream is nearly valid UTF-8 (valid multibyte characters far
 * outnumber invalid bytes, as when one byte of a UTF-8 file is damaged, while a single-byte file
 * with an accented letter has zero valid UTF-8 multibyte sequences).
 */
export function isNearlyValidUtf8(bytes: Uint8Array): boolean {
  const { sample, whole } = sampleWindow(bytes);
  let validMultibyte = 0;
  let validBytes = 0;
  let invalidBytes = 0;
  let i = 0;
  const limit = whole ? sample.length : Math.max(0, sample.length - 3);
  while (i < limit) {
    const b0 = sample[i] as number;
    if (b0 < 0x80) {
      i++;
      continue;
    }
    if (b0 >= 0xc2 && b0 <= 0xdf && i + 1 < sample.length) {
      const b1 = sample[i + 1] as number;
      if ((b1 & 0xc0) === 0x80) {
        const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
        if (cp >= 0xa0 && !isObscureUtf8Collision(cp)) {
          validMultibyte++;
          validBytes += 2;
        } else {
          invalidBytes += 2;
        }
        i += 2;
        continue;
      }
    }
    if (b0 >= 0xe0 && b0 <= 0xef && i + 2 < sample.length) {
      const b1 = sample[i + 1] as number;
      const b2 = sample[i + 2] as number;
      if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80) {
        const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
        if (cp >= 0x800 && !(cp >= 0xd800 && cp <= 0xdfff) && !isDamage(cp)) {
          validMultibyte++;
          validBytes += 3;
          i += 3;
          continue;
        }
      }
    }
    if (b0 >= 0xf0 && b0 <= 0xf4 && i + 3 < sample.length) {
      const b1 = sample[i + 1] as number;
      const b2 = sample[i + 2] as number;
      const b3 = sample[i + 3] as number;
      if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80 && (b3 & 0xc0) === 0x80) {
        const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
        if (cp >= 0x10000 && cp <= 0x10ffff) {
          validMultibyte++;
          validBytes += 4;
          i += 4;
          continue;
        }
      }
    }
    invalidBytes++;
    i++;
  }
  if (invalidBytes === 0 || validMultibyte < 3 || validBytes < 4 * invalidBytes) return false;
  // If strict GB18030 decodes the sample cleanly as plausible Chinese, keep GB18030 (order of trust).
  const gb = decodedStrictly("gb18030", sample, whole);
  if (gb !== null) {
    const gbEval = weighed("gb18030", gb, sample);
    if (Number.isFinite(gbEval.likelihood) && gbEval.bits > 0 && !gbEval.swallowed) return false;
  }
  const lossy = new TextDecoder("utf-8").decode(sample).replaceAll("\ufffd", "");
  return !utf8Implausible(lossy);
}

/** The encoding the bytes are most likely text in, with how sure that is. */
export function chooseEncoding(bytes: Uint8Array): EncodingChoice {
  const { sample, whole } = sampleWindow(bytes);
  const scores = detectorScores(sample);
  const multibyte: Reading[] = [];
  const singleByte: Reading[] = [];

  for (const encoding of MULTIBYTE) {
    const text = decodedStrictly(encoding, sample, whole);
    if (text === null) continue;
    const known = multibyte.find((reading) => reading.sample === text);
    if (known) {
      known.score = Math.max(known.score, scores.get(encoding) ?? 0);
      continue;
    }
    const { likelihood, bits, swallowed, hasFullWidth } = weighed(encoding, text, sample);
    if (Number.isFinite(likelihood)) {
      multibyte.push({
        encoding,
        sample: text,
        likelihood,
        bits,
        swallowed,
        hasFullWidth,
        fits: false,
        letters: 0,
        beyond: 0,
        score: scores.get(encoding) ?? 0,
      });
    }
  }

  // Evaluate every single-byte encoding on its own rules before deduplicating identical text, so
  // an encoding that doesn't fit never suppresses one that does, nor lends its chardet score to it.
  for (const encoding of SINGLE_BYTE) {
    const text = decodedStrictly(encoding, sample, whole);
    if (text === null) continue;
    const score = scores.get(encoding) ?? 0;
    const wordCheck = inspectSingleByte(encoding, text);
    const known = singleByte.find((reading) => reading.sample === text);
    if (known) {
      if (wordCheck.fits) {
        if (!known.fits) {
          known.encoding = encoding;
          known.fits = true;
          known.letters = wordCheck.letters;
          known.beyond = wordCheck.beyond;
          known.score = score;
        } else {
          if (score > known.score) {
            known.encoding = encoding;
            known.score = score;
          }
        }
      } else if (!known.fits && score > known.score) {
        known.encoding = encoding;
        known.score = score;
      }
      continue;
    }
    singleByte.push({
      encoding,
      sample: text,
      likelihood: 0,
      bits: 0,
      swallowed: false,
      hasFullWidth: false,
      fits: wordCheck.fits,
      letters: wordCheck.letters,
      beyond: wordCheck.beyond,
      score,
    });
  }

  const chosen = choose(multibyte, singleByte, sample.length);
  return {
    encoding: chosen.encoding,
    text: new TextDecoder(chosen.encoding).decode(bytes),
    sure: chosen.sure,
  };
}

function choose(
  multibyte: Reading[],
  singleByte: Reading[],
  sampleLength: number,
): { encoding: string; sure: boolean } {
  const fitting = singleByte.filter((reading) => reading.fits);
  const single = [...(fitting.length > 0 ? fitting : singleByte)].sort(
    (a, b) => b.score - a.score,
  )[0];

  // Unmarked UTF-16 without a zero-byte pattern is never chosen where a single-byte reading gives words.
  const eligibleMultibyte =
    fitting.length > 0
      ? multibyte.filter((reading) => !reading.encoding.startsWith("utf-16"))
      : multibyte;

  const gb = eligibleMultibyte.find((reading) => reading.encoding === "gb18030");

  // Single-byte evidence:
  // - One fitting single-byte reading alone needs LONE_SCORE from chardet.
  // - Multiple competing fitting single-byte readings need CONFIDENT_SCORE, MARGIN_SCORE, AND
  //   enough letters/non-ASCII evidence that chardet's trigrams aren't just short-phrase noise.
  const enoughForCompeting = (reading: Reading): boolean => {
    if (reading.letters < COMPETING_SINGLE_MIN_LETTERS) return false;
    const isLatin = !(reading.encoding in SCRIPT_OF);
    return !isLatin || reading.beyond >= COMPETING_LATIN_MIN_BEYOND;
  };
  const singleShown =
    single?.fits === true &&
    single.score >= CONFIDENT_SCORE &&
    (fitting.length === 1 || enoughForCompeting(single));
  const singleLeads =
    fitting.length === 1
      ? (single?.score ?? 0) >= LONE_SCORE
      : single?.fits === true &&
        single.score >= CONFIDENT_SCORE &&
        enoughForCompeting(single) &&
        fitting.every((other) => other === single || single.score - other.score >= MARGIN_SCORE);

  // A fitting KOI8-R Cyrillic reading (e.g. lowercase Russian "дела"/"протокол", where chardet
  // scores short lowercase words low) contests a multibyte CJK reading.
  const gbBits = gb?.bits ?? Number.NEGATIVE_INFINITY;
  const nonLatinContests = fitting.some(
    (reading) =>
      reading.encoding === "koi8-r" && reading.beyond >= 4 && (reading.beyond >= 6 || gbBits < 6),
  );
  const singleContests = singleShown || nonLatinContests;

  // One-byte files have no multibyte character and never have enough evidence to be sure.
  if (sampleLength <= 1) {
    return { encoding: gb ? "gb18030" : "utf-8", sure: false };
  }

  const sortedMultibyte = [...eligibleMultibyte].sort((a, b) => b.likelihood - a.likelihood);
  let best = sortedMultibyte[0];

  // Order of trust: GB18030 is main's default when it decodes strictly.
  // Another multibyte reading replaces GB18030 only when BOTH hold:
  // (a) GB18030 is implausible on its own (swallowed ASCII letter, rare/unlikely characters, or
  //     clearly below another reading by GB18030_MARGIN_BITS while not strongly plausible), AND
  // (b) the rival is plausible and leads GB18030 by GB18030_MARGIN_BITS (or GB18030 swallowed).
  if (best && gb && best !== gb) {
    const lead = best.likelihood - gb.likelihood;
    const gbImplausible = gb.swallowed || gb.bits <= 0 || lead >= GB18030_MARGIN_BITS;
    const otherPlausible = !best.swallowed && best.hasFullWidth && best.bits > 0;
    if (!(gbImplausible && otherPlausible && (lead >= GB18030_MARGIN_BITS || gb.swallowed))) {
      best = gb;
    }
  }

  // A multibyte reading that swallowed an ASCII letter, has no full-width CJK (half-width katakana
  // alone), or is clearly less likely than random characters isn't plausible text.
  const loneLatin = fitting.length === 1 && single !== undefined && !(single.encoding in SCRIPT_OF);
  const multibyteImplausible =
    best === undefined ||
    best.swallowed ||
    !best.hasFullWidth ||
    best.bits <=
      -(best === gb && !singleContests && !loneLatin ? GB18030_MARGIN_BITS : MARGIN_BITS);

  if (single?.fits && multibyteImplausible) {
    const unrivalled = eligibleMultibyte.every(
      (reading) => reading.swallowed || !reading.hasFullWidth || reading.bits < MARGIN_BITS,
    );
    return { encoding: single.encoding, sure: singleLeads && unrivalled };
  }

  if (best?.hasFullWidth && !best.swallowed) {
    const bestCjk = countCjk(best.sample);
    const leads = eligibleMultibyte.every((other) => {
      if (other === best) return true;
      const diff = best.likelihood - other.likelihood;
      // A reading other than main's default (GB18030) must not be sure when another multibyte
      // reading is also plausible on its own on very short text (e.g. 4 common Joyo kanji colliding
      // with 4 common Hangul syllables).
      if (best !== gb && !other.swallowed && other.hasFullWidth && other.bits > 0 && bestCjk <= 4) {
        return false;
      }
      return diff >= MARGIN_BITS;
    });
    // Likelier than random characters, or, with no single-byte reading to rival it, not clearly less.
    const separated = best.bits > 0 || (best.bits > -MARGIN_BITS && fitting.length === 0);
    // Unmarked UTF-16 needs at least 4 CJK characters to be sure; punctuation alone is never sure.
    const enoughCjk = best.encoding.startsWith("utf-16") ? bestCjk >= 4 : bestCjk >= 1;
    return { encoding: best.encoding, sure: leads && separated && !singleContests && enoughCjk };
  }

  // Nothing plausible: keep main's default (GB18030 if strict, else lossy UTF-8), flagged.
  if (single?.fits) return { encoding: single.encoding, sure: false };
  return { encoding: gb ? "gb18030" : "utf-8", sure: false };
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

const isAsciiLowerByte = (b: number | undefined) => b !== undefined && b >= 0x61 && b <= 0x7a;
const isAsciiUpperByte = (b: number | undefined) => b !== undefined && b >= 0x41 && b <= 0x5a;
const isAsciiLetterByte = (b: number | undefined) => isAsciiLowerByte(b) || isAsciiUpperByte(b);

/**
 * Character positions in `decoded` (corresponding to `sample`) where a two-byte sequence's trail
 * byte is an ASCII letter swallowed from a neighbouring Latin word (e.g. "Krak" + f3 77 or
 * c5 73 + "a"). Kana are skipped later when scoring so Shift-JIS katakana aren't penalised.
 */
function swallowedPositions(encoding: string, sample: Uint8Array): Set<number> {
  const swallowed = new Set<number>();
  if (encoding === "euc-jp" || encoding.startsWith("utf-16")) return swallowed;
  let i = 0;
  let charPos = 0;
  // Track the previous standalone ASCII byte (never a previous two-byte character's trail byte).
  let prevAscii: number | undefined;
  while (i < sample.length) {
    const b0 = sample[i] as number;
    if (b0 < 0x80) {
      prevAscii = b0;
      i++;
      charPos++;
      continue;
    }
    if (encoding === "gb18030" && b0 === 0x80) {
      prevAscii = undefined;
      i++;
      charPos++;
      continue;
    }
    if (encoding === "shift_jis" && b0 >= 0xa1 && b0 <= 0xdf) {
      prevAscii = undefined;
      i++;
      charPos++;
      continue;
    }
    if (i + 1 >= sample.length) break;
    const b1 = sample[i + 1] as number;
    if (encoding === "gb18030" && b1 >= 0x30 && b1 <= 0x39) {
      prevAscii = undefined;
      i += 4;
      charPos++;
      continue;
    }
    const next = i + 2 < sample.length ? sample[i + 2] : undefined;
    const nextAscii = next !== undefined && next < 0x80 ? next : undefined;
    if (
      (isAsciiLowerByte(b1) && (isAsciiLetterByte(prevAscii) || isAsciiLowerByte(nextAscii))) ||
      (isAsciiUpperByte(b1) && (isAsciiUpperByte(prevAscii) || isAsciiUpperByte(nextAscii)))
    ) {
      swallowed.add(charPos);
    }
    prevAscii = undefined;
    i += 2;
    charPos++;
  }
  return swallowed;
}

/** One-time prior bits for kanji-only Japanese. */
const KANJI_ONLY_PRIOR_BITS = 0;
/** One-time prior bits for a hiragana run inside Chinese text (katakana in Chinese gets 0). */
const CHINESE_HIRAGANA_RUN_BITS = -4;

/**
 * A multibyte reading's log2 likelihood as text of its language (its best one, for UTF-16), and
 * the bits by which it beats as many characters of the encoding at random. Minus infinity when it
 * has a character no text has: a private-use or control character, or half-width katakana inside a
 * Latin word, or non-CJK garbage in unmarked UTF-16.
 */
function weighed(
  encoding: string,
  text: string,
  sample: Uint8Array,
): { likelihood: number; bits: number; swallowed: boolean; hasFullWidth: boolean } {
  const chars = [...text];
  const utf16 = encoding.startsWith("utf-16");
  const swallowedSet = swallowedPositions(encoding, sample);
  const hasKana = chars.some((char) => isKana(char.codePointAt(0) ?? 0));
  let hasFullWidth = false;
  let swallowedAny = false;
  for (let at = 0; at < chars.length; at++) {
    const code = (chars[at] as string).codePointAt(0) ?? 0;
    if (isHan(code) || isKana(code) || isHangul(code) || isCjkPunctuation(code))
      hasFullWidth = true;
    if (swallowedSet.has(at) && !isKana(code)) swallowedAny = true;
  }

  let likelihood = Number.NEGATIVE_INFINITY;
  let beyondTwoByte = 0;
  let halfWidthCount = 0;
  let asciiCount = 0;

  for (const language of LANGUAGES[encoding] ?? []) {
    let sum = language === "ja" && !hasKana ? KANJI_ONLY_PRIOR_BITS : 0;
    beyondTwoByte = 0;
    halfWidthCount = 0;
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
        halfWidthCount++;
        if (isAsciiLetter(chars[at - 1]) || isAsciiLetter(chars[at + 1])) {
          sum = Number.NEGATIVE_INFINITY;
          break;
        }
        sum += Math.log2(language === "ja" ? SHARES.halfWidthKana : SHARES.never);
        continue;
      }
      beyondTwoByte++;
      const swallowed = swallowedSet.has(at) && !isKana(code);
      sum += charLikelihood(char, code, language, hasKana, utf16, swallowed, chars[at - 1]);
    }
    likelihood = Math.max(likelihood, sum);
  }

  const ascii = asciiCount * ASCII_BITS;
  // Half-width katakana is a 1-byte code (7 bits of space), not a 2-byte character.
  const randomBits =
    beyondTwoByte * (REPERTOIRE_BITS[encoding] ?? 16) + halfWidthCount * Math.log2(128);
  return {
    likelihood,
    bits: likelihood - ascii + randomBits,
    swallowed: swallowedAny,
    hasFullWidth,
  };
}

function countCjk(text: string): number {
  let count = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (isHan(code) || isKana(code) || isHangul(code)) count++;
  }
  return count;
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
  /** Kanji-only Japanese text (names, headings) has no kana sharing its probability mass. */
  kanjiOnly: 0.85,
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
  code: number,
  language: Language,
  hasKana: boolean,
  utf16: boolean,
  swallowed: boolean,
  before: string | undefined,
): number {
  if (isDamage(code)) return Number.NEGATIVE_INFINITY;
  if (swallowed) return Math.log2(SHARES.never);
  if (isHan(code)) {
    if (language === "zh-Hans" || language === "zh-Hant") {
      return Math.log2(hanShare(char, language));
    }
    if (language === "ja") return Math.log2(kanjiShare(char, hasKana));
    return Math.log2(SHARES.hanja);
  }
  if (isKana(code)) {
    const isHiragana = code < 0x30a0;
    const share = isHiragana ? SHARES.hiragana : SHARES.katakana;
    if (language === "ja") return Math.log2(share);
    // Kana inside Chinese text counts as Chinese text (#4032): katakana carries no penalty, and a
    // hiragana run carries a mild one-time prior so Japanese prose with particles still separates.
    if (language === "zh-Hans" || language === "zh-Hant") {
      const continued = before !== undefined && isKana(before.codePointAt(0) ?? 0);
      return Math.log2(share) + (isHiragana && !continued ? CHINESE_HIRAGANA_RUN_BITS : 0);
    }
    return Math.log2(SHARES.foreign);
  }
  if (isHangul(code)) return Math.log2(language === "ko" ? hangulShare(char) : SHARES.never);
  if (isCjkPunctuation(code)) return Math.log2(SHARES.punctuation);
  if ((code >= 0xff10 && code <= 0xff19) || (code >= 0xff21 && code <= 0xff5a)) {
    return Math.log2(SHARES.fullWidthAscii);
  }
  if (code >= 0x2000 && code <= 0x2bff) return Math.log2(SHARES.symbol);
  // Unmarked UTF-16 without zero bytes must not interpret ASCII/Latin pairs as Indic/Arabic/etc.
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

function kanjiShare(char: string, hasKana: boolean): number {
  const standard = joyo().has(char)
    ? SHARES.joyo
    : jisFirstLevel().has(char)
      ? SHARES.jisFirstLevel
      : SHARES.otherKanji;
  const listed = listedShare(char, JOYO_BY_FREQUENCY, JOYO_SHARES);
  const weight = hasKana ? SHARES.kanji : SHARES.kanjiOnly;
  return weight * (SHARES.kanjiListed * listed + (1 - SHARES.kanjiListed) * standard);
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
 * symbol inside a word; its words are lower case, capitalised or upper case; a Latin text has
 * ASCII letters too (not CJK/Cyrillic bytes all beyond ASCII); and its letters beyond ASCII are
 * all a single language's.
 */
function inspectSingleByte(
  encoding: string,
  text: string,
): { fits: boolean; letters: number; beyond: number } {
  const script = SCRIPT_OF[encoding] ?? LATIN;
  const chars = [...text];
  const letters = new Set<string>();
  let all = 0;
  let beyond = 0;
  for (let at = 0; at < chars.length; at++) {
    const char = chars[at] as string;
    const code = char.codePointAt(0) ?? 0;
    if (
      (code >= 0x80 && code <= 0x9f) ||
      code === 0x00 ||
      (code >= 0x02 && code <= 0x08) ||
      (code >= 0x0e && code <= 0x1a) ||
      code === 0x7f
    ) {
      return { fits: false, letters: 0, beyond: 0 };
    }
    if (!LETTER.test(char)) {
      const touches = isLetter(chars[at - 1]) || isLetter(chars[at + 1]);
      const inside = isLetter(chars[at - 1]) && isLetter(chars[at + 1]);
      if (code >= 0x80 && !IN_WORD.has(char) && (inside || (touches && isSymbol(char)))) {
        return { fits: false, letters: 0, beyond: 0 };
      }
      continue;
    }
    all++;
    if (code < 0x80) continue;
    beyond++;
    if (/\p{M}/u.test(char) && !isLetter(chars[at - 1])) {
      return { fits: false, letters: 0, beyond: 0 };
    }
    if (!script.test(char) && !/\p{M}/u.test(char)) return { fits: false, letters: 0, beyond: 0 };
    if (script !== LATIN && (isAsciiLetter(chars[at - 1]) || isAsciiLetter(chars[at + 1]))) {
      return { fits: false, letters: 0, beyond: 0 };
    }
    letters.add(char.toLowerCase());
  }
  if (beyond === 0) return { fits: true, letters: all, beyond: 0 };
  // Short Polish/Czech words ("żółw", "zażółć", "kůň") can exceed half accented letters, while
  // CJK/Cyrillic decoded as Latin has no ASCII letters at all (or > 75% accented over long runs).
  if (script === LATIN && (beyond === all || (all >= 12 && beyond * 4 > all * 3))) {
    return { fits: false, letters: all, beyond };
  }
  if (!wordsHaveCase(chars)) return { fits: false, letters: all, beyond };
  if (encoding === "windows-1253" && /ς[\p{L}]/u.test(text)) {
    return { fits: false, letters: all, beyond };
  }
  if (encoding === "windows-874" && !thaiSpelled(chars)) {
    return { fits: false, letters: all, beyond };
  }
  const alphabets =
    OTHER_ALPHABETS[encoding] ??
    (WRITES[encoding] ?? []).map((language) => LATIN_LANGUAGES[language] ?? "");
  if (alphabets.length === 0) return { fits: true, letters: all, beyond };
  const fits = alphabets.some((alphabet) =>
    [...letters].every((letter) => /\p{M}/u.test(letter) || alphabet.includes(letter)),
  );
  return { fits, letters: all, beyond };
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
