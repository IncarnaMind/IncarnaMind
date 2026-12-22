/**
 * Coordinates dual-slot Document embedding, switch rebuild progress, completion flips, and
 * background draining of retired slots (#2879).
 */
import type { DocumentStatus, SearchMode } from "../api";
import {
  type EmbeddingSwitchEvent,
  EmbeddingUnavailableError,
  type SearchEmbedder,
} from "../embedding/active";
import { InvalidInputError } from "../errors";
import type { Database } from "../storage";
import type { EmbeddingQueue } from "./embedding";
import { SLOT_COLUMNS } from "./embeddingSlots";
import { createSlotDrainer } from "./slotDrain";
import type { VectorIndex } from "./vectors";

export interface EmbeddingCoordinatorDeps {
  db: Database;
  model: SearchEmbedder;
  vectors: VectorIndex;
  embedding: EmbeddingQueue;
  reembedding: Set<string>;
  setStatus(id: string, status: DocumentStatus): void;
  announce(id: string): void;
  isPaused(documentId: string): boolean;
  onReady?: (id: string) => void;
  onRebuildProgress?: () => void;
  isClosed(): boolean;
  reportError(error: unknown): void;
}

export function createEmbeddingCoordinator(deps: EmbeddingCoordinatorDeps) {
  const { db, model, vectors, embedding, reembedding, setStatus, announce, isPaused, reportError } =
    deps;
  const switchFailed = new Set<string>();

  const embeddingProgress = (): { total: number; done: number } => {
    const slot = model.buildSlot ?? model.activeSlot ?? 0;
    const cols = SLOT_COLUMNS[slot];
    const targetId = model.buildId ?? model.id;
    const switching = model.isSwitching?.() === true;
    const row = db.get<{ total: number; done: number | null }>(
      `SELECT count(*) AS total,
         sum(
           status = 'ready'
           AND ${cols.model} IS ?
           AND NOT EXISTS (
             SELECT 1 FROM passages p
             WHERE p.document_id = d.id AND p.deleted_at IS NULL AND p.${cols.embedding} IS NULL
           )
         ) AS done
       FROM documents d
       WHERE d.deleted_at IS NULL AND d.status IN ('ready', 'embedding', 'waiting-for-model')${
         switching
           ? ` AND d.id NOT IN (SELECT value FROM json_each(?))
             AND NOT EXISTS (SELECT 1 FROM linked_folders l
                             WHERE l.id = d.linked_folder_id AND l.paused = 1 AND l.deleted_at IS NULL)`
           : ""
       }`,
      switching ? [targetId, JSON.stringify([...switchFailed])] : [targetId],
    );
    return { total: Number(row?.total ?? 0), done: Number(row?.done ?? 0) };
  };

  const isFinished = () => {
    const { total, done } = embeddingProgress();
    return done >= total;
  };

  /** Lets the new model answer searches once every Document it can embed is done, and says whether it does now. */
  const finishSwitch = async (): Promise<boolean> => {
    if (deps.isClosed() || !model.isSwitching?.() || !isFinished()) return false;
    const nothingToSearch = () =>
      !db.get(
        `SELECT 1 FROM documents
         WHERE deleted_at IS NULL AND status IN ('ready', 'embedding', 'waiting-for-model') LIMIT 1`,
      );
    try {
      return (
        (await model.completeSwitch?.(() => !deps.isClosed() && isFinished(), nothingToSearch)) ===
        true
      );
    } catch (error) {
      reportError(error);
      return false;
    }
  };

  const onRebuildProgress = () => {
    if (deps.isClosed()) return;
    if (model.isSwitching?.() && isFinished()) {
      void finishSwitch().then((flipped) => {
        if (!flipped && !deps.isClosed()) deps.onRebuildProgress?.();
      });
      return;
    }
    deps.onRebuildProgress?.();
  };

  const onSwitchDocumentFailed = (documentId: string) => {
    if (deps.isClosed() || !model.isSwitching?.()) return;
    switchFailed.add(documentId);
    onRebuildProgress();
  };

  const slotDrainer = createSlotDrainer({
    db,
    readDrainSlot: () => model.drainSlot?.() ?? null,
    clearDrainSlot: (slot) => model.clearDrainSlot?.(slot),
    reportError,
  });

  function readyDocuments(filter: string, ids: string[]): string[] {
    const readied = db.transaction(() => {
      const rows = db.all<{ id: string }>(
        `SELECT id FROM documents
         WHERE deleted_at IS NULL AND status IN ('embedding', 'waiting-for-model')${filter}
         ORDER BY created_at, rowid`,
        ids,
      );
      for (const { id } of rows) setStatus(id, "ready");
      return rows.map((row) => row.id);
    });
    for (const id of readied) {
      try {
        deps.onReady?.(id);
      } catch (error) {
        reportError(error);
      }
    }
    return readied;
  }

  function embedWithCurrentModel(thorough = false, only?: readonly string[]): string[] {
    const filter = only === undefined ? "" : " AND id IN (SELECT value FROM json_each(?))";
    const ids = only === undefined ? [] : [JSON.stringify(only)];
    if (!model.enabled()) return readyDocuments(filter, ids);
    if (model.isSwitching?.()) {
      if (only !== undefined) {
        for (const id of only) switchFailed.delete(id);
      }
      const cols = SLOT_COLUMNS[model.buildSlot ?? model.activeSlot ?? 0];
      const targetId = model.buildId ?? model.id;
      const readied = readyDocuments(filter, ids);
      const pending = db
        .all<{ id: string }>(
          `SELECT d.id FROM documents d
           WHERE d.deleted_at IS NULL AND d.status = 'ready'
             AND (d.${cols.model} IS NOT ?
                  OR EXISTS (SELECT 1 FROM passages p WHERE p.document_id = d.id
                             AND p.deleted_at IS NULL AND p.${cols.embedding} IS NULL))
             ${only === undefined ? "" : "AND d.id IN (SELECT value FROM json_each(?))"}
           ORDER BY d.created_at, d.rowid`,
          [targetId, ...ids],
        )
        .filter((row) => !isPaused(row.id) && !switchFailed.has(row.id));
      if (model.isReady()) {
        for (const { id } of pending) embedding.enqueue(id);
      } else if (pending.length > 0) {
        model.ensure();
      }
      if (only === undefined && pending.length === 0) onRebuildProgress();
      return readied;
    }
    const cols = SLOT_COLUMNS[model.activeSlot ?? 0];
    const ready = model.isReady();
    const changed = db.transaction(() => {
      const rows = db.all<{ id: string; status: string }>(
        `SELECT d.id, d.status FROM documents d
         WHERE d.deleted_at IS NULL AND d.status IN ('ready', 'embedding', 'waiting-for-model')
           AND (d.status <> 'ready' OR d.${cols.model} IS NOT ?${
             thorough
               ? ` OR EXISTS (SELECT 1 FROM passages p WHERE p.document_id = d.id
                     AND p.deleted_at IS NULL AND p.${cols.embedding} IS NULL)`
               : ""
           })
           ${only === undefined ? "" : "AND d.id IN (SELECT value FROM json_each(?))"}
         ORDER BY d.created_at, d.rowid`,
        [model.id, ...ids],
      );
      for (const row of rows) reembedding.add(row.id);
      const target = ready ? "embedding" : "waiting-for-model";
      return rows.filter((row) => {
        if (row.status === target) return false;
        setStatus(row.id, target);
        return true;
      });
    });
    if (thorough && only === undefined) model.fullScanDone?.();
    if (ready) {
      const embeddingRows = db.all<{ id: string }>(
        `SELECT id FROM documents WHERE deleted_at IS NULL AND status = 'embedding'
         ORDER BY created_at, rowid`,
      );
      for (const { id } of embeddingRows) embedding.enqueue(id);
    } else if (
      db.get("SELECT 1 FROM documents WHERE deleted_at IS NULL AND status = 'waiting-for-model'")
    ) {
      model.ensure();
    }
    return changed.map((row) => row.id);
  }

  function handleSwitch(kind?: EmbeddingSwitchEvent): void {
    switchFailed.clear();
    if (kind === "start-switch") {
      slotDrainer.cancel();
      embedding.restart();
      const cols = SLOT_COLUMNS[model.buildSlot ?? model.activeSlot ?? 0];
      db.run(
        `UPDATE documents SET ${cols.model} = NULL, ${cols.dimensions} = NULL
         WHERE ${cols.model} IS NOT NULL OR ${cols.dimensions} IS NOT NULL`,
      );
      for (const id of embedWithCurrentModel(true)) announce(id);
      return;
    }
    if (kind === "cancel-switch") {
      embedding.restart();
      slotDrainer.start();
      for (const id of embedWithCurrentModel(true)) if (!embedding.isEmbedding(id)) announce(id);
      return;
    }
    embedding.restart();
    vectors.reset();
    slotDrainer.start();
    for (const id of embedWithCurrentModel(true)) if (!embedding.isEmbedding(id)) announce(id);
  }

  return {
    embeddingProgress,
    finishSwitch,
    onRebuildProgress,
    onSwitchDocumentFailed,
    embedWithCurrentModel,
    start() {
      embedWithCurrentModel(model.isSwitching?.() === true || model.fullScanOwed?.() === true);
      slotDrainer.start();
      model.onReady(() => embedding.resumeWaiting());
      model.onSwitch(handleSwitch);
    },
    close() {
      slotDrainer.close();
    },
  };
}

/**
 * Embeds a search query against the currently active model; if the active slot or model flips
 * while embedding, discards the stale vector and retries once against the new model (or returns
 * null when `retryOnFlip` is false or the flip repeats) so vectors from two models are never mixed.
 */
export async function embedQueryVector(
  model: SearchEmbedder,
  query: string,
  mode: SearchMode,
  isClosed: () => boolean,
  background = false,
  retryOnFlip = true,
): Promise<Float32Array | null> {
  if (isClosed()) return null;
  const unavailable = () => {
    if (mode === "vector") throw model.notReadyError();
    return null;
  };
  const snapshot = () => `${model.enabled() ? 1 : 0}\0${model.activeSlot ?? 0}\0${model.id}`;
  const embedOnce = async (): Promise<
    { kind: "ok"; vector: Float32Array | null } | { kind: "flipped" }
  > => {
    if (isClosed()) return { kind: "ok", vector: null };
    const before = snapshot();
    if (!model.enabled()) {
      if (mode === "vector") throw new InvalidInputError({ key: "error.provider.embeddingsOff" });
      return { kind: "ok", vector: null };
    }
    if (!(await (model.loadForQuery ? model.loadForQuery() : model.load()))) {
      if (isClosed()) return { kind: "ok", vector: null };
      return snapshot() !== before ? { kind: "flipped" } : { kind: "ok", vector: unavailable() };
    }
    if (isClosed()) return { kind: "ok", vector: null };
    try {
      const vector = await model.embedQuery(query, background);
      if (isClosed()) return { kind: "ok", vector: null };
      return snapshot() !== before ? { kind: "flipped" } : { kind: "ok", vector };
    } catch (error) {
      if (isClosed()) return { kind: "ok", vector: null };
      if (snapshot() !== before) return { kind: "flipped" };
      if (error instanceof EmbeddingUnavailableError) return { kind: "ok", vector: unavailable() };
      if (mode === "vector") throw error;
      console.error(error);
      return { kind: "ok", vector: null };
    }
  };
  const first = await embedOnce();
  if (first.kind === "ok") return first.vector;
  if (isClosed()) return null;
  if (!retryOnFlip) return mode === "vector" ? unavailable() : null;
  const second = await embedOnce();
  if (isClosed()) return null;
  return second.kind === "ok" ? second.vector : mode === "vector" ? unavailable() : null;
}
