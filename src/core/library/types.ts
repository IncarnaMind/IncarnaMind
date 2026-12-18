import type { ProviderError } from "../api";

/** An in-app folder. The legacy Group API name keeps saved assignments compatible. */
export interface LibraryGroup {
  id: string;
  name: string;
  description: string;
  /** The Folder this one is in, or null at the top level. A Folder holds Folders, Minds and Documents. */
  parentId: string | null;
  /**
   * Checks count the files IncarnaMind wrote in this Folder as evidence (#80):
   * the User switched their exclusion off here. False by default.
   */
  countsOwnFiles: boolean;
  /** Only this Folder's Documents and Notes may be read or cited from it. False by default. */
  keepInside: boolean;
  /**
   * The folder on disk it is bound to, which makes it a Project (ADR-0030): a Linked folder's own
   * Folder or one inside it (`Folder.id`); null for a Folder bound to none.
   */
  boundFolderId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClassificationModel {
  id: string;
  images: boolean;
  reason: "text" | "visual" | "slow" | "memory" | "unavailable" | "selected";
}

export type ClassificationStatus = "pending" | "classifying" | "classified" | "waiting" | "failed";

export interface DocumentGroupAssignment {
  documentId: string;
  groupId: string | null;
  /** When it joined this Folder (ISO 8601, UTC), kept by Undo; absent in older clients. */
  filedAt?: string;
  source: "automatic" | "user";
  status: ClassificationStatus;
  error: ProviderError | null;
  model: ClassificationModel | null;
}

/** A Document's place as a change found or left it: its assignment, or none. */
export interface AssignmentState {
  assignment: Omit<DocumentGroupAssignment, "documentId"> | null;
}

/** One Document's assignment as a change left it, for Undo: the real rows before and after. */
export interface AssignmentChange {
  documentId: string;
  before: AssignmentState;
  after: AssignmentState;
}

/** Documents added together, by one `addDocuments` or `addLinkedFolder`. */
export interface DocumentBatch {
  id: string;
  /** The Folder they were added to, where each is filed as the User's choice; null for none. */
  groupId: string | null;
  /**
   * The Linked folder whose first scan found them. Null: the User's own add, or
   * a search's Sources. Its first scan can wait, paused or out of reach, and its
   * Documents show as what the folder found, not as a batch landing (#1329).
   */
  linkedFolderId: string | null;
  /** The Documents it added, in order, deleted ones left out. Files already added aren't in it. */
  documentIds: string[];
  /** More may join: the files are still being added, or a Linked folder's first scan is running. */
  adding: boolean;
  /** How many have been read: their text extracted, or found to have none, or failed. */
  read: number;
}

/** Which wall a walled Document is behind, and whether a Note behind that wall searches it (#3131). */
export interface DocumentWall {
  wallId: string;
  byUser: boolean;
}

export interface LibrarySnapshot {
  groups: LibraryGroup[];
  /**
   * The Folders deleted since, by name order: a Search scope that names one
   * still shows its name, struck through (the search leaves it out).
   */
  deletedGroups: LibraryGroup[];
  assignments: DocumentGroupAssignment[];
  /**
   * Each walled Document's wall, as the core's search reads it (#3131): the nearest Folder keeping
   * its work inside it around where the Document is filed (#246), where its Meeting's Note is
   * (#2528), or where the Note IncarnaMind wrote its file from was (#1934).
   */
  documentWalls?: Record<string, DocumentWall>;
}

export interface LibraryGroupInput {
  name: string;
  description: string;
  /** The Folder it is inside, or null at the top level. Left out, it stays as it was (null for a new Folder). */
  parentId?: string | null;
  /** See `LibraryGroup.countsOwnFiles`. Left out, it stays as it was (false for a new Folder). */
  countsOwnFiles?: boolean;
  /** See `LibraryGroup.keepInside`. Left out, it stays as it was (false for a new Folder). */
  keepInside?: boolean;
}
