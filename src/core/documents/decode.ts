/**
 * Decoding TXT, Markdown and CSV Documents, and HTML that names no encoding of its own. Pure, with
 * no Node imports: processing uses it, and so does the Document viewer in the renderer, so the
 * text the viewer shows (and searches for a quote) is exactly the text Passages came from.
 */
import {
  chooseEncoding,
  chooseUtf16WithoutMark,
  isDamagedGb18030,
  isStrictOnFullBytes,
  SAMPLE_BYTES,
  sampleWindow,
  UTF8_DAMAGED_TEXT_SHARE,
  UTF8_SINGLE_SURE_MAX_SHARE,
  utf8HighByteShare,
} from "./encodingChoice";

/** A text file's text, as read. */
export interface ReadText {
  text: string;
  /**
   * Some of its characters may not have been read right (#4032): its encoding couldn't be told
   * with confidence, or some of its bytes are no character in it.
   */
  unsure: boolean;
  /** The encoding label used to decode the bytes (stored in `documents.text_encoding`). */
  encoding: string;
}

/**
 * Decodes a TXT, Markdown or CSV file in two tiers (#4032):
 *
 * Tier A — the strict branches every release before this one took (BOM UTF-16, strict UTF-8,
 * strict GB18030) whenever the decoded text holds no zero byte: returns the reading every release
 * before this one gave to the bit, sure, with no sampling, scoring, binary test or byte stripping.
 *
 * Tier B — everything else (bytes the earlier decoder showed with U+FFFD or refused on a zero
 * byte): unmarked UTF-16, strict UTF-8 with stray zero bytes stripped, binary rejection, damaged
 * UTF-8 and damaged GBK guards, and rival encoding scoring.
 *
 * A flag (`unsure: true`) has only two sources: bytes the chosen reading could not decode, or a
 * Tier B rival that did not reach its sure bound.
 */
export function readText(bytes: Uint8Array): ReadText | null {
  const bom = byteOrderMark(bytes);
  if (bom) {
    const text = new TextDecoder(bom).decode(bytes);
    if (!text.includes("\u0000")) {
      return { text: normalizeLineEndings(text), unsure: false, encoding: bom };
    }
    return null;
  }
  for (const candidate of ["utf-8", "gb18030"] as const) {
    const text = strictly(candidate, bytes);
    if (text !== null) {
      if (!text.includes("\u0000")) {
        return { text: normalizeLineEndings(text), unsure: false, encoding: candidate };
      }
      break;
    }
  }

  // Tier B: Guard G2 — bytes holding a zero byte are read as unmarked UTF-16 when that decodes
  // the whole file, else as strict UTF-8 without stray zero bytes, else refused.
  if (bytes.includes(0)) {
    const unmarked = utf16WithoutMark(bytes);
    if (unmarked) {
      const text = strictly(unmarked, bytes);
      if (text !== null && !text.includes("\u0000") && !hasBinaryCharacters(text)) {
        return { text: normalizeLineEndings(text), unsure: false, encoding: unmarked };
      }
    }
    const cjkUtf16 = chooseUtf16WithoutMark(bytes);
    if (cjkUtf16) {
      const text = cjkUtf16.text !== null ? cjkUtf16.text : strictly(cjkUtf16.encoding, bytes);
      if (text !== null && !text.includes("\u0000") && !hasBinaryCharacters(text)) {
        return {
          text: normalizeLineEndings(text),
          unsure: !cjkUtf16.sure,
          encoding: cjkUtf16.encoding,
        };
      }
    }
    if (isBinary(bytes)) return null;
    const stripped = stripZeroBytes(bytes);
    if (stripped.length === 0) return null;
    const utf8 = strictly("utf-8", stripped);
    if (utf8 !== null) {
      return { text: normalizeLineEndings(utf8), unsure: false, encoding: "utf-8" };
    }
    return null;
  }

  // Tier B: Guard G1 — damaged UTF-8 measured by share of high bytes in valid UTF-8 sequences
  // (damaged GBK whose bytes happen to pair into 2-byte UTF-8 ranges stays with G3).
  const { sample, whole } = sampleWindow(bytes);
  const utf8Share = utf8HighByteShare(sample, whole);
  if (utf8Share >= UTF8_DAMAGED_TEXT_SHARE && !isDamagedGb18030(sample)) {
    if (isBinary(bytes)) return null;
    return decodeAndNormalize(bytes, "utf-8", false);
  }
  const allowSingleSure = utf8Share < UTF8_SINGLE_SURE_MAX_SHARE;

  const rejected = new Set<string>();
  for (;;) {
    const choice = chooseEncoding(bytes, {
      ...(rejected.size > 0 && { rejected }),
      allowSingleSure,
    });
    const utf16 = choice.encoding.startsWith("utf-16");
    if (!utf16 && isBinary(bytes)) return null;
    if (choice.text !== null) {
      if (utf16 && hasBinaryCharacters(choice.text)) return null;
      return readDecoded(choice.text, choice.sure, choice.encoding);
    }
    if (choice.strict) {
      const result = tryDecodeStrict(bytes, choice.encoding, choice.sure);
      if (result === null) {
        rejected.add(choice.encoding);
        continue;
      }
      if (utf16 && hasBinaryCharacters(result.text)) return null;
      return result;
    }
    const result = decodeAndNormalize(bytes, choice.encoding, choice.sure);
    if (utf16 && hasBinaryCharacters(result.text)) return null;
    return result;
  }
}

/** `readText`'s text alone: what an auto-detecting caller shows. */
export const decodeText = (bytes: Uint8Array): string | null => readText(bytes)?.text ?? null;

/**
 * Decodes bytes with the reading every release before this one gave: UTF-16 by its byte-order
 * mark, else strict UTF-8, else strict GB18030, else lossy UTF-8; null if any zero byte appears.
 * Used by the viewer when a stored Document has `text_encoding = NULL`.
 */
export function decodeAsMain(bytes: Uint8Array): string | null {
  const encoding = byteOrderMark(bytes);
  let text: string | undefined;
  if (encoding) {
    text = new TextDecoder(encoding).decode(bytes);
  } else {
    for (const candidate of ["utf-8", "gb18030"]) {
      const decoded = strictly(candidate, bytes);
      if (decoded !== null) {
        text = decoded;
        break;
      }
    }
    text ??= new TextDecoder("utf-8").decode(bytes);
  }
  if (text.includes("\u0000")) return null;
  return normalizeLineEndings(text);
}

/**
 * Decodes bytes using a recorded `documents.text_encoding` label, matching `readDecoded`.
 * Logs with `documentId` if the stored label cannot be decoded on this platform before falling
 * back to detection (AGENTS.md rule 6).
 */
export function decodeWithEncoding(
  bytes: Uint8Array,
  encoding: string,
  documentId?: string,
): string | null {
  try {
    return decodeAndNormalize(bytes, encoding, true).text;
  } catch (error) {
    console.warn(
      `Document ${documentId ?? "(unknown)"}: stored text encoding "${encoding}" failed; falling back to detection`,
      error,
    );
    return decodeText(bytes);
  }
}

/**
 * Viewer decoder for a stored Document (#4032):
 * - `null`: read before `text_encoding` existed (or stored Passages kept on upgrade) -> the reading
 *   every release before this one gave.
 * - `string`: decode with the exact encoding label recorded when its Passages were built.
 * - `undefined`: no recorded Document -> auto-detect via `decodeText`.
 */
export function decodeDocumentText(
  bytes: Uint8Array,
  textEncoding: string | null | undefined,
  documentId?: string,
): string | null {
  if (textEncoding === null) return decodeAsMain(bytes);
  if (typeof textEncoding === "string") return decodeWithEncoding(bytes, textEncoding, documentId);
  return decodeText(bytes);
}

/**
 * Binary data, by its bytes alone (#4032): many NUL bytes (not UTF-16), or more than one in fifty
 * binary control bytes across multiple control codes (or over a quarter of the file). Text exported
 * with a single repeating field delimiter (such as ^A) is still text, not binary.
 * Samples large files (head + middle) so 30 MB reads stay fast.
 */
export function isBinary(bytes: Uint8Array): boolean {
  if (bytes.length <= SAMPLE_BYTES * 2) return isBinarySlice(bytes);
  const mid = Math.floor(bytes.length / 2) - Math.floor(SAMPLE_BYTES / 2);
  return (
    isBinarySlice(bytes.subarray(0, SAMPLE_BYTES)) ||
    isBinarySlice(bytes.subarray(mid, mid + SAMPLE_BYTES))
  );
}

function isBinarySlice(bytes: Uint8Array): boolean {
  let nuls = 0;
  let controls = 0;
  let firstControl = -1;
  let distinctControls = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] as number;
    if (byte === 0) {
      nuls++;
      controls++;
    } else if (isBinaryByte(byte)) {
      controls++;
      if (firstControl === -1) {
        firstControl = byte;
        distinctControls = 1;
      } else if (byte !== firstControl) {
        distinctControls = 2;
      }
    }
  }
  if (nuls >= 4 && nuls * 50 > bytes.length) return true;
  if (controls < 4 || controls * 50 <= bytes.length) return false;
  // A single non-NUL field delimiter (^A, FS/GS/RS/US) in readable text isn't binary data.
  if (nuls === 0 && distinctControls === 1 && controls * 4 < bytes.length) return false;
  return true;
}

/** `isBinary` for UTF-16, by its characters: sampled on large files. */
function hasBinaryCharacters(text: string): boolean {
  const len = Math.min(text.length, SAMPLE_BYTES);
  let controls = 0;
  for (let at = 0; at < len; at++) if (isBinaryByte(text.charCodeAt(at))) controls++;
  return controls >= 4 && controls * 50 > len;
}

const isBinaryByte = (byte: number) =>
  byte <= 0x08 || (byte >= 0x0e && byte <= 0x1a) || (byte >= 0x1c && byte <= 0x1f) || byte === 0x7f;

function normalizeLineEndings(text: string): string {
  return text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
}

/** Strips stray NULs and normalises line endings to "\n". */
function normalizeText(text: string): string {
  const noNul = text.includes("\u0000") ? text.replaceAll("\u0000", "") : text;
  return normalizeLineEndings(noNul);
}

function stripZeroBytes(bytes: Uint8Array): Uint8Array {
  let count = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== 0) count++;
  const out = new Uint8Array(count);
  let at = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] as number;
    if (b !== 0) out[at++] = b;
  }
  return out;
}

/**
 * Decodes and normalises large Tier B files in 2 MB streaming chunks so CRLF normalisation never
 * doubles the whole string (#4032). Single-pass when `fatal` is true.
 */
const DECODE_CHUNK_BYTES = 2 * 1024 * 1024;
export function decodeAndNormalize(
  bytes: Uint8Array,
  encoding: string,
  sure: boolean,
  fatal = false,
): ReadText {
  if (bytes.length <= DECODE_CHUNK_BYTES) {
    return readDecoded(new TextDecoder(encoding, { fatal }).decode(bytes), sure, encoding);
  }
  const decoder = new TextDecoder(encoding, { fatal });
  let text = "";
  let pendingCr = false;
  for (let offset = 0; offset < bytes.length; offset += DECODE_CHUNK_BYTES) {
    const end = Math.min(bytes.length, offset + DECODE_CHUNK_BYTES);
    const last = end === bytes.length;
    let chunk = decoder.decode(bytes.subarray(offset, end), { stream: !last });
    if (pendingCr) {
      if (chunk.startsWith("\n")) chunk = chunk.slice(1);
      pendingCr = false;
    }
    if (!last && chunk.endsWith("\r")) {
      pendingCr = true;
      chunk = `${chunk.slice(0, -1)}\n`;
    }
    text += normalizeText(chunk);
  }
  return { text, unsure: !sure, encoding };
}

function tryDecodeStrict(bytes: Uint8Array, encoding: string, sure: boolean): ReadText | null {
  try {
    return decodeAndNormalize(bytes, encoding, sure, true);
  } catch {
    return null;
  }
}

/**
 * Decoded text as a Document reads it. `sure`: whether the reading is confident and lossless.
 * Stray zero bytes are left out and line endings become "\n".
 */
export function readDecoded(text: string, sure: boolean, encoding = "utf-8"): ReadText {
  return { text: normalizeText(text), unsure: !sure, encoding };
}

function byteOrderMark(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return null;
}

/**
 * UTF-16 without a byte-order mark, told by its zero bytes alone: at least four characters, and
 * at least half of them below U+0100, as a mostly Latin text has. A text of mostly CJK
 * characters has few zero bytes, and those of characters such as 一 (U+4E00) are on the other
 * side: `chooseUtf16WithoutMark` tells it by its characters.
 */
function utf16WithoutMark(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  const zeros = utf16Zeros(bytes);
  if (zeros === null || zeros.many < 4) return null;
  const sampleLen = Math.min(bytes.length, SAMPLE_BYTES) & ~1;
  const sample = bytes.subarray(0, sampleLen);
  if (strictlySample(zeros.encoding, sample, sampleLen === bytes.length) === null) return null;
  return sampleLen === bytes.length || isStrictOnFullBytes(zeros.encoding, bytes)
    ? zeros.encoding
    : null;
}

/**
 * Zero bytes as UTF-16 writes them: on every other byte, for at least half the characters, with
 * almost none on the bytes between. Null if the bytes don't have them. Sampled on large files.
 */
function utf16Zeros(bytes: Uint8Array): { many: number; encoding: "utf-16le" | "utf-16be" } | null {
  if (bytes.length < 4 || bytes.length % 2 !== 0) return null;
  const limit = Math.min(bytes.length, SAMPLE_BYTES) & ~1;
  let even = 0;
  let odd = 0;
  for (let at = 0; at < limit; at += 2) {
    if (bytes[at] === 0) even++;
    if (bytes[at + 1] === 0) odd++;
  }
  const [many, few, encoding] =
    odd >= even ? [odd, even, "utf-16le" as const] : [even, odd, "utf-16be" as const];
  if (many < 2 || many * 2 < limit / 2 || few * 4 > many) return null;
  return { many, encoding };
}

/** The bytes decoded, or null when they aren't valid in `encoding` (or the platform lacks it). */
function strictly(encoding: string, bytes: Uint8Array): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function strictlySample(encoding: string, sample: Uint8Array, whole: boolean): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(sample, { stream: !whole });
  } catch {
    return null;
  }
}
