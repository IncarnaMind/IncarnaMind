import type { UnitsReadPace } from "../documents/unitsInPages";

/** One mirrored Library text file to keep current inside a conversation's folder (#4392). */
export interface ConversationFileSyncItem {
  /** POSIX-style path relative to the conversation's mirrored library subfolder. */
  readonly relPath: string;
  /** Changes whenever the file's text must be regenerated (e.g. Document `contentHash` or Note `updatedAt`). */
  readonly contentKey: string;
  /** Lazy reader invoked only when the file is missing, changed, or modified on disk. */
  readContent(): string;
  /**
   * `readContent` a part at a time with a yield between parts, for a Document's copy (#4392):
   * null when no copy of it is to be written, because its Document went or the write stopped;
   * undefined when it is read at once with `readContent`, as a copy that fits one part is.
   */
  readContentInPages?(pace: UnitsReadPace): Promise<string | null | undefined>;
  /**
   * A Folder's own INDEX.txt: rendered after every other file is laid out, from their sizes on
   * disk keyed by `relPath`, in place of `readContent` (#4392).
   */
  listing?(sizes: ReadonlyMap<string, number>): string;
}

/** Document identity and content version bound to a mirrored relative path (#4392). */
export interface ConversationFilePathBinding {
  readonly documentId: string;
  readonly name: string;
  readonly contentHash: string;
}

/** Resolved conversation directory paths and chosen mirrored subfolder name (#4392). */
export interface ConversationFilesTarget {
  readonly libraryDir: string;
  readonly conversationDir: string;
  readonly realConversationDir: string;
  readonly bindings?: Readonly<Record<string, ConversationFilePathBinding>>;
  /** Paths reserved by unrecognized manifest bindings so no new Document reuses them (#4392). */
  readonly reservedPaths?: readonly string[];
}

/** Options for idle and total-size eviction of mirrored conversation files (#4392). */
export interface ConversationFilesEvictOptions {
  /** Current epoch time in milliseconds. */
  readonly nowMs: number;
  /** Remove tracked conversations that have had no request for at least this long (ms). */
  readonly idleMs?: number;
  /** When total tracked mirrored bytes exceed this bound, evict least-recently-used conversations. */
  readonly maxTotalBytes?: number;
  /** Conversation keys that must never be evicted (running, queued, checking, or just laid out). */
  readonly protectKeys?: ReadonlySet<string>;
  /** Live re-check evaluated inside a conversation's serialized queue right before removal. */
  readonly isProtected?: (conversationKey: string) => boolean;
  /** Called after a conversation's mirrored files are cleanly removed so core can drop cached plans. */
  readonly onEvicted?: (conversationKey: string) => void;
  /** When false (switch off), do not log ambiguous unverified folders on sweep (#4392). */
  readonly logAmbiguousOrphans?: boolean;
}

/** Default retention bounds for mirrored per-conversation Library files (#4392). */
export const CONVERSATION_FILES_IDLE_MS = 60 * 60 * 1000;
export const CONVERSATION_FILES_SWEEP_INTERVAL_MS = 15 * 60 * 1000;
export const CONVERSATION_FILES_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;

/** Optional retention overrides for mirrored conversation files (defaults: 1 h idle, 15 min sweep, 2 GiB). */
export interface ConversationFilesBounds {
  readonly idleMs?: number;
  readonly sweepMs?: number;
  readonly maxTotalBytes?: number;
}

/** A Folder's own INDEX.txt, rendered from the sizes of the files laid out (#4392). */
export interface ConversationFolderListingItem {
  readonly relPath: string;
  render(sizes: ReadonlyMap<string, number>): string;
}

/** A conversation the store holds copies for, as its record says (#4392). */
export interface LaidOutConversationRecord {
  readonly key: string;
  readonly lastUsedAt?: number;
  readonly pendingClear: boolean;
}

/**
 * Host filesystem capability for mirroring reachable Documents and other Notes into a Note
 * conversation's working folder under owner-only permissions (#4392).
 */
export interface ConversationFilesAdapter {
  readonly bounds?: ConversationFilesBounds;
  resolveTarget?(conversationKey: string): Promise<ConversationFilesTarget | null>;
  /** Writes or refreshes `check-rules.txt` beside `library/`; returns its filename or null (#4875). */
  writeCheckRules?(conversationKey: string, text: string, version: string): Promise<string | null>;
  sync(
    conversationKey: string,
    items: readonly ConversationFileSyncItem[],
    indexText: string | ((sizes: ReadonlyMap<string, number>) => string),
    libraryDir?: string,
    nowMs?: number,
    bindings?: Readonly<Record<string, ConversationFilePathBinding>>,
    /**
     * `stopped`: once true, the write stops at its next step, keeps what it wrote for the next
     * layout and returns nothing, so a removal asked for meanwhile runs first (#4392). Asked once
     * it has stopped, `readable` says which of the files it wrote the program may still read; the
     * others are deleted then, not left for the next layout.
     */
    write?: {
      readonly stopped?: () => boolean;
      readonly readable?: () => (relPath: string) => boolean;
    },
  ): Promise<
    | {
        readonly libraryDir: string;
        /** Copies a program held open, so the copy before stays until a later layout (#4392). */
        readonly kept?: readonly string[];
      }
    | undefined
  >;
  clear(conversationKey: string): Promise<void>;
  clearAll(): Promise<void>;
  markPendingClear?(conversationKey: string): Promise<void>;
  /**
   * Removes these copies and Folder listings, if the record lists them as ours, then writes
   * `listings` and the index, leaving every other copy as it is; queued behind the conversation's
   * other writes.
   */
  remove?(
    conversationKey: string,
    relPaths: readonly string[],
    listings: readonly ConversationFolderListingItem[],
    renderIndex: (sizes: ReadonlyMap<string, number>) => string,
    libraryDir: string,
    nowMs?: number,
  ): Promise<void>;
  /** Every conversation whose copies an earlier run recorded, for the pass at the next start. */
  laidOut?(): Promise<readonly LaidOutConversationRecord[]>;
  evict?(options: ConversationFilesEvictOptions): Promise<number>;
  /**
   * Marks a conversation's files used now, when a Send uses them without a new layout; false when
   * none are recorded for it any more.
   */
  touch?(conversationKey: string, nowMs: number): Promise<boolean | void>;
  /** The conversations with files recorded on disk, from this launch or an earlier one. */
  recorded?(): Promise<readonly string[]>;
  /**
   * Every conversation that may have a folder on disk: each one recorded, wherever its folder is,
   * and each conversation's folder in the conversations folder, with the names of the folders a
   * move kept beside its own. Clear all clears each in its own lane.
   */
  onDisk?(): Promise<readonly ConversationOnDisk[]>;
  /** Clears the copies in `folderName`, a folder a move kept beside the conversation's own. */
  clearMoved?(conversationKey: string, folderName: string): Promise<void>;
  /**
   * Starts no new layout or sweep: one running stops at its next write. Removals go on, asked for
   * before or after (#1741).
   */
  close?(): void;
  /** Settles once what the store runs, and what it starts meanwhile, is done; null when nothing runs. */
  settled?(): Promise<void> | null;
  /**
   * Marks each conversation whose layout or removal still runs to be removed at the next start,
   * with those the core's own unfinished removals name (`EVERY_CONVERSATION` for all).
   */
  markUnfinished?(alsoUnfinished?: ReadonlySet<string>): Promise<void>;
}

/** A conversation that may have copies on disk, and the folders a move kept beside its own. */
export interface ConversationOnDisk {
  readonly id: string;
  readonly moved: readonly string[];
}

/**
 * Thrown when a mirrored Library folder could not be verified as ours and was left in place (#4392).
 * Carries `folderPath` separately from `message` so structured logs that record `error.name` never
 * leak parent paths while UI surfaces can tell the User which folder to check.
 */
export class UnverifiedConversationFolderError extends Error {
  readonly folderPath: string;
  constructor(folderPath: string, options?: { readonly cause?: unknown }) {
    super("Mirrored Library folder could not be verified or cleared.", options);
    this.name = "UnverifiedConversationFolderError";
    this.folderPath = folderPath;
  }
}

/** Collects unique unverified folder paths carried by a clear failure or `AggregateError` (#4392). */
export function unverifiedFolderPathsOf(error: unknown): string[] {
  const found = new Set<string>();
  const collect = (value: unknown): void => {
    if (value instanceof UnverifiedConversationFolderError && value.folderPath) {
      found.add(value.folderPath);
      return;
    }
    if (value instanceof AggregateError) {
      for (const each of value.errors) collect(each);
    }
  };
  collect(error);
  return [...found];
}

/** Groups failed conversation clears by pairing and extracts any unverified folder paths (#4392). */
export function collectFailedClearPaths(
  failedIds: readonly string[],
  errors: readonly unknown[],
  pairingById: ReadonlyMap<string, string>,
): {
  readonly failedPairings: string[];
  readonly failedPathsByPairing: ReadonlyMap<string, readonly string[]>;
  readonly unverifiedPaths: readonly string[];
} {
  const failedPairings: string[] = [];
  const seenPairings = new Set<string>();
  const pathsByPairing = new Map<string, Set<string>>();
  const allUnverified = new Set<string>();
  for (let i = 0; i < failedIds.length; i += 1) {
    const id = failedIds[i];
    const paths = unverifiedFolderPathsOf(errors[i]);
    for (const path of paths) allUnverified.add(path);
    const pairingId = id ? pairingById.get(id) : undefined;
    if (!pairingId) continue;
    if (!seenPairings.has(pairingId)) {
      seenPairings.add(pairingId);
      failedPairings.push(pairingId);
    }
    if (paths.length > 0) {
      let set = pathsByPairing.get(pairingId);
      if (!set) {
        set = new Set<string>();
        pathsByPairing.set(pairingId, set);
      }
      for (const path of paths) set.add(path);
    }
  }
  const failedPathsByPairing = new Map<string, readonly string[]>(
    [...pathsByPairing.entries()].map(([pairingId, set]) => [pairingId, [...set]]),
  );
  return { failedPairings, failedPathsByPairing, unverifiedPaths: [...allUnverified] };
}
