import { FILE_CHECK_PREFIX } from "../../shared/fileCheckTarget";
import type { Database } from "../storage";
import type { TextCopies, TextVersion } from "./textCopies";

export type CheckedFiles = ReturnType<typeof createCheckedFiles>;

/**
 * The Documents the User checked (#5011): the file itself, or the Note made of it, the one Edit as
 * a note made or, before checks were kept with the file (#4170), the one its check made.
 */
export function createCheckedFiles(
  db: Database,
  textCopies: Pick<TextCopies, "sharing" | "closest">,
  noteHoldsCheck: (mindId: string) => boolean,
) {
  const inNotes = `
    SELECT p.document_id AS document_id, p.mind_id AS mind_id
      FROM word_packages p JOIN minds m ON m.id = p.mind_id
      WHERE p.document_id IS NOT NULL AND p.deleted_at IS NULL AND m.deleted_at IS NULL
    UNION
    SELECT f.document_id, v.mind_id
      FROM agent_file_versions v JOIN agent_files f ON f.id = v.file_id JOIN minds m ON m.id = v.mind_id
      WHERE f.document_id IS NOT NULL AND v.mind_id NOT LIKE '${FILE_CHECK_PREFIX}%'
        AND v.deleted_at IS NULL AND f.deleted_at IS NULL AND m.deleted_at IS NULL`;
  const asFiles =
    "SELECT item_id AS document_id FROM file_checks WHERE item_kind = 'document' AND deleted_at IS NULL";

  const candidates = (): string[] =>
    db
      .all<{ document_id: string }>(
        `${asFiles} UNION SELECT document_id FROM (${inNotes}) ORDER BY document_id`,
      )
      .map((row) => row.document_id);

  /** It may read a whole Note to tell, so it is asked only of a Document that shares the text. */
  const checked = (documentId: string): boolean =>
    db.get(`SELECT 1 FROM (${asFiles}) WHERE document_id = ? LIMIT 1`, [documentId]) !==
      undefined ||
    db
      .all<{ mind_id: string }>(`SELECT mind_id FROM (${inNotes}) WHERE document_id = ?`, [
        documentId,
      ])
      .some((row) => noteHoldsCheck(row.mind_id));

  return {
    /** Those among them, of the ones `among` takes, that hold at least a third of the text `texts` reads. */
    sharing(
      texts: () => readonly TextVersion[],
      among: (documentId: string) => boolean,
      importedFiles: readonly string[] = [],
    ): string[] {
      const others = candidates().filter(among);
      if (others.length === 0) return [];
      return textCopies.sharing(texts(), others, new Set(), importedFiles).filter(checked);
    },

    checked,

    /**
     * The one of them, or of the Documents a check's results rest on, of those `among` takes, that
     * holds the most of `text`; null for none.
     */
    closest(text: TextVersion, among: (documentId: string) => boolean): string | null {
      const sources = new Set(
        db
          .all<{ document_id: string }>(
            `SELECT DISTINCT document_id FROM retained_versions
             WHERE kind = 'check-result' AND deleted_at IS NULL`,
          )
          .map((row) => row.document_id),
      );
      const either = [...new Set([...candidates(), ...sources])].filter(among);
      return textCopies.closest(text, either).find((id) => sources.has(id) || checked(id)) ?? null;
    },
  };
}
