import type { LiveDocument } from "../../shared/citations";
import type { Citation, NoteCitation } from "../api";

interface PreviewCacheState {
  stamp: string;
  raw: string;
  result: { reply: string; citations: NoteCitation[] } | null;
}

const cacheStates = new WeakMap<Map<string, Citation | null>, PreviewCacheState>();

export function previewScopeStamp(
  scopeIds: readonly string[],
  liveDocuments: readonly LiveDocument[],
): string {
  const byId = new Map<string, LiveDocument>();
  for (const doc of liveDocuments) byId.set(doc.id, doc);
  const sorted = [...scopeIds].sort();
  const parts = new Array<string>(sorted.length);
  for (let i = 0; i < sorted.length; i++) {
    const id = sorted[i] as string;
    const live = byId.get(id);
    parts[i] = live
      ? `${id}\u0000${live.contentHash}\u0000${live.name ?? ""}\u0000${live.title ?? ""}`
      : id;
  }
  return parts.join("\u0001");
}

export function syncPreviewCache(
  cache: Map<string, Citation | null>,
  stamp: string,
  raw: string,
  notCited: (passageId: string) => boolean,
): { reply: string; citations: NoteCitation[] } | null {
  const prev = cacheStates.get(cache);
  if (prev && prev.stamp === stamp) {
    if (
      prev.result !== null &&
      prev.raw === raw &&
      prev.result.citations.every(
        (each) => !each.citation.passageId || !notCited(each.citation.passageId),
      )
    ) {
      return prev.result;
    }
    for (const [key, entry] of cache) {
      if (entry?.passageId && notCited(entry.passageId)) cache.delete(key);
    }
    return null;
  }
  cache.clear();
  cacheStates.set(cache, { stamp, raw: "", result: null });
  return null;
}

export function rememberPreviewResult(
  cache: Map<string, Citation | null>,
  stamp: string,
  raw: string,
  result: { reply: string; citations: NoteCitation[] },
): void {
  cacheStates.set(cache, { stamp, raw, result });
}
