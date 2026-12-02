/**
 * UTF-8 sampling and damaged-UTF-8 high-byte share (#4032). Pure, with no Node imports:
 * processing and the Document viewer share it.
 */

/** How much of a file, from its first non-ASCII byte, encoding checks inspect (bounds time and memory). */
export const SAMPLE_BYTES = 64 * 1024;
const CONTEXT_BYTES = 256;

/** Share of high bytes in valid UTF-8 sequences at or above which non-strict bytes keep lossy UTF-8. */
export const UTF8_DAMAGED_TEXT_SHARE = 0.5;
/** Single-byte rivals are sure only strictly below this valid-UTF-8 high-byte share. */
export const UTF8_SINGLE_SURE_MAX_SHARE = 0.05;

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
 * Fraction of non-ASCII bytes (`>= 0x80`) in `sample` that sit inside well-formed UTF-8 multi-byte
 * sequences (excluding C1 controls, surrogates, and damage code points). Accidental 2-byte pairs
 * embedded inside a run dominated by invalid UTF-8 high bytes (as in Thai Windows-874 or
 * Ukrainian Windows-1251) are not counted as valid UTF-8, while real damaged UTF-8 words still
 * count every valid character.
 */
export function utf8HighByteShare(sample: Uint8Array, whole: boolean): number {
  const limit = whole ? sample.length : Math.max(0, sample.length - 3);
  // 0 = ASCII, 1 = invalid high byte, 2 = valid 2-byte UTF-8, 3 = valid 3- or 4-byte UTF-8.
  const kind = new Uint8Array(limit);
  let i = 0;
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
          kind[i] = 2;
          if (i + 1 < limit) kind[i + 1] = 2;
          i += 2;
          continue;
        }
      }
    }
    if (b0 >= 0xe0 && b0 <= 0xef && i + 2 < sample.length) {
      const b1 = sample[i + 1] as number;
      const b2 = sample[i + 2] as number;
      if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80) {
        const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
        if (cp >= 0x800 && !(cp >= 0xd800 && cp <= 0xdfff) && !isDamageCode(cp)) {
          kind[i] = 3;
          if (i + 1 < limit) kind[i + 1] = 3;
          if (i + 2 < limit) kind[i + 2] = 3;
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
          kind[i] = 3;
          if (i + 1 < limit) kind[i + 1] = 3;
          if (i + 2 < limit) kind[i + 2] = 3;
          if (i + 3 < limit) kind[i + 3] = 3;
          i += 4;
          continue;
        }
      }
    }
    kind[i] = 1;
    i++;
  }

  let validBytes = 0;
  let totalHighBytes = 0;
  let pos = 0;
  while (pos < limit) {
    if (kind[pos] === 0) {
      pos++;
      continue;
    }
    let end = pos;
    let runInvalid = 0;
    let runValid2 = 0;
    let runValid34 = 0;
    while (end < limit && kind[end] !== 0) {
      const k = kind[end] as number;
      if (k === 1) runInvalid++;
      else if (k === 2) runValid2++;
      else runValid34++;
      end++;
    }
    const runLen = end - pos;
    totalHighBytes += runLen;
    validBytes += runValid34;
    if (runInvalid === 0 || (runValid2 + runValid34) * 4 >= runLen * 3) {
      validBytes += runValid2;
    }
    pos = end;
  }
  return totalHighBytes === 0 ? 0 : validBytes / totalHighBytes;
}
