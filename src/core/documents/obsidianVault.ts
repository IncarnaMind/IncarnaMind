/**
 * The other names an Obsidian vault's notes go by (#576): read from the note's stored text, never
 * from its file, and found by the name search.
 */
import { readFrontMatterAliases } from "../../shared/obsidianSyntax";
import type { Database } from "../storage";
import { keywordText } from "./keywords";

/** `documents.aliases` as `syncVaultAliases` wrote it. */
export const parseStoredAliases = (stored: string | null | undefined): string[] =>
  stored ? (JSON.parse(stored) as string[]) : [];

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
  const keywords = keywordText([name, ...parseStoredAliases(aliasesRaw)].join(" "));
  if (keywords !== "") {
    db.run("INSERT INTO document_names_fts (rowid, document_id, text) VALUES (?, ?, ?)", [
      row,
      id,
      keywords,
    ]);
  }
}

/** Brings a Document's aliases, and its entry in the name index, in line with its vault and its text. */
export function syncVaultAliases(db: Database, id: string): void {
  const row = db.get<{
    name: string;
    vault_root: string | null;
    aliases: string | null;
    text: string | null;
  }>(
    `SELECT name, vault_root, aliases,
       (SELECT text FROM document_pages
        WHERE document_id = documents.id AND content_hash = documents.content_hash
          AND deleted_at IS NULL
        ORDER BY page, rowid LIMIT 1) AS text
     FROM documents WHERE id = ?`,
    [id],
  );
  if (!row) return;
  const found = row.vault_root === null ? [] : readFrontMatterAliases(row.text ?? "");
  const aliases = found.length > 0 ? JSON.stringify(found) : null;
  if (aliases === row.aliases) return;
  db.run("UPDATE documents SET aliases = ? WHERE id = ?", [aliases, id]);
  indexDocumentName(db, id, row.name, aliases);
}
