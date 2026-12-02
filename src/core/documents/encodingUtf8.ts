/**
 * UTF-8 sampling and nearly-valid UTF-8 detection (#4032). Pure, with no Node imports:
 * processing and the Document viewer share it.
 */

/** How much of a file, from its first non-ASCII byte, encoding checks inspect (bounds time and memory). */
export const SAMPLE_BYTES = 64 * 1024;
const CONTEXT_BYTES = 256;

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
  const sample = start === 0 && end === bytes.length ? bytes : bytes.subarray(start, end);
  return { sample, start, whole: end === bytes.length };
}

/** The bytes decoded strictly, or null when they aren't valid in the encoding. */
export function decodedStrictly(
  encoding: string,
  sample: Uint8Array,
  whole: boolean,
): string | null {
  try {
    // Streamed when the sample ends inside the file, so a character cut at the boundary isn't broken.
    return new TextDecoder(encoding, { fatal: true }).decode(sample, { stream: !whole });
  } catch {
    return null;
  }
}

/** C1 controls, private-use ranges, and replacement character. */
export const isDamageCode = (code: number): boolean =>
  (code >= 0x80 && code <= 0x9f) ||
  (code >= 0xe000 && code <= 0xf8ff) ||
  code === 0xfffd ||
  code >= 0xf0000;

/**
 * Whether a non-strict-UTF-8 byte stream is nearly valid UTF-8 (valid multibyte characters far
 * outnumber damaged bytes, as when one byte of a UTF-8 file is corrupted, while single-byte files
 * with accented letters have zero valid UTF-8 multibyte sequences). Skips firing when strict
 * GB18030 passes the gate on its own text.
 */
export function isNearlyValidUtf8(
  bytes: Uint8Array,
  isPlausibleGb18030: (gbSample: string, sample: Uint8Array) => boolean,
): boolean {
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
        if (cp >= 0xa0) {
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
        if (cp >= 0x800 && !(cp >= 0xd800 && cp <= 0xdfff) && !isDamageCode(cp)) {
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
        if (cp >= 0x10000 && cp <= 0x10ffff && !isDamageCode(cp)) {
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
  const gb = decodedStrictly("gb18030", sample, whole);
  if (gb !== null && isPlausibleGb18030(gb, sample)) return false;
  return true;
}
