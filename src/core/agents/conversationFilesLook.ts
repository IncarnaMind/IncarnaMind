import type { NoteAction, NoteActionLibrary } from "../api";
import {
  type ConversationBindingsMap,
  type ConversationFileLookup,
  foldFileKey,
  lookupConversationFile,
  lookupHistoricalBinding,
  normalizeLookupPath,
} from "./conversationFilesPaths";

export type ConversationPlaceLookup =
  | ConversationFileLookup
  | { readonly kind: "folder"; readonly name: string; readonly fullRelPath: string }
  | { readonly kind: "library"; readonly fullRelPath: string };

/** Maps folded mirrored directory paths (`<libraryDir>/<dir>`) to each Folder's real name (#4392). */
export function buildFolderDirMap(
  libraryDir: string,
  folders: readonly { readonly id: string; readonly name: string }[],
  dirOf: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const folder of folders) {
    const dir = dirOf.get(folder.id);
    if (!dir) continue;
    out.set(foldFileKey(`${libraryDir}/${dir}`), folder.name);
  }
  return out;
}

/**
 * Resolves a mirrored file, Folder directory, or Library root path inside a conversation's
 * mirrored files plan. Returns null for paths outside the mirrored Library subfolder (#4392).
 */
export function lookupConversationPlace(
  plan: {
    readonly byPath: ReadonlyMap<string, ConversationFileLookup>;
    readonly byPathLower: ReadonlyMap<string, ConversationFileLookup>;
    readonly libraryDir: string;
    readonly folderNames?: ReadonlyMap<string, string>;
  },
  rawPath: string,
  options?: { readonly roots?: readonly string[]; readonly allowRelative?: boolean },
): ConversationPlaceLookup | null {
  const file = lookupConversationFile(plan, rawPath, options);
  if (file) return file;
  const normalized = normalizeLookupPath(rawPath, options);
  if (!normalized) return null;
  const folded = foldFileKey(normalized);
  const libFolded = foldFileKey(plan.libraryDir);
  if (folded === libFolded) return { kind: "library", fullRelPath: plan.libraryDir };
  if (!folded.startsWith(`${libFolded}/`)) return null;
  const folderName = plan.folderNames?.get(folded);
  if (folderName !== undefined) {
    return { kind: "folder", name: folderName, fullRelPath: normalized };
  }
  return { kind: "library", fullRelPath: normalized };
}

export const lookupSavedFile = (
  saved:
    | {
        readonly plan: Parameters<typeof lookupConversationFile>[0];
        readonly roots: readonly string[];
        readonly bindings: ConversationBindingsMap;
        readonly libraryDir: string;
      }
    | undefined,
  rawPath: string,
  options?: { readonly allowRelative?: boolean; readonly includeHistorical?: boolean },
): ConversationFileLookup | null => {
  if (!saved) return null;
  const live = lookupConversationFile(saved.plan, rawPath, {
    roots: saved.roots,
    allowRelative: options?.allowRelative,
  });
  if (live || !options?.includeHistorical) return live;
  return lookupHistoricalBinding(saved.bindings, saved.libraryDir, rawPath, {
    roots: saved.roots,
    allowRelative: options.allowRelative,
  });
};

export const lookupSavedPlace = (
  saved:
    | {
        readonly plan: Parameters<typeof lookupConversationPlace>[0];
        readonly roots: readonly string[];
      }
    | undefined,
  rawPath: string,
  options?: { readonly allowRelative?: boolean },
): ConversationPlaceLookup | null =>
  saved
    ? lookupConversationPlace(saved.plan, rawPath, {
        roots: saved.roots,
        allowRelative: options?.allowRelative,
      })
    : null;

function isUnderLibraryPath(raw: string, libraryDir: string): boolean {
  const cleaned = raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  if (cleaned === "") return false;
  const folded = foldFileKey(cleaned);
  const libFolded = foldFileKey(libraryDir);
  return folded === libFolded || folded.startsWith(`${libFolded}/`);
}

function parentDirOf(relPath: string): string {
  const slash = relPath.lastIndexOf("/");
  return slash > 0 ? relPath.slice(0, slash) : "";
}

/**
 * Resolves an in-folder `find` or `list` action targeting the conversation's mirrored Library into
 * Library-facing names (`NoteActionLibrary`) so closed step rows never expose `library/` paths.
 */
export function resolveLibraryLook(
  action: NoteAction,
  files: {
    libraryDir(conversationId: string): string | null;
    lookup(
      conversationId: string,
      rawPath: string,
      options?: { readonly allowRelative?: boolean },
    ): ConversationFileLookup | null;
    lookupPlace?(
      conversationId: string,
      rawPath: string,
      options?: { readonly allowRelative?: boolean },
    ): ConversationPlaceLookup | null;
  },
  conversationId: string,
): NoteActionLibrary | undefined {
  if ((action.kind !== "find" && action.kind !== "list") || action.inFolder !== true) {
    return undefined;
  }
  const libraryDir = files.libraryDir(conversationId);
  if (!libraryDir) return undefined;
  const placeOf = (raw: string): ConversationPlaceLookup | null =>
    files.lookupPlace?.(conversationId, raw, { allowRelative: true }) ??
    files.lookup(conversationId, raw, { allowRelative: true });

  if (action.kind === "list") {
    const rawPath = (action.path ?? action.value).trim();
    if (rawPath === "" || rawPath === ".") return { kind: "library" };
    const place = placeOf(rawPath);
    if (!place) return isUnderLibraryPath(rawPath, libraryDir) ? { kind: "library" } : undefined;
    if (place.kind === "folder") return { kind: "folder", name: place.name };
    if (place.kind === "index") {
      const parent = parentDirOf(place.fullRelPath);
      const parentPlace = parent !== "" ? placeOf(parent) : null;
      return parentPlace?.kind === "folder"
        ? { kind: "folder", name: parentPlace.name }
        : { kind: "library" };
    }
    if (place.kind === "library") return { kind: "library" };
    return { kind: "library" };
  }

  if (action.path === undefined && action.query === undefined) {
    const raw = action.value.trim();
    const direct = placeOf(raw);
    if (direct?.kind === "document") return { kind: "document", name: direct.name };
    if (direct?.kind === "note") return { kind: "document", name: direct.title };
    if (direct || isUnderLibraryPath(raw, libraryDir)) return { kind: "documents" };
    return undefined;
  }

  const rawPath = action.path?.trim() ?? "";
  const rawQuery = action.query?.trim() ?? "";
  const target = rawPath !== "" && rawPath !== "." ? placeOf(rawPath) : null;
  if (rawPath !== "" && rawPath !== "." && !target && !isUnderLibraryPath(rawPath, libraryDir)) {
    return undefined;
  }
  const safeQuery = (q: string): string | undefined => {
    if (q === "") return undefined;
    if (placeOf(q) !== null || isUnderLibraryPath(q, libraryDir)) return undefined;
    return q;
  };
  if (target?.kind === "document" || target?.kind === "note") {
    const name = target.kind === "document" ? target.name : target.title;
    const query = safeQuery(rawQuery);
    return { kind: "document", name, ...(query && { query }) };
  }
  const queryPlace = rawQuery !== "" ? placeOf(rawQuery) : null;
  if (queryPlace?.kind === "document") return { kind: "document", name: queryPlace.name };
  if (queryPlace?.kind === "note") return { kind: "document", name: queryPlace.title };
  const query = safeQuery(rawQuery);
  return { kind: "documents", ...(query && { query }) };
}
