import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import { isInside, pathIn } from "../documents/files";
import type { ConversationFilePathBinding } from "./conversationFilesAdapter";
import { AgentRefusedError } from "./refusals";

export const foldFileKey = (value: string): string => value.normalize("NFC").toLowerCase();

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
  const folded = foldFileKey(slashed);
  for (const rawRoot of roots) {
    const root = rawRoot.replaceAll("\\", "/").replace(/\/+$/, "");
    if (root === "") continue;
    if (folded.startsWith(`${foldFileKey(root)}/`)) {
      return normalizeRelSegments(slashed.slice(root.length + 1));
    }
  }
  return null;
}

function normalizeLookupPath(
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

/** Parses the optional `bindings` map from a persisted manifest JSON object (#4392). */
export function parseManifestBindings(
  raw: unknown,
): Record<string, ConversationFilePathBinding> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const parsed: Record<string, ConversationFilePathBinding> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (UNSAFE_BINDING_KEYS.has(key) || !val || typeof val !== "object" || Array.isArray(val)) {
      continue;
    }
    const r = val as Record<string, unknown>;
    if (
      typeof r.documentId === "string" &&
      typeof r.name === "string" &&
      typeof r.contentHash === "string"
    ) {
      parsed[key] = { documentId: r.documentId, name: r.name, contentHash: r.contentHash };
    }
  }
  return Object.keys(parsed).length > 0 ? parsed : undefined;
}
