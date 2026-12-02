import { randomUUID } from "node:crypto";
import { type CitationStyleId, isCitationStyleId } from "../../shared/citationStyles";
import { wordingOf } from "../../shared/errorWording";
import { translate } from "../../shared/i18n";
import {
  LIBRARY_DEFAULTS,
  organizeModelOf,
  supportsLibraryImages,
} from "../../shared/libraryModels";
import { libraryPresetKeys } from "../../shared/libraryPresets";
import { sameName } from "../../shared/names";
import type {
  CloudReadPermit,
  DocumentKind,
  ExternalService,
  FolderDeletion,
  MovedDocument,
  ProviderError,
} from "../api";
import type { BackgroundQueue } from "../backgroundQueue";
import {
  ChatNotReadyError,
  ConsentDeclinedError,
  ConsentNeededError,
  InvalidInputError,
  isRecord,
  NotFoundError,
  TaggingNotReadyError,
} from "../errors";
import type { OrganizeReviewProposal, OrganizeReviewRun } from "../organizeReview";
import type { OrganizeReviewFolder } from "../organizeReview/types";
import { isDecisionHost, isDecisionModelId } from "../providers/catalog/decisions";
import { normalizeBaseUrl, serviceForUrl } from "../providers/kinds";
import { classifyProviderError } from "../providers/providerErrors";
import { redactMessage } from "../redact";
import { gateStop } from "../sendGate";
import { isChatModelChoice, type SettingsStore } from "../settings";
import type { Database } from "../storage";
import type { TagsStore } from "../tags";
import { offeredKinds, ownTags, type TagsOfferedTo } from "../tags/about";
import { kindDefinitions } from "../tags/classify";
import { clearForService, mayBackgroundSend, nextSequence } from "../tags/held";
import { proposedTags } from "../tags/proposals";
import { type RateLimitPause, rateLimitError } from "../tags/rateLimit";
import type { FolderChoice, GroupClassifier } from "./classifier";
import {
  ORGANIZE_PASSAGES,
  type OrganizeSource,
  type OrganizeUnit,
  organizeExcerpt,
  organizeNeedsPageImages,
  organizeReadsPages,
  ROUTING_PAGE_CHARACTERS,
  ROUTING_PAGES,
} from "./excerpt";
import type { DocumentPageImage } from "./pdfImages";
import { reachedPlanLimit } from "./planPace";
import type {
  AssignmentChange,
  AssignmentState,
  ClassificationModel,
  ClassificationStatus,
  DocumentGroupAssignment,
  DocumentTagging,
  DocumentWall,
  LibraryClassifier,
  LibraryGroup,
  LibrarySettings,
  LibrarySnapshot,
  TaggingClassifier,
} from "./types";

const AUTOMATIC: LibraryClassifier = { kind: "automatic" };

/** A Document read to the end with nothing Organize can read. */
const NO_TEXT = new Set(["no-text", "failed"]);

/** How many Documents an upgrade moved from their Suggested Folders into Suggestions (migration 136). */
const REVIEW_MOVED_NOTICE = "organizeReviewMovedNotice";

function taggingClassifierOf(value: unknown): TaggingClassifier | null {
  if (!isRecord(value)) return null;
  const { kind, baseUrl, modelId } = value;
  if (kind === "jev") return { kind };
  if (kind === "decision") {
    const { host } = value;
    return isDecisionHost(host) && typeof modelId === "string" ? { kind, host, modelId } : null;
  }
  if (kind === "chat")
    return isChatModelChoice(value.choice) ? { kind, choice: value.choice } : null;
  if (typeof baseUrl !== "string") return null;
  if (kind === "auto") return { kind, baseUrl };
  if (kind !== "ollama" || typeof modelId !== "string") return null;
  return { kind, baseUrl, modelId, ...(value.usePageImages === true && { usePageImages: true }) };
}

interface AssignmentRow {
  document_id: string;
  group_id: string | null;
  created_at: string;
  filed_at: string | null;
  source: "automatic" | "user";
  status: ClassificationStatus;
  content_hash: string | null;
  request_id: string;
  error_kind: ProviderError["kind"] | null;
  error_message: string | null;
  error_wording: string | null;
  classification_model: string | null;
}
interface DocumentRow {
  id: string;
  name: string;
  kind: DocumentKind;
  page_count: number | null;
  content_hash: string | null;
  status: string;
}
const GROUP_COLUMNS =
  "id, name, description, parent_id AS parentId, counts_own_files, keep_inside, bound_folder_id AS boundFolderId, created_at AS createdAt, updated_at AS updatedAt";

/** A live Folder and every live Folder inside it, at any depth; none for a deleted one. */
const SUBTREE = `
  WITH RECURSIVE subtree (id) AS (
    SELECT id FROM library_groups WHERE id = ? AND deleted_at IS NULL
    UNION
    SELECT g.id FROM library_groups g JOIN subtree ON g.parent_id = subtree.id
    WHERE g.deleted_at IS NULL
  )
  SELECT id FROM subtree`;

/** A Folder and the Folders deleted with it: those inside it whose deleted_at is its own. */
const DELETED_SUBTREE = `
  WITH RECURSIVE subtree (id) AS (
    SELECT id FROM library_groups WHERE id = ? AND deleted_at = ?
    UNION
    SELECT g.id FROM library_groups g JOIN subtree ON g.parent_id = subtree.id
    WHERE g.deleted_at = ?
  )
  SELECT id FROM subtree`;

/**
 * A Folder and the Folders inside it, stopping at a Folder that keeps its work inside it: that
 * Folder's work is behind its own wall, never the wall around it (#1934, #246).
 */
const TREE = `
  WITH RECURSIVE tree (id, wall) AS (
    SELECT id, 0 FROM library_groups WHERE id = ? AND deleted_at IS NULL
    UNION
    SELECT g.id, g.keep_inside FROM library_groups g JOIN tree ON g.parent_id = tree.id
    WHERE g.deleted_at IS NULL AND tree.wall = 0
  )
  SELECT id FROM tree WHERE wall = 0`;

/** A stored Folder: its switches are 0 or 1. */
type GroupRow = Omit<LibraryGroup, "countsOwnFiles" | "keepInside"> & {
  counts_own_files: number;
  keep_inside: number;
};

const toGroup = ({ counts_own_files, keep_inside, ...row }: GroupRow): LibraryGroup => ({
  ...row,
  countsOwnFiles: counts_own_files === 1,
  keepInside: keep_inside === 1,
});

const errorOf = (row: AssignmentRow): ProviderError => {
  const wording = row.error_wording === null ? null : wordingOf(row.error_wording);
  return {
    kind: row.error_kind ?? "unknown",
    message: row.error_message ?? "",
    ...(wording && { wording }),
  };
};

/** An assignment's own fields as the API gives them, without its Document id. */
const assignmentFields = (row: AssignmentRow): Omit<DocumentGroupAssignment, "documentId"> => ({
  groupId: row.group_id,
  filedAt: row.filed_at ?? row.created_at,
  source: row.source,
  status: row.status,
  error: row.error_kind ? errorOf(row) : null,
  model: row.classification_model
    ? (JSON.parse(row.classification_model) as ClassificationModel)
    : null,
});

/** A stored assignment as the API gives it, with the Document's tagging row it was read with. */
const assignmentOf = (row: AssignmentRow, tagging?: DocumentTagging): DocumentGroupAssignment => ({
  documentId: row.document_id,
  ...assignmentFields(row),
  ...(tagging && { tagging }),
});

const CLASSIFICATION_STATUSES: readonly ClassificationStatus[] = [
  "pending",
  "classifying",
  "classified",
  "waiting",
  "failed",
];

const STORED_TAGGING_STATES: readonly DocumentTagging["status"][] = [
  "pending",
  "waiting-for-provider",
  "tagging",
  "tagged",
  "no-tags",
  "failed",
  "stopped",
  "off",
];

/** The documents row's tagging columns, as the Library's queries read them with an assignment. */
interface TaggingColumns {
  tagging_status: string;
  tagging_error_kind: ProviderError["kind"] | null;
  tagging_error_message: string | null;
  tagging_error_resets_at: string | null;
  tagging_row_updated_at: string;
}

const taggingOf = (row: TaggingColumns): DocumentTagging | null => {
  const status = STORED_TAGGING_STATES.find((each) => each === row.tagging_status);
  if (status === undefined) return null;
  return {
    status,
    error:
      row.tagging_error_kind === null
        ? null
        : {
            kind: row.tagging_error_kind,
            message: row.tagging_error_message ?? "",
            ...(row.tagging_error_resets_at !== null && {
              resetsAt: row.tagging_error_resets_at,
            }),
          },
    updatedAt: row.tagging_row_updated_at,
  };
};

/** What Undo compares: the assignment's own fields, and the tagging row's. */
const assignmentKey = (item: Omit<DocumentGroupAssignment, "documentId">): string =>
  JSON.stringify([
    item.groupId,
    item.source,
    item.status,
    item.error,
    item.model,
    item.filedAt ?? null,
  ]);

const taggingKey = (tagging: DocumentTagging | null): string =>
  JSON.stringify([tagging?.status ?? null, tagging?.error ?? null, tagging?.updatedAt ?? null]);

const sameAssignment = (
  current: Omit<DocumentGroupAssignment, "documentId"> | null,
  expected: Omit<DocumentGroupAssignment, "documentId"> | null,
): boolean =>
  expected === null
    ? current === null
    : current !== null && assignmentKey(current) === assignmentKey(expected);

function parseAssignmentFields(
  input: unknown,
  invalid: InvalidInputError,
): Omit<DocumentGroupAssignment, "documentId"> | null {
  if (input === null) return null;
  if (!isRecord(input)) throw invalid;
  const { groupId, filedAt, source, status, error, model } = input;
  if (groupId !== null && (typeof groupId !== "string" || groupId === "")) throw invalid;
  if (
    filedAt !== undefined &&
    (typeof filedAt !== "string" ||
      !Number.isFinite(Date.parse(filedAt)) ||
      new Date(filedAt).toISOString() !== filedAt)
  )
    throw invalid;
  if (source !== "automatic" && source !== "user") throw invalid;
  const known = CLASSIFICATION_STATUSES.find((each) => each === status);
  if (!known) throw invalid;
  if (
    error !== null &&
    !(isRecord(error) && typeof error.kind === "string" && typeof error.message === "string")
  )
    throw invalid;
  if (model !== null && !(isRecord(model) && typeof model.id === "string")) throw invalid;
  return {
    groupId,
    ...(filedAt !== undefined && { filedAt }),
    source,
    status: known,
    error: error as ProviderError | null,
    model: model as ClassificationModel | null,
  };
}

function parseTagging(input: unknown, invalid: InvalidInputError): DocumentTagging | null {
  if (input === null) return null;
  if (!isRecord(input)) throw invalid;
  const status = STORED_TAGGING_STATES.find((each) => each === input.status);
  const { error, updatedAt } = input;
  if (
    status === undefined ||
    typeof updatedAt !== "string" ||
    (error !== null &&
      !(isRecord(error) && typeof error.kind === "string" && typeof error.message === "string"))
  )
    throw invalid;
  return { status, error: error as ProviderError | null, updatedAt };
}

function parseAssignmentState(input: unknown): AssignmentState {
  const invalid = new InvalidInputError("A change says the Document's assignment and its tagging.");
  if (!isRecord(input)) throw invalid;
  return {
    assignment: parseAssignmentFields(input.assignment, invalid),
    tagging: parseTagging(input.tagging, invalid),
  };
}

/** Each Document's place before, from the changes that filed it. */
function parseFiled(
  input: unknown,
): { documentId: string; before: AssignmentState; after: AssignmentState | null }[] {
  const invalid = new InvalidInputError({ key: "error.library.projectUndo" });
  if (!Array.isArray(input)) throw invalid;
  return input.map((each: unknown) => {
    if (!isRecord(each) || typeof each.documentId !== "string") throw invalid;
    return {
      documentId: each.documentId,
      before: parseAssignmentState(each.before),
      after: each.after === undefined ? null : parseAssignmentState(each.after),
    };
  });
}

/**
 * What Organize sends to a cloud model: the Folders and Tags, and each
 * Document's excerpt. A scan's page images are the "scan-images" flow's, which
 * choosing the provider doesn't allow.
 */
export const CLASSIFICATION_FLOW_SENDS = ["groups", "tags", "document-excerpts"] as const;

/** What the Library keeps as Organize's own model: nothing, since #2835. */
const NOT_KEPT: TaggingClassifier | null = null;

/** Up to 3 page images of a PDF with no text, to a model that reads images. */
export const SCAN_IMAGES_FLOW_SENDS = ["page-images"] as const;

/**
 * One flat group per Document; user choices, including Not in a Folder, always win.
 * Organize files nothing: what it chooses waits in Suggestions for the User (#1569).
 */
export function createLibrary(options: {
  db: Database;
  now(): string;
  settings: SettingsStore;
  background: BackgroundQueue;
  /** The Folders or settings changed, or many assignments at once: the snapshot is to be read again. */
  changed(): void;
  /** These Documents' assignments changed, each whole. */
  assigned(assignments: DocumentGroupAssignment[]): void;
  /** Each walled Document's wall, as the core's search reads it (#3131). */
  documentWalls(): Record<string, DocumentWall>;
  tags: TagsStore;
  offeredTags: TagsOfferedTo;
  tagged(ids: string[]): void;
  /** Organize made new Tags: the list of Tags is to be read again. */
  tagsMade?(): void;
  prepare(settings: LibrarySettings, permit?: CloudReadPermit): Promise<GroupClassifier>;
  providerExists(id: string): boolean;
  /**
   * Whether a model that tags reads a PDF's pages, so it can organize one with
   * no text, a scan: itself, or through the image model.
   */
  readsPages(classifier: TaggingClassifier): boolean;
  /**
   * The services tagging and organizing by themselves would send to, none for models on this
   * computer: the switch for doing it by itself is off for one until the User turns it on there.
   */
  sendsTo(settings: {
    classifier: LibraryClassifier;
    organizeWith: TaggingClassifier | null;
  }): ExternalService[];
  /** Whether the User's consent to tagging sending to this service stands (../consent). */
  taggingAllowed(service: ExternalService): boolean;
  /** Whether the User took back, in Settings › Privacy, a consent the switch would record for this service. */
  consentTakenBack(service: ExternalService): boolean;
  /**
   * The service an Organize request with these settings sends a Document to; none on this
   * computer. A scan's page images may go to the image model's too, which the User allows for
   * itself (the "scan-images" flow).
   */
  organizeService(settings: LibrarySettings): ExternalService | null;
  /**
   * The service that would read a scan's pages for this classifier if the User
   * allowed it, while they haven't; null when it reads them, or can't.
   */
  pagesWaitFor(classifier: TaggingClassifier): ExternalService | null;
  pageImages(id: string, contentHash: string, signal: AbortSignal): Promise<DocumentPageImage[]>;
  /** The pause a rate limit puts on all Tagging (see ../tags/rateLimit). */
  rateLimit: Pick<RateLimitPause, "pausedUntil" | "pause" | "succeeded" | "refusal" | "refuse">;
  /**
   * Whether a Document belongs to the examples', which Organize leaves where
   * they are: never filed into the User's Folders, never given Tags of its own
   * (#1942). Asked at each use, since the examples are made after the Library.
   */
  isExampleDocument?(id: string): boolean;
  /**
   * A Document's first pages, while the rest of its scan is still being read (#2308): Organize
   * reads them as it would read the finished Document, so it sorts it once, at once.
   */
  head?(id: string): Pick<OrganizeSource, "pageCount" | "passages" | "units"> | null;
  /** Local mode: nothing goes to a cloud service, so nothing waits to be allowed there. */
  localOnly?(): boolean;
  /** How many Documents wait in Suggestions (`LibrarySnapshot.reviewCount`). */
  reviewCount(): number;
  /** Suggestions (../organizeReview): where Organize's choices go. */
  review: {
    propose(run: OrganizeReviewRun, proposals: readonly OrganizeReviewProposal[]): number;
    offeredFolders(): OrganizeReviewFolder[];
  };
}) {
  const { db, now, settings, background, changed } = options;
  const lifetime = new AbortController();
  const queued = new Set<string>();
  let revision = 0;
  /**
   * The Tagging setting. A Library that never chose a model, or chose
   * "Organize manually" before there was Automatic, gets Automatic; any other
   * choice is kept as it was saved.
   */
  const savedSettings = () => {
    const stored = settings.readDeviceValue("library");
    const saved = isRecord(stored) ? stored : {};
    return {
      classifier: taggingClassifierOf(saved.classifier) ?? LIBRARY_DEFAULTS.classifier,
      // Null until the User sets the switch, which is on until they turn it off (#3353).
      automatic: typeof saved.automatic === "boolean" ? saved.automatic : null,
      // When the User turned it on for each service; null for a switch saved before these were kept.
      automaticSince: isRecord(saved.automaticSince)
        ? Object.fromEntries(
            Object.entries(saved.automaticSince).filter(
              (each): each is [string, string] => typeof each[1] === "string",
            ),
          )
        : null,
      // Where each turn-on is in the database's order, which decides what came after it (#2370).
      automaticSinceSeq: isRecord(saved.automaticSinceSeq)
        ? Object.fromEntries(
            Object.entries(saved.automaticSinceSeq).filter(
              (each): each is [string, number] => typeof each[1] === "number",
            ),
          )
        : null,
      // Organize keeps no model of its own (#2835): only one lent to a run is set, in memory.
      organizeWith: NOT_KEPT,
      taggingStopped: Array.isArray(saved.taggingStopped)
        ? saved.taggingStopped.filter(
            (each): each is string | null => each === null || typeof each === "string",
          )
        : [],
    };
  };
  /**
   * Where tagging and organizing by themselves send now, and so what a turn-on names: nowhere
   * outside this computer in Local mode, whose line names no service (#2982).
   */
  const sendsNow = (saved: Parameters<typeof options.sendsTo>[0]) =>
    options.localOnly?.() ? [] : options.sendsTo(saved);
  /**
   * When the switch was turned on for each service. One saved before these were kept names none:
   * nothing stored tells a turn-on from a consent given elsewhere, so it holds only where tagging
   * sends nothing out, and asks as one never set does elsewhere (#2623, #3353).
   */
  const sinceOf = (saved: ReturnType<typeof savedSettings>): Record<string, string> =>
    saved.automaticSince ?? {};
  /**
   * Whether the switch holds where tagging sends now: turned on for each service there, and its
   * consent not taken back since. Turned on for one service, it is off for another until the User
   * allows it there (#2308).
   */
  const turnedOnHere = (saved: ReturnType<typeof savedSettings>) => {
    const since = sinceOf(saved);
    return sendsNow(saved).every(
      (service) => since[service.id] !== undefined && options.taggingAllowed(service),
    );
  };
  /**
   * The services the switch asks the User about before the first Document goes to them
   * (`LibrarySnapshot.asksFor`, #3353): it is on unless they turned it off, and sends there now
   * without being turned on there. One whose consent they took back is never asked about: they
   * turn it on again in Settings.
   */
  const asksFor = (saved: ReturnType<typeof savedSettings>): ExternalService[] => {
    if (saved.automatic === false) return [];
    const since = sinceOf(saved);
    return sendsNow(saved).filter(
      (service) => since[service.id] === undefined && !options.consentTakenBack(service),
    );
  };
  /**
   * The place of the User's turn-on for this service in the database's order; null if none. The
   * upgrade kept a place for a switch saved with no list (#2370), which counts for nothing, as
   * that switch doesn't (#2623).
   */
  const turnedOnSeq = (service: ExternalService): number | null => {
    const saved = savedSettings();
    return sinceOf(saved)[service.id] === undefined
      ? null
      : (saved.automaticSinceSeq?.[service.id] ?? null);
  };
  const sinceSeqOf = (saved: ReturnType<typeof savedSettings>): Record<string, number> =>
    saved.automaticSinceSeq ?? {};
  const shownSettings = (saved: ReturnType<typeof savedSettings>): LibrarySettings => {
    const {
      automaticSince: _automaticSince,
      automaticSinceSeq: _automaticSinceSeq,
      ...shown
    } = saved;
    return {
      ...shown,
      // Never set, it holds only for a model on this computer, in Local mode too (#3353).
      automatic:
        saved.automatic === null
          ? options.sendsTo(saved).length === 0
          : saved.automatic && turnedOnHere(saved),
    };
  };
  let lent: TaggingClassifier | null = null;
  const getSettings = (): LibrarySettings => {
    const saved = savedSettings();
    return shownSettings(lent ? { ...saved, organizeWith: lent } : saved);
  };
  /** What the User chose: the same as `settings`, without a model lent to a run (#2252). */
  const chosenSettings = (): LibrarySettings => shownSettings(savedSettings());
  const reviewMoved = (): number => {
    const count = settings.readDeviceValue(REVIEW_MOVED_NOTICE);
    return typeof count === "number" && count > 0 ? count : 0;
  };
  const placeOf = (id: string): string | null =>
    db.get<{ group_id: string }>(
      "SELECT a.group_id FROM document_groups a JOIN library_groups g ON g.id = a.group_id WHERE a.document_id = ? AND a.deleted_at IS NULL AND g.deleted_at IS NULL",
      [id],
    )?.group_id ?? null;
  /** A Document filed inside a Folder that keeps its work inside it: nothing of it goes to a cloud service by itself (#2308). */
  const inWall = (id: string) => {
    const place = placeOf(id);
    return place !== null && wallOf(place) !== null;
  };
  const taggingStoppedFor = (id: string) => {
    const { taggingStopped } = getSettings();
    return taggingStopped.length > 0 && taggingStopped.includes(placeOf(id));
  };
  /** What the User asked of a Document: it lives until that request finishes (#2308). */
  interface AskedRequest {
    /** The service a billing continuation was authorized for; null for the User's own request. */
    service: string | null;
    /** The failure the continuation leaves in place if Organize's destination no longer matches. */
    failure: { status: "failed" | "waiting"; error: ProviderError | null } | null;
    /** Who started the run, as its proposals say. */
    run: OrganizeReviewRun;
  }
  /** A new request's own object: an attempt may act only while `asked` still holds it. */
  const ownRequest = (run: OrganizeReviewRun): AskedRequest => ({
    service: null,
    failure: null,
    run,
  });
  const BACKGROUND: OrganizeReviewRun = { origin: "background" };
  /**
   * The Folders Organize may choose: the live ones, then those proposed by name that wait for the
   * User, which a run outside a wall may choose too (#1569).
   */
  const choicesOf = (allowed?: ReadonlySet<string>, newFolders = true): FolderChoice[] => [
    ...groups().filter((group) => !allowed || allowed.has(group.id)),
    ...(newFolders
      ? options.review
          .offeredFolders()
          .filter((folder) => !allowed || folder.parentId === null || allowed.has(folder.parentId))
      : []),
  ];
  const nothingToChoose = () =>
    groups().length === 0 && options.review.offeredFolders().length === 0;
  /** A Document the User asked about that Organize can't read waits in Suggestions as left out. */
  const leaveOut = (
    doc: DocumentRow,
    request: AskedRequest | undefined,
    leftOut: Extract<OrganizeReviewProposal["placement"], { kind: "leftOut" }>["leftOut"],
  ) => {
    if (!request || request.run.origin === "background") return;
    options.review.propose(request.run, [
      {
        documentId: doc.id,
        contentHash: doc.content_hash,
        placement: { kind: "leftOut", leftOut },
        tags: [],
      },
    ]);
  };
  const asked = new Map<string, AskedRequest>();
  const checkClassifier = (selected: Record<string, unknown>) => {
    if (selected.kind === "chat") {
      if (
        !isChatModelChoice(selected.choice) ||
        !options.providerExists(selected.choice.providerId)
      )
        throw new InvalidInputError({ key: "error.library.classifierModel" });
    } else if (selected.kind === "auto") {
      if (typeof selected.baseUrl !== "string")
        throw new InvalidInputError("Enter the local Ollama server.");
      selected.baseUrl = normalizeBaseUrl(selected.baseUrl);
      if (serviceForUrl(selected.baseUrl as string))
        throw new InvalidInputError({ key: "error.library.autoNotLocal" });
    } else if (selected.kind === "ollama") {
      if (
        typeof selected.baseUrl !== "string" ||
        typeof selected.modelId !== "string" ||
        !selected.modelId.trim() ||
        selected.modelId.length > 200
      )
        throw new InvalidInputError({ key: "error.library.localModelMissing" });
      if (selected.usePageImages !== undefined && typeof selected.usePageImages !== "boolean")
        throw new InvalidInputError("Choose whether to include PDF page images.");
      selected.modelId = selected.modelId.trim();
      if (selected.usePageImages === true && !supportsLibraryImages(selected.modelId as string))
        throw new InvalidInputError("PDF page images currently require local Clef-Flash.");
      selected.baseUrl = normalizeBaseUrl(selected.baseUrl);
      if (serviceForUrl(selected.baseUrl as string))
        throw new InvalidInputError({ key: "error.library.ollamaNotLocal" });
    } else if (selected.kind === "decision") {
      if (!isDecisionHost(selected.host) || !isDecisionModelId(selected.modelId))
        throw new InvalidInputError({ key: "error.library.classifierModel" });
    } else if (selected.kind !== "jev")
      throw new InvalidInputError("Choose a supported classifier.");
  };
  const groups = () =>
    db
      .all<GroupRow>(
        `SELECT ${GROUP_COLUMNS} FROM library_groups WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE, id`,
      )
      .map(toGroup);
  const group = (id: unknown) => {
    if (typeof id !== "string") throw new InvalidInputError("A group id must be text.");
    const value = groups().find((item) => item.id === id);
    if (!value) throw new NotFoundError({ key: "error.folder.notFound" });
    return value;
  };
  /** A live Folder and every live Folder inside it, at any depth. */
  const subtree = (folderId: string): string[] =>
    db.all<{ id: string }>(SUBTREE, [folderId]).map((row) => row.id);
  /** A live Folder and the live Folders inside it up to the next wall, that Folder's own excluded. */
  const tree = (folderId: string): string[] =>
    db.all<{ id: string }>(TREE, [folderId]).map((row) => row.id);
  /** A deleted Folder and the Folders deleted with it, at any depth. */
  const deletedWith = (folderId: string, at: string): string[] =>
    db.all<{ id: string }>(DELETED_SUBTREE, [folderId, at, at]).map((row) => row.id);
  /**
   * Every live Folder's nearest walled Folder, or null, in one pass: kept until the Library
   * changes, so a search or a move over many Folders reads them once, not once per Folder.
   */
  let wallsCache: { revision: number; walls: Map<string, string | null> } | null = null;
  const wallsOf = (): ReadonlyMap<string, string | null> => {
    if (wallsCache?.revision === revision) return wallsCache.walls;
    const folders = groups();
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const walls = new Map<string, string | null>();
    const nearest = (id: string): string | null => {
      const known = walls.get(id);
      if (known !== undefined) return known;
      const chain: string[] = [];
      const seen = new Set<string>();
      let at: string | null = id;
      let wall: string | null = null;
      while (at !== null && !seen.has(at)) {
        const cached = walls.get(at);
        if (cached !== undefined) {
          wall = cached;
          break;
        }
        seen.add(at);
        const folder = byId.get(at);
        if (!folder) break;
        if (folder.keepInside) {
          wall = folder.id;
          break;
        }
        chain.push(at);
        at = folder.parentId;
      }
      for (const each of chain) walls.set(each, wall);
      walls.set(id, wall);
      return wall;
    };
    for (const folder of folders) nearest(folder.id);
    wallsCache = { revision, walls };
    return walls;
  };
  /**
   * The id of the Folder keeping its work inside it that a Folder is in, or is; null outside
   * every wall. `deleted`: a Folder in Recently deleted reads the walls around it as they were,
   * deleted Folders included.
   */
  const wallOf = (folderId: string, deleted = false): string | null => {
    if (!deleted) return wallsOf().get(folderId) ?? null;
    const byId = new Map(
      db
        .all<GroupRow>(`SELECT ${GROUP_COLUMNS} FROM library_groups`)
        .map((row) => [row.id, toGroup(row)]),
    );
    const seen = new Set<string>();
    let at: string | null = folderId;
    while (at !== null && !seen.has(at)) {
      seen.add(at);
      const folder = byId.get(at);
      if (!folder) return null;
      if (folder.keepInside) return folder.id;
      at = folder.parentId;
    }
    return null;
  };
  /**
   * The Transcripts of the Meetings whose Notes are in this Folder: a Transcript has no Folder of
   * its own, it is where its Note is (#2528).
   */
  const transcriptIdsIn = (folderId: string): string[] =>
    db
      .all<{ id: string }>(
        `SELECT d.id FROM documents d JOIN minds n ON n.id = d.meeting_mind_id
         JOIN library_groups g ON g.id = n.folder_id
         WHERE g.id = ? AND g.deleted_at IS NULL AND n.deleted_at IS NULL AND d.deleted_at IS NULL`,
        [folderId],
      )
      .map((row) => row.id);
  /** The Documents filed in this Folder (a suggestion too, unless the Folder keeps its work inside it). */
  const filedDocumentIdsOf = (folderId: string): string[] => {
    const walled = wallOf(folderId) !== null;
    return [
      ...db
        .all<{ document_id: string }>(
          `SELECT a.document_id FROM document_groups a JOIN library_groups g ON g.id = a.group_id JOIN documents d ON d.id = a.document_id WHERE g.id = ? AND g.deleted_at IS NULL AND a.deleted_at IS NULL AND d.deleted_at IS NULL${walled ? " AND a.source = 'user'" : ""}`,
          [folderId],
        )
        .map((row) => row.document_id),
      ...transcriptIdsIn(folderId),
    ];
  };
  const everyFiledDocumentIdsOf = (folderId: string): string[] => [
    ...db
      .all<{ document_id: string }>(
        "SELECT a.document_id FROM document_groups a JOIN library_groups g ON g.id = a.group_id JOIN documents d ON d.id = a.document_id WHERE g.id = ? AND g.deleted_at IS NULL AND a.deleted_at IS NULL AND d.deleted_at IS NULL",
        [folderId],
      )
      .map((row) => row.document_id),
    ...transcriptIdsIn(folderId),
  ];
  const document = (id: unknown) => {
    if (typeof id !== "string") throw new InvalidInputError("A Document id must be text.");
    const value = db.get<DocumentRow>(
      "SELECT id, name, kind, page_count, content_hash, status FROM documents WHERE id = ? AND deleted_at IS NULL",
      [id],
    );
    if (!value) throw new NotFoundError({ key: "error.document.gone" });
    return value;
  };
  const isTranscriptOfNote = (id: string): boolean =>
    db.get("SELECT 1 FROM documents WHERE id = ? AND meeting_mind_id IS NOT NULL", [id]) !==
    undefined;
  /** A Document the User or Organize may file; a Meeting's Transcript is never filed alone (#2528). */
  const fileable = (id: unknown) => {
    const doc = document(id);
    if (isTranscriptOfNote(doc.id)) {
      throw new InvalidInputError({ key: "error.transcript.withNote" });
    }
    return doc;
  };
  /**
   * What Organize leaves where it is: the examples' Documents (#1942), Meetings' Transcripts (#2528)
   * and a file from outside the Library an agent cited by its path (#3509).
   */
  const leftAlone = (id: string): boolean =>
    options.isExampleDocument?.(id) === true ||
    isTranscriptOfNote(id) ||
    db.get("SELECT 1 FROM documents WHERE id = ? AND cited_by IS NOT NULL", [id]) !== undefined;
  const assignment = (id: string) =>
    db.get<AssignmentRow>(
      "SELECT * FROM document_groups WHERE document_id = ? AND deleted_at IS NULL",
      [id],
    );
  /** The live Folder an assignment files its Document in, or null. */
  const liveFolderOf = (row: AssignmentRow | undefined): string | null => {
    const groupId = row?.group_id ?? null;
    const live =
      groupId !== null &&
      db.get("SELECT 1 FROM library_groups WHERE id = ? AND deleted_at IS NULL", [groupId]);
    return live ? groupId : null;
  };
  /**
   * Organize took this version up before and let it go: an Undo took its filing back, or it was
   * held back for the User. Reading the rest of it, or reading it again, doesn't file it (#2308).
   */
  const filedBefore = (doc: DocumentRow) =>
    !!db.get(
      "SELECT 1 FROM document_groups WHERE document_id = ? AND content_hash IS ? AND deleted_at IS NOT NULL LIMIT 1",
      [doc.id, doc.content_hash],
    );
  let wallsDirty = false;
  const noteWallFiling = (
    documentId: string,
    fromGroupId: string | null,
    toGroupId: string | null,
    fromSource?: "automatic" | "user",
    toSource?: "automatic" | "user",
  ) => {
    if (fromGroupId === toGroupId && fromSource === toSource) return;
    if (
      (fromGroupId !== null && wallOf(fromGroupId) !== null) ||
      (toGroupId !== null && wallOf(toGroupId) !== null) ||
      options.documentWalls()[documentId] !== undefined
    ) {
      wallsDirty = true;
    }
  };
  /**
   * Announces these Documents' assignments, as the snapshot lists them (those
   * of Documents still there), so a client changes only these.
   */
  const announce = (ids: readonly string[]) => {
    const changed = db
      .all<AssignmentRow & TaggingColumns>(
        "SELECT g.*, d.tagging_status AS tagging_status, d.tagging_error_kind AS tagging_error_kind, d.tagging_error_message AS tagging_error_message, d.tagging_error_resets_at AS tagging_error_resets_at, d.updated_at AS tagging_row_updated_at FROM document_groups g JOIN documents d ON d.id = g.document_id WHERE g.deleted_at IS NULL AND d.deleted_at IS NULL AND g.document_id IN (SELECT value FROM json_each(?))",
        [JSON.stringify(ids)],
      )
      .map((row) => assignmentOf(row, taggingOf(row) ?? undefined));
    if (changed.length > 0) options.assigned(changed);
    if (wallsDirty) {
      wallsDirty = false;
      options.changed();
    }
  };
  const hasContent = (doc: DocumentRow) => {
    const classifier = doc.kind === "pdf" ? organizeModelOf(getSettings()) : null;
    const canReadPages = !!classifier && options.readsPages(classifier);
    return (
      (canReadPages && doc.status === "no-text") ||
      (["ready", "waiting-for-model", "embedding"].includes(doc.status) &&
        !!db.get("SELECT 1 FROM passages WHERE document_id = ? AND deleted_at IS NULL LIMIT 1", [
          doc.id,
        ])) ||
      !!options.head?.(doc.id)
    );
  };
  const scanWaits = (doc: DocumentRow): ProviderError | undefined => {
    if (doc.kind !== "pdf" || doc.status !== "no-text") return undefined;
    const classifier = organizeModelOf(getSettings());
    const service = classifier && options.pagesWaitFor(classifier);
    return service
      ? {
          kind: "consent-declined",
          message: `Page images of scans aren't sent to ${service.name}.`,
          wording: { key: "error.library.scanImagesOff", values: { service: service.name } },
        }
      : undefined;
  };
  /** What Organize reads of the indexed version (see ./excerpt), or of its first pages. */
  const source = (doc: DocumentRow, withPassages = true): OrganizeSource => {
    const head = options.head?.(doc.id);
    if (head)
      return {
        name: doc.name,
        kind: doc.kind,
        pageCount: head.pageCount,
        passages: withPassages ? head.passages : [],
        units: head.units,
      };
    return indexedSource(doc, withPassages);
  };
  const indexedSource = (doc: DocumentRow, withPassages: boolean): OrganizeSource => ({
    name: doc.name,
    kind: doc.kind,
    pageCount: doc.page_count,
    passages: withPassages
      ? db
          .all<{ text: string }>(
            "SELECT text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position LIMIT ?",
            [doc.id, BigInt(ORGANIZE_PASSAGES)],
          )
          .map((row) => row.text)
      : [],
    units: db
      .all<{ page: number; kind: OrganizeUnit["kind"]; label: string | null; text: string }>(
        "SELECT page, kind, label, CASE WHEN page <= ? THEN substr(text, 1, ?) ELSE '' END AS text FROM document_pages WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL ORDER BY page LIMIT 400",
        [BigInt(ROUTING_PAGES), BigInt(ROUTING_PAGE_CHARACTERS), doc.id, doc.content_hash],
      )
      .map((row) => ({ ...row, label: row.label ? JSON.parse(row.label) : null })),
  });
  const needsPageImages = (doc: DocumentRow) =>
    doc.kind === "pdf" && organizeNeedsPageImages(source(doc, false));
  const tagState = (id: string, status: ClassificationStatus, error?: ProviderError) => {
    const tagging = {
      pending: "pending",
      classifying: "tagging",
      classified: "tagged",
      waiting: "waiting-for-provider",
      failed: "failed",
    }[status];
    db.run(
      "UPDATE documents SET tagging_status = ?, tagging_error_kind = ?, tagging_error_message = ?, tagging_error_resets_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
      [tagging, error?.kind ?? null, error?.message ?? null, error?.resetsAt ?? null, now(), id],
    );
  };
  const taggingSnapshot = (id: string): DocumentTagging | null => {
    const row = db.get<TaggingColumns>(
      "SELECT tagging_status, tagging_error_kind, tagging_error_message, tagging_error_resets_at, updated_at AS tagging_row_updated_at FROM documents WHERE id = ? AND deleted_at IS NULL",
      [id],
    );
    return row ? taggingOf(row) : null;
  };
  const state = (id: string, status: ClassificationStatus, error?: ProviderError) => {
    db.run(
      "UPDATE document_groups SET status = ?, error_kind = ?, error_message = ?, error_wording = ?, updated_at = ? WHERE document_id = ? AND deleted_at IS NULL",
      [
        status,
        error?.kind ?? null,
        error?.message ?? null,
        error?.wording ? JSON.stringify(error.wording) : null,
        now(),
        id,
      ],
    );
    tagState(id, status, error);
    options.tagged([id]);
    announce([id]);
  };
  const stopped = (id: string) => {
    db.run(
      "UPDATE document_groups SET status = 'classified', updated_at = ? WHERE document_id = ? AND deleted_at IS NULL",
      [now(), id],
    );
    db.run(
      "UPDATE documents SET tagging_status = 'stopped', tagging_error_kind = NULL, tagging_error_message = NULL, tagging_error_resets_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
      [now(), id],
    );
    // Its Folder before the Document itself, as for any Document filed while it is added (#1741).
    announce([id]);
    options.tagged([id]);
  };
  const write = (
    doc: DocumentRow,
    groupId: string | null,
    source: "automatic" | "user",
    status: ClassificationStatus,
    model: ClassificationModel | null = null,
  ) => {
    const at = now();
    const existing = assignment(doc.id);
    noteWallFiling(doc.id, existing?.group_id ?? null, groupId, existing?.source, source);
    if (existing) {
      db.run(
        "UPDATE document_groups SET filed_at = CASE WHEN group_id IS ? THEN filed_at ELSE ? END, group_id = ?, source = ?, status = ?, content_hash = ?, request_id = ?, error_kind = NULL, error_message = NULL, error_wording = NULL, updated_at = ?, classification_model = ? WHERE document_id = ? AND deleted_at IS NULL",
        [
          groupId,
          at,
          groupId,
          source,
          status,
          doc.content_hash,
          randomUUID(),
          at,
          model ? JSON.stringify(model) : null,
          doc.id,
        ],
      );
    } else {
      db.run(
        "INSERT INTO document_groups (id, document_id, group_id, source, status, content_hash, request_id, created_at, updated_at, filed_at, classification_model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          randomUUID(),
          doc.id,
          groupId,
          source,
          status,
          doc.content_hash,
          randomUUID(),
          at,
          at,
          at,
          model ? JSON.stringify(model) : null,
        ],
      );
    }
  };

  /** A Document's change since its rows were `before` and `taggingBefore`, for Undo. */
  const changeSince = (
    id: string,
    before: AssignmentRow | undefined,
    taggingBefore: DocumentTagging | null,
  ): AssignmentChange => {
    const after = assignment(id);
    const taggingAfter = taggingSnapshot(id);
    const taggingMoved = taggingKey(taggingBefore) !== taggingKey(taggingAfter);
    return {
      documentId: id,
      before: {
        assignment: before ? assignmentFields(before) : null,
        tagging: taggingMoved ? taggingBefore : null,
      },
      after: {
        assignment: after ? assignmentFields(after) : null,
        tagging: taggingMoved ? taggingAfter : null,
      },
    };
  };

  /** Puts a Document's assignment back as a change found it, or removes it when it had none. */
  const restoreAssignmentRow = (
    doc: DocumentRow,
    target: Omit<DocumentGroupAssignment, "documentId"> | null,
  ) => {
    if (!target) {
      const existing = assignment(doc.id);
      noteWallFiling(doc.id, existing?.group_id ?? null, null, existing?.source, undefined);
      const at = now();
      db.run(
        "UPDATE document_groups SET deleted_at = ?, updated_at = ? WHERE document_id = ? AND deleted_at IS NULL",
        [at, at, doc.id],
      );
      return;
    }
    // The move cancelled its classification: it waits its turn again.
    const status = target.status === "classifying" ? "pending" : target.status;
    write(doc, target.groupId, target.source, status, target.model);
    if (target.filedAt !== undefined)
      db.run(
        "UPDATE document_groups SET filed_at = ? WHERE document_id = ? AND deleted_at IS NULL",
        [target.filedAt, doc.id],
      );
    if (target.error)
      db.run(
        "UPDATE document_groups SET error_kind = ?, error_message = ?, error_wording = ? WHERE document_id = ? AND deleted_at IS NULL",
        [
          target.error.kind,
          target.error.message,
          target.error.wording ? JSON.stringify(target.error.wording) : null,
          doc.id,
        ],
      );
  };
  const restoreTaggingRow = (id: string, tagging: DocumentTagging) => {
    db.run(
      "UPDATE documents SET tagging_status = ?, tagging_error_kind = ?, tagging_error_message = ?, tagging_error_resets_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
      [
        tagging.status,
        tagging.error?.kind ?? null,
        tagging.error?.message ?? null,
        tagging.error?.resetsAt ?? null,
        now(),
        id,
      ],
    );
  };

  function enqueue(id: string): void {
    if (lifetime.signal.aborted || queued.has(id)) return;
    if (nothingToChoose()) {
      if (assignment(id)?.status === "pending") state(id, "waiting");
      return;
    }
    // Until Organize has a model, automatic tagging tags this Document: its state is the tagger's.
    if (!organizeModelOf(getSettings())) {
      if (assignment(id)?.status === "pending") {
        db.run(
          "UPDATE document_groups SET status = 'waiting', updated_at = ? WHERE document_id = ? AND deleted_at IS NULL",
          [now(), id],
        );
        announce([id]);
      }
      return;
    }
    let doc: DocumentRow;
    try {
      doc = document(id);
    } catch {
      return;
    }
    const current = assignment(id);
    if (!current) return;
    if (!hasContent(doc)) {
      const waits = scanWaits(doc);
      const saidSo = current.error_wording?.includes("error.library.scanImagesOff") === true;
      if (current.status !== "classified" && !!waits !== saidSo) state(id, "waiting", waits);
      if (NO_TEXT.has(doc.status)) leaveOut(doc, asked.get(id), { reason: "noText" });
      return;
    }
    queued.add(id);
    background.add({
      kind: "classification",
      async run(call) {
        const requestAtStart = asked.get(id);
        try {
          await classifyOne(id, { signal: call.signal, runsLocally: () => call.runsLocally() });
        } finally {
          if (!lifetime.signal.aborted) {
            if (assignment(id)?.status === "classifying") state(id, "pending");
            if (!call.gaveWay) {
              queued.delete(id);
              const status = assignment(id)?.status;
              // Waiting to be allowed, it is still the User's request when it goes.
              if (status === "pending") enqueue(id);
              else if (status !== "waiting" && asked.get(id) === requestAtStart) asked.delete(id);
            }
          }
        }
      },
    });
  }

  async function classifyOne(
    id: string,
    call: {
      /** Stops the work when the turn or the app does. */
      signal: AbortSignal;
      /** The model is on this computer: an Answer that starts makes the queue's job give way. */
      runsLocally(): void;
      /** What stopped it, once the Document's state says why. */
      failed?(error: unknown): void;
      /** The Folders it may choose, when a wall keeps it to some (#1934); none: all of them. */
      allowedGroups?: ReadonlySet<string>;
      /** Whether it may choose a Folder proposed by name, which a walled run may not. */
      newFolders?: boolean;
      /** The one service this run's Allow covers, without storing consent (#2252). */
      permit?: CloudReadPermit;
    },
  ): Promise<void> {
    const initial = assignment(id);
    const request = asked.get(id);
    const abandoned = () => asked.get(id) !== request;
    const binding = request?.service ?? null;
    const destinationChanged = () =>
      binding !== null && options.organizeService(getSettings())?.id !== binding;
    const stopForDestination = () => {
      if (binding === null || abandoned()) return;
      asked.delete(id);
      state(id, request?.failure?.status ?? "failed", request?.failure?.error ?? undefined);
    };
    const version = revision;
    const stale = () =>
      lifetime.signal.aborted ||
      call.signal.aborted ||
      version !== revision ||
      assignment(id)?.request_id !== initial?.request_id;
    try {
      if (!initial || initial.status === "classified") return;
      const current = document(id);
      if (!hasContent(current)) {
        state(id, "waiting", scanWaits(current));
        if (NO_TEXT.has(current.status)) leaveOut(current, request, { reason: "noText" });
        return;
      }
      const definitions = choicesOf(call.allowedGroups, call.newFolders);
      const own = ownTags(db);
      if (definitions.length === 0) {
        state(id, "waiting");
        return;
      }
      if (taggingStoppedFor(id) && !asked.has(id)) {
        stopped(id);
        return;
      }
      const limitedUntil = options.rateLimit.pausedUntil();
      if (limitedUntil !== null) {
        state(id, "waiting", rateLimitError(limitedUntil));
        return;
      }
      const refusal = options.rateLimit.refusal();
      if (refusal !== null) {
        state(id, "waiting", refusal);
        return;
      }
      if (abandoned()) return;
      if (destinationChanged()) {
        stopForDestination();
        return;
      }
      const settingsNow = getSettings();
      // Checked on where this request goes, before the model is prepared: a Document that may not
      // go by itself is held, never left waiting for a consent that wouldn't send it (#2982). The
      // User's own Organize goes.
      const service = options.organizeService(settingsNow);
      const services = service ? [service] : [];
      if (
        !asked.has(id) &&
        (!mayBackgroundSend(db, id, services, turnedOnSeq) || (services.length > 0 && inWall(id)))
      ) {
        holdBack(id, initial);
        return;
      }
      state(id, "classifying");
      const classifier = await options.prepare(settingsNow, call.permit);
      if (classifier.local) call.runsLocally();
      if (stale()) return;
      if (abandoned()) return;
      if (destinationChanged()) {
        stopForDestination();
        return;
      }
      const read = source(current);
      const signal = AbortSignal.any([lifetime.signal, call.signal]);
      const images = organizeReadsPages(classifier.pageImages, read)
        ? await options.pageImages(id, current.content_hash ?? "", signal)
        : [];
      if (stale()) return;
      if (abandoned()) return;
      if (destinationChanged()) {
        stopForDestination();
        return;
      }
      const excerpt = organizeExcerpt(read);
      // The kinds and the User's own Tags it is about, never every Tag made so far (#2339),
      // judged on what is read of it: a scan's first pages while the rest is read.
      const tagDefinitions = [
        ...kindDefinitions(offeredKinds(db)),
        ...(options.offeredTags([id], own, new Map([[id, excerpt.text]])).offered.get(id) ?? []),
      ];
      const result = await classifier.organize(
        definitions,
        tagDefinitions,
        excerpt,
        signal,
        images,
      );
      if (stale()) return;
      if (abandoned()) return;
      options.rateLimit.succeeded();
      const latest = document(id);
      if (!hasContent(latest) || latest.content_hash !== current.content_hash) {
        state(id, "pending");
        return;
      }
      // Definition changes make the complete result stale, including tags.
      if (JSON.stringify(own) !== JSON.stringify(ownTags(db))) {
        state(id, "pending");
        return;
      }
      const { groupId } = result;
      const choice = groupId === null ? null : definitions.find((item) => item.id === groupId);
      if (choice === undefined) throw new Error("The classifier returned an unknown group.");
      // One Document is no run: its topic is never proposed as a new Tag.
      const tags =
        proposedTags(
          new Map([[id, { decisions: result.tags, newTags: result.newTags ?? [] }]]),
        ).get(id) ?? [];
      const proposedFolder =
        choice && !groups().some((group) => group.id === choice.id)
          ? options.review.offeredFolders().find((folder) => folder.id === choice.id)
          : undefined;
      const placement: OrganizeReviewProposal["placement"] =
        choice === null
          ? { kind: "leftOut", leftOut: { reason: "doesntFit" } }
          : proposedFolder
            ? {
                kind: "newFolder",
                name: proposedFolder.name,
                description: proposedFolder.description,
                parentId: proposedFolder.parentId,
              }
            : { kind: "folder", folderId: choice.id };
      db.transaction(() => {
        // The Document stays where it is: its place and Tags wait in Suggestions for the User (#1569).
        write(
          latest,
          initial.group_id,
          initial.source,
          "classified",
          classifier.model
            ? { ...classifier.model, images: images.length > 0 && classifier.model.images }
            : null,
        );
        options.review.propose(request?.run ?? BACKGROUND, [
          { documentId: id, contentHash: latest.content_hash, placement, tags },
        ]);
        tagState(id, "classified");
        const current = asked.get(id);
        // A clearance goes only to the service this attempt's own request was authorized for.
        if (
          current !== undefined &&
          current === request &&
          (current.service === null || services.some((each) => each.id === current.service))
        ) {
          clearForService(db, id, services, now());
        }
      });
      options.tagged([id]);
      announce([id]);
    } catch (error) {
      if (!stale()) {
        if (error instanceof NotFoundError) return;
        const limitedUntil = options.rateLimit.pause(error);
        const refused = limitedUntil === null ? options.rateLimit.refuse(error) : null;
        // The plan's limit: it waits for the plan to reset (see ./planPace).
        const waiting =
          limitedUntil !== null ||
          refused !== null ||
          error instanceof ChatNotReadyError ||
          error instanceof ConsentDeclinedError ||
          error instanceof ConsentNeededError ||
          gateStop(error) !== null ||
          error instanceof TaggingNotReadyError ||
          reachedPlanLimit(error);
        const said =
          limitedUntil === null
            ? (refused ?? classifyProviderError(error))
            : rateLimitError(limitedUntil, error);
        state(id, waiting ? "waiting" : "failed", said);
        const service = options.organizeService(getSettings());
        if (!waiting && service && (said.kind === "network" || said.kind === "provider")) {
          const doc = db.get<DocumentRow>(
            "SELECT id, name, kind, page_count, content_hash, status FROM documents WHERE id = ? AND deleted_at IS NULL",
            [id],
          );
          if (doc) leaveOut(doc, request, { reason: "unreachable", service: service.name });
        }
        // The app log's scrubber takes a UUID for a key: dotted, the id stays findable.
        console.error(
          `Organize failed on Document ${id.replaceAll("-", ".")}: ${said.kind}${said.status === undefined ? "" : ` (${said.status})`}. ${redactMessage(said.message)}`,
        );
        call.failed?.(error);
      }
    }
  }

  const queueClassification = (
    ids: readonly string[],
    run: OrganizeReviewRun,
    forService?: string,
  ) => {
    const service = options.organizeService(getSettings());
    // A continuation goes only where its press was authorized: nothing is queued or cleared otherwise.
    if (forService !== undefined && service?.id !== forService) return;
    const docs = ids.map(document);
    for (const doc of docs) {
      if (forService === undefined) {
        // A new request of the User's own replaces a continuation it supersedes for these Documents.
        asked.set(doc.id, ownRequest(run));
      } else {
        const existing = assignment(doc.id);
        asked.set(doc.id, {
          run,
          service: forService,
          failure: {
            status: existing?.status === "failed" ? "failed" : "waiting",
            error: existing ? assignmentFields(existing).error : null,
          },
        });
      }
    }
    // The request goes to this service, after a quit too: kept, not only in memory. A
    // continuation's binding lives in memory only, but its clearance names its own service alone.
    if (service) for (const doc of docs) clearForService(db, doc.id, [service], now());
    db.transaction(() => {
      for (const doc of docs) {
        const existing = assignment(doc.id);
        write(
          doc,
          existing?.group_id ?? null,
          existing?.source ?? "automatic",
          hasContent(doc) ? "pending" : "waiting",
        );
        tagState(doc.id, hasContent(doc) ? "pending" : "waiting");
      }
    });
    options.tagged(docs.map((doc) => doc.id));
    announce(docs.map((doc) => doc.id));
  };

  function resume(): void {
    if (lifetime.signal.aborted) return;
    const waiting = db
      .all<{ document_id: string }>(
        "SELECT g.document_id FROM document_groups g JOIN documents d ON d.id = g.document_id WHERE g.deleted_at IS NULL AND d.deleted_at IS NULL AND g.status IN ('pending', 'waiting')",
      )
      // An assignment an earlier version made for an example's Document or a Meeting's Transcript
      // isn't worked on again.
      .filter((row) => !leftAlone(row.document_id));
    // Existing batches run text first, then PDFs needing images, avoiding model churn.
    const ordered =
      organizeModelOf(getSettings())?.kind === "auto"
        ? waiting
            .map((row) => ({ ...row, visual: needsPageImages(document(row.document_id)) }))
            .sort((a, b) => Number(a.visual) - Number(b.visual))
        : waiting;
    for (const row of ordered) enqueue(row.document_id);
  }

  /** A Folder's stored citation style; one this version doesn't know reads as none. */
  function citationStyleOf(id: string): CitationStyleId | null {
    const value = db.get<{ citation_style: string | null }>(
      "SELECT citation_style FROM library_groups WHERE id = ?",
      [id],
    )?.citation_style;
    return isCitationStyleId(value) ? value : null;
  }

  /**
   * Makes a Folder. `linking`: one a folder linked on disk makes (#3613), which the limit on
   * Folders never refuses, since the User asked for it by linking the folder.
   */
  function create(input: unknown, linking = false): LibraryGroup {
    const value = parseGroup(input, undefined, linking);
    const at = now();
    const id = randomUUID();
    db.run(
      `INSERT INTO library_groups (id, name, description, parent_id, counts_own_files, keep_inside, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        value.name,
        value.description,
        value.parentId ?? null,
        value.countsOwnFiles ? 1 : 0,
        value.keepInside ? 1 : 0,
        at,
        at,
      ],
    );
    revision++;
    changed();
    resume();
    return group(id);
  }

  /** Binds a Folder to no folder on disk any more: it stays a Folder, with what is in it. */
  function unbind(groupId: string): void {
    db.run("UPDATE library_groups SET bound_folder_id = NULL, updated_at = ? WHERE id = ?", [
      now(),
      group(groupId).id,
    ]);
    revision++;
    changed();
  }

  function parseGroup(
    input: unknown,
    existing?: { id: string; parentId: string | null },
    overLimit = false,
  ) {
    if (!isRecord(input) || typeof input.name !== "string" || typeof input.description !== "string")
      throw new InvalidInputError({ key: "error.folder.nameAndDescription" });
    const name = input.name.trim();
    const description = input.description.trim();
    if (!name || name.length > 100 || description.length > 500)
      throw new InvalidInputError({ key: "error.folder.lengths" });
    if (existing === undefined && !overLimit && groups().length >= 100)
      throw new InvalidInputError({ key: "error.folder.limit" });
    const { countsOwnFiles, keepInside, parentId } = input;
    if (countsOwnFiles !== undefined && typeof countsOwnFiles !== "boolean")
      throw new InvalidInputError("countsOwnFiles must be true or false.");
    if (keepInside !== undefined && typeof keepInside !== "boolean")
      throw new InvalidInputError({ key: "error.folder.keepInside" });
    if (parentId !== undefined && parentId !== null && typeof parentId !== "string")
      throw new InvalidInputError({ key: "error.folder.parentId" });
    const inside = parentId === undefined ? (existing?.parentId ?? null) : parentId;
    if (inside !== null) {
      group(inside);
      if (
        existing !== undefined &&
        (inside === existing.id || subtree(existing.id).includes(inside))
      )
        throw new InvalidInputError({ key: "error.folder.insideItself" });
    }
    // A name is one a Folder in the same place has, not one any Folder has (#2425).
    const taken = groups().some(
      (item) => item.id !== existing?.id && item.parentId === inside && sameName(item.name, name),
    );
    if (taken) throw new InvalidInputError({ key: "error.folder.nameTaken" });
    return { name, description, countsOwnFiles, keepInside, parentId: inside };
  }

  const documentIdsOf = (input: unknown): string[] => {
    if (!Array.isArray(input) || !input.every((id) => typeof id === "string" && id !== ""))
      throw new InvalidInputError("Choose valid Documents.");
    return [...new Set(input as string[])];
  };

  /**
   * What a proposal reads: the first `SAMPLED` Documents with the start of their text, the rest
   * up to `NAMED` by name and type only, so a Linked folder of thousands stays one request.
   */
  /**
   * A Document Organize may not send by itself (`mayBackgroundSend`) waits for the User, "off":
   * one it hadn't filed has no assignment, as if it was never sorted; one it had stays filed.
   */
  function holdBack(id: string, row: { source: string; group_id: string | null }): void {
    const at = now();
    db.transaction(() => {
      if (row.source === "automatic" && row.group_id === null) {
        db.run(
          "UPDATE document_groups SET deleted_at = ?, updated_at = ? WHERE document_id = ? AND deleted_at IS NULL",
          [at, at, id],
        );
      } else {
        state(id, "classified");
      }
      db.run(
        "UPDATE documents SET tagging_status = 'off', tagging_error_kind = NULL, tagging_error_message = NULL, tagging_error_resets_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        [at, id],
      );
    });
    options.tagged([id]);
    announce([id]);
  }

  // Organize holds a Document's Tags while its assignment isn't finished (queued, running,
  // waiting or failed), or while Organize files new Documents by itself.
  const isOrganizing = (id: string): boolean => {
    const held = assignment(id);
    return !!held && (getSettings().automatic || held.status !== "classified");
  };

  return {
    settings: getSettings,
    chosenSettings,
    asksFor: () => asksFor(savedSettings()),
    /**
     * Organize uses this model, as if the User had chosen it, until the returned function is
     * called; nothing is stored, so a quit leaves no trace (#2252). One the User chose wins.
     */
    lendOrganizeModel(classifier: TaggingClassifier): () => void {
      lent = classifier;
      return () => {
        lent = null;
      };
    },
    turnedOnSeq,
    taggingStoppedFor,
    isOrganizing,
    taggingPlaces(): (string | null)[] {
      const ids = db
        .all<{ id: string }>(
          `SELECT d.id FROM documents d WHERE d.deleted_at IS NULL AND (
             (d.status = 'ready' AND d.tagging_status IN ('pending', 'tagging'))
             OR EXISTS (SELECT 1 FROM document_groups g WHERE g.document_id = d.id
               AND g.deleted_at IS NULL AND g.status IN ('pending', 'classifying')))`,
        )
        .map((row) => row.id);
      return [...new Set(ids.map(placeOf))];
    },
    /**
     * Stops automatic Tagging with AI in these places, or turns it back on.
     * Turned back on while Organize tags new Documents, their stopped Documents
     * are organized; otherwise automatic tagging picks them up.
     */
    setTaggingStopped(places: readonly (string | null)[], stop: boolean): void {
      if (stop) for (const place of places) if (place !== null) group(place);
      const before = getSettings();
      const taggingStopped = stop
        ? [...new Set([...before.taggingStopped, ...places])]
        : before.taggingStopped.filter((each) => !places.includes(each));
      settings.writeDeviceValue("library", { ...savedSettings(), taggingStopped });
      changed();
      if (stop || !before.automatic || !organizeModelOf(before) || groups().length === 0) return;
      const ids = db
        .all<{ id: string }>(
          "SELECT id FROM documents WHERE deleted_at IS NULL AND tagging_status = 'stopped'",
        )
        .map((row) => row.id)
        .filter((id) => places.includes(placeOf(id)));
      for (const id of ids) asked.set(id, ownRequest(BACKGROUND));
      db.transaction(() => {
        for (const id of ids) {
          const existing = assignment(id);
          write(
            document(id),
            existing?.group_id ?? null,
            existing?.source ?? "automatic",
            "pending",
          );
          tagState(id, "pending");
        }
      });
      options.tagged(ids);
      announce(ids);
      resume();
    },
    documentIds: filedDocumentIdsOf,
    /** Live Documents filed in any of `folderIds` in one batch, respecting walled Folders' user-only rule (#3989). */
    documentIdsIn(folderIds: readonly string[]): string[] {
      if (folderIds.length === 0) return [];
      if (folderIds.length === 1) return filedDocumentIdsOf(folderIds[0] ?? "");
      const walled: string[] = [];
      const open: string[] = [];
      for (const id of folderIds) {
        if (wallOf(id) !== null) walled.push(id);
        else open.push(id);
      }
      const ids: string[] = [];
      const queryFiled = (list: readonly string[], userOnly: boolean) => {
        if (list.length === 0) return;
        for (const row of db.all<{ document_id: string }>(
          `SELECT a.document_id FROM document_groups a
           JOIN library_groups g ON g.id = a.group_id
           JOIN documents d ON d.id = a.document_id
           WHERE g.id IN (SELECT value FROM json_each(?))
             AND g.deleted_at IS NULL AND a.deleted_at IS NULL AND d.deleted_at IS NULL${userOnly ? " AND a.source = 'user'" : ""}`,
          [JSON.stringify(list)],
        )) {
          ids.push(row.document_id);
        }
      };
      queryFiled(open, false);
      queryFiled(walled, true);
      for (const row of db.all<{ id: string }>(
        `SELECT d.id FROM documents d JOIN minds n ON n.id = d.meeting_mind_id
         JOIN library_groups g ON g.id = n.folder_id
         WHERE g.id IN (SELECT value FROM json_each(?))
           AND g.deleted_at IS NULL AND n.deleted_at IS NULL AND d.deleted_at IS NULL`,
        [JSON.stringify(folderIds)],
      )) {
        ids.push(row.id);
      }
      return ids;
    },
    allDocumentIds: everyFiledDocumentIdsOf,
    subtree,
    deletedWith,
    wallOf,
    wallsOf,
    /** A live Folder and the live Folders inside it up to the next wall, that Folder's own excluded. */
    treeFolderIds: tree,
    treeDocumentIds(folderId: string): string[] {
      return [...new Set(tree(folderId).flatMap((id) => filedDocumentIdsOf(id)))];
    },
    allTreeDocumentIds(folderId: string): string[] {
      return [...new Set(tree(folderId).flatMap((id) => everyFiledDocumentIdsOf(id)))];
    },
    /** The live Folder a Document is filed in, or null for one in none, "Not in a Folder". */
    folderOfDocument: (documentId: string): string | null => liveFolderOf(assignment(documentId)),
    /**
     * Whether a Document has a filing of its own: a live Folder, or Not in a Folder as the User
     * chose it. A Document with none is filed in a bound Folder as it arrives (ADR-0030).
     */
    hasFiling(documentId: string): boolean {
      const row = assignment(documentId);
      return row !== undefined && (row.source === "user" || liveFolderOf(row) !== null);
    },
    /** The live Folder bound to the first of these folders on disk that has one (ADR-0030), or null. */
    boundTo(folderIds: readonly string[]): string | null {
      for (const folderId of folderIds) {
        const row = db.get<{ id: string }>(
          `SELECT id FROM library_groups WHERE bound_folder_id = ? AND deleted_at IS NULL
           ORDER BY created_at LIMIT 1`,
          [folderId],
        );
        if (row) return row.id;
      }
      return null;
    },
    /** Binds a Folder to a folder on disk, a Linked folder's own Folder or one inside it (ADR-0030). */
    bind(groupId: string, folderId: string): LibraryGroup {
      db.run("UPDATE library_groups SET bound_folder_id = ?, updated_at = ? WHERE id = ?", [
        folderId,
        now(),
        group(groupId).id,
      ]);
      revision++;
      changed();
      return group(groupId);
    },
    /**
     * Unbinds the Folders bound to a Linked folder's folders, its own (`ownFolderId`) included
     * though a scan may not have made its row, as it is unlinked (ADR-0030). Returns the live ones.
     */
    unbindLinkedFolder(linkedFolderId: string, ownFolderId: string): string[] {
      const bound = `(bound_folder_id = ? OR bound_folder_id IN
        (SELECT id FROM folders WHERE linked_folder_id = ?))`;
      const params = [ownFolderId, linkedFolderId];
      const live = db
        .all<{ id: string }>(
          `SELECT id FROM library_groups WHERE ${bound} AND deleted_at IS NULL`,
          params,
        )
        .map((row) => row.id);
      if (!db.get(`SELECT 1 FROM library_groups WHERE ${bound}`, params)) return live;
      // One in Recently deleted too: restored, it is bound to no folder that is gone.
      db.run(`UPDATE library_groups SET bound_folder_id = NULL, updated_at = ? WHERE ${bound}`, [
        now(),
        ...params,
      ]);
      revision++;
      changed();
      return live;
    },
    unbind,
    /**
     * The live Folders bound to a Linked folder's own folder (`ownFolderId`) or to a folder inside
     * it, each with that folder's path inside it ('' for its own).
     */
    boundToLinkedFolder(
      linkedFolderId: string,
      ownFolderId: string,
    ): { id: string; relativePath: string }[] {
      return db.all<{ id: string; relativePath: string }>(
        `SELECT g.id, CASE WHEN g.bound_folder_id = ? THEN '' ELSE f.relative_path END
           AS relativePath
         FROM library_groups g LEFT JOIN folders f ON f.id = g.bound_folder_id
         WHERE g.deleted_at IS NULL AND (g.bound_folder_id = ? OR f.linked_folder_id = ?)`,
        [ownFolderId, ownFolderId, linkedFolderId],
      );
    },
    /** Whether a live Folder holds nothing: no Folder, Note, Canvas, conversation or Document. */
    isEmpty(groupId: string): boolean {
      const id = group(groupId).id;
      return !db.get(
        `SELECT 1 FROM library_groups WHERE parent_id = ? AND deleted_at IS NULL
         UNION ALL SELECT 1 FROM minds WHERE folder_id = ? AND deleted_at IS NULL
         UNION ALL SELECT 1 FROM canvases WHERE folder_id = ? AND deleted_at IS NULL
         UNION ALL SELECT 1 FROM conversations WHERE folder_id = ? AND deleted_at IS NULL
         UNION ALL SELECT 1 FROM document_groups a JOIN documents d ON d.id = a.document_id
           WHERE a.group_id = ? AND a.deleted_at IS NULL AND d.deleted_at IS NULL
         LIMIT 1`,
        [id, id, id, id, id],
      );
    },
    /**
     * Takes an empty Folder away without passing through Recently deleted (#3613): it is deleted,
     * marked as taken away quietly so Recently deleted doesn't list it, and purged with the rest
     * after 30 days; only Undo (`restoreQuietly`) brings it back before then.
     */
    removeQuietly(groupId: string): void {
      const at = now();
      db.run(
        "UPDATE library_groups SET deleted_at = ?, deleted_quietly = 1, updated_at = ? WHERE id = ?",
        [at, at, group(groupId).id],
      );
      revision++;
      changed();
    },
    /** Brings back a Folder `removeQuietly` took away, unless it was purged since. Says whether. */
    restoreQuietly(groupId: string): boolean {
      const taken = `id = ? AND deleted_at IS NOT NULL AND deleted_quietly = 1 AND purged_at IS NULL`;
      if (!db.get(`SELECT 1 FROM library_groups WHERE ${taken}`, [groupId])) return false;
      db.run(
        `UPDATE library_groups SET deleted_at = NULL, deleted_quietly = 0, updated_at = ? WHERE ${taken}`,
        [now(), groupId],
      );
      revision++;
      changed();
      return true;
    },
    /**
     * The live Documents in no live Folder now, the Library's "Not in a Folder": a Linked
     * folder's Documents are in none until they are filed, and a Meeting's Transcript is where
     * its Note is (#2528).
     */
    unfiledDocumentIds(): string[] {
      return db
        .all<{ id: string }>(
          `SELECT d.id FROM documents d WHERE d.deleted_at IS NULL AND NOT EXISTS (
             SELECT 1 FROM document_groups a JOIN library_groups g ON g.id = a.group_id
             WHERE a.document_id = d.id AND a.deleted_at IS NULL AND g.deleted_at IS NULL)
           AND (d.meeting_mind_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM minds n JOIN library_groups g ON g.id = n.folder_id
             WHERE n.id = d.meeting_mind_id AND g.deleted_at IS NULL))`,
        )
        .map((row) => row.id);
    },
    snapshot(): LibrarySnapshot {
      const assignments = db
        .all<AssignmentRow & TaggingColumns>(
          "SELECT g.*, d.tagging_status AS tagging_status, d.tagging_error_kind AS tagging_error_kind, d.tagging_error_message AS tagging_error_message, d.tagging_error_resets_at AS tagging_error_resets_at, d.updated_at AS tagging_row_updated_at FROM document_groups g JOIN documents d ON d.id = g.document_id WHERE g.deleted_at IS NULL AND d.deleted_at IS NULL",
        )
        .map((row) => assignmentOf(row, taggingOf(row) ?? undefined));
      const deletedGroups = db
        .all<GroupRow>(
          `SELECT ${GROUP_COLUMNS} FROM library_groups WHERE deleted_at IS NOT NULL ORDER BY name COLLATE NOCASE, id`,
        )
        .map(toGroup);
      const saved = savedSettings();
      return {
        groups: groups(),
        deletedGroups,
        assignments,
        documentWalls: options.documentWalls(),
        settings: shownSettings(saved),
        asksFor: asksFor(saved),
        reviewCount: options.reviewCount(),
        ...(reviewMoved() > 0 && { reviewMoved: reviewMoved() }),
      };
    },
    /**
     * The plan has finished with these Documents (#1569): each is done, in the Folder it is in,
     * so none still waits to be allowed or counts as failed, and a job of the queue still running
     * on it stops.
     */
    settle(ids: readonly string[]): void {
      const done = db.transaction(() =>
        ids.flatMap((id) => {
          const row = assignment(id);
          const doc = db.get<DocumentRow>(
            "SELECT id, name, kind, page_count, content_hash, status FROM documents WHERE id = ? AND deleted_at IS NULL",
            [id],
          );
          if (!doc || row?.status === "classified") return [];
          asked.delete(id);
          write(doc, row?.group_id ?? null, row?.source ?? "automatic", "classified");
          return [id];
        }),
      );
      if (done.length > 0) announce(done);
    },
    reviewMovedSeen(): void {
      if (reviewMoved() === 0) return;
      settings.writeDeviceValue(REVIEW_MOVED_NOTICE, 0);
      changed();
    },
    inWall,
    /** A live Folder, or NotFoundError. */
    folder: group,
    /** The live Folders, by name. */
    folders: groups,
    /**
     * Puts these Documents in a Folder (or in none) as the User's choice, as
     * `assign` does for one, all or none, and returns where each was. It says
     * nothing yet: the caller calls `moved` once what it is part of is saved.
     */
    move(ids: readonly string[], groupId: string | null): MovedDocument[] {
      if (groupId !== null) group(groupId);
      const docs = ids.map(fileable);
      const moved = db.transaction(() =>
        docs.map((doc) => {
          const before = assignment(doc.id);
          const taggingBefore = taggingSnapshot(doc.id);
          write(doc, groupId, "user", "classified");
          // A manual choice cancels an in-flight suggestion, including its busy indicator.
          db.run(
            "UPDATE documents SET tagging_status = 'waiting-for-provider' WHERE id = ? AND tagging_status IN ('pending', 'tagging')",
            [doc.id],
          );
          const after = assignment(doc.id);
          const taggingAfter = taggingSnapshot(doc.id);
          const taggingMoved = taggingKey(taggingBefore) !== taggingKey(taggingAfter);
          return {
            id: doc.id,
            from: before?.group_id ?? null,
            change: {
              documentId: doc.id,
              before: {
                assignment: before ? assignmentFields(before) : null,
                tagging: taggingMoved ? taggingBefore : null,
              },
              after: {
                assignment: after ? assignmentFields(after) : null,
                tagging: taggingMoved ? taggingAfter : null,
              },
            },
          };
        }),
      );
      return moved;
    },
    /** Says that these Documents moved (`move`): one "library.assignments", and their tagging. */
    moved(ids: readonly string[]) {
      if (ids.length === 0) return;
      options.tagged([...ids]);
      announce(ids);
    },
    create,
    update(id: unknown, input: unknown) {
      const existing = group(id);
      const value = parseGroup(input, existing);
      const counts = value.countsOwnFiles ?? existing.countsOwnFiles;
      const keepInside = value.keepInside ?? existing.keepInside;
      const parentId = value.parentId === undefined ? existing.parentId : value.parentId;
      db.run(
        `UPDATE library_groups SET name = ?, description = ?, parent_id = ?, counts_own_files = ?, keep_inside = ?, updated_at = ?
         WHERE id = ?`,
        [
          value.name,
          value.description,
          parentId,
          counts ? 1 : 0,
          keepInside ? 1 : 0,
          now(),
          existing.id,
        ],
      );
      revision++;
      changed();
      return group(existing.id);
    },
    /**
     * Moves Folders in one step: each to its new parent (null: the top level). A Folder moved
     * with one of its own Folders stays where it is, so the tree keeps its shape; one already
     * there, or gone since, is left. Nothing changes when any move is refused.
     */
    moveGroups(moves: readonly { id: string; parentId: string | null }[]): string[] {
      const wanted = [...new Map(moves.map((move) => [move.id, move])).values()];
      if (wanted.length === 0) return [];
      const live = new Map(groups().map((folder) => [folder.id, folder]));
      const changing = wanted.filter((move) => {
        const folder = live.get(move.id);
        return folder !== undefined && folder.parentId !== move.parentId;
      });
      // A Folder moving with one of its own Folders goes with it; one listed beside a Folder that
      // stays where it is moves as it asks.
      const moving = changing.filter(
        (move) =>
          !changing.some((other) => other.id !== move.id && subtree(other.id).includes(move.id)),
      );
      for (const move of moving) if (move.parentId !== null) group(move.parentId);
      // The Folders as they will be, to catch a loop formed by the moves together: X into Y while
      // Y comes into X leaves both in no tree at all.
      const parentAfter = new Map([...live].map(([id, folder]) => [id, folder.parentId]));
      for (const move of moving) parentAfter.set(move.id, move.parentId);
      for (const id of parentAfter.keys()) {
        const seen = new Set<string>();
        let at: string | null | undefined = id;
        while (at !== null && at !== undefined && !seen.has(at)) {
          seen.add(at);
          at = parentAfter.get(at) ?? null;
        }
        if (at !== null && at !== undefined)
          throw new InvalidInputError({ key: "error.folder.insideItself" });
      }
      const changes = moving;
      if (changes.length === 0) return [];
      // Two Folders with one name may not become siblings by a move (#2425).
      const named = new Map<string, string>();
      for (const folder of live.values()) {
        const parent = parentAfter.get(folder.id) ?? null;
        const key = `${parent ?? ""}\u0000${folder.name.toLowerCase()}`;
        if (named.has(key)) throw new InvalidInputError({ key: "error.folder.nameTaken" });
        named.set(key, folder.id);
      }
      db.transaction(() => {
        const at = now();
        for (const change of changes)
          db.run(
            "UPDATE library_groups SET parent_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
            [change.parentId, at, change.id],
          );
      });
      revision++;
      changed();
      return changes.map((change) => change.id);
    },
    /** The citation style new Minds in a live Folder start in (#289); null if none was chosen. */
    citationStyle(id: string): CitationStyleId | null {
      return citationStyleOf(group(id).id);
    },
    /** Sets the style new Minds in a live Folder start in; null: none, so they are Numbered. */
    setCitationStyle(id: string, style: CitationStyleId | null): void {
      const existing = group(id);
      if (citationStyleOf(existing.id) === style) return;
      db.run("UPDATE library_groups SET citation_style = ?, updated_at = ? WHERE id = ?", [
        style,
        now(),
        existing.id,
      ]);
      revision++;
      changed();
    },
    /**
     * Deletes a Folder and the Folders inside it: their Documents go to Not in a Folder, as the
     * Minds, conversations and Canvases the caller took out of them did, and all are recorded
     * folder by folder so that restoring it puts them back. `at`: when Undo of a Restore deletes it
     * again.
     */
    delete(
      id: unknown,
      taken: {
        minds?: Readonly<Record<string, readonly string[]>>;
        conversations?: Readonly<Record<string, readonly string[]>>;
        canvases?: Readonly<Record<string, readonly string[]>>;
      } = {},
      at: string = now(),
    ): Pick<FolderDeletion, "assignments"> {
      const existing = group(id);
      const folders = subtree(existing.id);
      // The record is dated when it is written, not at `at`: Undo of a Restore deletes a Folder
      // at its old time after an item was deleted at the Undo's own, and the item still reads the
      // Folder it was in (#2274).
      const written = now();
      const record = (
        folderId: string,
        kind: "document" | "mind" | "conversation" | "canvas",
        itemId: string,
      ) =>
        db.run(
          `INSERT INTO deleted_folder_items
             (id, folder_id, item_kind, item_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [randomUUID(), folderId, kind, itemId, written, written],
        );
      const assignments = db.transaction(() => {
        const rows = db.all<AssignmentRow & { live: number }>(
          `SELECT g.*, d.deleted_at IS NULL AS live FROM document_groups g
           JOIN documents d ON d.id = g.document_id
           WHERE g.group_id IN (SELECT value FROM json_each(?)) AND g.deleted_at IS NULL
           ORDER BY g.rowid`,
          [JSON.stringify(folders)],
        );
        db.run(
          "UPDATE library_groups SET deleted_at = ?, updated_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL",
          [at, at, JSON.stringify(folders)],
        );
        for (const row of rows) {
          if (row.group_id !== null) record(row.group_id, "document", row.document_id);
        }
        for (const [folderId, ids] of Object.entries(taken.minds ?? {})) {
          for (const mindId of ids) record(folderId, "mind", mindId);
        }
        for (const [folderId, ids] of Object.entries(taken.conversations ?? {})) {
          for (const conversationId of ids) record(folderId, "conversation", conversationId);
        }
        for (const [folderId, ids] of Object.entries(taken.canvases ?? {})) {
          for (const canvasId of ids) record(folderId, "canvas", canvasId);
        }
        db.run(
          "UPDATE document_groups SET group_id = NULL, updated_at = ? WHERE group_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL",
          [at, JSON.stringify(folders)],
        );
        return rows.filter((row) => row.live).map((row) => assignmentOf(row));
      });
      revision++;
      changed();
      return { assignments };
    },
    /**
     * Brings back a deleted Folder, the Folders deleted with it and the Documents its deletion
     * took out that are in no Folder now. Returns each restored Folder's Minds, conversations and
     * Canvases, for the caller to put back. Throws if a name is taken or the Library is full. Run
     * in the caller's transaction, then `restored`.
     */
    restore(id: string): {
      folders: string[];
      minds: { folderId: string; ids: string[] }[];
      conversations: { folderId: string; ids: string[] }[];
      canvases: { folderId: string; ids: string[] }[];
      /** Folders put at the top level, the Folder they were in still deleted. */
      toTopLevel: string[];
    } {
      const row = db.get<{ name: string; deleted_at: string | null }>(
        "SELECT name, deleted_at FROM library_groups WHERE id = ?",
        [id],
      );
      if (!row) throw new NotFoundError({ key: "error.folder.notFound" });
      const folders = row.deleted_at === null ? [id] : deletedWith(id, row.deleted_at);
      const live = groups();
      const liveIds = new Set(live.map((folder) => folder.id));
      const returning = db.all<{ id: string; name: string; parent_id: string | null }>(
        "SELECT id, name, parent_id FROM library_groups WHERE id IN (SELECT value FROM json_each(?))",
        [JSON.stringify(folders)],
      );
      const returningIds = new Set(returning.map((folder) => folder.id));
      // The place each comes back to: its parent's, unless that Folder stays deleted and it goes
      // to the top level; a name is free when no Folder in that place has it (#2425).
      const placeOf = (parentId: string | null) =>
        parentId !== null && (liveIds.has(parentId) || returningIds.has(parentId))
          ? parentId
          : null;
      const named = new Map<string, string>();
      for (const folder of live)
        named.set(`${folder.parentId ?? ""}\u0000${folder.name.toLowerCase()}`, folder.id);
      for (const folder of returning) {
        const key = `${placeOf(folder.parent_id) ?? ""}\u0000${folder.name.toLowerCase()}`;
        if (named.has(key))
          throw new InvalidInputError({
            key: "error.restore.folderNameTaken",
            values: { name: folder.name },
          });
        named.set(key, folder.id);
      }
      if (live.length + folders.length > 100)
        throw new InvalidInputError({ key: "error.restore.folderLimit" });
      const at = now();
      const list = JSON.stringify(folders);
      db.run(
        "UPDATE library_groups SET deleted_at = NULL, updated_at = ? WHERE id IN (SELECT value FROM json_each(?))",
        [at, list],
      );
      // A Folder restored without the Folder it was in (still deleted) goes to the top level,
      // rather than point at a Folder that isn't there and come back inside it later.
      const orphaned = `id IN (SELECT value FROM json_each(?))
           AND parent_id IS NOT NULL
           AND parent_id NOT IN (SELECT id FROM library_groups WHERE deleted_at IS NULL)`;
      const toTopLevel = db
        .all<{ id: string }>(`SELECT id FROM library_groups WHERE ${orphaned}`, [list])
        .map((folder) => folder.id);
      db.run(`UPDATE library_groups SET parent_id = NULL, updated_at = ? WHERE ${orphaned}`, [
        at,
        list,
      ]);
      db.run(
        `UPDATE document_groups SET group_id = item.folder_id, updated_at = ?
         FROM deleted_folder_items item
         WHERE item.folder_id IN (SELECT value FROM json_each(?))
           AND item.item_kind = 'document' AND item.deleted_at IS NULL AND item.suggested = 0
           AND item.item_id = document_groups.document_id
           AND document_groups.deleted_at IS NULL AND document_groups.group_id IS NULL`,
        [at, list],
      );
      // One that waited in it as a suggestion, from before Suggestions, waits there again (#1569).
      const waited = db.all<{
        document_id: string;
        folder_id: string;
        content_hash: string | null;
      }>(
        `SELECT g.document_id, item.folder_id, d.content_hash FROM deleted_folder_items item
         JOIN document_groups g ON g.document_id = item.item_id AND g.deleted_at IS NULL
           AND g.group_id IS NULL
         JOIN documents d ON d.id = item.item_id
         WHERE item.folder_id IN (SELECT value FROM json_each(?))
           AND item.item_kind = 'document' AND item.deleted_at IS NULL AND item.suggested = 1`,
        [list],
      );
      options.review.propose(
        { origin: "migrated" },
        waited.map((row) => ({
          documentId: row.document_id,
          contentHash: row.content_hash,
          placement: { kind: "folder", folderId: row.folder_id },
          tags: [],
        })),
      );
      const taken = (kind: "mind" | "conversation" | "canvas") => {
        const byFolder = new Map<string, string[]>();
        for (const row of db.all<{ folder_id: string; item_id: string }>(
          "SELECT folder_id, item_id FROM deleted_folder_items WHERE folder_id IN (SELECT value FROM json_each(?)) AND item_kind = ? AND deleted_at IS NULL",
          [list, kind],
        )) {
          byFolder.set(row.folder_id, [...(byFolder.get(row.folder_id) ?? []), row.item_id]);
        }
        return [...byFolder].map(([folderId, ids]) => ({ folderId, ids }));
      };
      const items = {
        folders,
        minds: taken("mind"),
        conversations: taken("conversation"),
        canvases: taken("canvas"),
        toTopLevel,
      };
      db.run(
        "UPDATE deleted_folder_items SET deleted_at = ?, updated_at = ? WHERE folder_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL",
        [at, at, list],
      );
      return items;
    },
    /** Folders came back (`restore`): the Library is read again, and Organize may go on. */
    restored() {
      revision++;
      changed();
      resume();
    },
    /** Says these Documents' assignments changed, e.g. once they are restored. */
    announce,
    addStarters(input: unknown) {
      if (!Array.isArray(input) || !input.every((key) => libraryPresetKeys.includes(key)))
        throw new InvalidInputError("Choose valid starter groups.");
      const language = settings.get().language;
      // Validate the complete input before changing anything; repeated selections are harmless.
      db.transaction(() => {
        for (const key of new Set(input as (typeof libraryPresetKeys)[number][])) {
          const name = translate(language, `library.preset.${key}`);
          if (!groups().some((item) => sameName(item.name, name)))
            create({ name, description: translate(language, `library.preset.${key}.description`) });
        }
      });
    },
    /**
     * Forgets the choice where `reached` says it names what can't run any more: a removed key's
     * host (#1907). It goes back to Automatic as saved, with no check of what it named, which may
     * be gone too, and nothing else changes: the switch, its turn-ons and a model lent to a run
     * stay as they are. False when it didn't name it.
     */
    forgetModel(reached: (classifier: TaggingClassifier) => boolean): boolean {
      const stored = settings.readDeviceValue("library");
      const saved = isRecord(stored) ? stored : {};
      const classifier = taggingClassifierOf(saved.classifier);
      if (classifier === null || !reached(classifier)) return false;
      settings.writeDeviceValue("library", { ...saved, classifier: AUTOMATIC });
      revision++;
      changed();
      return true;
    },
    /** Saves the settings; returns the services a turn-on named, none for any other save. */
    saveSettings(input: unknown): ExternalService[] {
      if (!isRecord(input) || typeof input.automatic !== "boolean")
        throw new InvalidInputError("Choose classification settings.");
      // Null was "Organize manually" before there was Automatic: it is Automatic now.
      const chosen = input.classifier ?? AUTOMATIC;
      const automaticChosen = isRecord(chosen) && chosen.kind === "automatic";
      if (!automaticChosen) {
        if (!isRecord(chosen)) throw new InvalidInputError("Choose a classifier.");
        checkClassifier(chosen);
      }
      const before = savedSettings();
      const next = {
        classifier: automaticChosen ? AUTOMATIC : (taggingClassifierOf(chosen) ?? AUTOMATIC),
        organizeWith: NOT_KEPT,
      };
      // Only `turnOn`, sent where the line says what goes, turns it on, and records when and
      // where in the database's order, for each service it sends to (ADR-0022, #2370). Any other
      // save may only turn it off: a save sends the switch as shown, which can be a window's
      // older view (#2308). While it asks, `settings.automatic` reads off, so only the User's own
      // no (`turnOn: false`) turns it off then (#3353).
      const turnOn = input.turnOn === true;
      const showing = shownSettings(before).automatic;
      const turnOff = !turnOn && input.automatic === false && (showing || input.turnOn === false);
      const automatic = turnOn ? true : turnOff ? false : before.automatic;
      const at = now();
      const named = turnOn ? sendsNow(next) : [];
      // Turned on again where it is on, and still allowed, as a new key's Use this does, it keeps
      // its place: what came in while it was on stays new. Where the User took the consent back,
      // turning it on is a new consent.
      const onFor = new Set(
        showing
          ? sendsNow(before)
              .filter((service) => options.taggingAllowed(service))
              .map((service) => service.id)
          : [],
      );
      const freshOn = named.filter((service) => !onFor.has(service.id));
      // Turned off, it is on nowhere: a turn-on afterwards names only where it sends then, so one
      // made in Local mode leaves no earlier service on for when Local mode ends (#2982).
      const automaticSince = turnOn
        ? { ...sinceOf(before), ...Object.fromEntries(freshOn.map((service) => [service.id, at])) }
        : turnOff
          ? {}
          : sinceOf(before);
      const automaticSinceSeq = turnOn
        ? {
            ...sinceSeqOf(before),
            ...Object.fromEntries(freshOn.map((service) => [service.id, nextSequence(db, at)])),
          }
        : turnOff
          ? {}
          : sinceSeqOf(before);
      settings.writeDeviceValue("library", {
        classifier: automaticChosen ? AUTOMATIC : chosen,
        ...(automatic !== null && { automatic }),
        automaticSince,
        automaticSinceSeq,
        taggingStopped: before.taggingStopped,
      });
      revision++;
      changed();
      resume();
      return named;
    },
    classify(input: unknown, forService?: string, run: OrganizeReviewRun = { origin: "library" }) {
      if (!organizeModelOf(getSettings()))
        throw new InvalidInputError({ key: "error.library.noClassifier" });
      if (nothingToChoose()) throw new InvalidInputError({ key: "error.library.noFolders" });
      // A continuation's authorized service, checked before anything is queued or cleared (#2308).
      if (forService !== undefined && options.organizeService(getSettings())?.id !== forService)
        return;
      const ids = (
        input === undefined
          ? db
              .all<{ id: string }>("SELECT id FROM documents WHERE deleted_at IS NULL")
              .map((row) => row.id)
          : documentIdsOf(input)
      ).filter((id) => !leftAlone(id));
      queueClassification(ids, run, forService);
      resume();
    },
    /**
     * Organize these Documents and wait for the model, inside the turn that asked (#2252): the
     * queue never starts while an Answer is written, so a request that files them before its reply
     * sorts here, as the Library does. It stops at the first failure and puts every Document it
     * hadn't reached back as it was, so none is left working with no job to finish it.
     */
    async organizeAtOnce(
      input: unknown,
      signal: AbortSignal,
      allowedGroups?: ReadonlySet<string>,
      permit?: CloudReadPermit,
      run: OrganizeReviewRun & { newFolders?: boolean } = { origin: "assistant" },
    ): Promise<{ failed: unknown | null; untouched: number }> {
      if (!organizeModelOf(getSettings()))
        throw new InvalidInputError({ key: "error.library.noClassifier" });
      if (nothingToChoose()) throw new InvalidInputError({ key: "error.library.noFolders" });
      const ids = documentIdsOf(input).filter((id) => !leftAlone(id));
      const before = new Map(
        ids.map((id) => {
          const row = assignment(id);
          return [
            id,
            { assignment: row ? assignmentFields(row) : null, tagging: taggingSnapshot(id) },
          ];
        }),
      );
      const { newFolders, ...proposing } = run;
      queueClassification(ids, proposing);
      let failure: unknown | null = null;
      const reached = new Set<string>();
      for (const id of ids) {
        if (signal.aborted) break;
        let stopped: unknown = null;
        await classifyOne(id, {
          signal,
          runsLocally: () => undefined,
          failed: (error) => {
            stopped = error;
          },
          allowedGroups,
          newFolders,
          permit,
        });
        // Stopped during this one: it goes back as it was, like the ones after it.
        if (signal.aborted && !lifetime.signal.aborted) break;
        reached.add(id);
        if (stopped) {
          failure = stopped;
          break;
        }
      }
      const untouched = ids.filter((id) => !reached.has(id));
      for (const id of untouched) {
        const prior = before.get(id);
        if (!prior) continue;
        try {
          restoreAssignmentRow(document(id), prior.assignment);
          if (prior.tagging) restoreTaggingRow(id, prior.tagging);
        } catch (error) {
          if (!(error instanceof NotFoundError)) throw error;
        }
        if (prior.assignment?.status === "pending" || prior.assignment?.status === "waiting") {
          enqueue(id);
        }
      }
      return { failed: failure, untouched: untouched.length };
    },
    assign(id: unknown, groupId: unknown): AssignmentChange {
      const doc = fileable(id);
      if (groupId !== null) group(groupId);
      const before = assignment(doc.id);
      const taggingBefore = taggingSnapshot(doc.id);
      write(doc, groupId as string | null, "user", "classified");
      // A manual correction cancels an in-flight suggestion, including its busy indicator.
      db.run(
        "UPDATE documents SET tagging_status = 'waiting-for-provider' WHERE id = ? AND tagging_status IN ('pending', 'tagging')",
        [doc.id],
      );
      const change = changeSince(doc.id, before, taggingBefore);
      options.tagged([doc.id]);
      announce([doc.id]);
      return change;
    },
    /** See `CoreApi.restoreAssignment`. */
    restoreAssignment(id: unknown, beforeInput: unknown, afterInput: unknown) {
      const target = parseAssignmentState(beforeInput);
      const after = parseAssignmentState(afterInput);
      let doc: DocumentRow;
      try {
        doc = fileable(id);
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error;
        throw new NotFoundError({ key: "error.restore.documentGone" });
      }
      if (target.assignment?.groupId) {
        const name = db.get<{ name: string }>(
          "SELECT name FROM library_groups WHERE id = ? AND deleted_at IS NOT NULL",
          [target.assignment.groupId],
        )?.name;
        if (name !== undefined)
          throw new NotFoundError({ key: "error.restore.folderGone", values: { name } });
        group(target.assignment.groupId);
      }
      const current = assignment(doc.id);
      const currentAssignment = current ? assignmentFields(current) : null;
      const currentTagging = taggingSnapshot(doc.id);
      // Each row goes back only while it is still as the change left it: a move, a run or a re-tag
      // since is later work, and it wins (#1928).
      const assignmentFits = sameAssignment(currentAssignment, after.assignment);
      const restoreTagging =
        target.tagging !== null &&
        after.tagging !== null &&
        taggingKey(currentTagging) === taggingKey(after.tagging);
      if (!assignmentFits && !restoreTagging) return null;
      db.transaction(() => {
        if (assignmentFits) restoreAssignmentRow(doc, target.assignment);
        if (restoreTagging && target.tagging) restoreTaggingRow(doc.id, target.tagging);
      });
      const restored = assignment(doc.id);
      const restoredAssignment = restored ? assignmentFields(restored) : null;
      const restoredTagging = restoreTagging ? taggingSnapshot(doc.id) : null;
      const assignmentMoved = !sameAssignment(currentAssignment, restoredAssignment);
      const taggingMoved =
        restoreTagging && taggingKey(currentTagging) !== taggingKey(restoredTagging);
      if (!assignmentMoved && !taggingMoved) return null;
      // A Document that had no assignment goes back to none: no event can say so, the snapshot does.
      if (!restoredAssignment) {
        revision++;
        options.changed();
      }
      options.tagged([doc.id]);
      announce([doc.id]);
      // A Document put back as waiting waits as it did: resuming now would organize it again at once (#1391).
      if (target.assignment?.status === "pending" || target.assignment?.status === "classifying")
        resume();
      return {
        documentId: doc.id,
        before: {
          assignment: currentAssignment,
          tagging: taggingMoved ? currentTagging : null,
        },
        after: {
          assignment: restoredAssignment,
          tagging: taggingMoved ? restoredTagging : null,
        },
      };
    },
    target(input: unknown): string | null {
      if (input === undefined || input === null) return null;
      if (!isRecord(input)) throw new InvalidInputError("Choose where to add the Documents.");
      return input.groupId === undefined || input.groupId === null ? null : group(input.groupId).id;
    },
    /**
     * Files a Document in a live Folder as the User's choice. Returns the change, null for a
     * Folder that isn't live.
     */
    file(id: string, groupId: string): AssignmentChange | null {
      if (!groups().some((item) => item.id === groupId)) return null;
      const doc = fileable(id);
      const before = assignment(doc.id);
      const taggingBefore = taggingSnapshot(doc.id);
      const { automatic, taggingStopped } = getSettings();
      write(doc, groupId, "user", automatic ? "pending" : "classified");
      if (taggingStopped.includes(groupId)) stopped(id);
      else announce([id]);
      return changeSince(doc.id, before, taggingBefore);
    },
    /**
     * Takes back what a bound Folder filed as it is taken back itself (ADR-0030): each Document
     * filed in it as the User's that `ofItsFolder` says is in its folder on disk goes back as
     * `filed` (the changes that filed it) found it, or to no filing, as one filed as it arrived.
     * Returns those it put back.
     */
    unfileBound(
      groupId: string,
      filed: unknown,
      ofItsFolder: (documentId: string) => boolean,
    ): string[] {
      const changes = new Map(parseFiled(filed).map((each) => [each.documentId, each]));
      const back = db.transaction(() =>
        everyFiledDocumentIdsOf(group(groupId).id).filter((id) => {
          const row = assignment(id);
          if (row?.group_id !== groupId || row.source !== "user" || !ofItsFolder(id)) return false;
          const change = changes.get(id);
          // A filing the User made since, even back into this Folder, is later work, and it wins
          // (#1928); its tags read since are not, so only where and when it was filed are compared.
          const made = change?.after?.assignment;
          if (made && (assignmentFields(row).filedAt ?? null) !== (made.filedAt ?? null))
            return false;
          const was = change?.before;
          restoreAssignmentRow(document(id), was?.assignment ?? null);
          if (was?.tagging) restoreTaggingRow(id, was.tagging);
          return true;
        }),
      );
      if (back.length === 0) return back;
      // One put back to no filing has no row to announce: the snapshot says so.
      revision++;
      changed();
      options.tagged(back);
      announce(back);
      return back;
    },
    documentChanged(id: string) {
      if (lifetime.signal.aborted) return;
      if (leftAlone(id)) return;
      const doc = document(id);
      const existing = assignment(id);
      if (!hasContent(doc)) {
        // Read, with nothing Organize can read: a Document the User filed has no Tags to wait for.
        if (
          existing?.source === "user" &&
          existing.status === "pending" &&
          (doc.status === "no-text" || doc.status === "failed")
        )
          state(id, "classified");
        // A scan whose page images may not go yet is left unsorted, with the reason.
        const waits = scanWaits(doc);
        if (
          waits &&
          existing?.source !== "user" &&
          getSettings().automatic &&
          groups().length > 0 &&
          !taggingStoppedFor(id) &&
          (!existing || existing.content_hash !== doc.content_hash)
        ) {
          write(doc, existing?.group_id ?? null, existing?.source ?? "automatic", "waiting");
          state(id, "waiting", waits);
        }
        return;
      }
      if (
        getSettings().automatic &&
        groups().length > 0 &&
        (existing ? existing.content_hash !== doc.content_hash : !filedBefore(doc))
      ) {
        if (taggingStoppedFor(id)) {
          stopped(id);
          return;
        }
        write(doc, existing?.group_id ?? null, existing?.source ?? "automatic", "pending");
        announce([id]);
      }
      const status = assignment(id)?.status;
      if (status === "pending" || status === "waiting") enqueue(id);
    },
    resume,
    start() {
      db.run(
        "UPDATE document_groups SET status = 'pending' WHERE status = 'classifying' AND deleted_at IS NULL",
      );
      resume();
    },
    close() {
      lifetime.abort();
    },
  };
}
