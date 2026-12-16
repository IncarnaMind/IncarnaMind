/** One mirrored Library text file to keep current inside a conversation's folder (#4392). */
export interface ConversationFileSyncItem {
  /** POSIX-style path relative to the conversation's mirrored library subfolder. */
  readonly relPath: string;
  /** Changes whenever the file's text must be regenerated (e.g. Document `contentHash` or Note `updatedAt`). */
  readonly contentKey: string;
  /** Lazy reader invoked only when the file is missing, changed, or modified on disk. */
  readContent(): string;
}

/** Resolved conversation directory paths and chosen mirrored subfolder name (#4392). */
export interface ConversationFilesTarget {
  readonly libraryDir: string;
  readonly conversationDir: string;
  readonly realConversationDir: string;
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
  sync(
    conversationKey: string,
    items: readonly ConversationFileSyncItem[],
    indexText: string | ((sizes: ReadonlyMap<string, number>) => string),
    libraryDir?: string,
    nowMs?: number,
  ): Promise<{ readonly libraryDir: string } | undefined>;
  clear(conversationKey: string): Promise<void>;
  clearAll(): Promise<void>;
  markPendingClear?(conversationKey: string): Promise<void>;
  /**
   * Removes these copies, if the record lists them as ours, and rewrites the index, leaving every
   * other copy as it is; queued behind the conversation's other writes.
   */
  remove?(
    conversationKey: string,
    relPaths: readonly string[],
    renderIndex: (sizes: ReadonlyMap<string, number>) => string,
    libraryDir: string,
    nowMs?: number,
  ): Promise<void>;
  /** Every conversation whose copies an earlier run recorded, for the pass at the next start. */
  laidOut?(): Promise<readonly LaidOutConversationRecord[]>;
  evict?(options: ConversationFilesEvictOptions): Promise<number>;
}
