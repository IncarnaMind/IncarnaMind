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

/**
 * Host filesystem capability for mirroring reachable Documents and other Notes into a Note
 * conversation's working folder under owner-only permissions (#4392).
 */
export interface ConversationFilesAdapter {
  resolveTarget?(conversationKey: string): Promise<ConversationFilesTarget | null>;
  sync(
    conversationKey: string,
    items: readonly ConversationFileSyncItem[],
    indexText: string | ((sizes: ReadonlyMap<string, number>) => string),
    libraryDir?: string,
  ): Promise<{ readonly libraryDir: string } | undefined>;
  clear(conversationKey: string): Promise<void>;
  clearAll(): Promise<void>;
}
