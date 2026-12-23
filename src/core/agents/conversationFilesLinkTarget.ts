import type { CopyNames } from "./conversationFilesCopyNames";
import type { ConversationFileLookup } from "./conversationFilesPaths";

/** Resolves paths in a conversation's mirrored library folder when sanitizing replies (#4392). */
export interface ConversationFilesReplyResolver {
  readonly libraryDir: string;
  readonly roots?: readonly string[];
  lookup(rawPath: string): ConversationFileLookup | null;
  /** The copies' names on their own, without a path (#5080). */
  readonly names?: CopyNames;
}

export interface ParsedLibraryTarget {
  readonly path: string;
  readonly decodedPath?: string;
  readonly withoutFragment?: string;
  readonly lineFrom?: number;
  readonly lineTo?: number;
}

const OTHER_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
export const WINDOWS_DRIVE = /^[A-Za-z]:[/\\]/;
const FILE_SCHEME = /^file:\/\//i;
const LINE_HASH = /^#(?:L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?|line=(\d+)(?:-(\d+))?)$/i;
const TRAILING_COLON_LINE = /:(\d+)(?:-(\d+)|:\d+)?$/;

export function safeDecode(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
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

function normalizeFileUrl(url: string): string {
  let rest = url.slice("file://".length);
  const queryIdx = rest.indexOf("?");
  if (queryIdx !== -1) rest = rest.slice(0, queryIdx);
  if (/^localhost\//i.test(rest)) rest = rest.slice("localhost".length);
  const decoded = safeDecode(rest);
  return /^\/[A-Za-z]:[/\\]/.test(decoded) ? decoded.slice(1) : decoded;
}

function stripTrailingColonLine(
  path: string,
  lineFrom: number | undefined,
  lineTo: number | undefined,
): { readonly path: string; readonly lineFrom?: number; readonly lineTo?: number } {
  if (lineFrom !== undefined) return { path, lineFrom, ...(lineTo !== undefined && { lineTo }) };
  const colon = TRAILING_COLON_LINE.exec(path);
  if (!colon || colon.index <= 2) return { path };
  return {
    path: path.slice(0, colon.index),
    lineFrom: Number(colon[1]),
    ...(colon[2] && { lineTo: Number(colon[2]) }),
  };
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
  let rawWithoutFragment: string | undefined;
  const hashIdx = target.lastIndexOf("#");
  if (hashIdx !== -1) {
    const matched = LINE_HASH.exec(target.slice(hashIdx));
    if (matched) {
      const fromStr = matched[1] ?? matched[3];
      const toStr = matched[2] ?? matched[4];
      if (fromStr) lineFrom = Number(fromStr);
      if (toStr) lineTo = Number(toStr);
      target = target.slice(0, hashIdx);
    } else if (hashIdx > Math.max(target.lastIndexOf("/"), target.lastIndexOf("\\"))) {
      rawWithoutFragment = target.slice(0, hashIdx);
    }
  }
  if (target === "") return null;

  if (FILE_SCHEME.test(target)) {
    const stripped = stripTrailingColonLine(normalizeFileUrl(target), lineFrom, lineTo);
    const withoutFragment = rawWithoutFragment ? normalizeFileUrl(rawWithoutFragment) : undefined;
    return {
      path: stripped.path,
      ...(withoutFragment && withoutFragment !== stripped.path && { withoutFragment }),
      ...(stripped.lineFrom !== undefined && { lineFrom: stripped.lineFrom }),
      ...(stripped.lineTo !== undefined && { lineTo: stripped.lineTo }),
    };
  }

  if (OTHER_SCHEME.test(target) && !WINDOWS_DRIVE.test(target)) return null;

  const stripped = stripTrailingColonLine(target, lineFrom, lineTo);
  const decoded = safeDecode(stripped.path);
  const decodedWithoutFragment = rawWithoutFragment ? safeDecode(rawWithoutFragment) : undefined;
  return {
    path: stripped.path,
    ...(decoded !== stripped.path && { decodedPath: decoded }),
    ...(decodedWithoutFragment && { withoutFragment: decodedWithoutFragment }),
    ...(stripped.lineFrom !== undefined && { lineFrom: stripped.lineFrom }),
    ...(stripped.lineTo !== undefined && { lineTo: stripped.lineTo }),
  };
}

export function resolveLibraryTarget(
  rawTarget: string,
  resolver: ConversationFilesReplyResolver,
): { readonly hit: ConversationFileLookup; readonly parsed: ParsedLibraryTarget } | null {
  const parsed = parseLibraryTarget(rawTarget);
  if (!parsed) return null;
  for (const candidate of [parsed.path, parsed.decodedPath, parsed.withoutFragment]) {
    if (!candidate) continue;
    const hit = resolver.lookup(candidate);
    if (hit) return { hit, parsed };
  }
  return null;
}

export function displayNameOf(hit: ConversationFileLookup): string {
  if (hit.kind === "document") return hit.name;
  if (hit.kind === "note") return hit.title;
  return "Library index";
}
