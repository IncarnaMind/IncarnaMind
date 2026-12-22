import type { Database } from "../storage";

/**
 * Two storage slots for Document search vectors (#2879): the active slot answers searches while
 * the other slot builds a new model's vectors, then one pointer flip switches between them.
 */
export type EmbeddingSlot = 0 | 1;

export const otherSlot = (slot: EmbeddingSlot): EmbeddingSlot => (slot === 0 ? 1 : 0);

export const parseEmbeddingSlot = (value: unknown): EmbeddingSlot => (value === 1 ? 1 : 0);

export const parseOptionalSlot = (value: unknown): EmbeddingSlot | null =>
  value === 0 ? 0 : value === 1 ? 1 : null;

export interface SlotColumns {
  readonly embedding: "embedding" | "embedding_b";
  readonly model: "embedding_model" | "embedding_model_b";
  readonly dimensions: "embedding_dimensions" | "embedding_dimensions_b";
}

export const SLOT_COLUMNS: Readonly<Record<EmbeddingSlot, SlotColumns>> = {
  0: {
    embedding: "embedding",
    model: "embedding_model",
    dimensions: "embedding_dimensions",
  },
  1: {
    embedding: "embedding_b",
    model: "embedding_model_b",
    dimensions: "embedding_dimensions_b",
  },
};

/**
 * Of these Passages, those with no vector from `modelId` in `slot`: only keyword search can rank
 * them.
 */
export function keywordOnlyPassages(
  db: Database,
  seqs: readonly number[],
  modelId: string,
  slot: EmbeddingSlot = 0,
): Set<number> {
  if (seqs.length === 0) return new Set();
  const { embedding, model } = SLOT_COLUMNS[slot];
  return new Set(
    db
      .all<{ seq: number }>(
        `SELECT p.seq FROM passages p JOIN documents d ON d.id = p.document_id
         WHERE p.seq IN (SELECT value FROM json_each(?))
           AND (p.${embedding} IS NULL OR d.${model} IS NOT ?)`,
        [JSON.stringify(seqs), modelId],
      )
      .map((row) => row.seq),
  );
}
