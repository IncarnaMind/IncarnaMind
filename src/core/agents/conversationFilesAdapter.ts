/** One mirrored Library text file to keep current inside a conversation's folder (#4392). */
export interface ConversationFileSyncItem {
  /** POSIX-style path relative to the conversation's `library/` subfolder. */
  readonly relPath: string;
  /** Changes whenever the file's text must be regenerated (e.g. Document `contentHash` or Note `updatedAt`). */
  readonly contentKey: string;
  /** Lazy reader invoked only when the file is missing, changed, or modified on disk. */
  readContent(): string;
}

/**
 * Host filesystem capability for mirroring reachable Documents and other Notes into a Note
 * conversation's working folder under owner-only permissions (#4392).
 */
export interface ConversationFilesAdapter {
  sync(
    conversationKey: string,
    items: readonly ConversationFileSyncItem[],
    indexText: string,
  ): Promise<void>;
  clear(conversationKey: string): Promise<void>;
  clearAll(): Promise<void>;
}
