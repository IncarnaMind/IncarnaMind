import type { LiveDocument } from "../../shared/citations";
import type { Citation, NoteCitation } from "../api";
import {
  extractCitationTokens,
  type InlineScanOptions,
  type SentenceRef,
  sentenceRefKey,
} from "./inlineCitations";
import type {
  PassageCiteResolve,
  PassageHandleInfo,
  PassagePlace,
  PassageTextSnapshot,
} from "./passageCites";

interface CachedCodeSpan {
  allow: boolean;
  passageId: string | null;
  notCitedBlocked?: boolean;
}

interface PreviewCacheState {
  stamp: string;
  raw: string;
  result: { reply: string; citations: NoteCitation[] } | null;
  codeSpans: Map<string, CachedCodeSpan>;
}

const cacheStates = new WeakMap<Map<string, Citation | null>, PreviewCacheState>();

export function previewScopeStamp(
  scopeIds: readonly string[],
  liveDocuments: readonly LiveDocument[],
  issuedVersion = 0,
): string {
  const byId = new Map<string, LiveDocument>();
  for (const doc of liveDocuments) byId.set(doc.id, doc);
  const sorted = [...scopeIds].sort();
  const parts = new Array<string>(sorted.length + 1);
  for (let i = 0; i < sorted.length; i++) {
    const id = sorted[i] as string;
    const live = byId.get(id);
    parts[i] = live
      ? `${id}\u0000${live.contentHash}\u0000${live.name ?? ""}\u0000${live.title ?? ""}\u0000${live.notCited ? "1" : "0"}`
      : id;
  }
  parts[sorted.length] = `v:${issuedVersion}`;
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
    let notCitedShrank = false;
    for (const [key, entry] of prev.codeSpans) {
      if (entry.notCitedBlocked && entry.passageId && !notCited(entry.passageId)) {
        prev.codeSpans.delete(key);
        cache.delete(key);
        notCitedShrank = true;
      }
    }
    if (
      !notCitedShrank &&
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
    for (const [key, entry] of prev.codeSpans) {
      if (entry.passageId && !entry.notCitedBlocked && notCited(entry.passageId)) {
        prev.codeSpans.delete(key);
      }
    }
    return null;
  }
  cache.clear();
  cacheStates.set(cache, { stamp, raw: "", result: null, codeSpans: new Map() });
  return null;
}

export function rememberPreviewResult(
  cache: Map<string, Citation | null>,
  stamp: string,
  raw: string,
  result: { reply: string; citations: NoteCitation[] },
): void {
  const prev = cacheStates.get(cache);
  cacheStates.set(cache, {
    stamp,
    raw,
    result,
    codeSpans: prev && prev.stamp === stamp ? prev.codeSpans : new Map(),
  });
}

export function appendPreviewMintedCitations(
  rewritten: string,
  citations: NoteCitation[],
  cache: Map<string, Citation | null> | undefined,
  resolveMinted: (tokens: readonly string[]) => Array<{ citation: Citation | null }>,
): void {
  const seenMinted = new Set<string>();
  const mintedTokens = extractCitationTokens(rewritten).filter((tok) => /^[a-z0-9]{8}$/.test(tok));
  if (mintedTokens.length === 0) return;
  const uncached = mintedTokens.filter((tok) => !cache?.has(`minted:${tok}`));
  if (uncached.length > 0) {
    const checked = resolveMinted(uncached);
    uncached.forEach((tok, idx) => {
      cache?.set(`minted:${tok}`, checked[idx]?.citation ?? null);
    });
  }
  for (const tok of mintedTokens) {
    if (seenMinted.has(tok)) continue;
    seenMinted.add(tok);
    const cached = cache
      ? (cache.get(`minted:${tok}`) ?? null)
      : (resolveMinted([tok])[0]?.citation ?? null);
    if (cached !== null) {
      citations.push({
        token: tok,
        documentName: cached.documentName,
        quote: cached.quote,
        citation: cached,
      });
    }
  }
}

export interface CodeSpanOwnershipDeps {
  pairingId: string;
  inScope: ReadonlySet<string>;
  resolveHandle: (ref: SentenceRef) => PassageCiteResolve;
  handledPassage: (
    looked: Extract<PassageCiteResolve, { status: "ok" }>,
  ) => { passageId: string } | "changed" | null;
  passageCites: {
    inspectNumber: (
      pairingId: string,
      passageNumber: number,
      passageOf: (id: string, place?: PassagePlace) => PassageTextSnapshot | null,
    ) => PassageHandleInfo | null;
    inspectHandle: (
      pairingId: string,
      handle: string,
      passageOf: (id: string, place?: PassagePlace) => PassageTextSnapshot | null,
    ) => PassageHandleInfo | null;
    ownsExactShortHandle: (
      pairingId: string,
      passageNumber: number,
      index: number,
      check: string,
    ) => boolean;
  };
  snapshot: (id: string, place?: PassagePlace) => PassageTextSnapshot | null;
  findPassageInScope: (passageId: string) => { passageId: string } | null;
  isNotCitedPlace: (passageId: string, place?: PassagePlace) => boolean;
  notCited: (passageId: string) => boolean;
  previewCache?: Map<string, Citation | null>;
}

/**
 * Shared ownership predicate for inline code spans (#4380, #4383): allows live given handles,
 * handles whose in-scope Passage changed, out-of-range/wrong-check refs on a live in-scope Passage
 * given to this pairing, and live in-scope Passage quote refs. Remembers answers in `previewCache`
 * across streaming previews, or in a per-call map for writes.
 */
function codeSpanMapOf(cache: Map<string, Citation | null>): Map<string, CachedCodeSpan> {
  let state = cacheStates.get(cache);
  if (!state) {
    state = { stamp: "", raw: "", result: null, codeSpans: new Map() };
    cacheStates.set(cache, state);
  }
  return state.codeSpans;
}

export function buildCodeSpanScanOptions(deps: CodeSpanOwnershipDeps): InlineScanOptions {
  const shared = deps.previewCache ? codeSpanMapOf(deps.previewCache) : null;
  const local = shared ? null : new Map<string, boolean>();
  const changedInScope = (passageId: string, place?: PassagePlace): CachedCodeSpan => {
    if (!place || !deps.inScope.has(place.documentId)) return { allow: false, passageId: null };
    if (deps.isNotCitedPlace(passageId, place)) {
      return { allow: false, passageId, notCitedBlocked: true };
    }
    return { allow: true, passageId };
  };
  const checkHandle = (ref: SentenceRef): CachedCodeSpan => {
    const looked = deps.resolveHandle(ref);
    if (looked.status === "ok") {
      const found = deps.handledPassage(looked);
      if (found === "changed") return changedInScope(looked.passageId, looked.place);
      if (found === null) return { allow: false, passageId: null };
      if (deps.isNotCitedPlace(found.passageId, looked.place)) {
        return { allow: false, passageId: found.passageId, notCitedBlocked: true };
      }
      return { allow: true, passageId: found.passageId };
    }
    if (looked.status === "changed") return changedInScope(looked.passageId, looked.place);
    // A short handle counts as given only when its exact check letters were issued to this pairing
    // (#4383): wrong-letter examples on a held passage number stay literal code.
    if (ref.passageNumber !== undefined) {
      if (
        !ref.check ||
        !deps.passageCites.ownsExactShortHandle(
          deps.pairingId,
          ref.passageNumber,
          ref.index,
          ref.check,
        )
      ) {
        return { allow: false, passageId: null };
      }
      const inspected = deps.passageCites.inspectNumber(
        deps.pairingId,
        ref.passageNumber,
        deps.snapshot,
      );
      if (!inspected) return { allow: false, passageId: null };
      const passage = deps.findPassageInScope(inspected.passageId);
      if (!passage) return { allow: false, passageId: null };
      if (deps.isNotCitedPlace(passage.passageId, inspected.place)) {
        return { allow: false, passageId: passage.passageId, notCitedBlocked: true };
      }
      return { allow: true, passageId: passage.passageId };
    }
    const inspected = deps.passageCites.inspectHandle(deps.pairingId, ref.handle, deps.snapshot);
    if (!inspected) return { allow: false, passageId: null };
    const passage = deps.findPassageInScope(inspected.passageId);
    if (!passage) return { allow: false, passageId: null };
    if (deps.isNotCitedPlace(passage.passageId, inspected.place)) {
      return { allow: false, passageId: passage.passageId, notCitedBlocked: true };
    }
    return { allow: true, passageId: passage.passageId };
  };
  return {
    isGivenCodeSpanHandle: (ref) => {
      const key = `sent:${sentenceRefKey(ref)}`;
      if (shared) {
        const hit = shared.get(key);
        if (hit !== undefined) return hit.allow;
        const computed = checkHandle(ref);
        shared.set(key, computed);
        return computed.allow;
      }
      const hit = local?.get(key);
      if (hit !== undefined) return hit;
      const allow = checkHandle(ref).allow;
      local?.set(key, allow);
      return allow;
    },
    isGivenCodeSpanPassage: (ref) => {
      const key = `passage-ref:${ref}`;
      if (shared) {
        const hit = shared.get(key);
        if (hit !== undefined) return hit.allow;
        const passage = deps.findPassageInScope(ref);
        if (!passage) {
          shared.set(key, { allow: false, passageId: null });
          return false;
        }
        if (deps.notCited(passage.passageId)) {
          shared.set(key, { allow: false, passageId: passage.passageId, notCitedBlocked: true });
          return false;
        }
        shared.set(key, { allow: true, passageId: passage.passageId });
        return true;
      }
      const hit = local?.get(key);
      if (hit !== undefined) return hit;
      const passage = deps.findPassageInScope(ref);
      const ok = passage !== null && !deps.notCited(passage.passageId);
      local?.set(key, ok);
      return ok;
    },
  };
}
