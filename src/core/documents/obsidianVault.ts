/**
 * Obsidian vault detection, alias syncing from stored Unit 1 text, and vault-aware name
 * indexing (#576). Never changes a note's stored text or triggers a file re-read on vault changes.
 */
import { lstat } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { MAX_ALIAS_LENGTH, MAX_ALIASES, readFrontMatterAliases } from "../../shared/obsidianSyntax";
import type { Database } from "../storage";
import type { FileIdentity } from "./files";
import { keywordText } from "./keywords";
import {
  IDENTITY_COLUMNS,
  identityValues,
  PLACE_COLUMNS,
  type Place,
  placeValues,
} from "./libraryHelpers";

const isInsideDir = (folder: string, path: string): boolean =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

const relPosix = (folder: string, path: string): string =>
  relative(folder, path).split(sep).join("/");

/** Whether `folder` directly holds an `.obsidian` directory (never following symlinks). */
export async function hasObsidianDir(folder: string): Promise<boolean> {
  try {
    return (await lstat(join(folder, ".obsidian"))).isDirectory();
  } catch {
    return false;
  }
}

/** Nearest ancestor directory at or above `startDir` inside `root` holding `.obsidian`, or null. */
export async function vaultRootAbove(root: string, startDir: string): Promise<string | null> {
  let dir = startDir;
  for (;;) {
    if (!isInsideDir(root, dir)) return null;
    if (await hasObsidianDir(dir)) return relPosix(root, dir);
    if (dir === root) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Returns `dir`'s relative path if it directly holds `.obsidian`, else `active`. */
export async function dirVaultRoot(
  dir: string,
  entries: readonly string[],
  root: string,
  active: string | null,
): Promise<string | null> {
  return entries.includes(".obsidian") && (await hasObsidianDir(dir))
    ? relPosix(root, dir)
    : active;
}

export const markdownVaultRoot = (
  kind: string,
  hasOwner: boolean,
  vaultRoot: string | null | undefined,
): string | null => (kind === "markdown" && hasOwner ? (vaultRoot ?? null) : null);

export const vaultRootForFile = (
  kind: string,
  ownerPath: string | null,
  filePath: string,
): Promise<string | null> =>
  kind === "markdown" && ownerPath !== null
    ? vaultRootAbove(ownerPath, dirname(filePath))
    : Promise.resolve(null);

export function parseStoredAliases(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (out.length >= MAX_ALIASES) break;
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      const capped =
        trimmed.length > MAX_ALIAS_LENGTH ? trimmed.slice(0, MAX_ALIAS_LENGTH).trim() : trimmed;
      if (capped !== "") out.push(capped);
    }
    return out;
  } catch {
    return [];
  }
}

export const serializeAliases = (aliases: readonly string[]): string | null =>
  aliases.length === 0 ? null : JSON.stringify(aliases);

/** Indexes a Document's name and any Obsidian aliases in `document_names_fts`. */
export function indexDocumentName(
  db: Database,
  id: string,
  name: string,
  aliasesRaw?: string | null,
): void {
  db.run("INSERT OR IGNORE INTO document_name_rows (document_id) VALUES (?)", [id]);
  const row = db.get<{ row: number }>("SELECT row FROM document_name_rows WHERE document_id = ?", [
    id,
  ])?.row;
  if (row === undefined) throw new Error(`The name index has no row for Document ${id}.`);
  db.run("DELETE FROM document_names_fts WHERE rowid = ?", [row]);
  const aliases = parseStoredAliases(aliasesRaw);
  const keywords = keywordText(aliases.length > 0 ? `${name} ${aliases.join(" ")}` : name);
  if (keywords !== "") {
    db.run("INSERT INTO document_names_fts (rowid, document_id, text) VALUES (?, ?, ?)", [
      row,
      id,
      keywords,
    ]);
  }
}

/**
 * Updates `documents.aliases` and `document_names_fts` for a Markdown Document from its stored
 * Unit 1 text without touching disk or changing `status`.
 */
export function syncVaultAliases(
  db: Database,
  id: string,
  name: string,
  contentHash: string,
  vaultRoot: string | null,
): string | null {
  let aliasesJson: string | null = null;
  if (vaultRoot !== null) {
    const unit1 = db.get<{ text: string }>(
      `SELECT text FROM document_pages
       WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL
       ORDER BY page ASC, rowid ASC LIMIT 1`,
      [id, contentHash],
    );
    if (unit1) aliasesJson = serializeAliases(readFrontMatterAliases(unit1.text));
  }
  db.run("UPDATE documents SET aliases = ? WHERE id = ?", [aliasesJson, id]);
  indexDocumentName(db, id, name, aliasesJson);
  return aliasesJson;
}

/** Updates a known Document's place, `vault_root`, and `aliases` when bytes didn't change (#576). */
export function updateUnchangedKnownRow(
  db: Database,
  row: {
    id: string;
    name: string;
    kind: string;
    content_hash: string;
    vault_root: string | null;
    file_status: string;
  },
  place: Place,
  nextVault: string | null,
  flags: { placeChanged: boolean; onlineOnly: boolean; at: string },
): boolean {
  const vaultChanged =
    row.kind === "markdown" && !flags.onlineOnly && (row.vault_root ?? null) !== nextVault;
  if (!flags.placeChanged && !vaultChanged && row.file_status === "available") return false;
  const storedRoot = flags.onlineOnly ? row.vault_root : nextVault;
  db.transaction(() => {
    db.run(
      `UPDATE documents SET ${PLACE_COLUMNS}, vault_root = ?, file_status = 'available', updated_at = ? WHERE id = ?`,
      [...placeValues(place), storedRoot, flags.at, row.id],
    );
    if (vaultChanged) syncVaultAliases(db, row.id, row.name, row.content_hash, storedRoot);
  });
  return true;
}

/** Updates a known Document whose bytes/metadata were rechecked (`checkKnown`, #576). */
export function updateRecheckedKnownRow(
  db: Database,
  current: { id: string; name: string; content_hash: string },
  place: Place,
  identity: FileIdentity | null,
  size: number,
  mtimeMs: number,
  vaultRoot: string | null,
  syncAliases: boolean,
  at: string,
): void {
  db.run(
    `UPDATE documents SET size = ?, file_mtime_ms = ?, file_status = 'available',
       ${PLACE_COLUMNS}, ${IDENTITY_COLUMNS}, vault_root = ?, updated_at = ? WHERE id = ?`,
    [size, mtimeMs, ...placeValues(place), ...identityValues(identity), vaultRoot, at, current.id],
  );
  if (syncAliases) syncVaultAliases(db, current.id, current.name, current.content_hash, vaultRoot);
}

/** Relocates a moved Document row and refreshes vault aliases when unchanged (`relocate`, #576). */
export function relocateKnownRow(
  db: Database,
  row: { id: string; kind: string; vault_root: string | null; content_hash: string },
  file: { path: string; mtimeMs: number },
  name: string,
  place: Place,
  seen: { size: number; identity: FileIdentity | null; newVersion: boolean },
  vaultRoot: string | null,
  at: string,
): void {
  db.run(
    `UPDATE documents SET path = ?, ${PLACE_COLUMNS}, file_status = 'available',
       size = ?, file_mtime_ms = ?, name = ?, ${IDENTITY_COLUMNS}, vault_root = ?, updated_at = ?
     WHERE id = ? AND deleted_at IS NULL`,
    [
      file.path,
      ...placeValues(place),
      seen.size,
      file.mtimeMs,
      name,
      ...identityValues(seen.identity),
      vaultRoot,
      at,
      row.id,
    ],
  );
  if (!seen.newVersion && row.kind === "markdown" && (row.vault_root ?? null) !== vaultRoot) {
    syncVaultAliases(db, row.id, name, row.content_hash, vaultRoot);
  }
}
