/**
 * A file that only holds a link, as Windows (.url) and macOS (.webloc) save one: dropped, it is its
 * page dropped (#5152).
 */
import { extensionOf } from "../../shared/skippedFiles";
import { normaliseAddress } from "../../shared/webAddresses";

const LINK_FILES: ReadonlySet<string> = new Set([".url", ".webloc"]);
/** Far more than a link needs. */
const MOST_BYTES = 64 * 1024;

const NAMED: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  amp: "&",
};

const unescaped = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w{2,4}));/gi, (whole, hex, decimal, name) => {
    if (name) return NAMED[name] ?? whole;
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** The address in a binary property list: ASCII after its marker (0x5n, or 0x5f and a sized integer). */
function inBinaryPlist(bytes: Uint8Array): string | null {
  const text = new TextDecoder("latin1").decode(bytes);
  const at = /https?:\/\//i.exec(text)?.index;
  if (at === undefined) return null;
  const byte = (back: number) => bytes[at - back] ?? 0;
  const length =
    byte(3) === 0x5f && byte(2) === 0x10
      ? byte(1)
      : byte(4) === 0x5f && byte(3) === 0x11
        ? byte(2) * 256 + byte(1)
        : byte(1) >> 4 === 5
          ? byte(1) & 15
          : 0;
  return length === 0 ? null : text.slice(at, at + length);
}

/** The web address a link file holds; null for one that holds none. */
export function linkIn(name: string, bytes: Uint8Array): string | null {
  const text = new TextDecoder("utf-8").decode(bytes);
  const written =
    extensionOf(name) === ".url"
      ? /^[ \t]*URL[ \t]*=[ \t]*(\S+)/im.exec(text)?.[1]
      : text.startsWith("bplist")
        ? inBinaryPlist(bytes)
        : unescaped(/<string>([^<]*)<\/string>/i.exec(text)?.[1] ?? "").trim();
  return written ? normaliseAddress(written) : null;
}

/** Null too for one that can't be read: it is added as any file, which says why it couldn't be. */
async function linkOf(file: File): Promise<string | null> {
  if (!LINK_FILES.has(extensionOf(file.name)) || file.size > MOST_BYTES) return null;
  const bytes = await file.arrayBuffer().catch(() => null);
  return bytes && linkIn(file.name, new Uint8Array(bytes));
}

/** The addresses the link files among `files` hold, and the files that are left. */
export async function linkFilesOf(
  files: readonly File[],
): Promise<{ addresses: string[]; rest: File[] }> {
  const addresses: string[] = [];
  const rest: File[] = [];
  for (const file of files) {
    const held = await linkOf(file);
    if (held === null) rest.push(file);
    else addresses.push(held);
  }
  return { addresses, rest };
}
