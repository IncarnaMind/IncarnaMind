/** Where the library's files belong, and the writes that move a Document's row to its file's place. */
import { folderIdFor } from "../folders";
import type { Database } from "../storage";
import { parentOf, relativePath } from "./files";
import { PLACE_COLUMNS, type Place, placeDiffers, placeValues } from "./libraryHelpers";
import { syncVaultAliases } from "./obsidianVault";

const VAULT_NOTES_AT_ONCE = 200;

interface PlacedRow {
  id: string;
  path: string;
  linked_folder_id: string | null;
  folder_id: string | null;
  source_kind: string;
  relative_path: string | null;
  vault_root: string | null;
}

/** A note whose Obsidian vault came or went, and nothing else about it (#576). */
export interface VaultChange {
  row: PlacedRow;
  vaultRoot: string | null;
}

export const onlyVaultDiffers = (row: PlacedRow, place: Place): boolean =>
  !placeDiffers({ ...row, vault_root: place.vaultRoot }, place);

export function createFilePlaces(options: {
  db: Database;
  /** A path in the data folder relative to it, or null outside it. */
  insideDataFolder(path: string): string | null;
  /** The vault of these notes of one Linked folder came or went. */
  vaultsChanged(documentIds: string[]): void;
  isClosed(): boolean;
}) {
  const { db, insideDataFolder, isClosed } = options;

  /**
   * Where a file belongs: its Linked folder, its path there and its Folder;
   * else its path in the data folder; else nowhere but itself, added on its own.
   */
  const placeOf = (
    path: string,
    owner: { id: string; path: string } | null,
    vaultRoot: string | null = null,
  ): Place => {
    if (owner) {
      const relative = relativePath(owner.path, path);
      return {
        linkedFolderId: owner.id,
        folderId: folderIdFor(owner.id, parentOf(relative)),
        sourceKind: "linked-folder",
        relativePath: relative,
        vaultRoot,
      };
    }
    const kept = insideDataFolder(path);
    return {
      linkedFolderId: null,
      folderId: null,
      sourceKind: kept === null ? "file" : "data-folder",
      relativePath: kept,
      vaultRoot: null,
    };
  };

  /** Writes a Document's new place, with the names its vault gives it in the same transaction. */
  const writePlace = <T>(
    row: Pick<PlacedRow, "id" | "vault_root">,
    place: Place,
    write: () => T,
  ): T =>
    db.transaction(() => {
      const written = write();
      if (row.vault_root !== place.vaultRoot) syncVaultAliases(db, row.id);
      return written;
    });

  /** Moves a Document whose file stays where it is into a Linked folder, or out of one. */
  const movePlace = (
    row: Pick<PlacedRow, "id" | "path" | "vault_root">,
    owner: { id: string; path: string } | null,
    at: string,
  ): void => {
    const place = placeOf(row.path, owner);
    writePlace(row, place, () =>
      db.run(`UPDATE documents SET ${PLACE_COLUMNS}, updated_at = ? WHERE id = ?`, [
        ...placeValues(place),
        at,
        row.id,
      ]),
    );
  };

  /**
   * Writes the vaults that came or went, a few notes at a time: one can hold a Library's worth.
   * Derived on each computer, like `path`, so updated_at is left alone.
   */
  async function writeVaults({
    vaults,
    write,
  }: {
    vaults: readonly VaultChange[];
    write: (batch: () => void) => void;
  }): Promise<void> {
    const written = new Map<string, string[]>();
    try {
      for (let from = 0; from < vaults.length && !isClosed(); from += VAULT_NOTES_AT_ONCE) {
        const batch = () => {
          for (const { row, vaultRoot } of vaults.slice(from, from + VAULT_NOTES_AT_ONCE)) {
            const folder = row.linked_folder_id;
            const there = db.get(
              `SELECT 1 FROM documents
               WHERE id = ? AND path = ? AND linked_folder_id = ? AND deleted_at IS NULL`,
              [row.id, row.path, folder],
            );
            if (folder === null || !there) continue;
            db.run("UPDATE documents SET vault_root = ? WHERE id = ?", [vaultRoot, row.id]);
            syncVaultAliases(db, row.id);
            const ids = written.get(folder);
            if (ids) ids.push(row.id);
            else written.set(folder, [row.id]);
          }
        };
        write(() => db.transaction(batch));
        await new Promise((resolve) => setImmediate(resolve));
      }
    } finally {
      // A batch that fails leaves the ones before it written.
      if (!isClosed()) for (const ids of written.values()) options.vaultsChanged(ids);
    }
  }

  return { placeOf, writePlace, movePlace, writeVaults };
}
