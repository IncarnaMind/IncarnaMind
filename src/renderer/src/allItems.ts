import type {
  AiOutput,
  Canvas,
  CheckItem,
  Document,
  DocumentKind,
  LibraryGroup,
  Meeting,
  Mind,
  Tag,
} from "../../core/api";
import { LANGUAGES } from "../../core/language";
import { displayName } from "../../shared/documentNames";
import { translate } from "../../shared/i18n";
import { libraryPresetKeys } from "../../shared/libraryPresets";
import { mindName } from "../../shared/naming";
import { matchName, queryWords } from "./matcher";
import { isListedDocument } from "./meetingTranscript";

/** The row of filters at the top of All. */
export const ALL_FILTERS = ["all", "added", "ai", "meetings"] as const;
export type AllFilter = (typeof ALL_FILTERS)[number];

export const ALL_SORTS = ["opened", "changed", "added", "name"] as const;
export type AllSort = (typeof ALL_SORTS)[number];

/** What an item is, for its icon, its kind's name and the format filter. */
export type AllKind = "note" | "meeting" | "page" | DocumentKind;

/** What the item opens and acts on: the shared object kinds of menus and selection. */
export interface AllRef {
  kind: "document" | "mind" | "canvas";
  id: string;
}

export interface AllItem {
  /** `kind:id`, as the selection keys a row. */
  key: string;
  ref: AllRef;
  name: string;
  kind: AllKind;
  folderId: string | null;
  /** A Document's Linked folder, which the filter can show when it is filed as no Folder. */
  linkedFolderId: string | null;
  /** The folder on disk a Linked folder's file is in, which the filter can show (#4169). */
  placeId: string | null;
  /** A Document's Tags; nothing else carries one. */
  tagIds: readonly string[];
  /** The program or agent that made it (empty when unknown); null for what the User added or wrote. */
  madeBy: string | null;
  /** A Document the User added: shows no Check chip until checked. */
  added: boolean;
  /** A Document's indexed version hash, for `core.checkStates`; null for non-Documents. */
  contentHash: string | null;
  /** A Canvas's current version, for `core.checkStates`; null for non-Canvases. */
  canvasVersion: number | null;
  /** ISO 8601, UTC. */
  addedAt: string;
  changedAt: string;
  /** A meeting's recorded length, in ms. */
  meetingMs: number | null;
  /** A Document's reading: queued, being read, ready or failed; null for the rest. */
  status: Document["status"] | null;
}

export interface AllSources {
  documents: readonly Document[];
  minds: readonly Mind[];
  canvases: readonly Canvas[];
  aiOutputs: readonly AiOutput[];
  meetings: readonly Pick<Meeting, "mindId" | "recordedMs">[];
  /** The outside agent that wrote each Note whole, as its own record says (#3306). */
  writers: ReadonlyMap<string, string>;
  /** Each Document's Folder, as the Library files it; a Document's own `folderId` is on disk. */
  documentFolders: ReadonlyMap<string, string | null>;
}

const later = (a: string, b: string) => (a > b ? a : b);

/**
 * Every item the User has, once each: their Documents (a Meeting's Transcript is its Note's), their
 * Notes and meetings, and the Canvases their AI published. What the AI made is marked with the
 * program that made it; a Word file or handed file the AI made is the Document that holds it.
 */
const createdByAi = (output: AiOutput): boolean =>
  output.note?.created === true || output.versions.some((each) => each.note?.created === true);

export function allItemsOf(sources: AllSources): AllItem[] {
  const outputsByMind = new Map<string, AiOutput>();
  const outputsByDocument = new Map<string, AiOutput>();
  const fileChecks = new Set<string>();
  for (const output of sources.aiOutputs) {
    if (output.deleted) continue;
    if (output.kind === "note" && output.note && createdByAi(output)) {
      outputsByMind.set(output.note.mindId, output);
    }
    const documentId = output.file?.documentId;
    if (documentId) outputsByDocument.set(documentId, output);
    if (output.file?.mindId) fileChecks.add(output.file.mindId);
  }
  const meetingMs = new Map(sources.meetings.map((each) => [each.mindId, each.recordedMs]));
  const items: AllItem[] = [];

  for (const mind of sources.minds) {
    // A handed file's check is reached from the file's own item, by its Check.
    if (mind.supersededBy || fileChecks.has(mind.id)) continue;
    const output = outputsByMind.get(mind.id);
    const meeting = meetingMs.get(mind.id);
    items.push({
      key: `mind:${mind.id}`,
      ref: { kind: "mind", id: mind.id },
      name: mindName(mind),
      kind: meeting === undefined ? "note" : "meeting",
      folderId: mind.folderId,
      linkedFolderId: null,
      placeId: null,
      tagIds: [],
      madeBy: output ? output.program : (sources.writers.get(mind.id) ?? null),
      added: false,
      contentHash: null,
      canvasVersion: null,
      addedAt: mind.createdAt,
      changedAt: mind.updatedAt,
      meetingMs: meeting ?? null,
      status: null,
    });
  }

  for (const document of sources.documents) {
    if (!isListedDocument(document)) continue;
    const output = outputsByDocument.get(document.id);
    const madeBy = output ? output.program || (document.handedBy ?? "") : document.handedBy;
    items.push({
      key: `document:${document.id}`,
      ref: { kind: "document", id: document.id },
      name: displayName(document),
      kind: document.kind,
      folderId: sources.documentFolders.get(document.id) ?? null,
      linkedFolderId: document.linkedFolderId,
      placeId: document.folderId,
      tagIds: document.tags.map((link) => link.tagId),
      madeBy,
      added: madeBy === null,
      contentHash: document.contentHash,
      canvasVersion: null,
      addedAt: document.createdAt,
      // `updatedAt` bumps on background processing; keep order steady until the file itself changes.
      changedAt: later(document.createdAt, document.modifiedAt ?? ""),
      meetingMs: null,
      status: document.status,
    });
  }

  for (const canvas of sources.canvases) {
    items.push({
      key: `canvas:${canvas.id}`,
      ref: { kind: "canvas", id: canvas.id },
      name: canvas.title,
      kind: "page",
      folderId: canvas.folderId,
      linkedFolderId: null,
      placeId: null,
      tagIds: [],
      madeBy: canvas.agent,
      added: false,
      contentHash: null,
      canvasVersion: canvas.version,
      addedAt: canvas.createdAt,
      changedAt: canvas.updatedAt,
      meetingMs: null,
      status: null,
    });
  }
  return items;
}

/** The item as `core.checkStates` asks for it (#4170); null while a Document has no hash yet. */
export function checkItemOf(item: AllItem): CheckItem | null {
  if (item.ref.kind === "mind") return { kind: "note", mindId: item.ref.id };
  if (item.ref.kind === "canvas") {
    return item.canvasVersion !== null
      ? { kind: "canvas", canvasId: item.ref.id, version: item.canvasVersion }
      : null;
  }
  return item.contentHash
    ? { kind: "file", documentId: item.ref.id, contentHash: item.contentHash }
    : null;
}

export function inFilter(item: AllItem, filter: AllFilter): boolean {
  if (filter === "added") return item.kind !== "meeting" && item.madeBy === null;
  if (filter === "ai") return item.kind !== "meeting" && item.madeBy !== null;
  if (filter === "meetings") return item.kind === "meeting";
  return true;
}

export interface AllQuery {
  filter: AllFilter;
  /**
   * The Folders to show, each with the Folders inside it, and Linked folders filed as no Folder;
   * empty: every Folder and none.
   */
  folderIds: ReadonlySet<string>;
  kinds: ReadonlySet<AllKind>;
  /** Items with any of these Tags; empty: with or without. */
  tagIds: ReadonlySet<string>;
  search: string;
}

/** Each Folder chosen, with every Folder inside it. */
export function foldersWithin(
  chosen: ReadonlySet<string>,
  groups: readonly Pick<LibraryGroup, "id" | "parentId">[],
): ReadonlySet<string> {
  if (chosen.size === 0) return chosen;
  const within = new Set(chosen);
  let grew = true;
  while (grew) {
    grew = false;
    for (const group of groups) {
      if (group.parentId !== null && within.has(group.parentId) && !within.has(group.id)) {
        within.add(group.id);
        grew = true;
      }
    }
  }
  return within;
}

/** Filter value matching items that sit in no Folder and no Linked folder. */
export const NO_FOLDER_FILTER = "__none__";

/** Whether an item sits in no Folder and no Linked folder. */
export const isUnfiled = (
  item: Pick<AllItem, "folderId" | "linkedFolderId" | "placeId">,
): boolean => item.folderId === null && item.linkedFolderId === null && item.placeId === null;

export function shownItems(items: readonly AllItem[], query: AllQuery): AllItem[] {
  const words = queryWords(query.search);
  return items.filter(
    (item) =>
      inFilter(item, query.filter) &&
      (query.folderIds.size === 0 ||
        (query.folderIds.has(NO_FOLDER_FILTER) && isUnfiled(item)) ||
        (item.folderId !== null && query.folderIds.has(item.folderId)) ||
        (item.linkedFolderId !== null && query.folderIds.has(item.linkedFolderId)) ||
        (item.placeId !== null && query.folderIds.has(item.placeId))) &&
      (query.kinds.size === 0 || query.kinds.has(item.kind)) &&
      (query.tagIds.size === 0 || item.tagIds.some((id) => query.tagIds.has(id))) &&
      (words.length === 0 || matchName(words, item.name) !== null),
  );
}

/** The Tags the filter offers, in their order: those an item carries, and any chosen. */
export function filterTags<T extends Pick<Tag, "id">>(
  tags: readonly T[],
  items: readonly Pick<AllItem, "tagIds">[],
  chosen: ReadonlySet<string>,
): T[] {
  const used = new Set(items.flatMap((item) => item.tagIds));
  return tags.filter((tag) => used.has(tag.id) || chosen.has(tag.id));
}

/** When the item was opened last on this computer, else when it changed: one rule for the cell and the sort (#4226). */
export const openedOrChanged = (item: AllItem, opened: ReadonlyMap<string, string>): string =>
  opened.get(item.key) ?? item.changedAt;

export function sortedItems(
  items: readonly AllItem[],
  sort: AllSort,
  opened: ReadonlyMap<string, string>,
  language: string,
): AllItem[] {
  const collator = new Intl.Collator(language, { numeric: true, sensitivity: "base" });
  const byName = (a: AllItem, b: AllItem) => collator.compare(a.name, b.name);
  const newest = (time: (item: AllItem) => string) => (a: AllItem, b: AllItem) => {
    const [x, y] = [time(a), time(b)];
    return x === y ? byName(a, b) : x < y ? 1 : -1;
  };
  const compare =
    sort === "name"
      ? byName
      : sort === "added"
        ? newest((item) => item.addedAt)
        : sort === "changed"
          ? newest((item) => item.changedAt)
          : newest((item) => openedOrChanged(item, opened));
  return [...items].sort(compare);
}

/** A starter Folder, as made from the suggestions with its own name and description, in either language. */
export function isStarterFolder(group: Pick<LibraryGroup, "name" | "description">): boolean {
  return libraryPresetKeys.some((key) =>
    LANGUAGES.some(
      (language) =>
        group.name === translate(language, `library.preset.${key}`) &&
        group.description === translate(language, `library.preset.${key}.description`),
    ),
  );
}

/**
 * The Folders the filter offers: the User's own and Linked folders, in name order. A starter Folder
 * shows once something is in it; empty, it is hidden, never deleted (#4169).
 */
export function filterFolders<
  G extends Pick<LibraryGroup, "id" | "name" | "description"> & { parentId?: string | null },
>(groups: readonly G[], items: readonly Pick<AllItem, "folderId">[], language: string): G[] {
  const parentOf = new Map(groups.map((group) => [group.id, group.parentId ?? null]));
  const used = new Set<string>();
  for (const item of items) {
    for (let at = item.folderId; at !== null; at = parentOf.get(at) ?? null) used.add(at);
  }
  const collator = new Intl.Collator(language, { numeric: true, sensitivity: "base" });
  return groups
    .filter((group) => used.has(group.id) || !isStarterFolder(group))
    .sort((a, b) => collator.compare(a.name, b.name));
}
