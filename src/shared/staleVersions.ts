import type { ClaimCheckBasis } from "../core/api";
import type { ClaimCheckNow, RecheckReason } from "./claimChecks";
import { GRANT_LIBRARY_FACTS, LIBRARY_FACTS, readLibraryVersion } from "./libraryFacts";
import {
  citesProperty,
  isNotCited,
  type Quoted,
  quotedReadsOtherwise,
  readsOtherwise,
  stillRecording,
} from "./readAlike";
import { rewordedSince } from "./restated";

interface StaleHow {
  quoted: boolean;
  fromAnswer: boolean;
  grantLibrary: boolean;
  /** When the result was given, as far as it is known. */
  checkedAt: string | undefined;
}

/**
 * Why a result read at `versions` needs checking again with the Documents as they are now; null
 * when none it depends on changed. `relied`: what it rests on, which it can't do without; `quoted`:
 * whether its quotes are all it says, so nothing it looked for could be in what a meeting adds.
 */
export function staleVersions(
  versions: ClaimCheckBasis["versions"],
  relied: () => readonly (Quoted & { documentId: string | null })[],
  now: Pick<ClaimCheckNow, "versions" | "reach">,
  { quoted, fromAnswer, grantLibrary, checkedAt = "" }: StaleHow,
): RecheckReason | null {
  const known = now.versions;
  if (!known) return null;
  const sources = relied();
  const restsOnIds = new Set(sources.map((each) => each.documentId));
  const useGrantLibrary =
    now.reach != null &&
    grantLibrary &&
    versions.some((version) => version.documentId === GRANT_LIBRARY_FACTS);
  for (const version of versions) {
    if (version.documentId === GRANT_LIBRARY_FACTS) {
      if (useGrantLibrary) {
        const current = known.get(LIBRARY_FACTS);
        if (current !== undefined && current !== version.contentHash) return "library";
      }
      continue;
    }
    // The Library's own lists a check counted (#2525) are no Document: they are compared once
    // their version now is known.
    if (version.documentId === LIBRARY_FACTS) {
      if (useGrantLibrary) continue;
      const current = known.get(LIBRARY_FACTS);
      if (current !== undefined && current !== version.contentHash) return "library";
      continue;
    }
    // A fact of the Library as an earlier check kept it can't be compared now.
    if (readLibraryVersion(version.documentId)) return "library";
    const current = known.get(version.documentId);
    // A Document only read, gone, takes nothing from the result: an example's, swapped for the interface language, among them (#962).
    // A carried check relied on every Citation its Answer judged, not only the one that decided.
    if (current === undefined && (restsOnIds.has(version.documentId) || fromAnswer))
      return "document-removed";
    if (isNotCited(known, version.documentId) && (restsOnIds.has(version.documentId) || fromAnswer))
      return "document-not-cited";
    if (!readsOtherwise(known, version.documentId, version.contentHash)) continue;
    // A Transcript changes with each line said: a quote stands with its own lines, and what was
    // found nowhere is asked again once, when the Meeting has ended (#5048).
    const quotes = sources.filter(
      (each) => each.documentId === version.documentId && each.location != null,
    );
    const standing =
      quotes.every((each) => !quotedReadsOtherwise(known, each)) &&
      ((quoted && quotes.length > 0) || stillRecording(known, version.documentId));
    if (!standing) return "new-version";
  }
  if (sources.some((each) => each.documentId != null && isNotCited(known, each.documentId)))
    return "document-not-cited";
  if (sources.some((each) => citesProperty(each) && quotedReadsOtherwise(known, each)))
    return "new-version";
  // The same file, read again since, gives a quote in other words (#5198).
  if (sources.some((each) => rewordedSince(known, each, checkedAt))) return "new-version";
  return null;
}
