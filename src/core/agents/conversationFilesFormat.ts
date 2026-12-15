import { clockTime } from "../../shared/clock";
import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import type { UnitText } from "../../shared/units";
import { isInside, pathIn } from "../documents/files";
import { AgentRefusedError } from "./refusals";

/** Subfolder inside a conversation's working folder holding mirrored Library text files (#4392). */
export const CONVERSATION_LIBRARY_DIR = "library";
export const CONVERSATION_LIBRARY_FALLBACK_DIR = "incarnamind-library";
export const CONVERSATION_INDEX_FILE = "INDEX.txt";
export const CONVERSATION_INDEX_REL = `${CONVERSATION_LIBRARY_DIR}/${CONVERSATION_INDEX_FILE}`;

export const conversationIndexRel = (libraryDir = CONVERSATION_LIBRARY_DIR): string =>
  `${libraryDir}/${CONVERSATION_INDEX_FILE}`;

export const foldFileKey = (value: string): string => value.normalize("NFC").toLowerCase();

/**
 * Maximum UTF-16 code units and UTF-8 bytes per path segment so nested Library Folders plus a
 * conversation folder path stay safely within Windows MAX_PATH (260) while keeping Chinese intact.
 */
export const MAX_SEGMENT_CHARS = 72;
export const MAX_SEGMENT_UTF8_BYTES = 120;

const UNSAFE_CHARS = /[<>:"/\\|?*]/g;
const WINDOWS_RESERVED = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i;
const TRAILING_DOTS_SPACES = /[. ]+$/;

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? "_" : raw[i];
  }
  return out;
}

export const utf8BytesOf = (value: string): number => {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
};

export function clipSafeSegment(raw: string, maxChars: number, maxBytes: number): string {
  let out = "";
  let chars = 0;
  let bytes = 0;
  for (const ch of raw) {
    const chBytes = utf8BytesOf(ch);
    if (chars + ch.length > maxChars || bytes + chBytes > maxBytes) break;
    out += ch;
    chars += ch.length;
    bytes += chBytes;
  }
  return out.replace(TRAILING_DOTS_SPACES, "").trim();
}

/** Sanitizes a Library Folder, Document, or Note name into a safe cross-platform path segment. */
export function sanitizeFileSegment(raw: string, fallback = "unnamed"): string {
  const cleaned = stripControlChars(raw.normalize("NFC"))
    .replace(UNSAFE_CHARS, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(TRAILING_DOTS_SPACES, "")
    .trim();
  const clipped = clipSafeSegment(cleaned, MAX_SEGMENT_CHARS, MAX_SEGMENT_UTF8_BYTES);
  if (clipped === "" || clipped === "." || clipped === "..") return fallback;
  const dot = clipped.indexOf(".");
  const stem = dot === -1 ? clipped : clipped.slice(0, dot);
  if (WINDOWS_RESERVED.test(stem)) return `_${clipped}`;
  return clipped;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const UNREADY_REASON_TEXT = {
  reading: "not ready yet (still being read)",
  "no-text": "unavailable (no readable text)",
  failed: "unavailable (could not be read)",
  missing: "unavailable (file missing)",
} as const;

export function formatConversationIndex(input: {
  readonly nothingShared: boolean;
  readonly notSharedCount: number;
  readonly documents: readonly {
    readonly fullRelPath: string;
    readonly name: string;
    readonly documentKind: string;
    readonly folderLabel: string;
    readonly size: number;
  }[];
  readonly notes: readonly {
    readonly fullRelPath: string;
    readonly title: string;
    readonly folderLabel: string;
    readonly size: number;
  }[];
  readonly unready: readonly {
    readonly name: string;
    readonly kind: string;
    readonly folderLabel: string;
    readonly reason: keyof typeof UNREADY_REASON_TEXT;
  }[];
}): string {
  const lines: string[] = [
    "IncarnaMind Library index",
    "Files below are read-only copies of the Documents and other Notes in reach. Editing them does not change the Library.",
  ];
  if (input.nothingShared) {
    lines.push(
      input.notSharedCount > 0
        ? `Nothing is shared with this program yet. Not shared: ${input.notSharedCount} ${input.notSharedCount === 1 ? "Document" : "Documents"} in the Library (the User can share Folders in Settings > AI).`
        : "Nothing is shared with this program yet, and the Library has no Documents.",
    );
  } else {
    if (input.notSharedCount > 0) {
      lines.push(
        `Not shared: ${input.notSharedCount} ${input.notSharedCount === 1 ? "Document" : "Documents"} outside your shared Folders (the User can share more in Settings > AI).`,
      );
    }
    if (input.documents.length === 0 && input.notes.length === 0 && input.unready.length === 0) {
      lines.push("No Documents or other Notes are currently in reach.");
    }
  }
  if (input.documents.length > 0) {
    lines.push("", `Documents (${input.documents.length}):`);
    for (const doc of input.documents) {
      lines.push(
        `- ${doc.fullRelPath} | ${doc.name} | ${doc.documentKind} | Folder: ${doc.folderLabel} | ${formatByteSize(doc.size)}`,
      );
    }
  }
  if (input.notes.length > 0) {
    lines.push("", `Other notes (${input.notes.length}):`);
    for (const note of input.notes) {
      lines.push(
        `- ${note.fullRelPath} | ${note.title} | note | Folder: ${note.folderLabel} | ${formatByteSize(note.size)}`,
      );
    }
  }
  if (input.unready.length > 0) {
    lines.push("", `Not ready yet (${input.unready.length}):`);
    for (const doc of input.unready) {
      lines.push(
        `- ${doc.name} | ${doc.kind} | Folder: ${doc.folderLabel} | ${UNREADY_REASON_TEXT[doc.reason]}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

function labelForUnit(unit: UnitText, fallbackIndex: number): string {
  const page = unit.page ?? fallbackIndex + 1;
  const label = unit.label;
  switch (unit.kind) {
    case "page": {
      const printed = label?.printed?.trim();
      return printed && printed !== String(page) ? `[Page ${page} (${printed})]` : `[Page ${page}]`;
    }
    case "slide": {
      const title = label?.title?.trim();
      return title ? `[Slide ${page}: ${title}]` : `[Slide ${page}]`;
    }
    case "rows": {
      const sheet = label?.sheet?.trim() || "Table";
      const rows =
        label?.from !== undefined && label?.to !== undefined
          ? `, rows ${label.from}–${label.to}`
          : "";
      return `[Sheet: ${sheet}${rows}]`;
    }
    case "cues": {
      if (label?.from !== undefined) {
        const start = clockTime(label.from);
        const range =
          label.to !== undefined && label.to > label.from
            ? `${start}–${clockTime(label.to)}`
            : start;
        return `[${range}]`;
      }
      return `[Transcript ${page}]`;
    }
    case "section": {
      if (label?.notes) return "[Notes]";
      const heading = label?.path?.filter((each) => each.trim() !== "").join(" / ");
      if (heading) {
        const part = label?.part !== undefined ? ` (part ${label.part})` : "";
        return `[Section: ${heading}${part}]`;
      }
      return `[Section ${page}]`;
    }
    case "lines": {
      if (label?.from !== undefined && label?.to !== undefined) {
        return `[Lines ${label.from}–${label.to}]`;
      }
      return `[Part ${page}]`;
    }
    default:
      return `[Part ${page}]`;
  }
}

/** Formats stored Document Units into plain text with short labels and verbatim Unit text. */
export function formatDocumentUnitsText(units: readonly UnitText[]): string {
  if (units.length === 0) return "";
  return units.map((unit, index) => `${labelForUnit(unit, index)}\n${unit.text}`).join("\n\n");
}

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

function stripAbsoluteRoot(slashed: string, roots: readonly string[] | undefined): string | null {
  if (!roots || roots.length === 0) return null;
  const folded = foldFileKey(slashed);
  for (const rawRoot of roots) {
    const root = rawRoot.replaceAll("\\", "/").replace(/\/+$/, "");
    if (root === "") continue;
    if (folded.startsWith(`${foldFileKey(root)}/`)) return slashed.slice(root.length + 1);
  }
  return null;
}

/** Resolves a relative or absolute path inside the conversation folder to its mirrored entry. */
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
  const fromRoot = stripAbsoluteRoot(slashed, options?.roots);
  const normalized =
    fromRoot !== null
      ? fromRoot.replace(/^\/+/, "")
      : options?.allowRelative === false
        ? ""
        : slashed.replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
  if (normalized === "") return null;
  const dir = plan.libraryDir ?? CONVERSATION_LIBRARY_DIR;
  return (
    plan.byPath.get(normalized) ??
    plan.byPath.get(`${dir}/${normalized}`) ??
    plan.byPathLower.get(foldFileKey(normalized)) ??
    plan.byPathLower.get(foldFileKey(`${dir}/${normalized}`)) ??
    null
  );
}
