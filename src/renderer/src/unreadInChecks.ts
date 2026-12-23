import type * as Y from "yjs";
import type { UnreadFile } from "../../core/api";
import { checkSearchedNarrowerThanAll } from "../../shared/claimChecks";
import { checkUnreadOf } from "../../shared/unreadFiles";
import type { ShownClaim } from "./editor/claimChecks";
import type { NoteState } from "./noteState";

/** The checks that looked in a scope narrower than all Documents: a Folder, a Tag, or Documents the User picked. */
function narrowRequestsOf(claims: readonly ShownClaim[]): string[] {
  return [
    ...new Set(
      claims
        .filter((claim) => checkSearchedNarrowerThanAll(claim.check.scope))
        .map((claim) => claim.check.request)
        .filter((request) => request !== ""),
    ),
  ];
}

/** The files the checks of these sentences couldn't read, and those of the narrower ones. */
export function unreadInChecks(doc: Y.Doc, claims: readonly ShownClaim[]) {
  const requests = new Set(claims.flatMap(({ check }) => check.request || []));
  return {
    unread: checkUnreadOf(doc, requests),
    narrowUnread: checkUnreadOf(doc, narrowRequestsOf(claims)),
  };
}

/**
 * The files the check card's unread line names: only those that keep the Note amber, or every
 * file its checks couldn't read when they don't (D261).
 */
export function unreadForCard(
  all: readonly UnreadFile[],
  narrow: readonly UnreadFile[],
  state: NoteState | null,
): readonly UnreadFile[] {
  return state?.unreadMatters === true ? narrow : all;
}
