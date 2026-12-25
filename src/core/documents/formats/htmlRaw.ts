/** Where an HTML element whose content is raw text ends. */

/** Elements whose content is raw text until their own end tag, never markup. */
export const RAW_TEXT = new Set(["script", "style", "textarea", "title"]);

/** Each raw-text element's end tag but a script's, case-insensitive, at a tag boundary. */
const RAW_ENDS: Readonly<Record<string, RegExp>> = {
  style: /<\/style(?=[\s/>])/gi,
  textarea: /<\/textarea(?=[\s/>])/gi,
  title: /<\/title(?=[\s/>])/gi,
};

/** Whether `name` starts at `at`, whatever its case, and ends at a tag boundary. */
function hasName(source: string, at: number, name: string): boolean {
  return (
    source.slice(at, at + name.length).toLowerCase() === name &&
    /[\s/>]/.test(source[at + name.length] ?? "")
  );
}

/**
 * Where a script's body ends. A `<!--` escapes it, and a `<script>` there
 * escapes it twice, where a `</script>` only leaves the twice state; the
 * script ends at the next `</script>` that neither state holds, as a
 * browser's tokenizer reads them (#2439).
 */
function scriptEnd(source: string, from: number): number {
  // 0: script data, 1: escaped, 2: double escaped.
  let escaped = 0;
  for (let at = from; at < source.length; at++) {
    if (escaped > 0 && source.startsWith("-->", at)) {
      escaped = 0;
      at += 2;
      continue;
    }
    if (escaped === 0 && source.startsWith("<!--", at)) {
      escaped = 1;
      at += 3;
      continue;
    }
    if (source[at] !== "<") continue;
    const closing = source[at + 1] === "/";
    const nameAt = at + (closing ? 2 : 1);
    if (!hasName(source, nameAt, "script")) continue;
    if (closing) {
      if (escaped < 2) return at;
      escaped = 1;
    } else if (escaped === 1) {
      escaped = 2;
    }
    at = nameAt + 5;
  }
  return -1;
}

/** Where a raw-text element's own end tag starts, or -1 when it has none. */
export function rawEnd(source: string, from: number, name: string): number {
  if (name === "script") return scriptEnd(source, from);
  const pattern = RAW_ENDS[name];
  if (!pattern) return -1;
  pattern.lastIndex = from;
  return pattern.exec(source)?.index ?? -1;
}
