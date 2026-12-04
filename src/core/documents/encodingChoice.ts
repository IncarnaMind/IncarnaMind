/**
 * Encoding choice for text files that neither BOM UTF-16, strict UTF-8 nor strict GB18030 decoded
 * cleanly without zero bytes (#4032). Pure, with no Node imports: processing and the Document
 * viewer share it.
 *
 * When no rival clears its evidence and margin thresholds, the reading stays unsure or falls back
 * to lossy UTF-8 for damaged UTF-8.
 */
import {
  isDamagedGb18030,
  type MultibyteReading,
  scoreMultibyte,
  scoreUtf16,
} from "./encodingMultibyte";
import {
  NON_LATIN_SCRIPT_OF,
  type SingleByteReading,
  scoreEnglishTrigrams,
  scoreSingleByte,
} from "./encodingSingleByte";
import { sampleWindow } from "./encodingUtf8";

export {
  DAMAGED_GB_MIN_BITS,
  DAMAGED_GB_MIN_HAN,
  isDamagedGb18030,
} from "./encodingMultibyte";
export {
  SAMPLE_BYTES,
  sampleWindow,
  UTF8_DAMAGED_TEXT_SHARE,
  UTF8_SINGLE_SURE_MAX_SHARE,
  utf8HighByteShare,
} from "./encodingUtf8";

export interface EncodingChoice {
  encoding: string;
  /** Non-null when `sample` already decoded the whole file; otherwise `decode.ts` streams `bytes` once. */
  text: string | null;
  sure: boolean;
  /** True when full `bytes` must decode strictly (`fatal: true`) in `encoding` (streaming decode). */
  strict?: boolean;
}

export const UTF16_MIN_CJK = 4;
export const REPLACE_MARGIN_BITS = 5;
export const SURE_MARGIN_BITS = 10;

export const MIN_NON_ASCII_SINGLE = 1;
export const SINGLE_LONE_SURE_SCORE = 25;
export const SINGLE_COMPETING_SURE_SCORE = 50;
export const SINGLE_COMPETING_MARGIN = 25;
export const SINGLE_COMPETING_MIN_LETTERS = 24;
export const SINGLE_COMPETING_LATIN_MIN_BEYOND = 4;
export const SINGLE_NON_LATIN_MIN_WORDS = 3;
export const SINGLE_THAI_MIN_LETTERS = 12;

export const GB_COLLISION_MIN_WORDS = 4;
export const GB_COLLISION_MIN_LEAD_OVER_EN = 15;
export const GB_COLLISION_COMPETING_MIN_BEYOND_LETTERS = 2;

const isAsciiLetterByte = (byte: number) =>
  (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);

/**
 * Full-width CJK punctuation byte pairs in GB18030 (`0xA1 0xA1..0xFE` CJK symbols/brackets/quotes
 * and `0xA3` full-width punctuation such as `（`, `）`, `，`, `：`, `；`, `！`, `？`, excluding
 * full-width ASCII letters so Polish `Łó` (`0xA3 0xF3`) is never treated as CJK punctuation).
 */
function isGbCjkPunctPair(b0: number, b1: number): boolean {
  if (b0 === 0xa1 && b1 >= 0xa1 && b1 <= 0xfe) return true;
  if (b0 !== 0xa3 || b1 < 0xa1 || b1 > 0xfe) return false;
  return b1 <= 0xaf || (b1 >= 0xba && b1 <= 0xc0) || (b1 >= 0xdb && b1 <= 0xe0) || b1 >= 0xfb;
}

/**
 * Whether every contiguous non-ASCII byte run across all of `bytes` touches an ASCII letter and is
 * never a GB18030 full-width CJK punctuation mark (the byte shape of Western single-byte accented
 * letters or punctuation inside Latin words that happen to decode as strict GB18030). Scans the
 * whole input so a Chinese line past the 64 KB sample window cannot be misread as single-byte
 * Latin; real Chinese text exits in one pass on its first free-standing run or CJK punctuation.
 */
export function hasLatinWordGbShape(bytes: Uint8Array): boolean {
  let hasRun = false;
  let i = 0;
  while (i < bytes.length) {
    if ((bytes[i] as number) < 0x80) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < bytes.length && (bytes[j] as number) >= 0x80) j++;
    if (j - i === 2 && isGbCjkPunctPair(bytes[i] as number, bytes[i + 1] as number)) return false;
    const leftLetter = i > 0 && isAsciiLetterByte(bytes[i - 1] as number);
    const rightLetter = j < bytes.length && isAsciiLetterByte(bytes[j] as number);
    if (!leftLetter && !rightLetter) return false;
    hasRun = true;
    i = j;
  }
  return hasRun;
}

function tailHighBytesOf(
  bytes: Uint8Array,
  start: number,
  sampleLength: number,
): Uint8Array | null {
  const tailStart = start + sampleLength;
  if (tailStart >= bytes.length) return null;
  let mask: Uint8Array | null = null;
  for (let i = tailStart; i < bytes.length; i++) {
    const b = bytes[i] as number;
    if (b >= 0x80) {
      if (mask === null) mask = new Uint8Array(128);
      mask[b - 0x80] = 1;
    }
  }
  return mask;
}

/**
 * Single-byte override for strict GB18030 bytes that actually hold Western Latin prose (#4032).
 * Applies only when every non-ASCII run across the file matches Latin-word byte shape and the
 * winning single-byte reading has symbols in ordinary positions, at least four words, and trigrams
 * clearly ahead of English. Stays unsure whenever another fitting page decodes the same bytes to
 * different letters without at least two accented letters and a clear trigram lead separating them.
 */
export function chooseGb18030Override(bytes: Uint8Array): EncodingChoice | null {
  if (!hasLatinWordGbShape(bytes)) return null;

  const { sample, start, whole } = sampleWindow(bytes);
  const tailHighBytes = whole ? null : tailHighBytesOf(bytes, start, sample.length);
  const scored = scoreSingleByte(sample, whole, tailHighBytes).sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (
    !best?.symbolsInPlace ||
    best.longWords < GB_COLLISION_MIN_WORDS ||
    best.score - scoreEnglishTrigrams(sample) < GB_COLLISION_MIN_LEAD_OVER_EN
  ) {
    return null;
  }

  // `scoreSingleByte` merges readings with identical decoded text, so any other fitting reading
  // decodes the same bytes to different letters.
  const rival = scored.find((reading) => reading.fits && reading !== best);
  const sure =
    !best.ambiguousTail &&
    (!rival ||
      (best.beyondLetters >= GB_COLLISION_COMPETING_MIN_BEYOND_LETTERS &&
        best.score - rival.score >= SINGLE_COMPETING_MARGIN));

  const full = whole && sample === bytes;
  return {
    encoding: best.encoding,
    text: full ? best.sample : null,
    sure,
    ...(full ? {} : { strict: true }),
  };
}

/**
 * Whether decoded UTF-16 text contains an ASCII space, tab, line end, digit or printable letter
 * (whose UTF-16 code unit holds a zero high byte).
 */
function hasUtf16AsciiZero(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code <= 0x7e)) {
      return true;
    }
  }
  return false;
}

/**
 * Unmarked CJK UTF-16 on even-length bytes holding zero bytes (for example `"共25个字段。"`),
 * scored only between UTF-16LE and UTF-16BE. Marked sure only when the decoded sample holds the
 * zero bytes UTF-16 writes for spaces, digits, line ends or ASCII letters.
 */
export function chooseUtf16WithoutMark(bytes: Uint8Array): EncodingChoice | null {
  if (bytes.length < UTF16_MIN_CJK * 2 || bytes.length % 2 !== 0) return null;
  const { sample, whole } = sampleWindow(bytes);
  const evenLen = sample.length & ~1;
  const evenSample = evenLen === sample.length ? sample : sample.subarray(0, evenLen);
  const full = whole && evenSample === bytes;
  const readings = scoreUtf16(evenSample, full).sort((a, b) => b.likelihood - a.likelihood);
  const best = readings[0];
  if (!best || best.bits <= 0 || !best.hasFullWidth || best.cjkCount < UTF16_MIN_CJK) return null;
  const lead = readings[1] ? best.likelihood - readings[1].likelihood : best.bits;
  const minLead = Math.min(best.bits, lead);
  if (minLead < REPLACE_MARGIN_BITS) return null;
  const sure = minLead >= SURE_MARGIN_BITS && hasUtf16AsciiZero(best.sample);
  return full
    ? { encoding: best.encoding, text: best.sample, sure }
    : { encoding: best.encoding, text: null, sure, strict: true };
}

/** Decides an encoding for non-zero bytes without decoding large files more than once. */
export function chooseEncoding(
  bytes: Uint8Array,
  options: { rejected?: ReadonlySet<string>; allowSingleSure?: boolean } = {},
): EncodingChoice {
  const { rejected, allowSingleSure = true } = options;
  const { sample, start, whole } = sampleWindow(bytes);
  const full = whole && sample === bytes;
  const fallbackLossyUtf8 = (): EncodingChoice => ({ encoding: "utf-8", text: null, sure: false });

  if (sample.length <= 1) return fallbackLossyUtf8();

  const tailHighBytes = whole ? null : tailHighBytesOf(bytes, start, sample.length);
  const singleByte = scoreSingleByte(sample, whole, tailHighBytes);
  const fitting = singleByte.filter((reading) => reading.fits && !rejected?.has(reading.encoding));
  const multibyte = scoreMultibyte(sample, whole).filter(
    (reading) => !rejected?.has(reading.encoding),
  );

  // Unmarked UTF-16 without zero bytes never beats a fitting single-byte reading and is never sure.
  const eligibleMultibyte =
    fitting.length > 0
      ? multibyte.filter((reading) => !reading.encoding.startsWith("utf-16"))
      : multibyte;

  const sortedMb = [...eligibleMultibyte].sort((a, b) => b.likelihood - a.likelihood);
  const bestMb = sortedMb[0];

  // Stable sort preserves SINGLE_BYTE tie-breaking order (windows-1252 first).
  const sortedSingle = [...fitting].sort((a, b) => b.score - a.score);
  const bestSingle = sortedSingle[0];
  const secondSingle = sortedSingle[1];

  const mbPlausible = (reading: MultibyteReading | undefined): reading is MultibyteReading => {
    if (!reading || reading.bits <= 0) return false;
    if (reading.encoding.startsWith("utf-16") && reading.cjkCount < UTF16_MIN_CJK) return false;
    // Half-width katakana alone is eligible only when no single-byte reading fits.
    if (!reading.hasFullWidth && fitting.length > 0) return false;
    return true;
  };

  const singleCanContestMb =
    bestSingle !== undefined &&
    bestSingle.score >= SINGLE_COMPETING_SURE_SCORE &&
    (fitting.length === 1 || enoughCompetingSingle(bestSingle));

  if (mbPlausible(bestMb)) {
    const leadOverRivals = sortedMb
      .slice(1)
      .reduce(
        (min, other) => Math.min(min, bestMb.likelihood - other.likelihood),
        Number.POSITIVE_INFINITY,
      );
    const minLead = Math.min(bestMb.bits, leadOverRivals);
    if (minLead >= REPLACE_MARGIN_BITS) {
      // A file of only non-zero bytes is never sure as unmarked UTF-16.
      const sure =
        !bestMb.encoding.startsWith("utf-16") &&
        bestMb.hasFullWidth &&
        !singleCanContestMb &&
        minLead >= SURE_MARGIN_BITS;
      return full
        ? { encoding: bestMb.encoding, text: bestMb.sample, sure }
        : { encoding: bestMb.encoding, text: null, sure, strict: true };
    }
  }

  // A damaged GBK file reads as lossy GB18030 with U+FFFD, flagged, rather than single-byte.
  if (!rejected?.has("gb18030") && isDamagedGb18030(sample)) {
    return { encoding: "gb18030", text: null, sure: false };
  }

  if (bestSingle !== undefined && bestSingle.beyond >= MIN_NON_ASCII_SINGLE) {
    const lone = fitting.length === 1;
    const margin = secondSingle ? bestSingle.score - secondSingle.score : bestSingle.score;
    const isNonLatin = bestSingle.encoding in NON_LATIN_SCRIPT_OF;
    // Thai writes no spaces between words, so judge it by Thai letter count, vowel marks in order
    // (`hasThaiVowel` + `inspectThai`), and Thai bigram score. On every other page (Latin
    // included), any reading holding a multi-letter word wholly beyond ASCII needs three such
    // words of at least three letters to be sure (#4032).
    const enoughBeyondWords =
      bestSingle.encoding === "windows-874"
        ? bestSingle.beyondLetters >= SINGLE_THAI_MIN_LETTERS &&
          bestSingle.hasThaiVowel &&
          bestSingle.score >= SINGLE_COMPETING_SURE_SCORE
        : !(isNonLatin || bestSingle.beyondOnlyLongWords > 0) ||
          bestSingle.beyondOnlyLongWords >= SINGLE_NON_LATIN_MIN_WORDS;
    // A non-Western Latin page (1250/1254/1257/1258) does not write English, so English text with
    // one damaged byte (e.g. "Fridaž") must not become sure as 1250 when English trigrams beat it.
    const englishBeatsNonWesternLatin =
      !isNonLatin &&
      bestSingle.encoding !== "windows-1252" &&
      bestSingle.encoding !== "iso-8859-15" &&
      bestSingle.beyondLetters > 0 &&
      scoreEnglishTrigrams(sample) >= bestSingle.score;
    const singleLeads =
      !bestSingle.ambiguousTail &&
      bestSingle.symbolsInPlace &&
      enoughBeyondWords &&
      !englishBeatsNonWesternLatin &&
      (lone
        ? bestSingle.loneScore >= SINGLE_LONE_SURE_SCORE
        : bestSingle.score >= SINGLE_COMPETING_SURE_SCORE &&
          enoughCompetingSingle(bestSingle) &&
          margin >= SINGLE_COMPETING_MARGIN);
    const mbRivalStrong = eligibleMultibyte.some(
      (reading) => reading.hasFullWidth && reading.bits >= REPLACE_MARGIN_BITS,
    );
    return {
      encoding: bestSingle.encoding,
      text: full ? bestSingle.sample : null,
      sure: allowSingleSure && singleLeads && !mbRivalStrong,
    };
  }

  return fallbackLossyUtf8();
}

function enoughCompetingSingle(reading: SingleByteReading): boolean {
  if (reading.letters < SINGLE_COMPETING_MIN_LETTERS) return false;
  const isLatin = !(reading.encoding in NON_LATIN_SCRIPT_OF);
  return !isLatin || reading.beyond >= SINGLE_COMPETING_LATIN_MIN_BEYOND;
}

/**
 * Validates that `bytes` decodes strictly in `encoding` in 2 MB streaming chunks, keeping peak
 * memory bounded on 200 MB+ files instead of allocating a discarded full string.
 */
const VALIDATE_CHUNK_BYTES = 2 * 1024 * 1024;
export function isStrictOnFullBytes(encoding: string, bytes: Uint8Array): boolean {
  try {
    const decoder = new TextDecoder(encoding, { fatal: true });
    for (let offset = 0; offset < bytes.length; offset += VALIDATE_CHUNK_BYTES) {
      const end = Math.min(bytes.length, offset + VALIDATE_CHUNK_BYTES);
      decoder.decode(bytes.subarray(offset, end), { stream: end < bytes.length });
    }
    return true;
  } catch {
    return false;
  }
}
