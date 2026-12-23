import * as Y from "yjs";
import { resolveProposals } from "../../shared/proposals";
import { MIND_CONTENT_FIELD } from "../api";
import { InvalidInputError, NotFoundError } from "../errors";
import type { Logger } from "../logger";
import { docOf } from "../proposals/merge";
import type { Database } from "../storage";
import { sameButLook } from "./apartFromLook";
import { writtenIn } from "./writtenIn";

export interface Row {
  id: string;
  mind_id: string;
  reason: string;
  created_at: string;
  name: string | null;
  detail: string | null;
}

export const COLUMNS = "id, mind_id, reason, created_at, name, detail";

export function parseId(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "")
    throw new InvalidInputError(`${what} must be an id.`);
  return value;
}

/** The Checkpoints saved of a Mind, and whether the Mind is still as the newest holds it. */
export function createSavedCheckpoints(options: {
  db: Database;
  now(): string;
  log: Pick<Logger, "info">;
}) {
  const { db } = options;

  const docOfCheckpoint = (mindId: string, checkpointId: unknown): Y.Doc => {
    const row = db.get<{ data: Uint8Array }>(
      "SELECT data FROM mind_checkpoints WHERE id = ? AND mind_id = ? AND deleted_at IS NULL",
      [parseId(checkpointId, "A Checkpoint"), mindId],
    );
    if (!row) throw new NotFoundError({ key: "error.history.gone" });
    return docOf(row.data);
  };

  const newest = (mindId: string) =>
    db.get<Row & { snapshot: Uint8Array }>(
      `SELECT ${COLUMNS}, snapshot FROM mind_checkpoints
       WHERE mind_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      [mindId],
    );

  const sameState = (saved: Uint8Array, snapshot: Y.Snapshot) =>
    saved.byteLength > 0 && Y.equalSnapshots(Y.decodeSnapshot(saved), snapshot);

  /**
   * Whether `doc` is as the newest Checkpoint `last` saved it, apart from the Mind's own choices
   * (its model, its style): a change only to those is nothing History can show or restore (#2836).
   */
  const unchangedSince = (
    last: Row & { snapshot: Uint8Array },
    doc: Y.Doc,
    requests?: ReadonlySet<string>,
  ): boolean => {
    if (sameState(last.snapshot, Y.snapshot(doc))) return true;
    if (last.snapshot.byteLength === 0) return false;
    if (requests)
      resolveProposals(
        doc.getXmlFragment(MIND_CONTENT_FIELD),
        (ref) => requests.has(ref.request),
        "reject",
      );
    const saved = docOfCheckpoint(last.mind_id, last.id);
    try {
      return writtenIn(saved, requests) === writtenIn(doc, requests);
    } finally {
      saved.destroy();
    }
  };

  return {
    docOfCheckpoint,
    newest,
    unchangedSince,

    /**
     * An upgrade drew the Mind anew, `before` it and `after`, inside the write that stores it. The
     * newest Checkpoint, when it held the Mind as it was, takes the new look too: else the Mind
     * would read as edited since (#5003). Its words are never written.
     */
    redrawn(mindId: string, before: Y.Doc, after: Y.Doc): void {
      const last = newest(mindId);
      if (!last || !unchangedSince(last, before)) return;
      const saved = docOfCheckpoint(mindId, last.id);
      try {
        if (!sameButLook(saved, after)) {
          options.log.info("history.look.left", { mindId, checkpointId: last.id });
          return;
        }
      } finally {
        saved.destroy();
      }
      db.run("UPDATE mind_checkpoints SET data = ?, snapshot = ?, updated_at = ? WHERE id = ?", [
        Y.encodeStateAsUpdate(after),
        Y.encodeSnapshot(Y.snapshot(after)),
        options.now(),
        last.id,
      ]);
    },
  };
}
