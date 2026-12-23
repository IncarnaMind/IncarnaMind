import type { LeftFigures } from "./webSources";

export interface Canvas {
  id: string;
  title: string;
  /** Its Folder; null when it is Not in a Folder. */
  folderId: string | null;
  /** The agent that published it, as the User had named its pairing then. */
  agent: string;
  /** Its newest version: 1 at its first publish, one more at each update. */
  version: number;
  /** ISO 8601, UTC. */
  createdAt: string;
  updatedAt: string;
}

/**
 * A deck, workbook, Word file or PDF an outside agent made and handed over (#3412), kept with each
 * version, its newest the Library's Document `documentId`, each version checked in a Note of its
 * own as "Check someone else's file" checks one.
 */
export interface HandedFile {
  id: string;
  title: string;
  kind: "pptx" | "xlsx" | "docx" | "pdf";
  /** Its Folder; null when it is Not in a Folder. */
  folderId: string | null;
  /** The agent that handed it over, as the User had named its pairing then. */
  agent: string;
  /** The Library's Document holding its newest version; null before the first is read. */
  documentId: string | null;
  /** Its newest version: 1 at its first hand-over, one more for each with other bytes. */
  version: number;
  /** ISO 8601, UTC. */
  createdAt: string;
  updatedAt: string;
}

/** A version of a handed-over file (#3412). */
export interface HandedFileVersion {
  number: number;
  /** The SHA-256 of its bytes. */
  contentHash: string;
  size: number;
  /** The Note its check is in; null while it is made, and for one the User made by hand (#149). */
  mindId: string | null;
  /** The agent that handed it over; "" for a version the User made by editing the deck by hand (#149). */
  agent: string;
  /** ISO 8601, UTC. */
  createdAt: string;
}

/** The handed-over file a check's Note is of, which version it is, and every version (#3412). */
export interface HandedFileOfMind {
  file: HandedFile;
  version: number;
  versions: HandedFileVersion[];
}

/** Where a deck edited by hand was written (#149). */
export type DeckSaved =
  /** A deck IncarnaMind keeps, which an agent handed over: its new version, one a sitting. */
  | { kind: "version"; number: number | null }
  /**
   * The User's own file, written itself. `keptId`: the file as it stood before this sitting,
   * kept by this write (the sitting's first); `letGo`: when the kept states let go to make room
   * were kept.
   */
  | { kind: "file"; name: string; keptId: string | null; letGo: string[] }
  /** A copy beside the User's file, which couldn't be written, and the sitting's place from then on. */
  | {
      kind: "copy";
      name: string;
      path: string;
      inDefaultFolder: boolean;
      /** In the deck's own folder; false when that folder took no new file and it went elsewhere. */
      beside: boolean;
    };

/** A deck's file that couldn't be written, and why; the edit waits to be saved as a copy beside it. */
export interface DeckUnwritable {
  kind: "unwritable";
  sittingId: string;
  documentId: string;
  /**
   * "cloud": not downloaded from a cloud folder (macOS dataless / iCloud stub, Windows Files
   * On-Demand placeholder). "unreadable": permission denied reading the file on disk. "unkept":
   * IncarnaMind couldn't keep the file as it was first, in its data folder, so it didn't write it.
   * "changed": another program wrote the file while the change waited, so only a copy beside it
   * keeps the change.
   */
  why:
    | "read-only"
    | "folder"
    | "locked"
    | "cloud"
    | "unreadable"
    | "gone"
    | "full"
    | "unkept"
    | "changed";
  /** The file's name. */
  name: string;
  /** "folder": the name of the folder that takes no writes. */
  folder?: string;
  /** The lock file another app left beside it, which may be a leftover from a crash. */
  lock?: string;
  /** Try again was refused for the same reason: the line then says what else to do. */
  again?: boolean;
  /** Saving a copy beside it (and in the Output location) failed too; the change still waits. */
  copyFailed?: "full" | "folder" | "other";
  /** The deck with the change that waits: what the viewer draws, and a copy would hold. */
  bytes: Uint8Array;
  /** The SHA-256 of `bytes`. */
  contentHash: string;
}

/** What one hand edit of a deck, its Undo or its Redo did (#149). */
export type DeckEdit =
  | {
      kind: "saved";
      sittingId: string;
      stepId: string;
      /** The Document the deck is now: the one edited, or the copy saved beside it. */
      documentId: string;
      /** The deck as it is now, to draw. */
      bytes: Uint8Array;
      /** Its SHA-256: the Document's version once its file is read again. */
      contentHash: string;
      saved: DeckSaved;
      /** The slides that differ from the deck as the sitting began, and those kept exactly. */
      slides: { changed: number; kept: number };
      /** Figures corrected in the sitting that the deck still says off its slides; absent for none. */
      leftFigures?: LeftFigures;
    }
  | DeckUnwritable;

/** A deck of the User's own as it stood before a sitting of editing it by hand (#149). */
export interface KeptDeckState {
  id: string;
  /** ISO 8601, UTC. */
  keptAt: string;
  /** The SHA-256 of the deck as kept: nothing to put back while the file holds it. */
  contentHash: string;
}

/** The two states a deck of the User's own can be put back to (#149); no list of versions. */
export interface KeptDeckStates {
  /** As it was before the latest sitting of editing it by hand: Put back as it was. */
  sitting: KeptDeckState | null;
  /** As it was before IncarnaMind first changed it, when that is another state than `sitting`. */
  first: KeptDeckState | null;
}

/** A deck put back as it stood: when that was, and the state kept just before, to undo it with. */
export interface DeckRestored {
  documentId: string;
  keptAt: string;
  before: string | null;
  bytes: Uint8Array;
  /** The SHA-256 of `bytes`: the version shown once the file is read again, to undo from. */
  contentHash: string;
  /** When each kept state this let go was kept, ISO 8601, UTC: the line says so. */
  letGo: string[];
}

/** A version of a Canvas, as its versions list shows it. */
export interface CanvasVersionInfo {
  /** 1 for its first publish, one more for each version after. */
  number: number;
  title: string;
  /** The agent that published it, as the User had named its pairing then; null: the User restored it. */
  agent: string | null;
  /** The version the User restored as this one; null for one an agent published. */
  restoredFrom: number | null;
  /** ISO 8601, UTC. */
  createdAt: string;
}

/** Where a window draws a Canvas's version: an address that only this showing knows. */
export interface CanvasFrame {
  url: string;
  version: number;
}

/** An outside agent published a Canvas, or a new version of one. */
export interface AgentCanvasChange {
  canvasId: string;
  /** The agent, as the User named its pairing. */
  agent: string;
  kind: "published" | "updated";
  version: number;
}

/**
 * What an outside agent made, for the windows to open (#3534): a Note it wrote, the Note a file it
 * handed over lives in, or a Canvas it published.
 */
export interface AgentOpened {
  item: { kind: "mind"; mindId: string } | { kind: "canvas"; canvasId: string };
  /**
   * The User asked this agent from IncarnaMind and it read the request in this connection: the item
   * opens in front and the app comes to the front with it. Else it opens behind, and the app stays.
   */
  front: boolean;
}
