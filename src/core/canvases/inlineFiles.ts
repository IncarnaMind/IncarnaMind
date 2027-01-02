export interface ExportCompanionFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

const utf8Text = new TextDecoder();
const utf8Bytes = new TextEncoder();

const SCHEME_OR_FRAGMENT = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/|#)/;
const SRCSET_DESCRIPTOR = /^(.*?)(\s+(?:\d+(?:\.\d+)?x|\d+w))$/i;

const REGEX_BEFORE_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "new",
  "yield",
  "await",
  "else",
  "do",
]);

const toDataUri = (type: string, bytes: Uint8Array): string =>
  `data:${type.replace(/;\s+/g, ";")};base64,${Buffer.from(bytes).toString("base64")}`;

const unescapeCss = (value: string): string => value.replace(/\\(.)/g, "$1");
const unescapeJsString = (raw: string): string => raw.replace(/\\(['"\\`])/g, "$1");

export function lookupCompanion(
  raw: string,
  lookup: (name: string) => string | null,
  trim: boolean,
): string | null {
  const value = trim ? raw.trim() : raw;
  if (value === "" || SCHEME_OR_FRAGMENT.test(value)) return null;
  const candidate = value.replace(/^(?:\.\/)+/, "").replace(/^\//, "");
  const tryName = (name: string): string | null => {
    const direct = lookup(name);
    if (direct !== null) return direct;
    try {
      const decoded = decodeURIComponent(name);
      return decoded !== name ? lookup(decoded) : null;
    } catch {
      return null;
    }
  };
  const exact = tryName(candidate);
  if (exact !== null) return exact;
  const cut = candidate.search(/[?#]/);
  return cut > 0 ? tryName(candidate.slice(0, cut)) : null;
}

export function inlineCss(css: string, resolve: (raw: string) => string | null): string {
  const pattern =
    /\/\*[\s\S]*?\*\/|url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)'"\s][^)]*?))\s*\)|@import\s+(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/gi;
  return css.replace(
    pattern,
    (
      match,
      urlDouble?: string,
      urlSingle?: string,
      urlBare?: string,
      impDouble?: string,
      impSingle?: string,
    ) => {
      if (match.startsWith("/*")) return match;
      const urlRaw = urlDouble ?? urlSingle ?? urlBare;
      if (urlRaw !== undefined) {
        const uri = resolve(unescapeCss(urlRaw));
        return uri === null ? match : `url("${uri}")`;
      }
      const impRaw = impDouble ?? impSingle;
      if (impRaw !== undefined) {
        const uri = resolve(unescapeCss(impRaw));
        return uri === null ? match : `@import "${uri}"`;
      }
      return match;
    },
  );
}

function canStartRegex(source: string, index: number): boolean {
  let i = index - 1;
  while (i >= 0 && /\s/.test(source[i] ?? "")) i -= 1;
  if (i < 0) return true;
  const ch = source[i] ?? "";
  if ("=([{,;:!?&|^~+-*%<>".includes(ch)) return true;
  if (/[A-Za-z0-9_$]/.test(ch)) {
    let start = i;
    while (start > 0 && /[A-Za-z0-9_$]/.test(source[start - 1] ?? "")) start -= 1;
    return REGEX_BEFORE_KEYWORDS.has(source.slice(start, i + 1));
  }
  return false;
}

export function inlineJs(js: string, resolve: (raw: string) => string | null): string {
  let out = "";
  let i = 0;
  let lastCopy = 0;
  while (i < js.length) {
    const ch = js[i];
    if (ch === "/" && js[i + 1] === "/") {
      const nl = js.indexOf("\n", i + 2);
      i = nl === -1 ? js.length : nl + 1;
      continue;
    }
    if (ch === "/" && js[i + 1] === "*") {
      const end = js.indexOf("*/", i + 2);
      i = end === -1 ? js.length : end + 2;
      continue;
    }
    if (ch === "/" && canStartRegex(js, i)) {
      i += 1;
      let inClass = false;
      while (i < js.length) {
        const c = js[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) {
          i += 1;
          while (i < js.length && /[a-z]/i.test(js[i] ?? "")) i += 1;
          break;
        } else if (c === "\n") break;
        i += 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      const start = i;
      i += 1;
      let hasExpr = false;
      while (i < js.length) {
        const c = js[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (quote === "`" && c === "$" && js[i + 1] === "{") hasExpr = true;
        if (c === quote) {
          i += 1;
          break;
        }
        if (quote !== "`" && (c === "\n" || c === "\r")) break;
        i += 1;
      }
      if (!hasExpr && js[i - 1] === quote && i > start + 1) {
        const uri = resolve(unescapeJsString(js.slice(start + 1, i - 1)));
        if (uri !== null) {
          out += `${js.slice(lastCopy, start)}${quote}${uri}${quote}`;
          lastCopy = i;
        }
      }
      continue;
    }
    i += 1;
  }
  return lastCopy === 0 ? js : out + js.slice(lastCopy);
}

export function inlineSrcset(srcset: string, resolve: (raw: string) => string | null): string {
  const parts = srcset.split(",");
  let changed = false;
  const next = parts.map((part) => {
    const leading = /^\s*/.exec(part)?.[0] ?? "";
    const trimmed = part.trim();
    if (!trimmed) return part;
    const direct = resolve(trimmed);
    if (direct !== null) {
      changed = true;
      return `${leading}${direct}`;
    }
    const described = SRCSET_DESCRIPTOR.exec(trimmed);
    if (described?.[1]) {
      const uri = resolve(described[1]);
      if (uri !== null) {
        changed = true;
        return `${leading}${uri}${described[2] ?? ""}`;
      }
    }
    return part;
  });
  return changed ? next.join(",") : srcset;
}

export function buildCompanionUris(files: readonly ExportCompanionFile[]): Map<string, string> {
  const byName = new Map(files.map((file) => [file.name, file]));
  const uris = new Map<string, string>();
  const resolving = new Set<string>();

  const uriOf = (name: string): string | null => {
    const cached = uris.get(name);
    if (cached !== undefined) return cached;
    const file = byName.get(name);
    if (!file || resolving.has(name)) return null;
    resolving.add(name);
    try {
      let bytes = file.bytes;
      if (file.type.startsWith("text/css")) {
        bytes = utf8Bytes.encode(
          inlineCss(utf8Text.decode(bytes), (raw) => lookupCompanion(raw, uriOf, true)),
        );
      } else if (file.type.startsWith("text/javascript")) {
        bytes = utf8Bytes.encode(
          inlineJs(utf8Text.decode(bytes), (raw) => lookupCompanion(raw, uriOf, false)),
        );
      }
      const uri = toDataUri(file.type, bytes);
      uris.set(name, uri);
      return uri;
    } finally {
      resolving.delete(name);
    }
  };

  for (const file of files) uriOf(file.name);
  return uris;
}
