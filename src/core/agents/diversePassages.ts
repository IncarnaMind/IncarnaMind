/**
 * Selects up to `limit` searched Passages: the best-ranked Passage from each of the top two
 * matching Documents, then the best Document's next-ranked Passage (or the second Document's when
 * the best Document has only one) so top-two Documents keep their neighbour, and only then a third
 * Document or remaining Passages in rank order (#4322).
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
  const seen = new Set<P>();
  const take = (item: P | undefined): void => {
    if (item === undefined || seen.has(item) || picked.length >= limit) return;
    seen.add(item);
    picked.push(item);
  };
  take(queues[0]?.[0]);
  take(queues[1]?.[0]);
  take(queues[0]?.[1]);
  take(queues[1]?.[1]);
  for (const bucket of queues.slice(2)) take(bucket[0]);
  for (const passage of sorted) take(passage);
  return picked;
}
