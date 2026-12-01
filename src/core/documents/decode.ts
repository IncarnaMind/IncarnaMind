/**
 * Decoding TXT, Markdown and CSV Documents, and HTML that names no encoding of its own. Pure, with
 * no Node imports: processing uses it, and so does the Document viewer in the renderer, so the
 * text the viewer shows (and searches for a quote) is exactly the text Passages came from.
 */
import { chooseEncoding } from "./encodingChoice";

/** A text file's text, as read. */
export interface ReadText {
  text: string;
  /**
   * Some of its characters may not have been read right (#4032): its encoding couldn't be told
   * with confidence, or some of its bytes are no character in it.
   */
  unsure: boolean;
}

/**
 * Decodes a TXT, Markdown or CSV file: UTF-8 or UTF-16 with a byte-order mark; UTF-16 without
 * one, told by the zero bytes on every other byte; valid UTF-8; otherwise the encoding its bytes
 * give most evidence of (see `chooseEncoding`). Zero bytes are left out, a character overstruck
 * with a backspace is read once, and line endings become "\n". Null if the bytes are binary
 * data: zero bytes and control codes no text encoding writes (`isBinary`).
 */
export function readText(bytes: Uint8Array): ReadText | null {
  const marked = byteOrderMark(bytes) ?? utf16WithoutMark(bytes);
  if (marked) return readDecoded(new TextDecoder(marked).decode(bytes), true);
  const utf8 = strictly("utf-8", bytes);
  if (utf8 !== null && !bytes.includes(0)) return readDecoded(utf8, true);
  const choice = utf8 === null ? chooseEncoding(bytes) : null;
  // UTF-16's bytes hold zeros and control codes of its own: its characters tell binary data.
  const utf16 = choice?.encoding.startsWith("utf-16") === true;
  if (utf16 && choice ? hasBinaryCharacters(choice.text) : isBinary(bytes)) return null;
  // "一一" in UTF-16 is "\0N\0N": too few characters to tell from two letters and their zero bytes.
  if (utf8 !== null) return readDecoded(utf8, utf16Zeros(bytes) === null);
  return choice && readDecoded(choice.text, choice.sure);
}

/** `readText`'s text alone: what the viewer shows. */
export const decodeText = (bytes: Uint8Array): string | null => readText(bytes)?.text ?? null;

/**
 * Binary data, by its bytes alone (#4032): more than one in fifty of them are zero bytes or
 * control codes that no text encoding writes, and at least a few. Random bytes give one in ten;
 * text, a stray one.
 */
export function isBinary(bytes: Uint8Array): boolean {
  let controls = 0;
  for (const byte of bytes) if (isBinaryByte(byte)) controls++;
  return controls >= 4 && controls * 50 > bytes.length;
}

/** `isBinary` for UTF-16, by its characters: those of the bytes no text encoding writes. */
function hasBinaryCharacters(text: string): boolean {
  let controls = 0;
  for (let at = 0; at < text.length; at++) if (isBinaryByte(text.charCodeAt(at))) controls++;
  return controls >= 4 && controls * 50 > text.length;
}

const isBinaryByte = (byte: number) =>
  byte <= 0x08 || (byte >= 0x0e && byte <= 0x1a) || (byte >= 0x1c && byte <= 0x1f) || byte === 0x7f;

/**
 * Decoded text as a Document reads it. `sure`: the encoding was told with confidence. Zero bytes
 * are left out without a word: a stray one is no lost character. A character overstruck with a
 * backspace, as manual pages print bold and underlined letters, is read once. Any other control
 * code no text uses, or a character that couldn't be decoded, leaves the text unsure.
 */
export function readDecoded(text: string, sure: boolean): ReadText {
  const kept = overstruckOnce(
    text.includes("\u0000") ? text.replaceAll("\u0000", "") : text,
  ).replace(/\r\n?/g, "\n");
  let unreadable = false;
  for (let at = 0; at < kept.length && !unreadable; at++) {
    const code = kept.charCodeAt(at);
    unreadable = code === 0xfffd || isStrayControl(code);
  }
  return { text: kept, unsure: !sure || unreadable };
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

/** A C0 or C1 control code that isn't a tab, a line or page break, or an escape. */
const isStrayControl = (code: number): boolean =>
  (code < 0x20 && !(code >= 0x09 && code <= 0x0d) && code !== 0x1b) ||
  (code >= 0x7f && code <= 0x9f);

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
  return strictly(zeros.encoding, bytes) === null ? null : zeros.encoding;
}

/**
 * Zero bytes as UTF-16 writes them: on every other byte, for at least half the characters, with
 * almost none on the bytes between. Null if the bytes don't have them.
 */
function utf16Zeros(bytes: Uint8Array): { many: number; encoding: "utf-16le" | "utf-16be" } | null {
  if (bytes.length < 4 || bytes.length % 2 !== 0) return null;
  let even = 0;
  let odd = 0;
  for (let at = 0; at < bytes.length; at += 2) {
    if (bytes[at] === 0) even++;
    if (bytes[at + 1] === 0) odd++;
  }
  const [many, few, encoding] =
    odd >= even ? [odd, even, "utf-16le" as const] : [even, odd, "utf-16be" as const];
  if (many < 2 || many * 2 < bytes.length / 2 || few * 4 > many) return null;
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
