/**
 * Where a Document is, shown beside its name where the name alone doesn't say (#1507): among
 * Documents that share a shown name, the folders that tell each apart (`whereShown`); in a
 * Linked folder, every Document's folder inside it, until Source locations show its folders as
 * on disk (#1250). A file IncarnaMind keeps itself, as one an AI made, says the day IncarnaMind got
 * it, with the time where two came on one day. Worked out once per change of the Documents or
 * Linked folders, for every row, the Library, ⌘K, findings and Citation cards. A Meeting's
 * Transcript never takes the folder IncarnaMind keeps it in ("Transcripts (2)"), which says nothing
 * of which call it was: a Citation of it shows its call's start instead (#3005,
 * `transcriptsNamedAlike`).
 */
import type { Document, LinkedFolder } from "../../core/api";
import type { Language } from "../../core/language";
import { formatShortDate, formatShortDateTime } from "../../shared/dates";
import { shownNameKey, whereShown } from "../../shared/documentNames";
import { languageNow, translateNow } from "./i18n";
import { useAppStore } from "./store";

let cached: {
  documents: readonly Document[];
  linkedFolders: readonly LinkedFolder[];
  language: Language;
  places: ReadonlyMap<string, string>;
  amongAlike: ReadonlyMap<string, string>;
  transcripts: ReadonlySet<string>;
} | null = null;

function foldersWithin(root: string, path: string): string | null {
  const base = root.replace(/[\\/]+$/, "");
  if (!path.startsWith(base)) return null;
  const after = path.slice(base.length);
  // A sibling whose name starts with the root's ("/a/bc" for "/a/b") isn't inside it.
  if (after !== "" && !/^[\\/]/.test(after)) return null;
  const inside = after.split(/[\\/]/).filter(Boolean).slice(0, -1);
  return inside.length > 0 ? inside.join(" / ") : null;
}

const saysItsDay = (document: Document): boolean => document.keptByApp && !document.web;

/** Puts the day IncarnaMind got each file it keeps itself in place of its own folder for it. */
function sayDays(
  documents: readonly Document[],
  places: Map<string, string>,
  language: Language,
): void {
  const kept = documents.filter((each) => places.has(each.id) && saysItsDay(each));
  const dayOf = (document: Document) => formatShortDate(document.createdAt, language);
  const keyOf = (document: Document) => `${shownNameKey(document)}\n${dayOf(document)}`;
  const onDay = new Map<string, number>();
  for (const each of kept) onDay.set(keyOf(each), (onDay.get(keyOf(each)) ?? 0) + 1);
  for (const each of kept) {
    const alone = onDay.get(keyOf(each)) === 1;
    places.set(each.id, alone ? dayOf(each) : formatShortDateTime(each.createdAt, language));
  }
}

function worked(documents: readonly Document[], linkedFolders: readonly LinkedFolder[]) {
  const language = languageNow();
  if (
    cached?.documents === documents &&
    cached.linkedFolders === linkedFolders &&
    cached.language === language
  ) {
    return cached;
  }
  const places = whereShown(documents, (place, count) =>
    translateNow("documents.place.twin", { place, count }),
  );
  const transcripts = new Set<string>();
  for (const document of documents) {
    if ((document.meetingMindId ?? null) === null || !places.has(document.id)) continue;
    places.delete(document.id);
    transcripts.add(document.id);
  }
  sayDays(documents, places, language);
  const amongAlike = new Map(places);
  const roots = new Map(linkedFolders.map((each) => [each.id, each.path]));
  for (const document of documents) {
    const root = document.linkedFolderId ? roots.get(document.linkedFolderId) : undefined;
    if (!root || places.has(document.id)) continue;
    const folders = foldersWithin(root, document.path);
    if (folders) places.set(document.id, folders);
  }
  cached = { documents, linkedFolders, language, places, amongAlike, transcripts };
  return cached;
}

export const placesOf = (
  documents: readonly Document[],
  linkedFolders: readonly LinkedFolder[],
): ReadonlyMap<string, string> => worked(documents, linkedFolders).places;

/** The folder of each Document that shares its shown name with another, by id: what tells them apart. */
export const foldersAmongAlike = (
  documents: readonly Document[],
  linkedFolders: readonly LinkedFolder[],
): ReadonlyMap<string, string> => worked(documents, linkedFolders).amongAlike;

export const useFolderAmongAlike = (documentId: string | null): string | null =>
  useAppStore((state) =>
    documentId === null
      ? null
      : (foldersAmongAlike(state.documents, state.linkedFolders).get(documentId) ?? null),
  );

/** When IncarnaMind got a file it keeps itself, where that is what tells it from one of its name. */
export const useDayAmongAlike = (document: Document | undefined): string | null => {
  const place = useFolderAmongAlike(document?.id ?? null);
  return document && place !== null && saysItsDay(document) ? document.createdAt : null;
};

/** The Meetings' Transcripts whose shown name another Document shares, by id. */
export const transcriptsNamedAlike = (
  documents: readonly Document[],
  linkedFolders: readonly LinkedFolder[],
): ReadonlySet<string> => worked(documents, linkedFolders).transcripts;

/** Where a Document is, as its row shows it, or null when its name is enough. */
export const useDocumentPlace = (documentId: string | null): string | null =>
  useAppStore((state) =>
    documentId === null
      ? null
      : (placesOf(state.documents, state.linkedFolders).get(documentId) ?? null),
  );

/** A Document's name with where it is, for one line of text: "Annual-Report · 2025". */
export const nameWithPlace = (name: string, place: string | null): string =>
  place ? `${name} · ${place}` : name;
