import type { ResolveWorkbookPassagesDeps, WorkbookPassageCandidate } from "./workbookRowPassages";

/** The part of each Passage that shows `terms`, found once. */
export function memoizedWindowOf<P extends WorkbookPassageCandidate>(
  windowFor: ResolveWorkbookPassagesDeps<P>["windowFor"],
  terms: readonly string[],
  around?: readonly string[],
): (passage: P) => ReturnType<ResolveWorkbookPassagesDeps<P>["windowFor"]> {
  const cache = new Map<P, ReturnType<ResolveWorkbookPassagesDeps<P>["windowFor"]>>();
  return (passage) => {
    let hit = cache.get(passage);
    if (!hit) {
      hit = windowFor(passage, terms, around);
      cache.set(passage, hit);
    }
    return hit;
  };
}
