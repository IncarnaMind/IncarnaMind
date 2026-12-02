/**
 * Decoding TXT, Markdown and CSV Documents, and HTML that names no encoding of its own. Pure, with
 * no Node imports: processing uses it, and so does the Document viewer in the renderer, so the
 * text the viewer shows (and searches for a quote) is exactly the text Passages came from.
 */
import {
  chooseEncoding,
  gb18030Plausible,
  isNearlyValidUtf8,
  isStrictOnFullBytes,
  SAMPLE_BYTES,
  sampleWindow,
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

/** Control codes no text uses, or a replacement character: leaves a reading unsure. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: detects stray C0/C1 control codes and U+FFFD (#4032).
const UNREADABLE_CHAR = /[\u0001-\u0008\u000e-\u001a\u001c-\u001f\u007f-\u009f\ufffd]/;

/**
 * Decodes a TXT, Markdown or CSV file through the encoding gate (#4032):
 * 1. UTF-16 with a byte-order mark, or unmarked UTF-16 told by zero bytes on every other byte.
 * 2. Strict UTF-8: ALWAYS UTF-8, sure. Nothing else is scored and nothing is flagged.
 * 3. Nearly-valid UTF-8 (valid multibyte characters far outnumber damaged bytes, when strict
 *    GB18030 doesn't pass the gate): lossy UTF-8, flagged, as main showed it.
 * 4. Otherwise `chooseEncoding`: main's GB18030 reading stays (sure) whenever plausible on its own
 *    text; only when main's reading is implausible are other encodings scored.
 *
 * Zero bytes are left out, a character overstruck with a backspace is read once, and line endings
 * become "\n". Null if the bytes are binary data (`isBinary`).
 */
export function readText(bytes: Uint8Array): ReadText | null {
  const marked = byteOrderMark(bytes) ?? utf16WithoutMark(bytes);
  if (marked) return decodeAndNormalize(bytes, marked, true);

  const { sample, whole } = sampleWindow(bytes);
  const sampleUtf8 = strictlySample("utf-8", sample, whole);

  if (sampleUtf8 !== null) {
    if (whole && sample === bytes) {
      if (!bytes.includes(0)) return readDecoded(sampleUtf8, true, "utf-8");
      if (isBinary(bytes)) return null;
      return readDecoded(sampleUtf8, utf16Zeros(bytes) === null, "utf-8");
    }
    const decoded = tryDecodeStrict(bytes, "utf-8", true);
    if (decoded !== null) {
      if (!bytes.includes(0)) return decoded;
      if (isBinary(bytes)) return null;
      return { ...decoded, unsure: decoded.unsure || utf16Zeros(bytes) !== null };
    }
  }

  if (isNearlyValidUtf8(bytes, gb18030Plausible)) {
    if (isBinary(bytes)) return null;
    return decodeAndNormalize(bytes, "utf-8", false);
  }

  const choice = chooseEncoding(bytes);
  const utf16 = choice.encoding.startsWith("utf-16");
  if (!utf16 && isBinary(bytes)) return null;
  if (choice.text !== null) {
    if (utf16 && hasBinaryCharacters(choice.text)) return null;
    return readDecoded(choice.text, choice.sure, choice.encoding);
  }
  const result = decodeAndNormalize(bytes, choice.encoding, choice.sure);
  if (utf16 && hasBinaryCharacters(result.text)) return null;
  return result;
}

/** `readText`'s text alone: what an auto-detecting caller shows. */
export const decodeText = (bytes: Uint8Array): string | null => readText(bytes)?.text ?? null;

/**
 * Decodes bytes exactly as main did before #4032: UTF-16 by its byte-order mark, else strict
 * UTF-8, else strict GB18030, else lossy UTF-8; null if any zero byte appears. Used by the viewer
 * when a stored Document has `text_encoding = NULL` (read before this change, or kept on upgrade).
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
  return text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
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
 * - `null`: read before `text_encoding` existed (or stored Passages kept on upgrade) -> as main did.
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

/** Strips NULs, collapses overstruck backspaces, and normalises line endings to "\n". */
function normalizeText(text: string): string {
  const noNul = text.includes("\u0000") ? text.replaceAll("\u0000", "") : text;
  const noBs = overstruckOnce(noNul);
  return noBs.includes("\r") ? noBs.replace(/\r\n?/g, "\n") : noBs;
}

/**
 * Decodes and normalises large files in 2 MB streaming chunks so ICU never allocates a 400 MB+
 * scratch buffer on 200 MB files and CRLF normalisation never doubles the whole string (#4032).
 * Single-pass when `fatal` is true (validates and decodes in one pass, avoiding double decodes).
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
  let unreadable = false;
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
    if (
      chunk.startsWith(BACKSPACE) &&
      text.length > 0 &&
      !text.endsWith("\n") &&
      !text.endsWith(BACKSPACE)
    ) {
      text = text.slice(0, -1);
      chunk = chunk.slice(1);
    }
    const kept = normalizeText(chunk);
    if (!unreadable && UNREADABLE_CHAR.test(kept)) unreadable = true;
    text += kept;
  }
  return { text, unsure: !sure || unreadable, encoding };
}

function tryDecodeStrict(bytes: Uint8Array, encoding: string, sure: boolean): ReadText | null {
  try {
    return decodeAndNormalize(bytes, encoding, sure, true);
  } catch {
    return null;
  }
}

/**
 * Decoded text as a Document reads it. `sure`: the encoding was told with confidence. Zero bytes
 * are left out without a word: a stray one is no lost character. A character overstruck with a
 * backspace, as manual pages print bold and underlined letters, is read once. Any other control
 * code no text uses, or a character that couldn't be decoded, leaves the text unsure.
 */
export function readDecoded(text: string, sure: boolean, encoding = "utf-8"): ReadText {
  const kept = normalizeText(text);
  const unreadable = UNREADABLE_CHAR.test(kept);
  return { text: kept, unsure: !sure || unreadable, encoding };
}

/** "N\bN" and "_\bN" as "N": a character and the backspace after it are left out. */
function overstruckOnce(text: string): string {
  if (!text.includes(BACKSPACE)) return text;
  const chars: string[] = [];
  for (const char of text) {
    const before = chars.at(-1);
    if (char === BACKSPACE && before !== undefined && before !== "\n" && before !== BACKSPACE) {
      chars.pop();
    } else chars.push(char);
  }
  return chars.join("");
}

const BACKSPACE = "\u0008";

function byteOrderMark(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return null;
}

/**
 * UTF-16 without a byte-order mark, told by its zero bytes alone: at least four characters, and
 * at least half of them below U+0100, as a mostly Latin text has. A text of mostly CJK
 * characters has few zero bytes, and those of characters such as 一 (U+4E00) are on the other
 * side: `chooseEncoding` tells it by its characters.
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
