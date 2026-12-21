import { clockTime } from "../../shared/clock";
import type { UnitText } from "../../shared/units";
import { sheetOutOfViewAt } from "../answers/sheetRows";
import { sheetWorkedAt } from "../answers/workedCells";
import type { TranscriptSpeakers } from "../api";
import {
  formatIndexReadyDocLine,
  formatIndexUnreadyDocLine,
  formatUnitBodyText,
  type LiveTranscriptStatus,
  type UNREADY_REASON_TEXT,
} from "./conversationFilesMeeting";
import {
  type ConversationScopeNotice,
  formatByteSize,
  formatConversationScopeLine,
  unavailableDocumentsIndexLine,
} from "./conversationFilesScopeNotice";

export {
  assertHandedPathAllowed,
  assertNotLibraryCopyPath,
  type ConversationFileLookup,
  foldFileKey,
  lookupConversationFile,
} from "./conversationFilesPaths";
export { type ConversationScopeNotice, formatByteSize, formatConversationScopeLine };

/** Subfolder inside a conversation's working folder holding mirrored Library text files (#4392). */
export const CONVERSATION_LIBRARY_DIR = "library";
export const CONVERSATION_LIBRARY_FALLBACK_DIR = "incarnamind-library";
export const CONVERSATION_INDEX_FILE = "INDEX.txt";
export const CONVERSATION_INDEX_REL = `${CONVERSATION_LIBRARY_DIR}/${CONVERSATION_INDEX_FILE}`;
/** Judging rules file written beside `library/` for conversations on tight result bounds (#4875). */
export const CONVERSATION_CHECK_RULES_FILE = "check-rules.txt";

/** Header written to every mirrored `INDEX.txt` (#4392). */
export const CONVERSATION_INDEX_HEADER = [
  "IncarnaMind Library index",
  "Files below are read-only copies of the Documents and other Notes in reach. Editing them does not change the Library.",
  "IncarnaMind replaces this folder as a whole; any files added here are removed.",
].join("\n");

export const conversationIndexRel = (libraryDir = CONVERSATION_LIBRARY_DIR): string =>
  `${libraryDir}/${CONVERSATION_INDEX_FILE}`;

/**
 * Maximum UTF-16 code units and UTF-8 bytes per path segment plus total-path budgets so nested
 * Library Folders stay safely inside Windows MAX_PATH (260 file / 248 dir) without long-path opt-in.
 */
export const MAX_SEGMENT_CHARS = 72;
export const MAX_SEGMENT_UTF8_BYTES = 120;
export const WINDOWS_SAFE_MAX_FILE_PATH = 250;
export const WINDOWS_SAFE_MAX_DIR_PATH = 240;
export const DEFAULT_MAX_REL_PATH_CHARS = 120;
export const DEFAULT_MAX_DIR_CHARS = 84;
const MIN_DIR_CHARS = 12;
const MIN_FILENAME_CHARS = 20;
const MIN_REL_PATH_CHARS = MIN_DIR_CHARS + 1 + MIN_FILENAME_CHARS;

/** Computes relative path and directory character budgets keeping total Windows paths within MAX_PATH. */
export function relPathBudgetFor(
  conversationDir: string,
  realConversationDir: string,
  libraryDir = CONVERSATION_LIBRARY_DIR,
): { readonly maxRelPathChars: number; readonly maxDirChars: number } {
  const baseLen = Math.max(conversationDir.length, realConversationDir.length);
  const prefixLen = baseLen + 1 + libraryDir.length + 1;
  const maxRelPathChars = Math.min(
    DEFAULT_MAX_REL_PATH_CHARS,
    Math.max(MIN_REL_PATH_CHARS, WINDOWS_SAFE_MAX_FILE_PATH - prefixLen),
  );
  const maxDirChars = Math.min(
    DEFAULT_MAX_DIR_CHARS,
    Math.max(
      MIN_DIR_CHARS,
      Math.min(WINDOWS_SAFE_MAX_DIR_PATH - prefixLen, maxRelPathChars - MIN_FILENAME_CHARS - 1),
    ),
  );
  return { maxRelPathChars, maxDirChars };
}

/** Deterministic 8-hex-char identifier for shortened deep Folder paths (pure JS, no Node built-ins). */
export function shortFolderHash(id: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < id.length; i += 1) {
    const code = id.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ ((code + i) & 0xffff), 0x85ebca6b);
  }
  return ((h1 ^ (h2 >>> 13)) >>> 0).toString(16).padStart(8, "0");
}

export const isWindowsReservedStem = (name: string): boolean => {
  const dot = name.indexOf(".");
  return WINDOWS_RESERVED.test((dot === -1 ? name : name.slice(0, dot)).replace(/ +$/, ""));
};

const UNSAFE_CHARS = /[<>:"/\\|?*]/g;
// Windows also takes "CON .txt", "COM¹" and "CONIN$" for devices (#4392).
const WINDOWS_RESERVED = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/i;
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
  return isWindowsReservedStem(clipped) ? `_${clipped}` : clipped;
}

/** One Folder's line in a split INDEX.txt (#4392). */
export interface ConversationIndexFolder {
  readonly fullRelPath: string;
  readonly label: string;
  readonly placePrefix?: string;
  readonly documents: number;
  readonly notReady: number;
  readonly size: number;
}

interface IndexReadyDocument {
  readonly fullRelPath: string;
  readonly name: string;
  readonly documentKind: string;
  readonly folderLabel: string;
  readonly placeLabel?: string;
  readonly live?: LiveTranscriptStatus;
  readonly size: number;
  readonly notRead?: string;
}

interface IndexUnreadyDocument {
  readonly name: string;
  readonly kind: string;
  readonly folderLabel: string;
  readonly placeLabel?: string;
  readonly live?: LiveTranscriptStatus;
  readonly reason: keyof typeof UNREADY_REASON_TEXT;
}

export function formatConversationIndex(input: {
  readonly nothingShared: boolean;
  readonly notSharedCount: number;
  readonly scopeNotice?: ConversationScopeNotice | null;
  readonly ownTranscript?:
    | ({ readonly ready: true } & IndexReadyDocument)
    | ({ readonly ready: false } & IndexUnreadyDocument)
    | null;
  readonly documents: readonly IndexReadyDocument[];
  readonly notes: readonly {
    readonly mindId: string;
    readonly fullRelPath: string;
    readonly title: string;
    readonly folderLabel: string;
    readonly size: number;
  }[];
  readonly unready: readonly IndexUnreadyDocument[];
  /** When set, Documents are listed in each Folder's own INDEX.txt and only these lines here. */
  readonly folders?: readonly ConversationIndexFolder[];
}): string {
  const lines: string[] = CONVERSATION_INDEX_HEADER.split("\n");
  const missingLine = unavailableDocumentsIndexLine(input);
  if (missingLine) lines.push(missingLine);
  if (!input.nothingShared && input.scopeNotice) {
    lines.push(formatConversationScopeLine(input.scopeNotice));
  }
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
    if (
      !input.ownTranscript &&
      input.documents.length === 0 &&
      input.notes.length === 0 &&
      input.unready.length === 0
    ) {
      lines.push("No Documents or other Notes are currently in reach.");
    }
  }
  if (input.ownTranscript) {
    lines.push("", "This meeting's Transcript:");
    lines.push(
      input.ownTranscript.ready
        ? formatIndexReadyDocLine(input.ownTranscript, formatByteSize)
        : formatIndexUnreadyDocLine(input.ownTranscript),
    );
  }
  if (input.folders && input.folders.length > 0) {
    const total = input.folders.reduce((sum, folder) => sum + folder.documents, 0);
    lines.push("", `Documents (${total}), listed in each Folder's own INDEX.txt:`);
    for (const folder of input.folders) {
      const notReady = folder.notReady > 0 ? ` | ${folder.notReady} not ready yet` : "";
      const prefix = folder.placePrefix ?? "Folder: ";
      lines.push(
        `- ${folder.fullRelPath} | ${prefix}${folder.label} | ${folder.documents} ${folder.documents === 1 ? "Document" : "Documents"} | ${formatByteSize(folder.size)}${notReady}`,
      );
    }
  } else if (input.documents.length > 0) {
    lines.push("", `Documents (${input.documents.length}):`);
    for (const doc of input.documents) lines.push(formatIndexReadyDocLine(doc, formatByteSize));
  }
  if (input.notes.length > 0) {
    lines.push("", `Other notes (${input.notes.length}):`);
    for (const note of input.notes) {
      lines.push(
        `- ${note.fullRelPath} | ${note.title} | note | mindId: ${note.mindId} | Folder: ${note.folderLabel} | ${formatByteSize(note.size)}`,
      );
    }
  }
  if (!input.folders && input.unready.length > 0) {
    lines.push("", `Not ready yet (${input.unready.length}):`);
    for (const doc of input.unready) lines.push(formatIndexUnreadyDocLine(doc));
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
export function formatDocumentUnitsText(
  units: readonly UnitText[],
  speakers?: TranscriptSpeakers | null,
): string {
  if (units.length === 0) return "";
  return units
    .map(
      (unit, index) =>
        `${labelForUnit(unit, index)}\n${sheetWorkedAt(units, index)}${sheetOutOfViewAt(units, index)}${formatUnitBodyText(unit, speakers)}`,
    )
    .join("\n\n");
}
