import { type ConversationFileLookup, foldFileKey } from "./conversationFilesPaths";

/** Resolves paths in a conversation's mirrored library folder when sanitizing replies (#4392). */
export interface ConversationFilesReplyResolver {
  readonly libraryDir: string;
  readonly roots?: readonly string[];
  lookup(rawPath: string): ConversationFileLookup | null;
}

export interface ParsedLibraryTarget {
  readonly path: string;
  readonly decodedPath?: string;
  readonly lineFrom?: number;
  readonly lineTo?: number;
}

const OTHER_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const WINDOWS_DRIVE = /^[A-Za-z]:[/\\]/;
const FILE_SCHEME = /^file:\/\//i;
const LINE_HASH = /^#(?:L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?|line=(\d+)(?:-(\d+))?)$/i;
const TRAILING_COLON_LINE = /:(\d+)(?:-(\d+)|:\d+)?$/;
const TXT_TOKEN =
  /\.txt(?:(?:#(?:L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|line=\d+(?:-\d+)?))|(?::\d+(?:-\d+|:\d+)?))?/gi;
const PENDING_LINE_SUFFIX =
  /^(?:|-(?:L\d*(?:C\d*)?)?|:(?:\d*(?:-\d*|:\d*)?)?|#(?:L\d*(?:C\d*)?(?:-L?\d*(?:C\d*)?)?|l(?:i(?:n(?:e(?:=\d*(?:-\d*)?)?)?)?)?)?)$/i;

function safeDecode(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripOptionalTitle(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("<")) {
    const close = trimmed.indexOf(">");
    if (close !== -1) return trimmed.slice(1, close).trim();
  }
  const titleMatch = /\s+(?:"[^"\n]*"|'[^'\n]*')$/.exec(trimmed);
  return titleMatch ? trimmed.slice(0, titleMatch.index).trim() : trimmed;
}

/**
 * Parses a Markdown link destination or bare path into a file path plus any `#L…` / `:line` range.
 * Non-`file:` URLs (such as `https://` or `mailto:`) return null.
 */
export function parseLibraryTarget(rawTarget: string): ParsedLibraryTarget | null {
  let target = stripOptionalTitle(rawTarget);
  if (target === "") return null;

  let lineFrom: number | undefined;
  let lineTo: number | undefined;
  const hashIdx = target.indexOf("#");
  if (hashIdx !== -1) {
    const matched = LINE_HASH.exec(target.slice(hashIdx));
    if (matched) {
      const fromStr = matched[1] ?? matched[3];
      const toStr = matched[2] ?? matched[4];
      if (fromStr) lineFrom = Number(fromStr);
      if (toStr) lineTo = Number(toStr);
    }
    target = target.slice(0, hashIdx);
  }

  const queryIdx = target.indexOf("?");
  if (queryIdx !== -1 && FILE_SCHEME.test(target)) target = target.slice(0, queryIdx);
  if (target === "") return null;

  if (FILE_SCHEME.test(target)) {
    let rest = target.slice("file://".length);
    if (/^localhost\//i.test(rest)) rest = rest.slice("localhost".length);
    const decoded = safeDecode(rest);
    const path = /^\/[A-Za-z]:[/\\]/.test(decoded) ? decoded.slice(1) : decoded;
    return {
      path,
      ...(lineFrom !== undefined && { lineFrom }),
      ...(lineTo !== undefined && { lineTo }),
    };
  }

  if (OTHER_SCHEME.test(target) && !WINDOWS_DRIVE.test(target)) return null;

  if (lineFrom === undefined) {
    const colon = TRAILING_COLON_LINE.exec(target);
    if (colon && colon.index > 2) {
      lineFrom = Number(colon[1]);
      if (colon[2]) lineTo = Number(colon[2]);
      target = target.slice(0, colon.index);
    }
  }
  const decoded = safeDecode(target);
  return {
    path: target,
    ...(decoded !== target && { decodedPath: decoded }),
    ...(lineFrom !== undefined && { lineFrom }),
    ...(lineTo !== undefined && { lineTo }),
  };
}

export function resolveLibraryTarget(
  rawTarget: string,
  resolver: ConversationFilesReplyResolver,
): { readonly hit: ConversationFileLookup; readonly parsed: ParsedLibraryTarget } | null {
  const parsed = parseLibraryTarget(rawTarget);
  if (!parsed) return null;
  const direct = resolver.lookup(parsed.path);
  if (direct) return { hit: direct, parsed };
  if (parsed.decodedPath) {
    const decoded = resolver.lookup(parsed.decodedPath);
    if (decoded) return { hit: decoded, parsed };
  }
  return null;
}

export function displayNameOf(hit: ConversationFileLookup): string {
  if (hit.kind === "document") return hit.name;
  if (hit.kind === "note") return hit.title;
  return "Library index";
}

const isPathBoundaryChar = (ch: string | undefined): boolean =>
  ch === undefined || !/[A-Za-z0-9_./\\:-]/.test(ch);

function findLastLibrarySegment(
  line: string,
  from: number,
  to: number,
  libraryDir: string,
): number {
  const foldedLine = line.slice(from, to).toLowerCase();
  const needle = libraryDir.toLowerCase();
  let pos = foldedLine.length;
  while (pos >= needle.length) {
    const idx = foldedLine.lastIndexOf(needle, pos - 1);
    if (idx === -1) return -1;
    const after = foldedLine[idx + needle.length];
    if (after === "/" || after === "\\") return from + idx;
    pos = idx;
  }
  return -1;
}

function findBarePathStart(
  line: string,
  from: number,
  libPos: number,
  end: number,
  resolver: ConversationFilesReplyResolver,
): { readonly start: number; readonly hit: ConversationFileLookup } | null {
  const prev = libPos > from ? line[libPos - 1] : undefined;
  if (prev === "/" || prev === "\\") {
    if (
      libPos - 2 >= from &&
      line[libPos - 2] === "." &&
      isPathBoundaryChar(libPos - 3 >= from ? line[libPos - 3] : undefined)
    ) {
      const rel = resolveLibraryTarget(line.slice(libPos - 2, end), resolver);
      if (rel) return { start: libPos - 2, hit: rel.hit };
    }
    const lowerPrefix = line.slice(from, libPos).toLowerCase();
    let searchEnd = lowerPrefix.length;
    while (searchEnd > 0) {
      const fileIdx = lowerPrefix.lastIndexOf("file://", searchEnd - 1);
      if (fileIdx === -1) break;
      const absStart = from + fileIdx;
      const found = resolveLibraryTarget(line.slice(absStart, end), resolver);
      if (found) return { start: absStart, hit: found.hit };
      searchEnd = fileIdx;
    }
    for (let i = from; i < libPos; i += 1) {
      const ch = line[i];
      const before = i > from ? line[i - 1] : undefined;
      const startsAbs =
        (ch === "/" && isPathBoundaryChar(before)) ||
        (i + 2 < libPos &&
          /[A-Za-z]/.test(ch ?? "") &&
          line[i + 1] === ":" &&
          (line[i + 2] === "/" || line[i + 2] === "\\") &&
          (before === undefined || !/[A-Za-z0-9_]/.test(before)));
      if (!startsAbs) continue;
      const found = resolveLibraryTarget(line.slice(i, end), resolver);
      if (found) return { start: i, hit: found.hit };
    }
    return null;
  }
  if (!isPathBoundaryChar(prev)) return null;
  const rel = resolveLibraryTarget(line.slice(libPos, end), resolver);
  return rel ? { start: libPos, hit: rel.hit } : null;
}

function findRootPrefixHoldback(line: string, roots: readonly string[] | undefined): number {
  if (!roots || roots.length === 0) return -1;
  const normalizedRoots = roots
    .map((r) => foldFileKey(r.replaceAll("\\", "/").replace(/\/+$/, "")))
    .filter((r) => r !== "");
  if (normalizedRoots.length === 0) return -1;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    const before = i > 0 ? line[i - 1] : undefined;
    const startsUnix = ch === "/" && isPathBoundaryChar(before);
    const startsWin =
      i + 2 <= line.length &&
      /[A-Za-z]/.test(ch ?? "") &&
      line[i + 1] === ":" &&
      (line[i + 2] === "/" || line[i + 2] === "\\" || i + 2 === line.length) &&
      (before === undefined || !/[A-Za-z0-9_]/.test(before));
    if (!startsUnix && !startsWin) continue;
    const candidate = foldFileKey(line.slice(i).replaceAll("\\", "/"));
    if (candidate === "") continue;
    for (const root of normalizedRoots) {
      if (candidate === root || candidate.startsWith(`${root}/`) || root.startsWith(candidate)) {
        return i;
      }
    }
  }
  return -1;
}

function couldExtendBarePath(tail: string, resolver: ConversationFilesReplyResolver): number {
  const lineStart = tail.lastIndexOf("\n") + 1;
  const line = tail.slice(lineStart);
  if (line === "") return -1;

  const lower = line.toLowerCase();
  const fileIdx = lower.lastIndexOf("file:");
  if (fileIdx !== -1 && isPathBoundaryChar(fileIdx > 0 ? line[fileIdx - 1] : undefined)) {
    const afterFile = lower.slice(fileIdx);
    if (
      afterFile === "file:" ||
      afterFile === "file:/" ||
      (afterFile.startsWith("file://") && !/[)\]>"'`]/.test(afterFile))
    ) {
      return lineStart + fileIdx;
    }
  }

  const libLower = resolver.libraryDir.toLowerCase();
  const libSeg = findLastLibrarySegment(line, 0, line.length, resolver.libraryDir);
  if (libSeg !== -1) {
    const prev = libSeg > 0 ? line[libSeg - 1] : undefined;
    if (prev === "/" || prev === "\\") {
      if (libSeg >= 2 && line[libSeg - 2] === "." && isPathBoundaryChar(line[libSeg - 3])) {
        return lineStart + libSeg - 2;
      }
      const rootHold = findRootPrefixHoldback(line, resolver.roots);
      if (rootHold !== -1) return lineStart + rootHold;
    } else if (isPathBoundaryChar(prev)) {
      return lineStart + libSeg;
    }
  }
  const trailingWord = /(?:^|[^\w./\\:-])((?:\.[\\/])?[A-Za-z0-9_-]{2,})$/.exec(line);
  if (trailingWord?.[1]) {
    const word = trailingWord[1].toLowerCase().replace(/^\.[\\/]/, "");
    if (word.length >= 3 && libLower.startsWith(word)) {
      return lineStart + line.length - trailingWord[1].length;
    }
  }

  const rootHold = findRootPrefixHoldback(line, resolver.roots);
  return rootHold !== -1 ? lineStart + rootHold : -1;
}

export function sanitizeBarePaths(
  segment: string,
  atEndOfStream: boolean,
  resolver: ConversationFilesReplyResolver,
): { readonly out: string; readonly held: boolean } {
  let out = "";
  let pos = 0;
  let lineStart = 0;
  TXT_TOKEN.lastIndex = 0;
  for (let match = TXT_TOKEN.exec(segment); match !== null; match = TXT_TOKEN.exec(segment)) {
    const tokenStart = match.index;
    const tokenEnd = tokenStart + match[0].length;
    const afterChar = segment[tokenEnd];
    if (afterChar !== undefined && /[A-Za-z0-9_]/.test(afterChar)) continue;
    const nl = segment.lastIndexOf("\n", tokenStart);
    if (nl + 1 > lineStart) lineStart = nl + 1;
    const searchFrom = Math.max(pos, lineStart);
    const libPos = findLastLibrarySegment(segment, searchFrom, tokenStart, resolver.libraryDir);
    if (libPos === -1) continue;
    const found = findBarePathStart(segment, searchFrom, libPos, tokenEnd, resolver);
    if (!found) continue;
    // While streaming, hold a bare path at the buffer edge so a split `#L…` or `:line` stays attached.
    if (atEndOfStream && PENDING_LINE_SUFFIX.test(segment.slice(tokenEnd))) {
      return { out: out + segment.slice(pos, found.start), held: true };
    }
    out += segment.slice(pos, found.start) + displayNameOf(found.hit);
    pos = tokenEnd;
  }
  const rest = segment.slice(pos);
  if (atEndOfStream) {
    const holdAt = couldExtendBarePath(rest, resolver);
    if (holdAt !== -1) return { out: out + rest.slice(0, holdAt), held: true };
  }
  return { out: out + rest, held: false };
}
