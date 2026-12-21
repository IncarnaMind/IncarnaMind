import type { ChatModelChoice, MindKind, SearchScope } from "./api";

export interface CreateMindInput {
  title?: string;
  /**
   * Its text starts with its title as a Heading 1, as a Mind made with its
   * name does (#908); with no title, an empty one, its title to be typed.
   */
  headed?: boolean;
  /** Defaults to `"mind"`. */
  kind?: MindKind;
  /** The Folder to make it in; none, or null: Not in a Folder. */
  folderId?: string | null;
  /**
   * The model it is made from a conversation with (#2836): it becomes the Note's own pick, unless
   * it is the Answers default or its provider isn't saved.
   */
  model?: ChatModelChoice | null;
  /** The Search scope the Note starts with, stored in its Yjs settings (`setMindScope`, #4275). */
  scope?: SearchScope | null;
  /**
   * Made by New note: when its last tab closes, or the app quits, with nothing put in it, it is
   * discarded, listed nowhere, Recently deleted included, until ⇧⌘T reopens its tab (#1337).
   */
  discardIfLeftEmpty?: boolean;
}
