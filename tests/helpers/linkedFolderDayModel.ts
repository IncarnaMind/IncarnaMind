/**
 * Ground-truth disk and Library state for seeded random days in Linked folders.
 * Every name category (English, Chinese, NFC/NFD accents, emoji, long names) and every
 * file kind (.md, .txt, .docx) is generated deterministically from the seed.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, sep } from "node:path";
import type { AnnotationColour, CitationLocation } from "../../src/core/api";
import type { random } from "./random";
import { paragraph, wordFile } from "./word";

export type Rng = ReturnType<typeof random>;
export type DayFileKind = "md" | "txt" | "docx";

export const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32";
export const CAN_CHMOD_BLOCK = process.platform !== "win32" && process.getuid?.() !== 0;

/** Canonical comparison key for relative POSIX paths on the current platform's filesystem. */
export function fsPathKey(rel: string): string {
  const posix = rel.split(sep).join("/");
  if (process.platform === "darwin") return posix.normalize("NFC").toLowerCase();
  if (process.platform === "win32") return posix.toLowerCase();
  return posix;
}

/** Exact SHA-256 hex digest of raw file bytes. */
export const bytesHash = (bytes: Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

const STEMS_EN = [
  "Harbour schedule",
  "Tide ledger",
  "Berth tariff",
  "Pilot notes",
  "Dock memo",
  "Ferry timetable",
] as const;

const STEMS_ZH = ["港口调度表", "季度航运记录", "泊位费率说明", "引航日志", "码头备忘"] as const;

const STEMS_NFC = ["Café résumé", "Naïve façade", "Über report"].map((s) => s.normalize("NFC"));
const STEMS_NFD = ["Café résumé", "Naïve façade", "Über report"].map((s) => s.normalize("NFD"));
const STEMS_EMOJI = ["🚢 Cargo log", "📋 Berth check", "⚓ Tide notes"] as const;
const STEMS_LONG = [
  "Annual maritime tariff schedule and eastern terminal berth allocation summary for operations 2026",
  "Quarterly harbour pilotage compliance register and channel depth inspection ledger for spring",
] as const;

const SUBDIRS = [
  "",
  "archive",
  "2026/spring",
  "档案",
  "café".normalize("NFC"),
  "📁 filings",
] as const;

export const KINDS: readonly DayFileKind[] = ["md", "txt", "docx"];

export interface DiskFile {
  /** Exact relative POSIX path we created/moved it to. */
  relPath: string;
  kind: DayFileKind;
  bytes: Buffer;
  sha256: string;
  /** Unique token identifying this file's stable fact. */
  stableLine: string;
  /** Unique token identifying this version's volatile fact (changes on edits). */
  volatileLine: string;
  /** True while chmod(0o000) makes this file unreadable on POSIX. */
  unreadable: boolean;
  /** True while truncated to 0 bytes (temporarily empty). */
  empty: boolean;
  /** True while soft-deleted in the app (`deleteDocument`, kept out via `keepsOut`). */
  deletedInApp: boolean;
  /** The Document id we last saw represent this file while available. */
  docId: string | null;
  /** Expected in-app Folder assignment if the User explicitly moved it to another Folder. */
  movedFolderId: string | null;
  /** Expected "Don't cite" mark set by the User. */
  notCited: boolean;
}

export interface RootState {
  label: "A" | "B";
  /** Current path on disk (or original path when movedAwayPath is set). */
  path: string;
  /** Non-null while the whole folder has been temporarily renamed away. */
  movedAwayPath: string | null;
  /** Current LinkedFolder id in Core, or null when unlinked. */
  linkedId: string | null;
  /** Supported files we created on disk inside this root (keyed by relPath). */
  files: Map<string, DiskFile>;
  /** Ignored Office lock files (`~$...`) currently sitting on disk inside this root. */
  lockFiles: Map<string, Buffer>;
  /** Documents left `missing` at a path after `replaceKind`, keyed by `fsPathKey(relPath)`. */
  missingByKey: Map<
    string,
    { docId: string | null; notCited: boolean; movedFolderId: string | null }
  >;
}

export interface TrackedHighlight {
  id: string;
  docId: string;
  quote: string;
  note: string | null;
  colour: AnnotationColour;
  /** Whether the highlighted words are still present in the file's current readable text. */
  onStable: boolean;
}

export interface TrackedCitation {
  docId: string;
  quote: string;
  contentHash: string;
  pageFrom: number | null;
  pageTo: number | null;
  location: CitationLocation | null;
  onStable: boolean;
}

export interface TrackedFileCheck {
  docId: string;
  checkedHash: string;
  checkedLine: string;
  /** Document ids that existed and were citable when this check ran, mapped to their contentHash at check time. */
  sourceSnapshot: Map<string, { hash: string; notCited: boolean }>;
  /** Whether we expect the check to have gone outdated since it ran. */
  mustBeOutdated: boolean;
}

export interface TrackedNoteCheck {
  mindId: string;
  /** Snapshot of all available non-notCited Documents when the Note check ran. */
  sourceSnapshot: Map<string, { hash: string; notCited: boolean }>;
  mustBeOutdated: boolean;
}

export interface DayModel {
  seed: number;
  rng: Rng;
  roots: { A: RootState; B: RootState };
  otherFolderId: string;
  mindId: string;
  nextFileNum: number;
  nextVerNum: number;
  highlights: TrackedHighlight[];
  citations: TrackedCitation[];
  fileChecks: TrackedFileCheck[];
  noteCheck: TrackedNoteCheck | null;
  /** Document ids deleted in the app that can still be restored. */
  deletedDocIds: Set<string>;
  /** Count of distinct real content additions/edits (for Rule 6 reading-count check). */
  realContentReads: number;
  /** Count of observed `"extracting"` transitions from Core. */
  extractingEvents: number;
  steps: string[];
  faults: string[];
}

export function buildFileBytes(
  kind: DayFileKind,
  title: string,
  stableLine: string,
  volatileLine: string,
  extraLine?: string,
): Buffer {
  const paragraphs = [title, stableLine, volatileLine, ...(extraLine ? [extraLine] : [])];
  if (kind === "docx") {
    return Buffer.from(
      wordFile({
        body: paragraphs.map((line) => paragraph(line)).join(""),
      }),
    );
  }
  if (kind === "md") {
    return Buffer.from(`# ${title}\n\n${paragraphs.slice(1).join("\n\n")}\n`, "utf8");
  }
  return Buffer.from(`${paragraphs.join("\n\n")}\n`, "utf8");
}

export function makeFileFacts(
  model: DayModel,
  refSentence?: string,
): {
  title: string;
  stableLine: string;
  volatileLine: string;
} {
  const id = model.nextFileNum++;
  const ver = model.nextVerNum++;
  const harbour = 20 + ((id * 7 + model.seed) % 80);
  const fee = 100 + ((ver * 13 + model.seed) % 900);
  return {
    title: `Harbour record ${id}`,
    stableLine:
      refSentence ??
      `Station ${id} of seed ${model.seed} keeps ${harbour} deepwater moorings ready every morning.`,
    volatileLine: `Revision ${ver} sets the daytime pilotage tariff at ${fee} silver coins for berth ${id}.`,
  };
}

export function pickFreshRelPath(
  model: DayModel,
  root: RootState,
  kind: DayFileKind,
  preferSubdir?: string,
): string {
  const taken = new Set<string>();
  for (const rel of root.files.keys()) taken.add(fsPathKey(rel));
  for (const rel of root.lockFiles.keys()) taken.add(fsPathKey(rel));

  const category = Math.floor(model.rng.next() * 6);
  const stems: readonly string[] =
    category === 0
      ? STEMS_EN
      : category === 1
        ? STEMS_ZH
        : category === 2
          ? STEMS_NFC
          : category === 3
            ? STEMS_NFD
            : category === 4
              ? STEMS_EMOJI
              : STEMS_LONG;

  for (let attempt = 0; attempt < 30; attempt++) {
    const dir = preferSubdir !== undefined ? preferSubdir : model.rng.pick(SUBDIRS);
    const stem = `${model.rng.pick(stems)} ${model.nextFileNum + attempt}`;
    const rel = dir ? `${dir}/${stem}.${kind}` : `${stem}.${kind}`;
    if (!taken.has(fsPathKey(rel))) return rel;
  }
  const fallback = `file-${model.nextFileNum}-${Math.floor(model.rng.next() * 100_000)}.${kind}`;
  return fallback;
}

/** Walks a directory on disk and returns map of relative POSIX path -> bytes (or null if unreadable). */
export async function walkRealDisk(
  rootDir: string,
  relBase = "",
): Promise<Map<string, Buffer | null>> {
  const found = new Map<string, Buffer | null>();
  const entries = await readdir(relBase ? join(rootDir, relBase) : rootDir, {
    withFileTypes: true,
  }).catch(() => null);
  if (!entries) return found;
  for (const entry of entries) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const full = join(rootDir, rel);
    if (entry.isDirectory()) {
      for (const [k, v] of await walkRealDisk(rootDir, rel)) found.set(k, v);
    } else if (entry.isFile()) {
      try {
        found.set(rel, await readFile(full));
      } catch {
        found.set(rel, null);
      }
    }
  }
  return found;
}
