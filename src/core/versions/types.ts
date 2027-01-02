import type { Document, DocumentVersionText, MindComparison } from "../api";

/** Which item's versions are requested: a Note (`mind`), a Canvas (`canvas`), or a Document (`document`). */
export type VersionTarget =
  | { kind: "mind"; id: string }
  | { kind: "canvas"; id: string }
  | { kind: "document"; id: string };

/** Which underlying store backs an item's versions. */
export type VersionStoreKind =
  | "mind"
  | "canvas"
  | "handed-file"
  | "word-file"
  | "deck"
  | "document"
  | "web";

/** Who made a version, in structured form so English and Chinese render cleanly. */
export type VersionActor =
  | { kind: "user" }
  | {
      kind: "ai";
      agent: string;
      pairingId: string | null;
      conversationId: string | null;
      request: string | null;
    }
  | {
      kind: "assistant";
      request: string | null;
    }
  | {
      kind: "export";
      file: string | null;
    }
  | {
      kind: "restore";
      fromNumber: number | null;
      fromName: string | null;
      fromAutosaveAt?: string | null;
    }
  | { kind: "original" }
  | { kind: "disk"; citedCount: number }
  | { kind: "web"; fetchedAgain: boolean; citedCount: number };

/** That version's Check state (populated when per-version check data is present, null otherwise). */
export type VersionCheckState =
  | { status: "unchecked" }
  | { status: "partly" }
  | { status: "checked" }
  | { status: "notFound"; count: number }
  | { status: "issues"; count: number };

/** One version of any item (Note, Canvas, deck, handed file, Word file, Document, web page). */
export interface ItemVersion {
  /** Opaque version id within this target, passed to read/compare/put-back/rename. */
  id: string;
  /** Sequential 1-based version number for numbered items; null for folded autosaves or dated files. */
  number: number | null;
  /** User-given name ("Before sending to Wang"), or null. */
  name: string | null;
  /** Who made this version. */
  actor: VersionActor;
  /** ISO 8601 UTC timestamp when this version was made. */
  createdAt: string;
  /** Whether this is the currently live version of the item. */
  current: boolean;
  /** Whether this version can be put back (creating a new version, never deleting anything). */
  canPutBack: boolean;
  /** Whether this version can be named or renamed by the User. */
  canRename: boolean;
  /** Whether this version can be compared word-by-word with the current version. */
  canCompare: boolean;
  /** Whether this is an unnamed autosave that folds into its neighbour in the UI list. */
  autosave: boolean;
  /** That version's Check state, or null when not applicable or not yet tracked. */
  check: VersionCheckState | null;
}

/** Unified version list for an item, returned by `CoreApi.listVersions`. */
export interface ItemVersionList {
  target: VersionTarget;
  storeKind: VersionStoreKind;
  /** Whether top-level versions carry sequential numbers ("Version N") rather than dates. */
  numbered: boolean;
  /** True when older versions keep only extracted text and cannot be put back. */
  readOnlyHistory: boolean;
  /** Versions newest first. Runs of unnamed autosaves are folded in the UI. */
  versions: ItemVersion[];
}

/** Result of `CoreApi.putBackVersion`, providing ids so ⌘Z undoes and redoes it cleanly. */
export interface PutBackVersionResult {
  target: VersionTarget;
  /** Version id of the state saved before put-back (pass to `putBackVersion` to undo). */
  beforeVersionId: string;
  /** Version id of the restored state (pass to `putBackVersion` to redo). */
  restoredVersionId: string;
  /** Number of the newly created version, if numbered. */
  newNumber: number | null;
  /** For Notes: count of user-signed-off Citations left out of the restored content. */
  checkedLeftOut?: number;
  /** For User decks: timestamps of oldest kept states let go past MAX_KEPT. */
  letGo?: string[];
  /** For User decks: SHA-256 of the bytes written by put-back, for guarded Undo/Redo. */
  contentHash?: string;
}

/** Read-only payload for viewing an older version in the same tab. */
export type VersionContent =
  | { kind: "mind"; mindId: string; snapshot: Uint8Array }
  | { kind: "canvas"; canvasId: string; version: number }
  | {
      kind: "file";
      documentId: string;
      fileKind: Document["kind"];
      contentHash: string;
      bytes: Uint8Array;
    }
  | { kind: "text"; documentId: string; text: DocumentVersionText };

/** Result of `CoreApi.renameVersion`, returning the previous name for Undo. */
export interface RenamedItemVersion {
  versionId: string;
  name: string | null;
  was: string | null;
}

/** Unified version API exposed on `CoreApi`. */
export interface VersionsApi {
  listVersions(target: VersionTarget): Promise<ItemVersionList>;
  putBackVersion(
    target: VersionTarget,
    versionId: string,
    options?: { expectedHash?: string },
  ): Promise<PutBackVersionResult>;
  readVersionContent(target: VersionTarget, versionId: string): Promise<VersionContent>;
  compareVersionWithCurrent(target: VersionTarget, versionId: string): Promise<MindComparison>;
  renameVersion(
    target: VersionTarget,
    versionId: string,
    name: string | null,
  ): Promise<RenamedItemVersion>;
}
