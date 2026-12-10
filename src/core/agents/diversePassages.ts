/**
 * Selects up to `limit` searched Passages by taking the best-ranked match from each distinct
 * Document before taking a second Passage from any Document (#4322).
 */
export function pickDiversePassages<P extends { documentId: string; rank?: number }>(
  passages: readonly P[],
  limit: number,
): P[] {
  if (limit <= 0 || passages.length === 0) return [];
  const sorted = [...passages].sort(
    (a, b) => (a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY),
  );
  const queues: P[][] = [];
  const byDoc = new Map<string, P[]>();
  for (const passage of sorted) {
    let bucket = byDoc.get(passage.documentId);
    if (!bucket) {
      bucket = [];
      byDoc.set(passage.documentId, bucket);
      queues.push(bucket);
    }
    bucket.push(passage);
  }
  const picked: P[] = [];
  for (let round = 0; picked.length < limit; round += 1) {
    let added = false;
    for (const bucket of queues) {
      const next = bucket[round];
      if (next !== undefined) {
        picked.push(next);
        added = true;
        if (picked.length >= limit) break;
      }
    }
    if (!added) break;
  }
  return picked;
}
