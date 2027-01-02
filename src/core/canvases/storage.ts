import {
  CANVAS_STORAGE_LIMIT_CHARS,
  type CanvasStorageDelta,
  type CanvasStorageOutcome,
} from "../../shared/canvases";
import type { Database } from "../storage";

export interface CanvasStorageOptions {
  db: Database;
  now(): string;
  newId(): string;
}

interface StorageRow {
  key: string;
  value: string;
}

/**
 * Per-Canvas `localStorage` kept in SQLite: one row per Canvas and key, ready to sync with random
 * UUID ids, ISO timestamps, and soft deletes whose values are emptied. Belongs to the Canvas rather
 * than a version, survives Recently deleted, and is deleted permanently with its Canvas.
 */
export function createCanvasStorage(options: CanvasStorageOptions) {
  const { db } = options;

  const read = (canvasId: string): [string, string][] =>
    db
      .all<StorageRow>(
        `SELECT key, value FROM canvas_storage
         WHERE canvas_id = ? AND deleted_at IS NULL
         ORDER BY rowid ASC`,
        [canvasId],
      )
      .map((row) => [row.key, row.value]);

  const apply = (canvasId: string, delta: CanvasStorageDelta): CanvasStorageOutcome =>
    db.transaction(() => {
      const current = new Map<string, string>(read(canvasId));
      const next = delta.clear ? new Map<string, string>() : new Map<string, string>(current);
      let written = 0;
      let removed = delta.clear ? current.size : 0;

      for (const [key, value] of delta.changes) {
        if (value === null) {
          if (next.delete(key) && !delta.clear) removed += 1;
        } else {
          next.set(key, value);
          written += 1;
        }
      }

      let totalChars = 0;
      for (const [key, value] of next) {
        totalChars += key.length + value.length;
        if (totalChars > CANVAS_STORAGE_LIMIT_CHARS) {
          return { ok: false, reason: "quota" } as const;
        }
      }

      const at = options.now();
      if (delta.clear) {
        db.run(
          `UPDATE canvas_storage SET value = '', deleted_at = ?, updated_at = ?
           WHERE canvas_id = ? AND deleted_at IS NULL`,
          [at, at, canvasId],
        );
      }

      for (const [key, value] of delta.changes) {
        if (value === null) {
          if (!delta.clear) {
            db.run(
              `UPDATE canvas_storage SET value = '', deleted_at = ?, updated_at = ?
               WHERE canvas_id = ? AND key = ? AND deleted_at IS NULL`,
              [at, at, canvasId, key],
            );
          }
          continue;
        }
        db.run(
          `INSERT INTO canvas_storage (id, canvas_id, key, value, created_at, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT(canvas_id, key) DO UPDATE SET
             value = excluded.value,
             updated_at = excluded.updated_at,
             deleted_at = NULL`,
          [options.newId(), canvasId, key, value, at, at],
        );
      }

      return { ok: true, written, removed, totalChars } as const;
    });

  return { read, apply };
}

export type CanvasStorage = ReturnType<typeof createCanvasStorage>;
