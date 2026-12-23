/** A text's shingles and their sample, which ./textCopies compares texts by. */
import { withoutListNumbers } from "../../shared/listNumbers";
import { CJK, foldRadicals, INVISIBLE } from "../../shared/text";

const SHINGLE_TOKENS = 5;
const SAMPLE_MASK = 0b111;

const TOKEN = new RegExp(`[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{N}\\p{M}])+`, "gu");

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function tokenHash(token: string): number {
  let hash = FNV_OFFSET;
  for (let at = 0; at < token.length; at++) {
    hash = Math.imul(hash ^ token.charCodeAt(at), FNV_PRIME);
  }
  return hash >>> 0;
}

/** MurmurHash3's finaliser: FNV's low bits, which the sample is taken by, are uneven without it. */
function finalise(hash: number): number {
  let mixed = hash ^ (hash >>> 16);
  mixed = Math.imul(mixed, 0x85ebca6b);
  mixed ^= mixed >>> 13;
  mixed = Math.imul(mixed, 0xc2b2ae35);
  return (mixed ^ (mixed >>> 16)) >>> 0;
}

const INVISIBLE_CHARACTERS = new RegExp(
  `[${[...INVISIBLE].map((char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")}]`,
  "gu",
);
const LINE_END_HYPHEN = /(\p{L})[-‐][^\S\n]*\n\s*(?=\p{Ll})/gu;

/**
 * A text's shingles, as hashes, distinct and ascending. Read as the text normaliser reads it for
 * comparing (NFKC, CJK radicals folded, invisible characters dropped, a word split by a hyphen at a
 * line's end joined), without the numbers Word draws (#5023), and lowercased, so line wrapping,
 * spacing, punctuation and a clause's new number don't count. Not by
 * `normaliseText` itself, which keeps every character's offsets and takes 40 times as long.
 */
export function shinglesOf(units: readonly { text: string }[]): Uint32Array {
  const text = foldRadicals(
    units
      .map((unit) => withoutListNumbers(unit.text))
      .join("\n")
      .normalize("NFKC"),
  )
    .replace(INVISIBLE_CHARACTERS, "")
    .replace(LINE_END_HYPHEN, "$1")
    .toLowerCase();
  const tokens = (text.match(TOKEN) ?? []).map(tokenHash);
  const count = tokens.length - SHINGLE_TOKENS + 1;
  if (count <= 0) return new Uint32Array(0);
  const hashes = new Uint32Array(count);
  for (let start = 0; start < count; start++) {
    let hash = FNV_OFFSET;
    for (let at = start; at < start + SHINGLE_TOKENS; at++) {
      hash = Math.imul(hash ^ (tokens[at] as number), FNV_PRIME);
    }
    hashes[start] = finalise(hash);
  }
  hashes.sort();
  let distinct = 0;
  for (let at = 0; at < hashes.length; at++) {
    if (at === 0 || hashes[at] !== hashes[at - 1]) hashes[distinct++] = hashes[at] as number;
  }
  return hashes.slice(0, distinct);
}

/** The share of `of`'s hashes that `within` holds too; both distinct and ascending. */
export function heldShare(of: Uint32Array, within: Uint32Array): number {
  if (of.length === 0) return 0;
  let held = 0;
  let at = 0;
  for (const hash of of) {
    while (at < within.length && (within[at] as number) < hash) at++;
    if (at < within.length && within[at] === hash) held++;
  }
  return held / of.length;
}

/** The one in eight whose hash ends in three zero bits. */
export const sampleOf = (shingles: Uint32Array) =>
  shingles.filter((hash) => (hash & SAMPLE_MASK) === 0);

/** Little-endian, so a fingerprint reads the same on every device. */
export function sampleBytes(sample: Uint32Array): Uint8Array {
  const bytes = new Uint8Array(sample.length * 4);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < sample.length; index++) {
    view.setUint32(index * 4, sample[index] as number, true);
  }
  return bytes;
}

export function sampleFrom(bytes: Uint8Array): Uint32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sample = new Uint32Array(Math.floor(bytes.byteLength / 4));
  for (let index = 0; index < sample.length; index++) {
    sample[index] = view.getUint32(index * 4, true);
  }
  return sample;
}
