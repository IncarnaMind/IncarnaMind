export interface PreparedPreloadDelivery<R> {
  mindId: string;
  mindTitle: string;
  taskJson: string;
  plainFallbackJson: string | null;
  /** The rules that go with `taskJson`, and with `plainFallbackJson`. */
  sent: R | undefined;
  plainSent: R | undefined;
  passageDocIds: readonly string[];
  passageVersions: ReadonlyMap<string, string | undefined>;
  passageCount: number;
  delivered: boolean;
}

export function createPreparedPreloadDelivery<R>(
  mindId: string,
  task: { title: string; passages?: readonly { documentId: string }[] },
  plainFallback: { task: object; sent: R | undefined } | null,
  passageVersions: ReadonlyMap<string, string | undefined> = new Map(),
  sent?: R,
): PreparedPreloadDelivery<R> {
  return {
    mindId,
    mindTitle: task.title,
    taskJson: JSON.stringify(task),
    plainFallbackJson: plainFallback ? JSON.stringify(plainFallback.task) : null,
    sent,
    plainSent: plainFallback?.sent,
    passageDocIds: [...new Set((task.passages ?? []).map((each) => each.documentId))],
    passageVersions,
    passageCount: task.passages?.length ?? 0,
    delivered: false,
  };
}

/**
 * Revalidates live Document reach and content versions right before prompt delivery and records
 * session disclosure plus activity rows once when Passage text is sent (whether or not the AI
 * later claims the offer). Falls back to the plain no-Passages offer if any offered Document left
 * reach or changed since draw (#4213, #4253). Each delivery says which rules went with it: a
 * second attempt can send the offer a first one fell back from (#4341).
 */
export function resolvePreparedPreloadDelivery<R>(
  prepared: PreparedPreloadDelivery<R>,
  liveReach: ReadonlySet<string>,
  liveVersions: ReadonlyMap<string, string | undefined>,
  callbacks: {
    onSent(sent: R | undefined): void;
    onDisclose(docIds: readonly string[], passageCount: number): void;
  },
  record = true,
): string | null {
  if (prepared.passageDocIds.length === 0) return prepared.taskJson;
  const fresh = prepared.passageDocIds.every(
    (id) =>
      liveReach.has(id) &&
      prepared.passageVersions.has(id) &&
      liveVersions.has(id) &&
      liveVersions.get(id) === prepared.passageVersions.get(id),
  );
  if (!fresh) {
    if (record) callbacks.onSent(prepared.plainSent);
    return prepared.plainFallbackJson;
  }
  if (record) {
    callbacks.onSent(prepared.sent);
    if (!prepared.delivered) {
      prepared.delivered = true;
      callbacks.onDisclose(prepared.passageDocIds, prepared.passageCount);
    }
  }
  return prepared.taskJson;
}
