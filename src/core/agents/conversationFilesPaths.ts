import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import { isInside, pathIn } from "../documents/files";
import type { ConversationFilePathBinding } from "./conversationFilesAdapter";
import { AgentRefusedError } from "./refusals";

/**
 * Two names a case-insensitive disk takes for one file get one key. Lowercasing alone keeps "ß"
 * and "ss", "ς" and "σ", "ſ" and "s" apart, which APFS folds together, so a second copy overwrote
 * the first (#4392); the round trip through uppercase folds them, at worst over-folding a name.
 */
export const foldFileKey = (value: string): string =>
  value.normalize("NFC").toLowerCase().toUpperCase().toLowerCase();

function isLibraryCopyPath(
  target: string,
  within: string | null,
  libraryDir: string | null,
): boolean {
  if (within === null || within === "" || !libraryDir) return false;
  const mirrored = pathIn(within, libraryDir);
  if (isInside(mirrored, target)) return true;
  const slashed = target.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  return (
    foldFileKey(slashed) === foldFileKey(libraryDir) ||
    foldFileKey(slashed).startsWith(`${foldFileKey(libraryDir)}/`)
  );
}

type TranslateFn = (key: MessageKey, params?: MessageParams) => string;

/** Refuses `hand_over_file` paths pointing into the conversation's mirrored library folder (#4392). */
export function assertNotLibraryCopyPath(
  target: string,
  within: string | null,
  libraryDir: string | null,
  t: TranslateFn,
): void {
  if (isLibraryCopyPath(target, within, libraryDir)) {
    throw new AgentRefusedError("invalid", t("agents.handOver.libraryCopy"));
  }
}

/** Enforces that a resolved `hand_over_file` path stays in the conversation folder and outside mirrored files. */
export function assertHandedPathAllowed(
  resolvedPath: string,
  within: string | null,
  libraryDir: string | null,
  t: TranslateFn,
): void {
  assertNotLibraryCopyPath(resolvedPath, within, libraryDir, t);
  if (
    within !== null &&
    (within === "" || resolvedPath === within || !isInside(within, resolvedPath))
  ) {
    throw new AgentRefusedError("invalid", t("agents.handOver.outsideConversation"));
  }
}

export type ConversationFileLookup =
  | {
      readonly kind: "document";
      readonly documentId: string;
      readonly name: string;
      readonly contentHash: string;
      readonly fullRelPath: string;
      readonly incomplete?: boolean;
      /** Laid out from a live Meeting's lines: the key of the text read (#4392). */
      readonly readTranscriptKey?: string;
    }
  | {
      readonly kind: "note";
      readonly mindId: string;
      readonly title: string;
      readonly fullRelPath: string;
    }
  | { readonly kind: "index"; readonly fullRelPath: string };

const isAbsoluteSlashed = (slashed: string): boolean =>
  slashed.startsWith("/") || /^[A-Za-z]:\//.test(slashed);

function normalizeRelSegments(rel: string): string | null {
  const out: string[] = [];
  for (const part of rel.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out.length > 0 ? out.join("/") : null;
}

function stripAbsoluteRoot(slashed: string, roots: readonly string[] | undefined): string | null {
  if (!roots || roots.length === 0) return null;
  const parts = slashed.split("/");
  for (const rawRoot of roots) {
    const root = rawRoot.replaceAll("\\", "/").replace(/\/+$/, "");
    if (root === "") continue;
    const rootParts = root.split("/");
    if (
      parts.length > rootParts.length &&
      rootParts.every((part, at) => foldFileKey(part) === foldFileKey(parts[at] ?? ""))
    ) {
      return normalizeRelSegments(parts.slice(rootParts.length).join("/"));
    }
  }
  return null;
}

export function normalizeLookupPath(
  rawPath: string,
  options?: { readonly roots?: readonly string[]; readonly allowRelative?: boolean },
): string | null {
  const slashed = rawPath.trim().replaceAll("\\", "/");
  if (slashed === "") return null;
  if (isAbsoluteSlashed(slashed)) {
    return stripAbsoluteRoot(slashed, options?.roots);
  }
  if (options?.allowRelative === false) return null;
  return normalizeRelSegments(slashed);
}

/**
 * Resolves a relative or absolute path inside the conversation folder to its mirrored entry.
 * Only paths under our mirrored subfolder (`fullRelPath`) match; files outside our subfolder or
 * outside the conversation root return null (#4392).
 */
export function lookupConversationFile(
  plan: {
    readonly byPath: ReadonlyMap<string, ConversationFileLookup>;
    readonly byPathLower: ReadonlyMap<string, ConversationFileLookup>;
    readonly libraryDir?: string;
  },
  rawPath: string,
  options?: { readonly roots?: readonly string[]; readonly allowRelative?: boolean },
): ConversationFileLookup | null {
  const normalized = normalizeLookupPath(rawPath, options);
  if (!normalized) return null;
  return plan.byPath.get(normalized) ?? plan.byPathLower.get(foldFileKey(normalized)) ?? null;
}

export type ConversationBindingsMap = Map<
  string,
  { readonly relPath: string; readonly binding: ConversationFilePathBinding }
>;

export function mergeConversationBindings(
  existing: ConversationBindingsMap | undefined,
  persisted: Readonly<Record<string, ConversationFilePathBinding>> | undefined,
): ConversationBindingsMap {
  const merged: ConversationBindingsMap = new Map(existing ?? []);
  if (persisted) {
    for (const [relPath, binding] of Object.entries(persisted)) {
      const key = foldFileKey(relPath);
      if (!merged.has(key)) merged.set(key, { relPath, binding });
    }
  }
  return merged;
}

export function bindingsToRecord(
  map: ReadonlyMap<
    string,
    { readonly relPath: string; readonly binding: ConversationFilePathBinding }
  >,
): Record<string, ConversationFilePathBinding> {
  const out: Record<string, ConversationFilePathBinding> = {};
  for (const { relPath, binding } of map.values()) out[relPath] = binding;
  return out;
}

export function updateDocumentBindings(
  base: ConversationBindingsMap,
  entries: readonly (
    | {
        readonly kind: "document";
        readonly relPath: string;
        readonly documentId: string;
        readonly name: string;
        readonly contentHash: string;
      }
    | { readonly kind: "note" }
  )[],
): ConversationBindingsMap {
  const next: ConversationBindingsMap = new Map(base);
  for (const entry of entries) {
    if (entry.kind !== "document") continue;
    next.set(foldFileKey(entry.relPath), {
      relPath: entry.relPath,
      binding: {
        documentId: entry.documentId,
        name: entry.name,
        contentHash: entry.contentHash,
      },
    });
  }
  return next;
}

/**
 * `next`, with each copy in `kept` bound as `before` bound it: its earlier version stayed on disk
 * because a program held it open (#4392), and it is that version's till written.
 */
export function bindingsWithEarlier(
  next: ConversationBindingsMap,
  before: ConversationBindingsMap,
  kept: readonly string[] | undefined,
): ConversationBindingsMap {
  if (!kept?.length) return next;
  const out: ConversationBindingsMap = new Map(next);
  for (const relPath of kept) {
    const key = foldFileKey(relPath);
    const earlier = before.get(key);
    if (earlier) out.set(key, earlier);
    else out.delete(key);
  }
  return out;
}

/**
 * Resolves a previously bound mirrored path (now absent from the live plan because its Document was
 * deleted, moved, renamed, or unshared) back to its original Document identity & version (#4392).
 */
export function lookupHistoricalBinding(
  bindings: ReadonlyMap<
    string,
    { readonly relPath: string; readonly binding: ConversationFilePathBinding }
  >,
  libraryDir: string,
  rawPath: string,
  options?: { readonly roots?: readonly string[]; readonly allowRelative?: boolean },
): ConversationFileLookup | null {
  const normalized = normalizeLookupPath(rawPath, options);
  if (!normalized) return null;
  const prefix = `${foldFileKey(libraryDir)}/`;
  const folded = foldFileKey(normalized);
  if (!folded.startsWith(prefix)) return null;
  const hit = bindings.get(folded.slice(prefix.length));
  if (!hit) return null;
  return {
    kind: "document",
    documentId: hit.binding.documentId,
    name: hit.binding.name,
    contentHash: hit.binding.contentHash,
    fullRelPath: `${libraryDir}/${hit.relPath}`,
  };
}

const UNSAFE_BINDING_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const isPlainRecord = (val: unknown): val is Record<string, unknown> =>
  val !== null && typeof val === "object" && !Array.isArray(val);

/**
 * Splits a persisted manifest's `bindings` field into valid v1 bindings and any unrecognized
 * entries or top-level shape from another version so nothing unknown is silently dropped (#4392).
 */
export function splitManifestBindings(raw: unknown): {
  readonly bindings?: Record<string, ConversationFilePathBinding>;
  readonly unrecognizedBindings?: unknown;
} {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) return { unrecognizedBindings: raw };
  const valid: Record<string, ConversationFilePathBinding> = {};
  const unknown: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (UNSAFE_BINDING_KEYS.has(key)) continue;
    if (
      isPlainRecord(val) &&
      typeof val.documentId === "string" &&
      typeof val.name === "string" &&
      typeof val.contentHash === "string"
    ) {
      valid[key] = { documentId: val.documentId, name: val.name, contentHash: val.contentHash };
    } else if (val !== undefined) {
      unknown[key] = val;
    }
  }
  return {
    ...(Object.keys(valid).length > 0 && { bindings: valid }),
    ...(Object.keys(unknown).length > 0 && { unrecognizedBindings: unknown }),
  };
}

/**
 * Builds the `bindings` and `reservedPaths` target fields from a parsed manifest (#4392): when
 * unrecognized `bindings` are present, reserves both their keys and all existing mirrored file
 * paths so no new Document can silently reuse an earlier Document's path.
 */
export function targetBindingsOf(manifest: {
  readonly bindings?: Readonly<Record<string, ConversationFilePathBinding>>;
  readonly unrecognizedBindings?: unknown;
  readonly files: Readonly<Record<string, unknown>>;
}): {
  readonly bindings?: Readonly<Record<string, ConversationFilePathBinding>>;
  readonly reservedPaths?: readonly string[];
} {
  if (manifest.unrecognizedBindings === undefined) {
    return manifest.bindings ? { bindings: manifest.bindings } : {};
  }
  const reserved = new Set<string>();
  if (isPlainRecord(manifest.unrecognizedBindings)) {
    for (const key of Object.keys(manifest.unrecognizedBindings)) reserved.add(key);
  }
  for (const rel of Object.keys(manifest.files)) reserved.add(rel);
  return {
    ...(manifest.bindings && { bindings: manifest.bindings }),
    ...(reserved.size > 0 && { reservedPaths: [...reserved] }),
  };
}

/**
 * Combines prior and next `bindings` for manifest serialization (#4392): preserves unrecognized
 * non-object shapes verbatim, preserves unrecognized keyed entries alongside updated v1 bindings,
 * and keeps prior `bindings` untouched when `next` is omitted (e.g. direct `store.sync` calls).
 */
export function resolveSerializedBindings(
  prev:
    | {
        readonly bindings?: Readonly<Record<string, ConversationFilePathBinding>>;
        readonly unrecognizedBindings?: unknown;
      }
    | null
    | undefined,
  next: Readonly<Record<string, ConversationFilePathBinding>> | undefined,
): unknown {
  const prevUnknown = prev?.unrecognizedBindings;
  if (prevUnknown !== undefined && !isPlainRecord(prevUnknown)) return prevUnknown;
  const active = next !== undefined ? next : prev?.bindings;
  const hasActive = active !== undefined && Object.keys(active).length > 0;
  if (isPlainRecord(prevUnknown)) {
    return hasActive ? { ...prevUnknown, ...active } : { ...prevUnknown };
  }
  return hasActive ? { ...active } : undefined;
}
