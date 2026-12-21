import { lstat } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import type { CitedUnits } from "../answers/citedVersions";
import type { Database } from "../storage";
import { keywordText } from "./keywords";
import type { PageText } from "./passages";

function isInsideDir(folder: string, path: string): boolean {
  if (path === folder) return true;
  return path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

function relPosix(folder: string, path: string): string {
  return relative(folder, path).split(sep).join("/");
}

/** Whether `folder` directly holds an `.obsidian` directory (never following symlinks). */
export async function hasObsidianDir(folder: string): Promise<boolean> {
  try {
    return (await lstat(join(folder, ".obsidian"))).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Relative POSIX path inside `root` of the nearest ancestor directory at or above `startDir`
 * holding `.obsidian` ("" for `root`), or null when none inside `root` does.
 */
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

/** Resolves a Markdown file's vault root inside a Linked folder, or null outside a vault. */
export function markdownVaultRoot(
  kind: string,
  hasOwner: boolean,
  vaultRoot: string | null | undefined,
): string | null {
  return kind === "markdown" && hasOwner ? (vaultRoot ?? null) : null;
}

/** Computes a known Document's next vault root and whether its vault status changed. */
export function vaultTransition(
  row: { kind: string; vault_root: string | null },
  file: { owner: unknown; vaultRoot?: string | null },
): { next: string | null; changed: boolean } {
  const next = markdownVaultRoot(row.kind, file.owner !== null, file.vaultRoot);
  return { next, changed: row.kind === "markdown" && (row.vault_root ?? null) !== next };
}

/** Parses a stored JSON aliases array from `documents.aliases`. */
export function parseStoredAliases(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.trim() !== "")
      : [];
  } catch {
    return [];
  }
}

/** Serializes aliases for storage in `documents.aliases`; null when empty. */
export function serializeAliases(aliases: readonly string[] | undefined): string | null {
  if (!aliases || aliases.length === 0) return null;
  return JSON.stringify(aliases);
}

/**
 * Replaces a version's active `document_pages` (`prior_reading = 0`) during `record()`.
 * When a Markdown Document is re-read with the same `content_hash` into different Units (for
 * example, an Obsidian vault linked before #576 re-read cleanly) and a Citation already points at
 * that version, the old Units are kept under `prior_reading = 1` instead of being deleted so the
 * Citation keeps its quote, place and check mark.
 */
export function retireActivePages(
  db: Database,
  documentId: string,
  contentHash: string,
  at: string,
  preserveForCitations: {
    sameHash: boolean;
    kind: string;
    nextPages: readonly PageText[];
    citedUnits?: (ids: readonly string[]) => CitedUnits[];
  },
): void {
  const { sameHash, kind, nextPages, citedUnits } = preserveForCitations;
  if (sameHash && kind === "markdown" && citedUnits) {
    const existing = db.all<{ page: number | null; text: string }>(
      `SELECT page, text FROM document_pages
       WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL AND prior_reading = 0
       ORDER BY page`,
      [documentId, contentHash],
    );
    const changed =
      existing.length > 0 &&
      (existing.length !== nextPages.length ||
        existing.some(
          (row, idx) => row.page !== nextPages[idx]?.page || row.text !== nextPages[idx]?.text,
        ));
    if (changed) {
      const cited = citedUnits([documentId]).some(
        (units) => units.contentHash === null || units.contentHash === contentHash,
      );
      if (cited) {
        const alreadyKept = db.get(
          `SELECT 1 FROM document_pages
           WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL AND prior_reading = 1 LIMIT 1`,
          [documentId, contentHash],
        );
        if (!alreadyKept) {
          db.run(
            `UPDATE document_pages SET prior_reading = 1, updated_at = ?
             WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL AND prior_reading = 0`,
            [at, documentId, contentHash],
          );
          return;
        }
      }
    }
  }
  db.run(
    `UPDATE document_pages SET deleted_at = ?, updated_at = ?
     WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL AND prior_reading = 0`,
    [at, at, documentId, contentHash],
  );
}

/** Whether any live Document still holds `prior_reading = 1` rows on its current version. */
export function hasPriorReadingPages(db: Database): boolean {
  return (
    db.get(
      `SELECT 1 FROM document_pages dp JOIN documents d ON d.id = dp.document_id
       WHERE d.deleted_at IS NULL AND dp.content_hash = d.content_hash
         AND dp.deleted_at IS NULL AND dp.prior_reading = 1 LIMIT 1`,
    ) !== undefined
  );
}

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

/** Deletes `prior_reading = 1` rows on current versions that no Citation quotes any more. */
export function collectUnusedPriorPages(
  db: Database,
  isCited: (documentId: string, contentHash: string) => boolean,
): number {
  const rows = db.all<{ document_id: string; content_hash: string }>(
    `SELECT DISTINCT dp.document_id, dp.content_hash FROM document_pages dp
     JOIN documents d ON d.id = dp.document_id
     WHERE d.deleted_at IS NULL AND dp.content_hash = d.content_hash
       AND dp.deleted_at IS NULL AND dp.prior_reading = 1`,
  );
  let collected = 0;
  for (const { document_id: documentId, content_hash: contentHash } of rows) {
    if (isCited(documentId, contentHash)) continue;
    db.run(
      `DELETE FROM document_pages
       WHERE document_id = ? AND content_hash = ? AND prior_reading = 1`,
      [documentId, contentHash],
    );
    collected++;
  }
  return collected;
}
