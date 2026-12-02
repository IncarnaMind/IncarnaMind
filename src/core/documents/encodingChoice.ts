/**
 * Encoding gate for text files without a byte-order mark (#4032). Pure, with no Node imports:
 * processing and the Document viewer share it.
 *
 * Gate order (after BOM, zero-byte UTF-16, strict UTF-8, and nearly-valid UTF-8 in `decode.ts`):
 * 1. Compute main's reading M on the 64 KB sample (`gb18030` if strict, else lossy `utf-8`).
 * 2. If M is strict `gb18030` and passes `gb18030Plausible` ON ITS OWN TEXT ONLY:
 *    verify full `bytes` decodes strictly in `gb18030` and return M (`sure: true`). Stop.
 *    Nothing else is scored, so nothing can outscore a plausible GB18030 file.
 * 3. Only when M is implausible (failed the GB18030 gate, or wasn't strict GB18030) are other
 *    readings scored. One replaces M only when it is plausible on its own, the sample gives at
 *    least `K` non-ASCII characters of evidence, and it leads rivals by the margin. It is `sure`
 *    only above a second, higher bound; otherwise flagged. Under `K` non-ASCII characters, or
 *    when nothing qualifies, M's text stays, flagged.
 */
import {
  gb18030CorruptsLatin,
  gb18030Plausible,
  type MultibyteReading,
  scoreMultibyte,
} from "./encodingMultibyte";
import { NON_LATIN_SCRIPT_OF, type SingleByteReading, scoreSingleByte } from "./encodingSingleByte";
import { decodedStrictly, sampleWindow } from "./encodingUtf8";

export { gb18030Plausible } from "./encodingMultibyte";
export { isNearlyValidUtf8, SAMPLE_BYTES, sampleWindow } from "./encodingUtf8";

export interface EncodingChoice {
  encoding: string;
  /** Non-null when `sample` already decoded the whole file; otherwise `decode.ts` decodes `bytes` once. */
  text: string | null;
  sure: boolean;
}

/**
 * Minimum non-ASCII characters required before a multibyte rival may replace an implausible M.
 * Calibrated on tuning B1/B2/B3 corpora so tiny ambiguous snippets stay as M (flagged).
 */
const MIN_NON_ASCII_MULTIBYTE = 3;

/**
 * Minimum non-ASCII characters required before a single-byte rival may replace a strict-GB18030 M
 * (when M is lossy UTF-8 with U+FFFD or swallowed an ASCII letter inside a Latin word, even 1
 * non-ASCII letter in an unambiguous single-byte text can replace M, while `sure` still requires
 * higher evidence below).
 */
const MIN_NON_ASCII_SINGLE_OVER_GB = 4;

/** Bits a multibyte candidate must lead every rival (and M) by to replace M (flagged). */
const REPLACE_MARGIN_BITS = 5;
/** Higher lead and self-likelihood bound required to declare a multibyte replacement `sure`. */
const SURE_MARGIN_BITS = 10;
const SURE_SELF_BITS = 8;

/** chardet score bounds for single-byte candidates (replace vs sure). */
const SINGLE_LONE_SURE_SCORE = 25;
const SINGLE_COMPETING_SURE_SCORE = 50;
const SINGLE_COMPETING_MARGIN = 25;
const SINGLE_COMPETING_MIN_LETTERS = 24;
const SINGLE_COMPETING_LATIN_MIN_BEYOND = 4;

/** Decides the encoding for `bytes` (without decoding large files more than once). */
export function chooseEncoding(bytes: Uint8Array): EncodingChoice {
  const { sample, whole } = sampleWindow(bytes);

  // Step 3 (the Gate): test main's GB18030 reading on its own text only.
  const gbSample = decodedStrictly("gb18030", sample, whole);
  if (gbSample !== null && gb18030Plausible(gbSample, sample)) {
    if (whole && sample === bytes) {
      return { encoding: "gb18030", text: gbSample, sure: true };
    }
    const fullGb = tryStrictChunked("gb18030", bytes);
    if (fullGb !== null) {
      return { encoding: "gb18030", text: fullGb, sure: true };
    }
  }

  // Lazily check full-file GB18030 validity only when needed (avoids scanning 30 MB+ Big5/Shift-JIS
  // files twice as GB18030 when a multibyte candidate already wins cleanly on the 64 KB sample).
  let gbValidFullCached: boolean | undefined;
  const isGbValidFull = (): boolean => {
    if (gbValidFullCached === undefined) {
      gbValidFullCached =
        gbSample !== null && ((whole && sample === bytes) || isStrictOnFullBytes("gb18030", bytes));
    }
    return gbValidFullCached;
  };
  const fallbackM = (): EncodingChoice =>
    isGbValidFull()
      ? { encoding: "gb18030", text: whole && sample === bytes ? gbSample : null, sure: false }
      : { encoding: "utf-8", text: null, sure: false };

  // One-byte files never carry enough evidence to replace M.
  if (sample.length <= 1) return fallbackM();

  // Step 4: M is implausible — score multibyte and single-byte candidates on the 64 KB sample only.
  const singleByte = scoreSingleByte(sample, whole);
  const fitting = singleByte.filter((reading) => reading.fits);
  const multibyte = scoreMultibyte(sample, whole, gbSample !== null);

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

  const mbPlausible = (reading: MultibyteReading | undefined): reading is MultibyteReading => {
    if (!reading) return false;
    if (reading.bits <= 0) return false;
    if (reading.cjkCount < MIN_NON_ASCII_MULTIBYTE) return false;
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
    ((bestSingle.score >= SINGLE_COMPETING_SURE_SCORE &&
      (fitting.length === 1 || enoughCompetingSingle(bestSingle))) ||
      (bestSingle.encoding === "koi8-r" && bestSingle.beyond >= 4));

  // Evaluate multibyte replacement.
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
      const fullText =
        whole && sample === bytes ? bestMb.sample : tryStrictChunked(bestMb.encoding, bytes);
      if (fullText !== null) {
        // Unmarked UTF-16 needs >= 4 CJK characters to be sure; non-GB18030 needs SURE bounds.
        const enoughForSure = bestMb.encoding.startsWith("utf-16")
          ? bestMb.cjkCount >= 4
          : bestMb.cjkCount >= MIN_NON_ASCII_MULTIBYTE;
        const sure =
          enoughForSure &&
          bestMb.hasFullWidth &&
          !singleCanContestMb &&
          bestMb.bits >= SURE_SELF_BITS &&
          minLead >= SURE_MARGIN_BITS;
        return {
          encoding: bestMb.encoding,
          text: fullText,
          sure,
        };
      }
    }
  }

  // Evaluate single-byte replacement when no multibyte candidate qualified (or multibyte lost).
  if (bestSingle !== undefined) {
    const nonAsciiSingle =
      bestSingle.beyond > 0 ? bestSingle.beyond : countNonAscii(bestSingle.sample);
    const gbValidFull = isGbValidFull();
    const gbCorruptedLatin =
      gbValidFull && gbSample !== null && gb18030CorruptsLatin(gbSample, sample);
    // When M is broken (lossy UTF-8 with U+FFFD or GB18030 that corrupted a Latin word), even 1
    // non-ASCII letter can replace M if unambiguous or supported by long prose; when M is intact
    // GB18030 Han, require >= MIN_NON_ASCII_SINGLE_OVER_GB non-ASCII letters.
    const minEvidence = gbValidFull && !gbCorruptedLatin ? MIN_NON_ASCII_SINGLE_OVER_GB : 1;
    const mbRivalStrong = eligibleMultibyte.some(
      (reading) => reading.hasFullWidth && reading.bits >= REPLACE_MARGIN_BITS,
    );
    if (nonAsciiSingle >= minEvidence) {
      const lone = fitting.length === 1;
      const singleLeads = lone
        ? bestSingle.score >= SINGLE_LONE_SURE_SCORE && bestSingle.beyond >= 1
        : bestSingle.score >= SINGLE_COMPETING_SURE_SCORE &&
          enoughCompetingSingle(bestSingle) &&
          fitting.every(
            (other) =>
              other === bestSingle || bestSingle.score - other.score >= SINGLE_COMPETING_MARGIN,
          );
      // Do not replace M with a low-evidence competing single-byte guess that disagrees with rivals
      // on a tiny snippet (e.g. 1 accented letter in "Dobrý den" fitting both 1250 and 1254).
      const enoughEvidenceToReplace =
        lone || bestSingle.beyond >= 2 || bestSingle.letters >= SINGLE_COMPETING_MIN_LETTERS;
      const canReplace =
        enoughEvidenceToReplace &&
        (lone ||
          !gbValidFull ||
          gbCorruptedLatin ||
          bestSingle.score >= SINGLE_LONE_SURE_SCORE ||
          (bestSingle.encoding === "koi8-r" && bestSingle.beyond >= 4));
      if (canReplace) {
        const sure =
          singleLeads &&
          !mbRivalStrong &&
          (lone ? bestSingle.beyond >= 2 || bestSingle.encoding in NON_LATIN_SCRIPT_OF : true);
        return {
          encoding: bestSingle.encoding,
          text: whole && sample === bytes ? bestSingle.sample : null,
          sure,
        };
      }
    }
  }

  return fallbackM();
}

function enoughCompetingSingle(reading: SingleByteReading): boolean {
  if (reading.letters < SINGLE_COMPETING_MIN_LETTERS) return false;
  const isLatin = !(reading.encoding in NON_LATIN_SCRIPT_OF);
  return !isLatin || reading.beyond >= SINGLE_COMPETING_LATIN_MIN_BEYOND;
}

function countNonAscii(text: string): number {
  let count = 0;
  for (const char of text) {
    if ((char.codePointAt(0) ?? 0) >= 0x80) count++;
  }
  return count;
}

/**
 * Validates that `bytes` decodes strictly in `encoding` in 4 MB streaming chunks, keeping peak
 * memory bounded on 200 MB+ files instead of allocating a discarded 400 MB string.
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

/** Single-pass strict streaming decode in 2 MB chunks (bounds ICU buffer and avoids double decode). */
function tryStrictChunked(encoding: string, bytes: Uint8Array): string | null {
  try {
    const decoder = new TextDecoder(encoding, { fatal: true });
    let out = "";
    for (let offset = 0; offset < bytes.length; offset += VALIDATE_CHUNK_BYTES) {
      const end = Math.min(bytes.length, offset + VALIDATE_CHUNK_BYTES);
      out += decoder.decode(bytes.subarray(offset, end), { stream: end < bytes.length });
    }
    return out;
  } catch {
    return null;
  }
}
