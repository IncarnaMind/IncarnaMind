/**
 * Reading stored Tags and the Tags on Documents, and restoring or deleting
 * Tags already in Recently deleted (#4672, #4689).
 */
import { randomUUID } from "node:crypto";
import { sameName } from "../../shared/names";
import { isTagColour, type TagColour } from "../../shared/tagColours";
import type { DocumentTag, Tag, TagAsShown, TagLinkState, TagSource } from "../api";
import { InvalidInputError, isRecord, NotFoundError } from "../errors";
import { LANGUAGES, type Language } from "../language";
import type { Database } from "../storage";
import { isTagKind, kindName, type TagKind } from "./kinds";

interface TagRow {
  id: string;
  name: string;
  description: string;
  preset: string | null;
  kind: string | null;
  made_by_user: number;
  colour: TagColour;
  created_at: string;
  updated_at: string;
}

interface LinkRow {
  id: string;
  tag_id: string;
  source: TagSource;
  confidence: number | null;
  needs_review: number;
}

const COLUMNS = "id, name, description, preset, kind, made_by_user, colour, created_at, updated_at";

const kindOf = (row: Pick<TagRow, "kind">): TagKind | null =>
  isTagKind(row.kind) ? row.kind : null;

const shownName = (row: Pick<TagRow, "kind" | "name">, language: Language): string => {
  const kind = kindOf(row);
  return kind && row.name === "" ? kindName(kind, language) : row.name;
};

const toTag = (row: TagRow, language: Language): Tag => ({
  id: row.id,
  name: shownName(row, language),
  description: row.description,
  preset: row.preset !== null,
  kind: kindOf(row),
  madeByUser: row.made_by_user !== 0,
  colour: row.colour,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const byName = (a: Tag, b: Tag) => {
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

function parseShown(value: unknown): TagAsShown {
  if (
    !isRecord(value) ||
    typeof value.name !== "string" ||
    typeof value.description !== "string" ||
    !isTagColour(value.colour)
  ) {
    throw new InvalidInputError(
      "The Undo of a Tag needs whether it was the User's and what it showed.",
    );
  }
  return { name: value.name, description: value.description, colour: value.colour };
}

function parseTagId(id: unknown): string {
  if (typeof id !== "string" || id === "") {
    throw new InvalidInputError("A Tag id must be a non-empty string.");
  }
  return id;
}

export function parseTagLinkStates(input: unknown): TagLinkState[] {
  if (!Array.isArray(input)) throw new InvalidInputError("Expected a list of Tag links.");
  return input.map((each): TagLinkState => {
    if (!isRecord(each) || typeof each.documentId !== "string" || typeof each.tagId !== "string")
      throw new InvalidInputError("A Tag link names a Document and a Tag.");
    const { documentId, tagId, link, removedByUser } = each;
    if (removedByUser !== undefined && typeof removedByUser !== "boolean")
      throw new InvalidInputError("removedByUser must be true or false.");
    if (link === null)
      return { documentId, tagId, link, ...(removedByUser !== undefined && { removedByUser }) };
    const invalid = new InvalidInputError("A Tag link says who chose it, or is null.");
    if (!isRecord(link)) throw invalid;
    const { source, confidence, needsReview } = link;
    if ((source !== "automatic" && source !== "user") || typeof needsReview !== "boolean")
      throw invalid;
    if (
      confidence !== null &&
      (typeof confidence !== "number" || !(confidence >= 0 && confidence <= 1))
    )
      throw invalid;
    return { documentId, tagId, link: { source, confidence, needsReview } };
  });
}

/**
 * The live Tags on a Document, in Tag name order. Links to a Tag that is
 * deleted don't count, whatever their own state.
 */
export function tagsOfDocument(db: Database, documentId: string): DocumentTag[] {
  return db
    .all<{ tag_id: string; source: TagSource; confidence: number | null; needs_review: number }>(
      `SELECT l.tag_id, l.source, l.confidence, l.needs_review
       FROM document_tags l JOIN tags t ON t.id = l.tag_id
       WHERE l.document_id = ? AND l.deleted_at IS NULL AND t.deleted_at IS NULL
       ORDER BY CASE WHEN t.kind IS NOT NULL AND t.name = '' THEN t.kind ELSE t.name END
         COLLATE NOCASE, t.created_at, t.rowid`,
      [documentId],
    )
    .map((row) => ({
      tagId: row.tag_id,
      source: row.source,
      confidence: row.confidence,
      needsReview: row.needs_review !== 0,
    }));
}

export type TagsStore = ReturnType<typeof createTags>;

export function createTags(db: Database, now: () => string, language: () => Language = () => "en") {
  const shown = (row: TagRow) => toTag(row, language());
  const rowOf = (tagId: unknown): TagRow => {
    const row = db.get<TagRow>(`SELECT ${COLUMNS} FROM tags WHERE id = ? AND deleted_at IS NULL`, [
      parseTagId(tagId),
    ]);
    if (!row) throw new NotFoundError({ key: "error.tag.notFound" });
    return row;
  };
  const get = (tagId: unknown): Tag => shown(rowOf(tagId));

  const list = (): Tag[] =>
    db
      .all<TagRow>(
        `SELECT ${COLUMNS} FROM tags WHERE deleted_at IS NULL ORDER BY created_at, rowid`,
      )
      .map(shown)
      .sort(byName);

  const holderOf = (name: string) => {
    const kindNamed = (tag: Tag) =>
      tag.kind !== null &&
      tag.name === kindName(tag.kind, language()) &&
      LANGUAGES.some((each) => tag.kind !== null && sameName(kindName(tag.kind, each), name));
    return list().find((tag) => sameName(tag.name, name) || kindNamed(tag));
  };

  const liveLink = (documentId: string, tagId: string) =>
    db.get<LinkRow>(
      `SELECT id, tag_id, source, confidence, needs_review FROM document_tags
       WHERE document_id = ? AND tag_id = ? AND deleted_at IS NULL`,
      [documentId, tagId],
    );

  const insertLink = (
    documentId: string,
    tagId: string,
    source: TagSource,
    at: string,
    deletedAt: string | null = null,
    decision: { confidence: number | null; needsReview?: boolean } = { confidence: null },
  ) =>
    db.run(
      `INSERT INTO document_tags
         (id, document_id, tag_id, source, confidence, needs_review, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        documentId,
        tagId,
        source,
        decision.confidence,
        decision.needsReview === true ? 1 : 0,
        at,
        at,
        deletedAt,
      ],
    );

  return {
    get,
    list,

    /** Live Tag ids on every Document, in one read (#2525, #2772). */
    linksByDocument(): Map<string, { tagId: string }[]> {
      const byDocument = new Map<string, { tagId: string }[]>();
      for (const row of db.all<{ document_id: string; tag_id: string }>(
        `SELECT l.document_id, l.tag_id
         FROM document_tags l JOIN tags t ON t.id = l.tag_id
         WHERE l.deleted_at IS NULL AND t.deleted_at IS NULL`,
      )) {
        const list = byDocument.get(row.document_id);
        if (list) list.push({ tagId: row.tag_id });
        else byDocument.set(row.document_id, [{ tagId: row.tag_id }]);
      }
      return byDocument;
    },

    /**
     * Puts back whether a Tag was the User's, if it still shows `expected`: the Undo of a merge.
     * A Tag changed since, or deleted since, keeps its source. Returns whether it changed.
     */
    setSource(tagId: unknown, madeByUser: unknown, expected: unknown): boolean {
      if (typeof madeByUser !== "boolean") {
        throw new InvalidInputError(
          "Putting back a Tag's source needs whether it was the User's and what it showed.",
        );
      }
      const shown = parseShown(expected);
      return db.transaction(() => {
        const id = parseTagId(tagId);
        const row = db.get<TagRow>(
          `SELECT ${COLUMNS} FROM tags WHERE id = ? AND deleted_at IS NULL`,
          [id],
        );
        const showing = row && toTag(row, language());
        if (
          !row ||
          !showing ||
          showing.name !== shown.name ||
          showing.description !== shown.description ||
          showing.colour !== shown.colour
        )
          return false;
        if ((row.made_by_user !== 0) === madeByUser) return false;
        db.run("UPDATE tags SET made_by_user = ?, updated_at = ? WHERE id = ?", [
          madeByUser ? 1 : 0,
          now(),
          id,
        ]);
        return true;
      });
    },

    /**
     * Marks a Tag deleted at `at`, and takes it off every Document. Returns the
     * ids of the Documents that carried it.
     */
    delete(tagId: unknown, at: string): string[] {
      return db.transaction(() => {
        const tag = get(tagId);
        const documentIds = db
          .all<{ document_id: string }>(
            `SELECT document_id FROM document_tags WHERE tag_id = ? AND deleted_at IS NULL
             ORDER BY created_at, rowid`,
            [tag.id],
          )
          .map((row) => row.document_id);
        db.run("UPDATE tags SET deleted_at = ?, updated_at = ? WHERE id = ?", [at, at, tag.id]);
        db.run(
          `UPDATE document_tags SET deleted_at = ?, updated_at = ?
           WHERE tag_id = ? AND deleted_at IS NULL`,
          [at, at, tag.id],
        );
        return documentIds;
      });
    },

    nameShown: (row: Pick<TagRow, "kind" | "name">) => shownName(row, language()),

    holderOnRestore(row: Pick<TagRow, "kind" | "name">): Tag | undefined {
      const kind = kindOf(row);
      const names =
        kind && row.name === "" ? LANGUAGES.map((each) => kindName(kind, each)) : [row.name];
      for (const name of names) {
        const taken = holderOf(name);
        if (taken) return taken;
      }
      return undefined;
    },

    /**
     * Brings back a deleted Tag (the caller checks it may) and the links deleted with it, but on a
     * meeting's Transcript, which has no Tags of its own (#2528). Returns the Documents that carry
     * it again.
     */
    restore(tagId: string, deletedAt: string): string[] {
      return db.transaction(() => {
        const at = now();
        db.run("UPDATE tags SET deleted_at = NULL, updated_at = ? WHERE id = ?", [at, tagId]);
        return db
          .all<{ document_id: string }>(
            `UPDATE document_tags SET deleted_at = NULL, updated_at = ?
             WHERE tag_id = ? AND deleted_at = ?
               AND NOT EXISTS (SELECT 1 FROM document_tags live
                               WHERE live.document_id = document_tags.document_id
                                 AND live.tag_id = document_tags.tag_id AND live.deleted_at IS NULL)
               AND NOT EXISTS (SELECT 1 FROM documents d
                               WHERE d.id = document_tags.document_id
                                 AND d.meeting_mind_id IS NOT NULL)
             RETURNING document_id`,
            [at, tagId, deletedAt],
          )
          .map((row) => row.document_id);
      });
    },

    /**
     * Puts links back as they were when restoring a Tag from Recently deleted.
     */
    revert(states: readonly TagLinkState[]): string[] {
      return db.transaction(() => {
        const at = now();
        const changed = new Set<string>();
        for (const { documentId, tagId, link, removedByUser } of states) {
          const live = liveLink(documentId, tagId);
          if (link) {
            const needsReview = link.needsReview ? 1 : 0;
            if (
              live?.source === link.source &&
              live.confidence === link.confidence &&
              live.needs_review === needsReview
            )
              continue;
            const row =
              live ??
              db.get<{ id: string }>(
                `SELECT id FROM document_tags WHERE document_id = ? AND tag_id = ?
                 ORDER BY deleted_at DESC, rowid DESC LIMIT 1`,
                [documentId, tagId],
              );
            if (row)
              db.run(
                `UPDATE document_tags SET source = ?, confidence = ?, needs_review = ?,
                   deleted_at = NULL, updated_at = ? WHERE id = ?`,
                [link.source, link.confidence, needsReview, at, row.id],
              );
            else insertLink(documentId, tagId, link.source, at, null, link);
            changed.add(documentId);
            continue;
          }
          if (live) {
            db.run(
              `UPDATE document_tags SET source = 'automatic', deleted_at = ?, updated_at = ?
               WHERE id = ?`,
              [at, at, live.id],
            );
            changed.add(documentId);
          }
          if (removedByUser === false)
            db.run(
              `UPDATE document_tags SET source = 'automatic', updated_at = ?
               WHERE document_id = ? AND tag_id = ? AND source = 'user'`,
              [at, documentId, tagId],
            );
        }
        return [...changed];
      });
    },
  };
}
