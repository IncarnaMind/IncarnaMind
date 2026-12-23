import {
  type ConversationFilesReplyResolver,
  displayNameOf,
  resolveLibraryTarget,
  safeDecode,
  WINDOWS_DRIVE,
} from "./conversationFilesLinkTarget";
import { type ConversationFileLookup, foldFileKey } from "./conversationFilesPaths";

const TXT_TOKEN =
  /\.txt(?:(?:#(?:L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|line=\d+(?:-\d+)?))|(?::\d+(?:-\d+|:\d+)?))?/gi;
const PENDING_LINE_SUFFIX =
  /^(?:|-(?:L?\d*(?:C\d*)?)?|:(?:\d*(?:-\d*|:\d*)?)?|#(?:L\d*(?:C\d*)?(?:-L?\d*(?:C\d*)?)?|l(?:i(?:n(?:e(?:=\d*(?:-\d*)?)?)?)?)?)?)$/i;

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

function normalizeLibraryRoots(roots: readonly string[] | undefined, libraryDir: string): string[] {
  if (!roots || roots.length === 0) return [];
  const lib = foldFileKey(libraryDir);
  return roots
    .map((r) => foldFileKey(r.replaceAll("\\", "/").replace(/\/+$/, "")))
    .filter((r) => r !== "")
    .map((r) => `${r}/${lib}`);
}

function matchesAnyRoot(
  rawCandidate: string,
  libraryRoots: readonly string[],
  allowFileUrlSlash: boolean,
): boolean {
  const full = foldFileKey(safeDecode(rawCandidate).replaceAll("\\", "/"));
  // Trim any trailing incomplete `%` or multi-byte UTF-8 `%XX%YY` sequence before prefix-matching.
  const prefix = foldFileKey(
    safeDecode(rawCandidate.replace(/(?:%[0-9a-fA-F]{0,2})+$/, "")).replaceAll("\\", "/"),
  );
  for (const root of libraryRoots) {
    const forms = allowFileUrlSlash && WINDOWS_DRIVE.test(root) ? [root, `/${root}`] : [root];
    for (const r of forms) {
      if (
        full === r ||
        full.startsWith(`${r}/`) ||
        prefix === r ||
        prefix.startsWith(`${r}/`) ||
        r.startsWith(prefix)
      ) {
        return true;
      }
    }
  }
  return false;
}

function findRootPrefixHoldback(line: string, libraryRoots: readonly string[]): number {
  if (libraryRoots.length === 0) return -1;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? "";
    const before = i > 0 ? line[i - 1] : undefined;
    const startsUnix = ch === "/" && isPathBoundaryChar(before);
    const winBoundary = before === undefined || !/[A-Za-z0-9_]/.test(before);
    const startsWin =
      winBoundary &&
      /[A-Za-z]/.test(ch) &&
      (i + 1 === line.length ||
        (line[i + 1] === ":" &&
          (i + 2 === line.length || line[i + 2] === "/" || line[i + 2] === "\\")));
    if (!startsUnix && !startsWin) continue;
    const candidate = foldFileKey(line.slice(i).replaceAll("\\", "/"));
    if (startsWin && candidate.length <= 2) {
      if (libraryRoots.some((r) => r.startsWith(`${candidate[0]}:/`))) return i;
      continue;
    }
    if (matchesAnyRoot(candidate, libraryRoots, false)) return i;
  }
  return -1;
}

function findFileUrlHoldback(line: string, libraryRoots: readonly string[]): number {
  const lower = line.toLowerCase();
  let searchFrom = 0;
  while (searchFrom < lower.length) {
    const idx = lower.indexOf("file://", searchFrom);
    if (idx === -1) return -1;
    searchFrom = idx + "file://".length;
    if (!isPathBoundaryChar(idx > 0 ? line[idx - 1] : undefined)) continue;
    const after = lower.slice(searchFrom);
    if (libraryRoots.length === 0) {
      if (!/[)\]>"'`]/.test(after)) return idx;
      continue;
    }
    if ("localhost/".startsWith(after)) return idx;
    const pathPart = after.startsWith("localhost/") ? after.slice("localhost".length) : after;
    if (matchesAnyRoot(pathPart, libraryRoots, true)) return idx;
  }
  return -1;
}

export function couldExtendBarePath(
  tail: string,
  resolver: ConversationFilesReplyResolver,
): number {
  const lineStart = tail.lastIndexOf("\n") + 1;
  const line = tail.slice(lineStart);
  if (line === "") return -1;
  const libraryRoots = normalizeLibraryRoots(resolver.roots, resolver.libraryDir);
  let earliest = -1;
  const record = (pos: number): void => {
    if (pos !== -1 && (earliest === -1 || pos < earliest)) earliest = pos;
  };

  record(findFileUrlHoldback(line, libraryRoots));
  record(findRootPrefixHoldback(line, libraryRoots));

  const libLower = resolver.libraryDir.toLowerCase();
  let libSearchTo = line.length;
  while (libSearchTo > 0) {
    const libSeg = findLastLibrarySegment(line, 0, libSearchTo, resolver.libraryDir);
    if (libSeg === -1) break;
    const prev = libSeg > 0 ? line[libSeg - 1] : undefined;
    if (prev === "/" || prev === "\\") {
      if (libSeg >= 2 && line[libSeg - 2] === "." && isPathBoundaryChar(line[libSeg - 3])) {
        record(libSeg - 2);
      }
    } else if (isPathBoundaryChar(prev)) {
      record(libSeg);
    }
    libSearchTo = libSeg;
  }

  let tokenStart = line.length;
  while (tokenStart > 0 && !isPathBoundaryChar(line[tokenStart - 1])) tokenStart -= 1;
  if (tokenStart < line.length) {
    const token = line.slice(tokenStart).toLowerCase();
    const stripped = token.replace(/^\.[\\/]/, "");
    if (
      "file://".startsWith(token) ||
      token === "." ||
      token === "./" ||
      token === ".\\" ||
      (stripped !== "" && libLower.startsWith(stripped))
    ) {
      record(tokenStart);
    }
  }

  return earliest !== -1 ? lineStart + earliest : -1;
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
    let found: { readonly start: number; readonly hit: ConversationFileLookup } | null = null;
    let segSearchTo = tokenStart;
    while (segSearchTo > searchFrom) {
      const libPos = findLastLibrarySegment(segment, searchFrom, segSearchTo, resolver.libraryDir);
      if (libPos === -1) break;
      found = findBarePathStart(segment, searchFrom, libPos, tokenEnd, resolver);
      if (found) break;
      segSearchTo = libPos;
    }
    const copy = found
      ? { start: found.start, shown: displayNameOf(found.hit) }
      : resolver.names?.endingAt(segment, searchFrom, tokenStart + ".txt".length);
    if (!copy) continue;
    // While streaming, hold a bare path at the buffer edge so a split `#L…` or `:line` stays attached.
    if (atEndOfStream && PENDING_LINE_SUFFIX.test(segment.slice(tokenEnd))) {
      return { out: out + segment.slice(pos, copy.start), held: true };
    }
    out += segment.slice(pos, copy.start) + copy.shown;
    pos = tokenEnd;
  }
  const rest = segment.slice(pos);
  if (atEndOfStream) {
    const lineFrom = rest.lastIndexOf("\n") + 1;
    const named = resolver.names?.begunAt(rest.slice(lineFrom)) ?? -1;
    const starts = [
      couldExtendBarePath(rest, resolver),
      named === -1 ? -1 : lineFrom + named,
    ].filter((at) => at !== -1);
    const holdAt = Math.min(...starts);
    if (starts.length > 0) return { out: out + rest.slice(0, holdAt), held: true };
  }
  return { out: out + rest, held: false };
}
