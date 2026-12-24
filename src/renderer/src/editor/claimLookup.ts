import type { ShownClaim } from "./claimChecks";

/** Whether claims are sorted and non-overlapping, so lookups can halve instead of scanning every claim (#3943). */
export function claimsDisjoint(claims: readonly ShownClaim[]): boolean {
  for (let i = 1; i < claims.length; i++) {
    const prev = claims[i - 1];
    const curr = claims[i];
    if (prev && curr && prev.to > curr.from) return false;
  }
  return true;
}

/** Where sorted claims stop being `before`. */
function firstNot(claims: readonly ShownClaim[], before: (claim: ShownClaim) => boolean): number {
  let low = 0;
  let high = claims.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const each = claims[mid];
    if (each && before(each)) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function claimOverlapping(
  claims: readonly ShownClaim[],
  disjoint: boolean,
  from: number,
  to: number,
): ShownClaim | null {
  if (claims.length === 0) return null;
  if (!disjoint) return claims.find((each) => each.from < to && each.to > from) ?? null;
  const low = firstNot(claims, (each) => each.to <= from);
  const hit = claims[low];
  return hit && hit.from < to && hit.to > from ? hit : null;
}

export function claimsWithin(
  claims: readonly ShownClaim[],
  disjoint: boolean,
  from: number,
  to: number,
): ShownClaim[] {
  if (claims.length === 0) return [];
  if (!disjoint) return claims.filter((claim) => claim.from >= from && claim.to <= to);
  const low = firstNot(claims, (each) => each.from < from);
  const found: ShownClaim[] = [];
  for (let i = low; i < claims.length; i++) {
    const each = claims[i];
    if (!each || each.from > to) break;
    if (each.to <= to) found.push(each);
  }
  return found;
}

export function chartClaimAt(
  claims: readonly ShownClaim[],
  disjoint: boolean,
  from: number,
): ShownClaim | null {
  if (!disjoint)
    return claims.find((claim) => claim.kind === "chart" && claim.from === from) ?? null;
  const low = firstNot(claims, (each) => each.from < from);
  for (let i = low; i < claims.length; i++) {
    const each = claims[i];
    if (!each || each.from > from) break;
    if (each.kind === "chart") return each;
  }
  return null;
}
