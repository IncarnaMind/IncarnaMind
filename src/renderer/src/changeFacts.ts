/**
 * What a change applied in a Note came to, in words: on the line over it, on its Undo and on the
 * conversation's card, so they always agree (#880). Counted by paragraph (#1028).
 */
import type { NamedChange, RemovedParagraphs } from "../../core/api";
import type { MessageKey, MessageParams } from "../../shared/i18n";

export type { NamedChange };

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** What was done in one Note: paragraphs changed, paragraphs written in whole Blocks, tables added. */
export interface ChangeCounts {
  changed: number;
  wrote: number;
  tables: number;
  /** Whole tables were removed (not only added), so the line says "Changed …" rather than "Added …". */
  tablesRemoved?: true;
  /** The whole paragraphs removals took out (#2356). Absent: none. */
  removed?: RemovedParagraphs;
  /** The paragraph it came to, when that is one and nothing else, once placed in the Note. Absent: not known. */
  named?: NamedChange;
}

/** A Note a turn changed, and the requests its changes there belong to. */
export interface ChangedNote extends ChangeCounts {
  mindId: string;
  requests: readonly string[];
}

/** Whole paragraphs removed, nothing else changed: "Removed the paragraph “Parking” (3 sentences)". */
export function removedFact(t: Translate, removed: RemovedParagraphs): string {
  const sentences =
    removed.sentences === 1
      ? t("edit.count.sentences.one")
      : t("edit.count.sentences", { count: removed.sentences });
  return removed.paragraphs === 1
    ? t("edit.removed.one", { start: removed.start, sentences })
    : t("edit.removed", { count: removed.paragraphs, sentences });
}

/** The whole paragraphs its removals took out, when nothing else changed there; null otherwise. */
const removedOnly = (row: ChangeCounts): RemovedParagraphs | null =>
  row.removed && row.removed.paragraphs === row.changed && row.wrote === 0 && row.tables === 0
    ? row.removed
    : null;

const counted = (t: Translate, count: number, what: "tables" | "paragraphs") =>
  count === 1 ? t(`mindChanges.count.${what}.one`) : t(`mindChanges.count.${what}`, { count });

/** What one paragraph's change says, with the paragraph named: "Changed the paragraph “Parking”". */
export const namedFact = (t: Translate, { start, added }: NamedChange): string =>
  t(added ? "edit.added.named" : "edit.applied.named", { start });

export function changeFact(t: Translate, row: ChangeCounts): string {
  const count = row.wrote + row.changed;
  if (row.tables > 0) return tablesFact(t, row);
  const removed = removedOnly(row);
  if (removed) return removedFact(t, removed);
  if (row.named && count === 1) return namedFact(t, row.named);
  if (row.changed === 0 && count > 0) {
    return count === 1 ? t("edit.added.one") : t("edit.added", { count });
  }
  return count === 1 ? t("edit.applied.one") : t("edit.applied", { count });
}

function tablesFact(t: Translate, row: ChangeCounts): string {
  const count = row.wrote + row.changed;
  if (row.tablesRemoved) {
    const tables =
      row.tables === 1 ? t("edit.count.tables.one") : t("edit.count.tables", { count: row.tables });
    if (count === 0) return t("edit.applied.changes", { changes: tables });
    const paragraphs = counted(t, count, "paragraphs");
    return t("edit.applied.changes", { changes: t("edit.changes", { paragraphs, tables }) });
  }
  const tables = counted(t, row.tables, "tables");
  if (count === 0) return t("edit.tables", { tables });
  const paragraphs = counted(t, count, "paragraphs");
  return row.changed > 0
    ? t("edit.applied.tables", { paragraphs, tables })
    : t("edit.added.tables", { paragraphs, tables });
}
