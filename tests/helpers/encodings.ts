/**
 * Text written in a legacy encoding, for tests of reading it back (#4032), with no encoder
 * dependency: each encoding's table is the platform's own decoder, run backwards over every one-
 * and two-byte sequence. A character the encoding writes only in more bytes (GB18030's four-byte
 * ones, EUC-JP's JIS X 0212) is an error here, never a silent "?".
 */
const tables = new Map<string, Map<string, number[]>>();

const MULTIBYTE = new Set(["gb18030", "gbk", "big5", "shift_jis", "euc-jp", "euc-kr"]);

function tableOf(encoding: string): Map<string, number[]> {
  const known = tables.get(encoding);
  if (known) return known;
  const table = new Map<string, number[]>();
  const decoder = new TextDecoder(encoding, { fatal: true });
  const add = (bytes: number[]) => {
    let char: string;
    try {
      char = decoder.decode(new Uint8Array(bytes));
    } catch {
      return;
    }
    if ([...char].length === 1 && !table.has(char)) table.set(char, bytes);
  };
  for (let byte = 0x80; byte <= 0xff; byte++) add([byte]);
  if (MULTIBYTE.has(encoding)) {
    for (let lead = 0x81; lead <= 0xfe; lead++) {
      for (let trail = 0x40; trail <= 0xfe; trail++) add([lead, trail]);
    }
  }
  tables.set(encoding, table);
  return table;
}

/** Whether every character of `text` is written in one or two bytes of `encoding`. */
export function encodable(encoding: string, text: string): boolean {
  const table = tableOf(encoding);
  return [...text].every((char) => (char.codePointAt(0) ?? 0) < 0x80 || table.has(char));
}

/** `text` as `encoding` writes it. */
export function encode(encoding: string, text: string): Uint8Array {
  const table = tableOf(encoding);
  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) {
      bytes.push(code);
      continue;
    }
    const written = table.get(char);
    if (!written) throw new Error(`${encoding} has no character ${char} (U+${code.toString(16)}).`);
    bytes.push(...written);
  }
  return new Uint8Array(bytes);
}

/** `text` in UTF-16, little- or big-endian, with or without its byte-order mark. */
export function utf16(text: string, endian: "le" | "be", mark: boolean): Uint8Array {
  const units = [...(mark ? "﻿" : ""), ...text].flatMap((char) => {
    const out: number[] = [];
    for (let at = 0; at < char.length; at++) out.push(char.charCodeAt(at));
    return out;
  });
  const bytes = new Uint8Array(units.length * 2);
  units.forEach((unit, index) => {
    const [high, low] = [unit >> 8, unit & 0xff];
    bytes[index * 2] = endian === "le" ? low : high;
    bytes[index * 2 + 1] = endian === "le" ? high : low;
  });
  return bytes;
}
