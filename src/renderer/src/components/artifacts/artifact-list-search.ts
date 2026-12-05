// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { AiOutput } from "../../../../core/api";
import { matchName, queryWords } from "../../matcher";
import { artifactName, type TranslateFn } from "./artifact-display-labels";

/** Pasted queries above this are clamped so filtering never runs on unbounded input. */
export const ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES = 2 * 1024;

const utf8Encoder = new TextEncoder();

export function clampArtifactListSearchQuery(
  rawQuery: string,
  maxBytes = ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES,
): string {
  return rawQuery.length <= maxBytes + 1 ? rawQuery : rawQuery.slice(0, maxBytes + 1);
}

export function activeArtifactListSearchQuery(
  rawQuery: string,
  maxBytes = ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES,
): string | null {
  if (rawQuery.length > maxBytes || utf8Encoder.encode(rawQuery).byteLength > maxBytes) {
    return null;
  }
  return rawQuery.trim() || null;
}

export function filterArtifactsBySearchQuery(
  items: readonly AiOutput[],
  query: string,
  t: TranslateFn,
): readonly AiOutput[] {
  const active = activeArtifactListSearchQuery(query);
  if (active === null) return items;
  const words = queryWords(active);
  const lowered = active.toLowerCase();
  return items.filter((item) => {
    const name = artifactName(item, t);
    if (words.length > 0 && matchName(words, name) !== null) return true;
    return name.toLowerCase().includes(lowered);
  });
}
