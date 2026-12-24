/** Where the User keeps each file, as far as it tells one Document from another. */
import { sep } from "node:path";
import { shownNameKey, whereShown } from "../../shared/documentNames";
import type { Database } from "../storage";
import { documentDataStamp } from "./searchCatalog";

export interface PlacedDocument {
  id: string;
  name: string;
  title: string | null;
  /** Its path from the User's home folder on, never with the name of their account. */
  path: string;
}

export interface PlacedDocuments {
  /** The folders a file is in, nearest first; none for one IncarnaMind keeps itself. */
  foldersOf(documentId: string): readonly string[];
  /** The folders of each other Document of the same name, as `foldersOf` gives them. */
  foldersOfAlike(documentId: string): readonly (readonly string[])[];
  /** The folders, among `reached`, that tell the Document from those of the same name (#1507). */
  folderAmongAlike(documentId: string, reached: () => ReadonlySet<string>): string | undefined;
}

const HOME = /^(?:[a-z]:)?[\\/](?:users|home)[\\/][^\\/]+(?=[\\/])/i;

export const foldersIn = (path: string): string[] =>
  path.split(/[\\/]/).filter(Boolean).slice(0, -1).reverse();

export function createPlacedDocuments(db: Database, dataDir: string): PlacedDocuments {
  let cached: {
    stamp: string;
    byId: ReadonlyMap<string, PlacedDocument>;
    alike: ReadonlyMap<string, readonly PlacedDocument[]>;
  } | null = null;
  const placed = () => {
    const stamp = documentDataStamp(db);
    if (cached?.stamp === stamp) return cached;
    const byId = new Map<string, PlacedDocument>();
    const alike = new Map<string, PlacedDocument[]>();
    for (const row of db.all<PlacedDocument>(
      `SELECT id, name, title, path FROM documents
       WHERE deleted_at IS NULL AND kind NOT IN ('web', 'transcript')`,
    )) {
      if (row.path.startsWith(`${dataDir}${sep}`)) continue;
      const document = { ...row, path: row.path.replace(HOME, "") };
      byId.set(row.id, document);
      const name = shownNameKey(document);
      const named = alike.get(name);
      if (named) named.push(document);
      else alike.set(name, [document]);
    }
    cached = { stamp, byId, alike };
    return cached;
  };
  return {
    foldersOf: (documentId) => foldersIn(placed().byId.get(documentId)?.path ?? ""),
    foldersOfAlike(documentId) {
      const { byId, alike } = placed();
      const document = byId.get(documentId);
      const named = document ? (alike.get(shownNameKey(document)) ?? []) : [];
      return named.filter(({ id }) => id !== documentId).map(({ path }) => foldersIn(path));
    },
    folderAmongAlike(documentId, reached) {
      const { byId, alike } = placed();
      const document = byId.get(documentId);
      const named = document && alike.get(shownNameKey(document));
      if (!named || named.length < 2) return undefined;
      const inReach = reached();
      const places = whereShown(
        named.filter(({ id }) => inReach.has(id)),
        (place) => place,
      );
      return places.get(documentId) || undefined;
    },
  };
}
