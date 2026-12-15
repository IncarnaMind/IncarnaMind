import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import { isInside, pathIn } from "../documents/files";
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
  const slashed = rawPath.trim().replaceAll("\\", "/");
  if (slashed === "") return null;
  let normalized: string | null;
  if (isAbsoluteSlashed(slashed)) {
    normalized = stripAbsoluteRoot(slashed, options?.roots);
  } else if (options?.allowRelative === false) {
    normalized = null;
  } else {
    normalized = normalizeRelSegments(slashed);
  }
  if (!normalized) return null;
  return plan.byPath.get(normalized) ?? plan.byPathLower.get(foldFileKey(normalized)) ?? null;
}
