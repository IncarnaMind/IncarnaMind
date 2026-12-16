import type { Logger } from "../core/adapters";
import type { ConversationFilesBounds } from "../core/agents/conversationFilesAdapter";

export interface ConversationFilesStoreOptions {
  /** Resolves the conversation's working folder path on disk, or null if unavailable. */
  folderOf(conversationKey: string): Promise<string | null> | string | null;
  /** Optional conversations root directory so `clearAll` cleans conversations from prior sessions too. */
  conversationsRoot?(): Promise<string | null> | string | null;
  /** File in the app's own data folder storing each conversation's owned subfolder name (#4392). */
  stateFile?: string;
  /** Optional retention overrides (defaults: 1 h idle, 15 min sweep, 2 GiB); tests shorten them. */
  bounds?: ConversationFilesBounds;
  /** When false (switch off), do not log ambiguous unverified folders on sweep (#4392). */
  logAmbiguousOrphans?: boolean;
  /** Optional structured logger for unsafe-folder skips and corrupt state recovery. */
  log?: Logger;
}
