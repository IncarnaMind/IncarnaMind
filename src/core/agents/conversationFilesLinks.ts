import { couldExtendBarePath, sanitizeBarePaths } from "./conversationFilesBarePaths";
import type { CopyNames } from "./conversationFilesCopyNames";
import {
  type ConversationFilesReplyResolver,
  displayNameOf,
  type ParsedLibraryTarget,
  parseLibraryTarget,
  resolveLibraryTarget,
} from "./conversationFilesLinkTarget";
import { type ConversationFileLookup, foldFileKey } from "./conversationFilesPaths";

export { type ConversationFilesReplyResolver, type ParsedLibraryTarget, parseLibraryTarget };

export interface ConversationFilesLookupSource {
  libraryDir(conversationId: string): string | null;
  roots?(conversationId: string): readonly string[];
  lookup(
    conversationId: string,
    rawPath: string,
    options?: { readonly allowRelative?: boolean; readonly includeHistorical?: boolean },
  ): ConversationFileLookup | null;
  copyNames?(conversationId: string, mindId?: string): CopyNames | null;
}

/** `mindId`: another Note than the conversation's own that the text is written into. */
export function replyFileResolver(
  files: ConversationFilesLookupSource | undefined,
  conversationId: string | undefined,
  mindId?: string,
): ConversationFilesReplyResolver | undefined {
  if (!files || !conversationId) return undefined;
  const libraryDir = files.libraryDir(conversationId);
  if (!libraryDir) return undefined;
  const roots = files.roots?.(conversationId);
  const names = files.copyNames?.(conversationId, mindId);
  return {
    libraryDir,
    ...(roots && roots.length > 0 && { roots }),
    ...(names && { names }),
    lookup: (rawPath) =>
      files.lookup(conversationId, rawPath, { allowRelative: true, includeHistorical: true }),
  };
}

export const cleanConversationText = (
  files: ConversationFilesLookupSource | undefined,
  conversationId: string,
  mindId?: string,
): ((raw: string, landed: boolean) => string) | undefined => {
  if (!files) return undefined;
  return (raw: string, landed: boolean): string =>
    sanitizeLibraryLinksInReply(raw, landed, replyFileResolver(files, conversationId, mindId));
};

const MAX_LINK_SPAN = 1024;

function isPathOrCopyFileName(
  linkText: string,
  hit: ConversationFileLookup,
  resolver: ConversationFilesReplyResolver,
): boolean {
  const trimmed = linkText.trim();
  const inner =
    trimmed.length >= 2 && trimmed.startsWith("`") && trimmed.endsWith("`")
      ? trimmed.slice(1, -1).trim()
      : trimmed;
  if (inner === "") return true;
  const resolved = resolveLibraryTarget(inner, resolver);
  if (resolved && foldFileKey(resolved.hit.fullRelPath) === foldFileKey(hit.fullRelPath)) {
    return true;
  }
  const parsed = parseLibraryTarget(inner);
  const candidates = parsed
    ? [parsed.path, ...(parsed.decodedPath ? [parsed.decodedPath] : [])]
    : [inner];
  const slash = hit.fullRelPath.lastIndexOf("/");
  const fileNameFolded = foldFileKey(
    slash === -1 ? hit.fullRelPath : hit.fullRelPath.slice(slash + 1),
  );
  const libPrefix = `${foldFileKey(resolver.libraryDir)}/`;
  const fullFolded = foldFileKey(hit.fullRelPath);
  const insideLibFolded = fullFolded.startsWith(libPrefix)
    ? fullFolded.slice(libPrefix.length)
    : fullFolded;
  return candidates.some((candidate) => {
    const folded = foldFileKey(candidate.replaceAll("\\", "/").replace(/^(?:\.\/)+/, ""));
    return folded === fileNameFolded || folded === fullFolded || folded === insideLibFolded;
  });
}

function parseLinkEnd(
  raw: string,
  openBracket: number,
  landed: boolean,
):
  | {
      readonly kind: "link";
      readonly linkText: string;
      readonly dest: string;
      readonly end: number;
    }
  | { readonly kind: "hold" }
  | { readonly kind: "none" } {
  const limit = Math.min(raw.length, openBracket + MAX_LINK_SPAN);
  let depth = 0;
  let closeBracket = -1;
  for (let i = openBracket; i < limit; i += 1) {
    const ch = raw[i];
    if (ch === "\n" || ch === "\r") return { kind: "none" };
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        closeBracket = i;
        break;
      }
    }
  }
  if (closeBracket === -1) {
    return !landed && limit === raw.length ? { kind: "hold" } : { kind: "none" };
  }
  const next = closeBracket + 1;
  if (next === raw.length) return !landed ? { kind: "hold" } : { kind: "none" };
  if (raw[next] !== "(") return { kind: "none" };

  const destLimit = Math.min(raw.length, next + MAX_LINK_SPAN);
  let parenDepth = 0;
  let inAngle = false;
  let closeParen = -1;
  for (let i = next; i < destLimit; i += 1) {
    const ch = raw[i];
    if (ch === "\n" || ch === "\r") return { kind: "none" };
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (i === next + 1 && ch === "<") {
      inAngle = true;
      continue;
    }
    if (inAngle) {
      if (ch === ">") inAngle = false;
      continue;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        closeParen = i;
        break;
      }
    }
  }
  if (closeParen === -1) {
    return !landed && destLimit === raw.length ? { kind: "hold" } : { kind: "none" };
  }
  return {
    kind: "link",
    linkText: raw.slice(openBracket + 1, closeBracket),
    dest: raw.slice(next + 1, closeParen),
    end: closeParen + 1,
  };
}

/**
 * Strips links and bare paths pointing into this conversation's mirrored library folder (#4392):
 * Markdown links become their link text (or the Document/Note name when link text is the path or
 * copy filename); bare paths become the Document/Note name; links elsewhere stay intact. While
 * `landed` is false, incomplete trailing links or library paths are held back so no path flashes.
 */
export function sanitizeLibraryLinksInReply(
  raw: string,
  landed: boolean,
  resolver?: ConversationFilesReplyResolver,
): string {
  if (!resolver || raw === "") return raw;
  let out = "";
  let proseStart = 0;
  let i = 0;
  let inFence: string | null = null;

  const nameOf = (target: string): string | null => {
    const resolved = resolveLibraryTarget(target, resolver);
    if (resolved) return displayNameOf(resolved.hit);
    const { path = "", decodedPath = path } = parseLibraryTarget(target) ?? {};
    return resolver.names?.shownFor(decodedPath) ?? null;
  };
  const flushProse = (end: number, atStreamEnd: boolean): void => {
    if (end <= proseStart) return;
    out += sanitizeBarePaths(raw.slice(proseStart, end), atStreamEnd, resolver).out;
    proseStart = end;
  };

  while (i < raw.length) {
    const atLineStart = i === 0 || raw[i - 1] === "\n";
    if (atLineStart) {
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(raw.slice(i));
      if (fenceMatch?.[1]) {
        const marker = fenceMatch[1];
        const lineEnd = raw.indexOf("\n", i);
        const nextLine = lineEnd === -1 ? raw.length : lineEnd + 1;
        if (inFence === null) {
          flushProse(i, false);
          inFence = marker;
          out += raw.slice(i, nextLine);
          proseStart = nextLine;
          i = nextLine;
          continue;
        }
        if (marker[0] === inFence[0] && marker.length >= inFence.length) {
          out += raw.slice(proseStart, nextLine);
          proseStart = nextLine;
          inFence = null;
          i = nextLine;
          continue;
        }
      }
    }
    if (inFence !== null) {
      const lineEnd = raw.indexOf("\n", i);
      i = lineEnd === -1 ? raw.length : lineEnd + 1;
      continue;
    }

    const ch = raw[i];
    if (ch === "`") {
      const closeTick = raw.indexOf("`", i + 1);
      const lineEnd = raw.indexOf("\n", i + 1);
      if (closeTick !== -1 && (lineEnd === -1 || closeTick < lineEnd)) {
        const shown = nameOf(raw.slice(i + 1, closeTick));
        if (shown === null && couldExtendBarePath(raw.slice(proseStart, i), resolver) !== -1) {
          i = closeTick + 1;
          continue;
        }
        flushProse(i, false);
        out += shown ?? raw.slice(i, closeTick + 1);
        i = closeTick + 1;
        proseStart = i;
        continue;
      }
      if (!landed && lineEnd === -1) {
        flushProse(i, true);
        return out;
      }
      i += 1;
      continue;
    }

    if (ch === "<" && (i === 0 || raw[i - 1] !== "\\")) {
      const closeAngle = raw.indexOf(">", i + 1);
      const lineEnd = raw.indexOf("\n", i + 1);
      if (
        closeAngle !== -1 &&
        closeAngle - i <= MAX_LINK_SPAN &&
        (lineEnd === -1 || closeAngle < lineEnd)
      ) {
        const shown = nameOf(raw.slice(i + 1, closeAngle));
        if (shown !== null) {
          flushProse(i, false);
          out += shown;
          i = closeAngle + 1;
          proseStart = i;
          continue;
        }
      } else if (!landed && lineEnd === -1 && raw.length - i <= MAX_LINK_SPAN) {
        const inner = raw.slice(i + 1);
        if (inner === "" || couldExtendBarePath(inner, resolver) === 0) {
          flushProse(i, true);
          return out;
        }
      }
    }

    if (ch === "[" && (i === 0 || (raw[i - 1] !== "!" && raw[i - 1] !== "\\"))) {
      const parsed = parseLinkEnd(raw, i, landed);
      if (parsed.kind === "hold") {
        flushProse(i, true);
        return out;
      }
      if (parsed.kind === "link") {
        flushProse(i, false);
        const resolved = resolveLibraryTarget(parsed.dest, resolver);
        out += resolved
          ? isPathOrCopyFileName(parsed.linkText, resolved.hit, resolver)
            ? displayNameOf(resolved.hit)
            : sanitizeBarePaths(parsed.linkText, false, resolver).out
          : nameOf(parsed.dest) !== null
            ? sanitizeBarePaths(parsed.linkText, false, resolver).out
            : raw.slice(i, parsed.end);
        i = parsed.end;
        proseStart = i;
        continue;
      }
    }
    i += 1;
  }

  if (inFence !== null) {
    out += raw.slice(proseStart);
    return out;
  }
  flushProse(raw.length, !landed);
  return out;
}
