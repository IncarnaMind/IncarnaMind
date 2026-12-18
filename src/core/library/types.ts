import type { ChatModelChoice, ExternalService, ProviderError, TaggingState } from "../api";
import type { DecisionHost } from "../providers/catalog/decisions";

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

/**
 * The model that tags and organizes Documents: "automatic" picks one
 * from what the User has set up (see ./tagging), the default. The others are
 * chosen by hand, and never fall back to another provider:
 * - "chat": a model on a saved chat provider;
 * - "jev": TypeSafe Jev, with the key saved on this device;
 * - "decision": a decision model on another host, with the key it reaches (#1907);
 * - "auto": the local decision models in Ollama, picked per Document;
 * - "ollama": one local decision model, by name.
 */
export type LibraryClassifier =
  | { kind: "automatic" }
  | { kind: "chat"; choice: ChatModelChoice }
  | { kind: "jev" }
  | { kind: "decision"; host: DecisionHost; modelId: string }
  | { kind: "auto"; baseUrl: string }
  | { kind: "ollama"; baseUrl: string; modelId: string; usePageImages?: boolean };

/** A model that tags: a classifier chosen by hand, or the one Automatic picked. */
export type TaggingClassifier = Exclude<LibraryClassifier, { kind: "automatic" }>;

/** Where a model that tags runs, grouped as the composer's model chip groups models. */
export type TaggingModelGroup = "keys" | "plan" | "local";

/** About what tagging and organizing 100 Documents costs with a model. */
export type TaggingCost =
  /** On this computer. */
  | { kind: "free" }
  /** It counts against the User's ChatGPT plan. */
  | { kind: "plan" }
  /** At the model's price in the catalog, for a typical Document (an excerpt of about 1,500 tokens). */
  | { kind: "estimate"; currency: "USD" | "CNY"; amount: number }
  | { kind: "unknown" };

/** A model the User can tag with, as the Tagging section lists it. */
export interface TaggingModelOption {
  /** What choosing it saves (`LibrarySettings.classifier`). */
  classifier: TaggingClassifier;
  group: TaggingModelGroup;
  /** Its name in the catalog, else its id, e.g. "Claude Haiku 5.5", "tev1:4b". */
  name: string;
  /** The host it is reached through, in English and Chinese; null for Ollama's decision models. */
  provider: { en: string; zh: string } | null;
  /** The provider's tagging model, or a local decision model: picked for tagging. */
  goodForTagging: boolean;
  /** A decision model: Jev, one on another host, a local one in Ollama, or Ollama's picked per Document ("auto"). */
  decisionModel: boolean;
  /** It says how likely each Tag is, so the Tags it isn't sure of are marked for review (Jev, decision models). */
  likelihoods: boolean;
  cost: TaggingCost;
}

/**
 * Why Automatic picked its model: TypeSafe Jev; the chat provider's tagging
 * model, its quick-tasks model, or its Answers model when it names neither;
 * the ChatGPT plan's; Ollama's local decision models; the chat model on this computer.
 */
export type AutomaticTaggingReason =
  | "jev"
  | "tagging-model"
  | "quick-model"
  | "answers-model"
  | "plan"
  | "decision-models"
  | "local-chat";

/**
 * Where a choice sends its requests, as the core works it out for the data flows it registers: to
 * a service, nowhere (it runs on this computer), or unknown, because what it names isn't there
 * (its provider was removed, or Jev's key).
 */
export type TaggingDestination =
  | { kind: "here" }
  | { kind: "service"; service: ExternalService }
  | { kind: "unknown" };

/** What the Tagging section shows (see `CoreApi.getTaggingModels`). */
export interface TaggingModels {
  /** What Automatic tags with now, and why; null when there is nothing it can use, so tagging waits. */
  automatic: (TaggingModelOption & { reason: AutomaticTaggingReason }) | null;
  /** The models to choose by hand: Your keys, the ChatGPT plan, then this computer. */
  options: TaggingModelOption[];
  /** "Keep everything on this computer" is on: Automatic picks only local models, and a cloud one waits. */
  localMode: boolean;
  /** Tagging on a plan (ChatGPT's or Claude's) waits for its limit to reset, until this time (ISO 8601, UTC); null when it doesn't. */
  planPausedUntil: string | null;
  /** The choice the User saved, with where it sends its requests; null while Automatic is the setting. */
  saved: { classifier: TaggingClassifier; destination: TaggingDestination } | null;
}

export type TaggingFlow = "tagging" | "classification" | "scan-images";

/**
 * Where the flow's model sends now: a service, a model
 * on this computer, or none it can tag with. The flows say whether the User
 * allowed it.
 */
export type TaggingRoute =
  | { where: "none" }
  | { where: "local" }
  | { where: "cloud"; service: ExternalService };

export interface ClassificationModel {
  id: string;
  images: boolean;
  reason: "text" | "visual" | "slow" | "memory" | "unavailable" | "selected";
}

export interface LibrarySettings {
  /** The one model choice for automatic tagging and Organize; "automatic" until the User picks one. */
  classifier: LibraryClassifier;
  /**
   * While `classifier` is "automatic", the model lent to one Organize run the User allowed alone
   * (#2252), for as long as it runs; null otherwise. It is never kept: a model Organize keeps
   * becomes `classifier`, the one choice for Organize and Tags (#2835).
   */
  organizeWith: TaggingClassifier | null;
  /**
   * Tag and sort new and changed Documents by itself, once a model is chosen
   * (#1617): whether it may send by itself now. The switch is on until the
   * User turns it off (#3353), but it holds only where it was turned on
   * (`turnOn` in `saveLibrarySettings`) and its consent still stands: for a
   * cloud service it wasn't turned on for, this reads off and
   * `LibrarySnapshot.asksFor` names the service, until the User allows it
   * there (#2308). On, only a Document new since it was turned on goes by
   * itself (`mayBackgroundSend` in ../tags/held); the others are "off". Off,
   * nothing is sent by itself: what the User starts by hand (Organize, a
   * re-tag) still goes.
   */
  automatic: boolean;
  /**
   * Where automatic Tagging with AI is stopped: Folder ids, and null
   * for Not in a Folder. Empty until the User presses Stop.
   */
  taggingStopped: (string | null)[];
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
  /** The Document's own tagging row as it was, on the assignments a snapshot or event lists and on a move's change. */
  tagging?: DocumentTagging;
}

/** A Document's own tagging row as it was, for an Undo to put back. */
export interface DocumentTagging {
  /** As stored; "skipped" is worked out from the Document's status, never stored. */
  status: Exclude<TaggingState, "skipped">;
  error: ProviderError | null;
  /** When the row last changed: the same state written again is still a newer one. */
  updatedAt: string;
}

/**
 * A Document's place as a change found or left it: its assignment, or none, and the Document's
 * own tagging row when the change moved it. Undo compares the current rows with `after`.
 */
export interface AssignmentState {
  assignment: Omit<DocumentGroupAssignment, "documentId"> | null;
  /** Null when the change left the Document's tagging alone. */
  tagging: DocumentTagging | null;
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
  /**
   * The Folder they were added to, where each is filed as the User's choice
   * and Organize suggests only Tags. Null: Organize suggests their Folders.
   */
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
  /** How many Organize has finished with: a Folder suggested or none, and their Tags. */
  sorted: number;
  /**
   * How many wait in Suggestions for each Folder, most first: a live Folder's id, or a proposed
   * one's (`OrganizeReviewFolder.id`) (#1569).
   */
  suggested: { groupId: string; count: number }[];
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
  settings: LibrarySettings;
  /**
   * The cloud services the switch for sorting and tagging new Documents asks the User about before
   * the first Document goes to them (#3353, ADR-0022): it is on, but `settings.automatic` reads
   * off and nothing goes there until they answer. New Documents held "off" wait for the sidebar's
   * row: its Allow turns it on for these services and reads them, its no turns the switch off.
   * Empty once the User turned it off or took the consent back, in Local mode, and for a model on
   * this computer.
   */
  asksFor: ExternalService[];
  /** How many Documents wait in Suggestions with something to confirm (#1569). */
  reviewCount: number;
  /**
   * How many Documents an upgrade moved from their Suggested Folders into Suggestions, where they
   * are in no Folder until confirmed: the Library's top line says so until the Review is opened.
   */
  reviewMoved?: number;
  /**
   * Organize and background tagging are frozen (#4169): the window offers no way into Suggestions
   * or a Re-tag, while what already waits there is kept (#4649).
   */
  organizeFrozen?: true;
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
