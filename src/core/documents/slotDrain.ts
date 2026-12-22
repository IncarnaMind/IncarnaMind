/**
 * Empties a retired embedding slot in small batches on the event loop so neither flipping to a new
 * search index nor cancelling a switch blocks the main process (#2879). Persisted via a device
 * value so an interrupted drain finishes after a restart.
 */
import type { Database } from "../storage";
import { type EmbeddingSlot, SLOT_COLUMNS } from "./embeddingSlots";

const DOCUMENT_BATCH = 100;
const PASSAGE_BATCH = 100;

export interface SlotDrainer {
  /** Starts (or continues) draining `readDrainSlot()`, if one is recorded. */
  start(): void;
  /** Stops any scheduled drain without clearing the device value. */
  cancel(): void;
  /** Stops draining permanently on shutdown. */
  close(): void;
}

export function createSlotDrainer(options: {
  db: Database;
  readDrainSlot(): EmbeddingSlot | null;
  clearDrainSlot(slot: EmbeddingSlot): void;
  reportError?: (error: unknown) => void;
}): SlotDrainer {
  const { db, readDrainSlot, clearDrainSlot } = options;
  const reportError = options.reportError ?? ((error) => console.error(error));
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let generation = 0;

  function cancel(): void {
    generation++;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function start(): void {
    cancel();
    if (closed) return;
    const slot = readDrainSlot();
    if (slot === null) return;
    const cols = SLOT_COLUMNS[slot];
    const token = generation;
    let phase: "documents" | "passages" = "documents";
    let afterDocRowid = 0;
    let afterPassageSeq = 0;

    const schedule = () => {
      timer = setTimeout(step, 0);
    };

    const step = () => {
      timer = null;
      if (closed || generation !== token) return;
      if (readDrainSlot() !== slot) return;
      try {
        if (phase === "documents") {
          const rows = db.all<{ rowid: number }>(
            `SELECT rowid FROM documents
             WHERE rowid > ? AND (${cols.model} IS NOT NULL OR ${cols.dimensions} IS NOT NULL)
             ORDER BY rowid LIMIT ?`,
            [BigInt(afterDocRowid), BigInt(DOCUMENT_BATCH)],
          );
          if (rows.length > 0) {
            db.run(
              `UPDATE documents SET ${cols.model} = NULL, ${cols.dimensions} = NULL
               WHERE rowid IN (SELECT value FROM json_each(?))`,
              [JSON.stringify(rows.map((row) => row.rowid))],
            );
            afterDocRowid = rows[rows.length - 1]?.rowid ?? afterDocRowid;
            schedule();
            return;
          }
          phase = "passages";
        }
        const rows = db.all<{ seq: number }>(
          `SELECT seq FROM passages
           WHERE seq > ? AND ${cols.embedding} IS NOT NULL
           ORDER BY seq LIMIT ?`,
          [BigInt(afterPassageSeq), BigInt(PASSAGE_BATCH)],
        );
        if (rows.length > 0) {
          db.run(
            `UPDATE passages SET ${cols.embedding} = NULL
             WHERE seq IN (SELECT value FROM json_each(?))`,
            [JSON.stringify(rows.map((row) => row.seq))],
          );
          afterPassageSeq = rows[rows.length - 1]?.seq ?? afterPassageSeq;
          schedule();
          return;
        }
        clearDrainSlot(slot);
      } catch (error) {
        if (!closed) reportError(error);
      }
    };

    schedule();
  }

  return {
    start,
    cancel,
    close() {
      closed = true;
      cancel();
    },
  };
}
