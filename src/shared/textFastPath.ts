/** Fast ASCII helpers for `src/shared/text.ts` (same rules 1–7, zero regex/NFKC per character). */

const ASCII_LINE_HYPHEN = /-[\t ]*[\r\n]/;

export function isPlainAsciiForNorm(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x20 && c <= 0x7e && c !== 0x60) continue;
    if (c === 0x09 || c === 0x0a || c === 0x0d) continue;
    return false;
  }
  return !(text.includes("-") && ASCII_LINE_HYPHEN.test(text));
}

export function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

const WHITESPACE = /\s/u;

export function isSpaceChar(char: string): boolean {
  const code = char.charCodeAt(0);
  if (code <= 0x20) return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  return code >= 0xa0 && WHITESPACE.test(char);
}

export function asciiUnits(
  text: string,
): { char: string; start: number; end: number; spaceless: boolean; hyphen: boolean }[] {
  const units: { char: string; start: number; end: number; spaceless: boolean; hyphen: boolean }[] =
    [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0) continue;
    units.push({
      char: code === 0x60 ? "'" : (text[i] as string),
      start: i,
      end: i + 1,
      spaceless: false,
      hyphen: code === 0x2d,
    });
  }
  return units;
}
