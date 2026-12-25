import type { LinkedFolder } from "../api";
import type { Folders } from "../folders";
import type { Database } from "../storage";
import type { VaultChange } from "./filePlaces";
import type { FoundFile, OnlineOnlyCheck, StatIdentity } from "./files";
import type { WatchFolder } from "./watcher";

/** A Document as this module sees it. */
export interface FileRow {
  id: string;
  path: string;
  name: string;
  kind: string;
  content_hash: string;
  size: number;
  file_mtime_ms: number | null;
  file_status: string;
  linked_folder_id: string | null;
  folder_id: string | null;
  source_kind: string;
  relative_path: string | null;
  status: string;
  /** Unless "failed": the latest version read failed, and this is the last good one. */
  failure_reason: string | null;
  processing_version: number;
  stops: number;
  file_device: string | null;
  file_number: string | null;
  file_created_ns: string | null;
  vault_root: string | null;
  created_at: string;
  updated_at: string;
}

export const FILE_COLUMNS = `id, path, name, kind, content_hash, size, file_mtime_ms, file_status,
  linked_folder_id, folder_id, source_kind, relative_path, status, failure_reason,
  processing_version, stops, file_device, file_number, file_created_ns, vault_root, created_at, updated_at`;

/** What is written with a Document's move to another file, all of it or none (#5195). */
export interface FileExchange {
  /** The Document at that file now, which `before` takes away. */
  replacing?: string;
  before?(): void;
  after?(): void;
}

/** What the library needs from the rest of the Documents module. */
export interface LibraryHooks {
  /**
   * Processing is due (a new file, or a new version): written now, in the caller's transaction.
   * What it returns queues it, unless its Linked folder is paused, once that write is saved (#4961).
   */
  toProcess(documentId: string, changed?: boolean, contentHash?: string): () => void;
  /**
   * A Document found queued, its file still the version it was: queue it if its job was dropped.
   * A job still queued, waiting its turn in the scan lane or under way keeps its place.
   */
  stillQueued(documentId: string, contentHash?: string): void;
  /** Push a Document's current state; `unchanged` when what it says is as it was. */
  announce(documentId: string, unchanged?: boolean): void;
  /** A new Document is stored, in the same transaction; it isn't announced yet, nor queued. */
  added(documentId: string): void;
  /**
   * The Document that is the data folder's copy of a file an outside agent handed over from this
   * path (#3499), or null: a Linked folder's scan that finds the file makes that Document the
   * file's, as it does the old layout's copy.
   */
  handedCopyAt(path: string): string | null;
  /** These Documents moved to another Folder, or into or out of a Linked folder. */
  moved(documentIds: string[]): void;
  /** A Document's name followed its file's: its keyword index needs the new name. */
  renamed(documentId: string): void;
  /**
   * Removes these Documents from the index with their Linked folder, keeping
   * the text their Citations quote.
   */
  remove(documentIds: string[], at: string): void;
  /** Puts Documents back in the index as they left it, in the caller's transaction, then `restored`. */
  restore(documentIds: readonly string[]): void;
  restored(documentIds: readonly string[]): void;
  /** A Linked folder was paused (hold its queued work) or resumed (queue it again). */
  paused(linkedFolderId: string, paused: boolean): void;
  /** The Obsidian vault these notes of one Linked folder are in came or went (#576). */
  vaultsChanged(documentIds: string[]): void;
  foldersChanged(): void;
  linkedFoldersChanged(list: LinkedFolder[]): void;
  /** Asks iCloud Drive to download the file an ".icloud" stub stands for. Optional. */
  downloadStub?: (path: string) => Promise<void>;
  reportError(error: unknown): void;
}

export interface LibraryOptions extends OnlineOnlyCheck {
  db: Database;
  now: () => string;
  /**
   * The data folder: the files IncarnaMind keeps (web pages' snapshots, saved
   * text) are its Documents' files, and so are copies the old layout made in
   * its `documents/`, until relinked.
   */
  dataDir: string;
  /** Folders of IncarnaMind's own outside the data folder, skipped and never linked as it is. */
  ownFolders: () => readonly string[];
  folders: Folders;
  hooks: LibraryHooks;
  watch: WatchFolder;
  stat: StatIdentity;
  retryMs: number;
  /** How long reading these files takes on this computer, in seconds (./readingSpeed). */
  readingSeconds(files: readonly FoundFile[]): number | null;
  /**
   * Whether the file at `path` is being written by a part of IncarnaMind that asks for it to be
   * read when it chooses, so a watcher's report of it changing is left alone: true for a recording
   * call's Transcript from its first line until it is saved, false before and after (#3055). Every
   * other read (a check asked for, a pass at start) goes ahead. Never throws.
   */
  readsTimedByWriter(path: string): boolean;
}

/** What a look at files changed, told of once it is over. */
export interface Changes {
  announced: Set<string>;
  moved: Set<string>;
  folders: Set<string>;
  /** Whether a Folder was made or taken away, not told yet. */
  refolded: boolean;
  vaults: VaultChange[];
  added?: (documentId: string) => void;
  /** Documents back with their Linked folder, not announced yet. */
  back: string[];
  /** Runs a write. A pass is made again when one is refused: only the User's own wait for long. */
  write: <T>(run: () => T) => T;
  /** Told of a file that couldn't be queued again, instead of ending the look at it. */
  notQueued?: (path: string) => void;
}

export const noChanges = (added?: Changes["added"]): Changes => ({
  announced: new Set(),
  moved: new Set(),
  folders: new Set(),
  refolded: false,
  vaults: [],
  back: [],
  write: (run) => run(),
  ...(added && { added }),
});
