import type * as Y from "yjs";
import { checkReachOf, checkReadOf } from "../../shared/checkRead";
import type { ExtraReadRef, WallGate } from "./wallGate";

export interface CachedOutsideWall {
  readonly blockedRefs: readonly ExtraReadRef[];
  readonly outsideUnknown: boolean;
}

const outsideWallCache = new WeakMap<WallGate, Map<string, CachedOutsideWall>>();

/**
 * Evaluates a check request's shared read/reach Document list against `gate` once per request
 * per record build so 400 marks sharing a 1,000-Document reach set pay O(1,000) instead of O(400k).
 */
export function cachedOutsideForRequest(
  doc: Y.Doc | null | undefined,
  request: string,
  gate: WallGate,
): CachedOutsideWall {
  let byReq = outsideWallCache.get(gate);
  if (!byReq) {
    byReq = new Map();
    outsideWallCache.set(gate, byReq);
  }
  const hit = byReq.get(request);
  if (hit) return hit;
  const reportedReadIds = checkReadOf(doc, request);
  const standingReachIds = reportedReadIds === null ? checkReachOf(doc, request) : null;
  const blockedRefs: ExtraReadRef[] = [];
  for (const id of reportedReadIds ?? standingReachIds ?? []) {
    const out = gate.checkId(id);
    if (out.walledFolder !== null || out.outsideReach || out.goneUnderWall) {
      blockedRefs.push({ id });
    }
  }
  const entry: CachedOutsideWall = {
    blockedRefs,
    outsideUnknown: reportedReadIds === null && (gate.restrictedReach || standingReachIds === null),
  };
  byReq.set(request, entry);
  return entry;
}
