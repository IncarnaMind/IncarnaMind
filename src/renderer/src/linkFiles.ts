/**
 * A file that only holds a link, as Windows (.url) and macOS (.webloc) save one: dropped, it is its
 * page dropped (#5152).
 */
import { extensionOf } from "../../shared/skippedFiles";
import { normaliseAddress } from "../../shared/webAddresses";

const LINK_FILES: ReadonlySet<string> = new Set([".url", ".webloc"]);
/** Far more than a link needs. */
const MOST_BYTES = 64 * 1024;

const unescaped = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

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
      ? /^\s*URL\s*=\s*(\S+)/im.exec(text)?.[1]
      : text.startsWith("bplist")
        ? inBinaryPlist(bytes)
        : unescaped(/<string>\s*([^<]+?)\s*<\/string>/i.exec(text)?.[1] ?? "");
  return written ? normaliseAddress(written) : null;
}

/** The addresses the link files among `files` hold, and the files that are left. */
export async function linkFilesOf(
  files: readonly File[],
): Promise<{ addresses: string[]; rest: File[] }> {
  const addresses: string[] = [];
  const rest: File[] = [];
  for (const file of files) {
    const held =
      LINK_FILES.has(extensionOf(file.name)) && file.size <= MOST_BYTES
        ? linkIn(file.name, new Uint8Array(await file.arrayBuffer()))
        : null;
    if (held === null) rest.push(file);
    else addresses.push(held);
  }
  return { addresses, rest };
}
