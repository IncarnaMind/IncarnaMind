/**
 * Encoding gate for text files without a byte-order mark (#4032). Pure, with no Node imports:
 * processing and the Document viewer share it.
 *
 * A sign of implausibility on GB18030 is only a reason to score rival encodings; when no rival
 * clears its evidence and margin thresholds, main's reading and sureness stay untouched.
 */
import { gb18030Plausible, type MultibyteReading, scoreMultibyte } from "./encodingMultibyte";
import { NON_LATIN_SCRIPT_OF, type SingleByteReading, scoreSingleByte } from "./encodingSingleByte";
import { decodedStrictly, sampleWindow } from "./encodingUtf8";

export { gb18030Plausible } from "./encodingMultibyte";
export { isNearlyValidUtf8, SAMPLE_BYTES, sampleWindow } from "./encodingUtf8";

export interface EncodingChoice {
  encoding: string;
  /** Non-null when `sample` already decoded the whole file; otherwise `decode.ts` streams `bytes` once. */
  text: string | null;
  sure: boolean;
  /** True when full `bytes` must decode strictly (`fatal: true`) in `encoding` (streaming decode). */
  strict?: boolean;
}

const MIN_NON_ASCII_MULTIBYTE = 3;
const UTF16_MIN_CJK = 4;
const REPLACE_MARGIN_BITS = 5;
const SURE_MARGIN_BITS = 10;
const SURE_SELF_BITS = 8;

const MIN_NON_ASCII_SINGLE = 2;
const SINGLE_LONE_SURE_SCORE = 25;
const SINGLE_COMPETING_SURE_SCORE = 50;
const SINGLE_COMPETING_MARGIN = 25;
const SINGLE_COMPETING_MIN_LETTERS = 24;
const SINGLE_COMPETING_LATIN_MIN_BEYOND = 4;

/** Decides the encoding for `bytes` without decoding large files more than once. */
export function chooseEncoding(bytes: Uint8Array, rejected?: ReadonlySet<string>): EncodingChoice {
  const { sample, whole } = sampleWindow(bytes);
  const full = whole && sample === bytes;

  const gbAllowed = !rejected?.has("gb18030");
  const gbSample = gbAllowed ? decodedStrictly("gb18030", sample, whole) : null;
  if (gbSample !== null && gb18030Plausible(gbSample, sample)) {
    return full
      ? { encoding: "gb18030", text: gbSample, sure: true }
      : { encoding: "gb18030", text: null, sure: true, strict: true };
  }

  let gbValidFullCached: boolean | undefined;
  const isGbValidFull = (): boolean => {
    if (gbValidFullCached === undefined) {
      gbValidFullCached = gbSample !== null && (full || isStrictOnFullBytes("gb18030", bytes));
    }
    return gbValidFullCached;
  };
  const fallbackM = (): EncodingChoice =>
    isGbValidFull()
      ? { encoding: "gb18030", text: full ? gbSample : null, sure: true, strict: !full }
      : { encoding: "utf-8", text: null, sure: false };

  if (sample.length <= 1) return fallbackM();

  const singleByte = scoreSingleByte(sample, whole);
  const fitting = singleByte.filter((reading) => reading.fits && !rejected?.has(reading.encoding));
  const multibyte = scoreMultibyte(sample, whole, gbSample !== null).filter(
    (reading) => !rejected?.has(reading.encoding),
  );

  // Unmarked UTF-16 without zero-byte rhythm never beats a fitting single-byte reading.
  const eligibleMultibyte =
    fitting.length > 0
      ? multibyte.filter((reading) => !reading.encoding.startsWith("utf-16"))
      : multibyte;

  const gbReading = eligibleMultibyte.find((reading) => reading.encoding === "gb18030");
  const sortedMb = [...eligibleMultibyte]
    .filter((reading) => reading.encoding !== "gb18030")
    .sort((a, b) => b.likelihood - a.likelihood);
  const bestMb = sortedMb[0];

  const sortedSingle = [...fitting].sort((a, b) => b.score - a.score);
  const bestSingle = sortedSingle[0];
  const secondSingle = sortedSingle[1];

  const mbPlausible = (reading: MultibyteReading | undefined): reading is MultibyteReading => {
    if (!reading) return false;
    if (reading.bits <= 0) return false;
    const minCjk = reading.encoding.startsWith("utf-16") ? UTF16_MIN_CJK : MIN_NON_ASCII_MULTIBYTE;
    if (reading.cjkCount < minCjk) return false;
    // Half-width katakana alone is eligible only when no single-byte reading fits.
    if (
      !reading.hasFullWidth &&
      (fitting.length > 0 || reading.halfWidthCount < MIN_NON_ASCII_MULTIBYTE)
    ) {
      return false;
    }
    return true;
  };

  const singleCanContestMb =
    bestSingle !== undefined &&
    bestSingle.score >= SINGLE_COMPETING_SURE_SCORE &&
    (fitting.length === 1 || enoughCompetingSingle(bestSingle));

  if (mbPlausible(bestMb)) {
    const leadOverM = gbReading ? bestMb.likelihood - gbReading.likelihood : bestMb.bits;
    const leadOverRivals = sortedMb
      .slice(1)
      .reduce(
        (min, other) => Math.min(min, bestMb.likelihood - other.likelihood),
        Number.POSITIVE_INFINITY,
      );
    const minLead = Math.min(leadOverM, leadOverRivals);
    if (minLead >= REPLACE_MARGIN_BITS) {
      const sure =
        bestMb.hasFullWidth &&
        !singleCanContestMb &&
        bestMb.bits >= SURE_SELF_BITS &&
        minLead >= SURE_MARGIN_BITS;
      return full
        ? { encoding: bestMb.encoding, text: bestMb.sample, sure }
        : { encoding: bestMb.encoding, text: null, sure, strict: true };
    }
  }

  if (bestSingle !== undefined && bestSingle.beyond >= MIN_NON_ASCII_SINGLE) {
    const lone = fitting.length === 1;
    const margin = secondSingle ? bestSingle.score - secondSingle.score : bestSingle.score;
    const singleLeads = lone
      ? bestSingle.score >= SINGLE_LONE_SURE_SCORE
      : bestSingle.score >= SINGLE_COMPETING_SURE_SCORE &&
        enoughCompetingSingle(bestSingle) &&
        margin >= SINGLE_COMPETING_MARGIN;
    const canReplace = isGbValidFull() ? singleLeads : lone || margin > 0;
    if (canReplace) {
      const mbRivalStrong = eligibleMultibyte.some(
        (reading) => reading.hasFullWidth && reading.bits >= REPLACE_MARGIN_BITS,
      );
      return {
        encoding: bestSingle.encoding,
        text: full ? bestSingle.sample : null,
        sure: singleLeads && !mbRivalStrong,
      };
    }
  }

  return fallbackM();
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
