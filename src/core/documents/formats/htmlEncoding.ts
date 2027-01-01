/** An HTML file's bytes as text, in the encoding its page says it is in. */
import {
  decodeDefaultOrder,
  decodeWithEncoding,
  type ReadText,
  readDecoded,
  readText,
} from "../decode";

/** The encoding a byte-order mark names, if there is one. */
function bomCharset(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return null;
}

/**
 * A meta's charset label, with the spec's rule that a meta-declared UTF-16 is
 * UTF-8. The platform knows UTF-16 by more names than one (`unicode`,
 * `ucs-2`, `csunicode`), so the label is decoded before it is checked (#2439).
 */
function charsetLabel(label: string): string {
  try {
    return new TextDecoder(label).encoding.startsWith("utf-16") ? "utf-8" : label;
  } catch {
    return label;
  }
}

/**
 * The encoding the page says it is, from its first 1024 bytes: a `<meta
 * charset>` attribute, or a `Content-Type` meta whose content says so. A
 * description that happens to contain "charset=" names nothing. A browser
 * looks no further, and neither do we; a page without one is read as text is.
 */
function declaredCharset(bytes: Uint8Array): string | null {
  // A comment is not a tag: a commented-out `<meta charset>` names nothing.
  const head = String.fromCharCode(...bytes.subarray(0, 1024)).replace(
    /<!--[\s\S]*?(?:-->|$)/g,
    "",
  );
  for (const match of head.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = new Map<string, string>();
    for (const attribute of match[0].matchAll(
      /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g,
    )) {
      attributes.set(
        (attribute[1] as string).toLowerCase(),
        attribute[2] ?? attribute[3] ?? attribute[4] ?? "",
      );
    }
    const charset = attributes.get("charset");
    if (charset) return charsetLabel(charset.trim().toLowerCase());
    if ((attributes.get("http-equiv") ?? "").toLowerCase() === "content-type") {
      const inside = /charset\s*=\s*["']?\s*([a-zA-Z0-9_:.+-]+)/i.exec(
        attributes.get("content") ?? "",
      )?.[1];
      if (inside) return charsetLabel(inside.toLowerCase());
    }
  }
  return null;
}

/**
 * A page's bytes as its own encoding says: a byte-order mark, else the
 * `<meta charset>` (Big5, GBK, Shift_JIS, windows-1252, and the labels the
 * platform knows), else as a text file is read (`readText`). An unknown label
 * falls back the same way. Null when the bytes are binary.
 */
export function decodeHtml(
  bytes: Uint8Array,
  textEncoding?: string | null,
  documentId?: string,
): ReadText | null {
  if (typeof textEncoding === "string") {
    const text = decodeWithEncoding(bytes, textEncoding, documentId);
    return text === null ? null : { text, unsure: false, encoding: textEncoding };
  }
  const label = bomCharset(bytes) ?? declaredCharset(bytes);
  if (label !== null) {
    try {
      const decoder = new TextDecoder(label);
      return readDecoded(decoder.decode(bytes), true, decoder.encoding);
    } catch {
      // A label the platform doesn't know: read as a text file is.
    }
  }
  if (textEncoding === null) {
    const text = decodeDefaultOrder(bytes);
    return text === null ? null : { text, unsure: false, encoding: "utf-8" };
  }
  return readText(bytes);
}
