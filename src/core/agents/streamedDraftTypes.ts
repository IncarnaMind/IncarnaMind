import type { NoteDraftAnchor, NoteDraftMode, OwnAiDraftChangeDelta } from "../api";

export interface DraftTargetResolver {
  emptyNote: boolean;
  hasSelection: boolean;
  resolveAnchor(
    paragraph: string,
    previous: NoteDraftAnchor | null,
    remove?: boolean,
  ): NoteDraftAnchor | null;
  modeFor(
    parts: readonly { anchor: NoteDraftAnchor; remove: boolean; text: string }[],
  ): NoteDraftMode;
}

export interface StoredPart {
  index: number;
  paragraph: string;
  anchor: NoteDraftAnchor;
  remove: boolean;
  text: string;
  shownText: string;
}

export interface HeldPart {
  index: number;
  paragraph: string;
  remove: boolean;
  text: string;
}

export interface ActiveDraft {
  draftId: string;
  conversationId: string;
  mindId: string;
  version?: string;
  versionlessInsert?: boolean;
  mode: NoteDraftMode;
  revision: number;
  emitted: boolean;
  skippedSelectionRewrite: boolean;
  skipped: Set<number>;
  parts: Map<number, StoredPart>;
  held: Map<number, HeldPart>;
  lastAnchor: NoteDraftAnchor | null;
  resolver: DraftTargetResolver;
  resolveTarget: StreamedDraftDeltaInput["resolveTarget"];
  /** Blocks the User changed or removed since `resolver` read the Note (#4392). */
  changedBlocks: Set<string>;
  removedBlocks: Set<string>;
  /** Transforms accumulated raw part text into what the live draft shows (#4864). */
  showText?: (raw: string, partIndex?: number) => string;
}

export interface StreamedDraftDeltaInput {
  conversationId: string;
  callId: string;
  mindId: string;
  version?: string;
  versionlessInsert?: boolean;
  changes: readonly OwnAiDraftChangeDelta[];
  showText?: (raw: string, partIndex?: number) => string;
  resolveTarget: (
    mindId: string,
    version?: string,
    versionlessInsert?: boolean,
  ) => DraftTargetResolver | null;
}
