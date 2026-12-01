/**
 * Decoding TXT, Markdown and CSV Documents, and HTML that names no encoding of its own. Pure, with
 * no Node imports: processing uses it, and so does the Document viewer in the renderer, so the
 * text the viewer shows (and searches for a quote) is exactly the text Passages came from.
 */
import { analyse } from "chardet";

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
 * one, told by the zero bytes on every other byte; valid UTF-8; otherwise the legacy encoding
 * the bytes give evidence of (see `legacyText`). Zero bytes are left out and line endings become
 * "\n". Null if the bytes are binary data, not text.
 */
export function readText(bytes: Uint8Array): ReadText | null {
  const marked = byteOrderMark(bytes) ?? utf16WithoutMark(bytes);
  if (marked) return readDecoded(new TextDecoder(marked).decode(bytes), true);
  const utf8 = strictly("utf-8", bytes);
  if (utf8 !== null) return readDecoded(utf8, true);
  const legacy = legacyText(bytes);
  return readDecoded(legacy.text, legacy.sure);
}

/** `readText`'s text alone: what the viewer shows. */
export const decodeText = (bytes: Uint8Array): string | null => readText(bytes)?.text ?? null;

/**
 * More than this share of a text's characters being zero bytes and control codes no text uses
 * makes it binary data: random bytes read as any of the encodings give about one in eight.
 */
const BINARY_SHARE = 0.1;

/**
 * Decoded text as a Document reads it, or null when it is binary data. `sure`: the encoding
 * was told with confidence. Zero bytes are left out without a word: a stray one is no lost
 * character. A control code no text uses, or a character that couldn't be decoded, is.
 */
export function readDecoded(text: string, sure: boolean): ReadText | null {
  let zeros = 0;
  let unreadable = 0;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code === 0) zeros++;
    else if (code === 0xfffd || isStrayControl(code)) unreadable++;
  }
  if (text.length > 0 && (zeros + unreadable) / text.length > BINARY_SHARE) return null;
  const kept = zeros > 0 ? text.replaceAll("\u0000", "") : text;
  return { text: kept.replace(/\r\n?/g, "\n"), unsure: !sure || unreadable > 0 };
}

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
 * UTF-16 without a byte-order mark: zero bytes on every other byte, from the characters below
 * U+0100 (the line breaks of a Chinese text, every letter of an English one), next to almost none
 * on the bytes between, and the bytes decode as UTF-16 with no broken pair.
 */
function utf16WithoutMark(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  if (bytes.length < 4 || bytes.length % 2 !== 0) return null;
  let even = 0;
  let odd = 0;
  for (let at = 0; at < bytes.length; at += 2) {
    if (bytes[at] === 0) even++;
    if (bytes[at + 1] === 0) odd++;
  }
  const [many, few, encoding] =
    odd >= even ? [odd, even, "utf-16le" as const] : [even, odd, "utf-16be" as const];
  if (many < 2 || many < (bytes.length / 2) * 0.01 || few * 4 > many) return null;
  return strictly(encoding, bytes) === null ? null : encoding;
}

/** The bytes decoded, or null when they aren't valid in `encoding` (or the platform lacks it). */
function strictly(encoding: string, bytes: Uint8Array): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The encodings, besides Windows-1252, a text that isn't UTF-8 is told among, GB18030 first. */
const LEGACY = ["gb18030", "big5", "shift_jis", "euc-jp", "euc-kr"] as const;
type Legacy = (typeof LEGACY)[number];

const DETECTED: Readonly<Record<string, Legacy>> = {
  GB18030: "gb18030",
  Big5: "big5",
  Shift_JIS: "shift_jis",
  "EUC-JP": "euc-jp",
  "EUC-KR": "euc-kr",
};

/** How much of the file, from its first byte that isn't ASCII, the evidence is taken from. */
const SAMPLE_BYTES = 64 * 1024;

/**
 * The detector's confidence, from 0 to 100, that is evidence: it counts the encoding's most
 * common characters, and gives 10 when a text is too short to have them.
 */
const CONFIDENT = 50;

/**
 * A text that is neither: the encoding its bytes give evidence of (#4032), never the first that
 * decodes. Evidence is the detector's count of the most common characters of each encoding's
 * language, kept only where the text reads as that language (`plausible`). Without it, bytes
 * above ASCII that mostly stand alone are Windows-1252's accented letters and symbols, as CJK
 * encodings give two bytes a character; otherwise GB18030, as before, so a Chinese text never
 * reads worse: sure when no other reading is plausible.
 */
function legacyText(bytes: Uint8Array): { text: string; sure: boolean } {
  const first = bytes.findIndex((byte) => byte >= 0x80);
  const sample = bytes.subarray(Math.max(first, 0), Math.max(first, 0) + SAMPLE_BYTES);
  const scores = new Map<Legacy, number>();
  for (const match of analyse(sample)) {
    const encoding = DETECTED[match.name];
    if (encoding && match.confidence > (scores.get(encoding) ?? 0)) {
      scores.set(encoding, match.confidence);
    }
  }
  const score = (encoding: Legacy) => scores.get(encoding) ?? 0;
  const read = (encoding: string, sure: boolean) => ({
    text: new TextDecoder(encoding).decode(bytes),
    sure,
  });
  const readable = LEGACY.filter((encoding) => plausible(encoding, sample));
  const evidenced = readable
    .filter((encoding) => score(encoding) >= CONFIDENT)
    .sort((a, b) => score(b) - score(a));
  if (evidenced[0]) return read(evidenced[0], true);
  if (latinShaped(sample)) return read("windows-1252", true);
  if (strictly("gb18030", bytes) !== null) {
    const rivals = readable.filter((encoding) => encoding !== "gb18030");
    return read("gb18030", rivals.length === 0 && mostlyGb2312(sample));
  }
  return read(readable[0] ?? "gb18030", false);
}

const isHan = (code: number) =>
  (code >= 0x3400 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff) || code >= 0x20000;
const isKana = (code: number) => code >= 0x3041 && code <= 0x30ff;
const isHangul = (code: number) => code >= 0xac00 && code <= 0xd7a3;

/**
 * Whether the sample reads as text of the encoding's language: every character decodes, and a
 * Japanese text has kana, a Korean one is mostly Hangul, a Chinese one mostly Han characters.
 * Other encodings' bytes read as one of these give Han characters alone, or a mix of Hangul and
 * Han no Korean text has. A Big5 text's characters are mostly its frequently used ones.
 */
function plausible(encoding: Legacy, sample: Uint8Array): boolean {
  let text: string;
  try {
    // Streamed, so a character the sample cuts off at its end isn't taken for a broken one.
    text = new TextDecoder(encoding).decode(sample, { stream: true });
  } catch {
    return false;
  }
  if (text.includes("�")) return false;
  let han = 0;
  let kana = 0;
  let hangul = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (isHan(code)) han++;
    else if (isKana(code)) kana++;
    else if (isHangul(code)) hangul++;
  }
  const letters = han + kana + hangul;
  if (letters === 0) return false;
  if (encoding === "shift_jis" || encoding === "euc-jp") return kana > 0;
  if (encoding === "euc-kr") return hangul >= letters * 0.8;
  if (encoding === "big5") return han >= letters * 0.8 && mostlyFrequentBig5(sample);
  return han >= letters * 0.8;
}

/** The characters of two bytes or more in GB18030, as their first two bytes. */
function* gbPairs(sample: Uint8Array): Generator<[number, number]> {
  for (let at = 0; at < sample.length - 1; at++) {
    const lead = sample[at] as number;
    if (lead < 0x81 || lead > 0xfe) continue;
    const trail = sample[at + 1] as number;
    yield [lead, trail];
    at += trail >= 0x30 && trail <= 0x39 ? 3 : 1;
  }
}

/**
 * Nine in ten of the sample's characters, read as GB18030, are GB2312's: its Han characters and
 * punctuation, not its kana rows. Shift-JIS and Big5 bytes read as GB18030 fall mostly outside.
 */
function mostlyGb2312(sample: Uint8Array): boolean {
  let all = 0;
  let gb2312 = 0;
  for (const [lead, trail] of gbPairs(sample)) {
    all++;
    if (lead >= 0xa1 && lead <= 0xf7 && trail >= 0xa1 && lead !== 0xa4 && lead !== 0xa5) gb2312++;
  }
  return all > 0 && gb2312 >= all * 0.9;
}

/** Nine in ten of the sample's characters, read as Big5, are its punctuation or frequently used characters. */
function mostlyFrequentBig5(sample: Uint8Array): boolean {
  let all = 0;
  let frequent = 0;
  for (let at = 0; at < sample.length - 1; at++) {
    const lead = sample[at] as number;
    if (lead < 0x81) continue;
    const code = (lead << 8) | (sample[at + 1] as number);
    all++;
    if ((code >= 0xa140 && code <= 0xa3bf) || (code >= 0xa440 && code <= 0xc67e)) frequent++;
    at++;
  }
  return all > 0 && frequent >= all * 0.9;
}

/**
 * Three in four runs of bytes above ASCII are one byte long: a Latin text's accented letters and
 * symbols, each on its own between ASCII letters. A CJK encoding gives a character two bytes,
 * both above ASCII but where a Big5 or Shift-JIS second byte falls in ASCII.
 */
function latinShaped(sample: Uint8Array): boolean {
  let runs = 0;
  let single = 0;
  let length = 0;
  for (let at = 0; at <= sample.length; at++) {
    if (at < sample.length && (sample[at] as number) >= 0x80) {
      length++;
    } else if (length > 0) {
      runs++;
      if (length === 1) single++;
      length = 0;
    }
  }
  return runs > 0 && single >= runs * 0.75;
}
