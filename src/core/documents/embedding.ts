/**
 * Embeds Documents' Passages with the active or building embedding model, one Document after
 * another: the built-in model one Passage at a time (ADR-0009), an API provider in batches.
 *
 * On first turn-on or for new Documents in steady state, status goes "embedding" -> "ready" (or
 * "waiting-for-model" while the model can't be used) and each vector is added to `VectorIndex`.
 *
 * During a switch rebuild (#2879), Documents stay "ready", vectors are written only to the
 * inactive `buildSlot` (leaving `activeSlot` and `VectorIndex` untouched), and progress is
 * reported through `onRebuildProgress`.
 */
import { EmbeddingUnavailableError, type SearchEmbedder } from "../embedding/active";
import type { Database } from "../storage";
import { type EmbeddingSlot, SLOT_COLUMNS } from "./embeddingSlots";
import { encodeVector, type VectorIndex } from "./vectors";

/** Progress reaches the UI at most this often per Document. */
const PROGRESS_INTERVAL_MS = 500;
const yieldTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export interface EmbeddingQueueOptions {
  db: Database;
  now: () => string;
  model: SearchEmbedder;
  vectors: VectorIndex;
  announce(documentId: string): void;
  onReady?: (documentId: string) => void;
  onEmbedded?: (documentId: string, ms: number | null) => void;
  /** Called during a switch rebuild after a Document finishes its `buildSlot` Passages. */
  onRebuildProgress?: () => void;
  /** Called during a switch rebuild when one Document fails on its own (not a model-wide outage). */
  onSwitchDocumentFailed?: (documentId: string) => void;
  /** Called when the model recovers during a switch rebuild so unfinished Documents re-queue. */
  onResumeSwitch?: () => void;
  isPaused?: (documentId: string) => boolean;
  reportError?: (error: unknown) => void;
}

export interface EmbeddingQueue {
  enqueue(documentId: string): boolean;
  isEmbedding(documentId: string): boolean;
  isIdle(): boolean;
  hold(held: boolean): void;
  resumeWaiting(): void;
  restart(): void;
  close(): void;
}

type Outcome = "done" | "skipped" | "model-unavailable";

interface DocumentState {
  status: string;
  name: string;
  embedding_model: string | null;
  embedding_dimensions: number | null;
}

export function createEmbeddingQueue(options: EmbeddingQueueOptions): EmbeddingQueue {
  const { db, now, model, vectors, announce } = options;
  const reportError = options.reportError ?? ((error) => console.error(error));
  const queue: string[] = [];
  let running = false;
  let closed = false;
  let held = false;
  let current: string | undefined;
  let generation = 0;

  const switching = () => model.isSwitching?.() === true;
  const targetSlot = (): EmbeddingSlot => model.buildSlot ?? model.activeSlot ?? 0;
  const targetModelId = () => model.buildId ?? model.id;

  const stateOf = (id: string, slot: EmbeddingSlot) => {
    const cols = SLOT_COLUMNS[slot];
    return db.get<DocumentState>(
      `SELECT status, name, ${cols.model} AS embedding_model, ${cols.dimensions} AS embedding_dimensions
       FROM documents WHERE id = ? AND deleted_at IS NULL`,
      [id],
    );
  };

  const setStatus = (id: string, status: string, from: string) =>
    db.run("UPDATE documents SET status = ?, updated_at = ? WHERE id = ? AND status = ?", [
      status,
      now(),
      id,
      from,
    ]);

  const unembedded = (id: string, slot: EmbeddingSlot) => {
    const cols = SLOT_COLUMNS[slot];
    return (
      db.get(
        `SELECT 1 FROM passages
         WHERE document_id = ? AND deleted_at IS NULL AND ${cols.embedding} IS NULL LIMIT 1`,
        [id],
      ) !== undefined
    );
  };

  function park(): void {
    queue.length = 0;
    const embedding = db.all<{ id: string }>(
      "SELECT id FROM documents WHERE deleted_at IS NULL AND status = 'embedding' ORDER BY created_at, rowid",
    );
    for (const { id } of embedding) {
      setStatus(id, "waiting-for-model", "embedding");
      announce(id);
    }
  }

  function fail(id: string, message: string): void {
    db.run(
      `UPDATE documents SET status = 'failed', failure_reason = 'processing-error',
         failure_message = ?, updated_at = ?
       WHERE id = ? AND status = 'embedding'`,
      [message, now(), id],
    );
    announce(id);
  }

  function startOver(id: string, slot: EmbeddingSlot, modelId: string, isSwitch: boolean): void {
    const cols = SLOT_COLUMNS[slot];
    db.transaction(() => {
      db.run(
        `UPDATE passages SET ${cols.embedding} = NULL
         WHERE document_id = ? AND deleted_at IS NULL AND ${cols.embedding} IS NOT NULL`,
        [id],
      );
      db.run(
        `UPDATE documents SET ${cols.model} = ?, ${cols.dimensions} = NULL, updated_at = ?
         WHERE id = ?`,
        [modelId, now(), id],
      );
    });
    if (!isSwitch) vectors.removeDocument(id);
  }

  async function embedDocument(id: string): Promise<Outcome> {
    const isSwitch = switching();
    const slot = targetSlot();
    const expected = isSwitch ? "ready" : "embedding";
    const document = stateOf(id, slot);
    if (document?.status !== expected || options.isPaused?.(id)) return "skipped";
    current = id;
    if (!isSwitch) announce(id);
    let outcome: Outcome = "skipped";
    try {
      outcome = await embedPassages(id, document, isSwitch, slot);
      return outcome;
    } finally {
      if (current === id) current = undefined;
      if (!isSwitch && outcome === "skipped" && !closed) announce(id);
    }
  }

  async function embedPassages(
    id: string,
    document: DocumentState,
    isSwitch: boolean,
    slot: EmbeddingSlot,
  ): Promise<Outcome> {
    if (!model.enabled()) return "skipped";
    const started = generation;
    const stopped = () => closed || generation !== started;
    if (!(await model.load())) return stopped() ? "skipped" : "model-unavailable";
    if (stopped()) return "skipped";
    const cols = SLOT_COLUMNS[slot];
    const modelId = targetModelId();
    const expected = isSwitch ? "ready" : "embedding";
    const begun = performance.now();
    let dimensions = document.embedding_dimensions;
    if (document.embedding_model !== modelId) {
      startOver(id, slot, modelId, isSwitch);
      dimensions = null;
    }
    const whole = dimensions === null;
    const passages = db.all<{ seq: number; text: string }>(
      `SELECT seq, text FROM passages
       WHERE document_id = ? AND deleted_at IS NULL AND ${cols.embedding} IS NULL
       ORDER BY position`,
      [id],
    );
    let announced = Date.now();
    for (let at = 0; at < passages.length; at += model.batchSize) {
      const batch = passages.slice(at, at + model.batchSize);
      let embedded: Float32Array[];
      try {
        embedded = await model.embedPassages(
          document.name,
          batch.map((passage) => passage.text),
        );
      } catch (error) {
        if (stopped()) return "skipped";
        if (error instanceof EmbeddingUnavailableError) return "model-unavailable";
        if (!isSwitch) {
          fail(id, `Embedding failed: ${error instanceof Error ? error.message : String(error)}`);
        } else {
          reportError(error);
          options.onSwitchDocumentFailed?.(id);
        }
        return "done";
      }
      if (stopped() || stateOf(id, slot)?.status !== expected || options.isPaused?.(id)) {
        return "skipped";
      }
      const size = embedded[0]?.length ?? 0;
      if (dimensions !== null && size !== dimensions) {
        const message = `The embedding model returned ${size} numbers per vector instead of ${dimensions}.`;
        if (!isSwitch) fail(id, message);
        else {
          reportError(new Error(message));
          options.onSwitchDocumentFailed?.(id);
        }
        return "done";
      }
      const stored = db.transaction(() => {
        if (dimensions === null) {
          db.run(`UPDATE documents SET ${cols.dimensions} = ? WHERE id = ?`, [BigInt(size), id]);
        }
        return batch.flatMap((passage, index) => {
          const vector = embedded[index] as Float32Array;
          const row = db.get<{ seq: number }>(
            `UPDATE passages SET ${cols.embedding} = ?
             WHERE seq = ? AND text = ? AND deleted_at IS NULL
             RETURNING seq`,
            [encodeVector(vector), BigInt(passage.seq), passage.text],
          );
          return row ? [{ seq: row.seq, vector }] : [];
        });
      });
      dimensions = size;
      if (!isSwitch) {
        for (const { seq, vector } of stored) vectors.add(id, seq, vector);
      }
      if (held) {
        if (!queue.includes(id)) queue.unshift(id);
        return "skipped";
      }
      if (!isSwitch && Date.now() - announced >= PROGRESS_INTERVAL_MS) {
        announced = Date.now();
        announce(id);
      }
      if (at + model.batchSize < passages.length) {
        await yieldTurn();
        if (stopped()) return "skipped";
      }
    }
    if (unembedded(id, slot)) {
      if (!queue.includes(id)) queue.push(id);
      return "skipped";
    }
    if (isSwitch) {
      options.onRebuildProgress?.();
      return "done";
    }
    setStatus(id, "ready", "embedding");
    if (stateOf(id, slot)?.status === "ready") {
      options.onEmbedded?.(id, whole ? performance.now() - begun : null);
      try {
        options.onReady?.(id);
      } catch (error) {
        reportError(error);
      }
    }
    announce(id);
    return "done";
  }

  const next = () => (closed || held ? undefined : queue.shift());

  async function pump(): Promise<void> {
    if (running) return;
    running = true;
    try {
      for (let id = next(); id !== undefined; id = next()) {
        if ((await embedDocument(id)) === "model-unavailable") {
          if (!closed) {
            if (switching()) queue.length = 0;
            else park();
          }
          break;
        }
        if (!closed && !held && queue.length > 0) await yieldTurn();
      }
    } catch (error) {
      if (!closed) reportError(error);
    } finally {
      running = false;
    }
    if (!closed && !held && queue.length > 0) void pump();
  }

  function enqueue(documentId: string): boolean {
    if (closed || queue.includes(documentId)) return false;
    const already = current === documentId;
    queue.push(documentId);
    void pump();
    return !already && !switching() && current === documentId;
  }

  return {
    enqueue,

    isEmbedding: (documentId) => !switching() && current === documentId,

    isIdle: () => !running && !held,

    resumeWaiting() {
      if (closed) return;
      if (switching()) {
        options.onResumeSwitch?.();
        return;
      }
      const waiting = db.all<{ id: string }>(
        `SELECT id FROM documents WHERE deleted_at IS NULL AND status = 'waiting-for-model'
         ORDER BY created_at, rowid`,
      );
      for (const { id } of waiting) {
        setStatus(id, "embedding", "waiting-for-model");
        if (!enqueue(id)) announce(id);
      }
    },

    hold(value) {
      held = value;
      if (!held && !closed) void pump();
    },

    restart() {
      generation++;
      queue.length = 0;
      current = undefined;
    },

    close() {
      closed = true;
      queue.length = 0;
    },
  };
}
