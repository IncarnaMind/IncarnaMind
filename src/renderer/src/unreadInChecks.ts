import type * as Y from "yjs";
import type { UnreadFile, UnreadReason } from "../../core/api";
import { checkSearchedNarrowerThanAll } from "../../shared/claimChecks";
import { checkUnreadOf } from "../../shared/unreadFiles";
import type { ShownClaim } from "./editor/claimChecks";
import type { NoteState } from "./noteState";

/** Of the checks of these sentences, those that looked in a scope narrower than all Documents: a Folder, a Tag, or Documents the User picked. */
export function requestsOf(claims: readonly ShownClaim[], narrowerThanAll = false): string[] {
  const looked = narrowerThanAll
    ? claims.filter(({ check }) => checkSearchedNarrowerThanAll(check.scope))
    : claims;
  return [...new Set(looked.flatMap(({ check }) => check.request || []))];
}

/** The Documents these sentences' results rest on: a new version of one makes the result out of date. */
export const restOn = (claims: readonly ShownClaim[]): string[] => [
  ...new Set(claims.flatMap(({ check }) => check.versions.map(({ documentId }) => documentId))),
];

const SAVED_SINCE: ReadonlySet<UnreadReason> = new Set([
  "changed",
  "changed-held",
  "changed-online",
]);

/** A file that was read cleanly with only parts (e.g. a hidden sheet) left out never turns the Check button amber. */
const isReadableParts = (file: UnreadFile): boolean =>
  file.reason === "parts" && file.partial === true;

/**
 * The files that keep a Note amber: those a narrower check couldn't read (excluding files that were
 * read cleanly with only unread parts left out), and in any scope one that was saved since its
 * text was read, where a result rests on that older text.
 */
export const keepAmber = (
  all: readonly UnreadFile[],
  narrow: readonly UnreadFile[],
  sources: ReadonlySet<string>,
): UnreadFile[] => {
  const ids = new Set(narrow.filter((file) => !isReadableParts(file)).map(({ id }) => id));
  const isOlder = ({ reason, documentId }: UnreadFile) =>
    SAVED_SINCE.has(reason) && documentId !== null && sources.has(documentId);
  return all.filter((file) => ids.has(file.id) || isOlder(file));
};

/** The files the checks of these sentences couldn't read, and of them those that keep it amber. */
export function unreadInChecks(doc: Y.Doc, claims: readonly ShownClaim[]) {
  const unread = checkUnreadOf(doc, requestsOf(claims));
  if (unread.length === 0) return { unread, narrowUnread: unread };
  const narrow = checkUnreadOf(doc, requestsOf(claims, true));
  return { unread, narrowUnread: keepAmber(unread, narrow, new Set(restOn(claims))) };
}

/**
 * The files the check card's unread line names: only those that keep the Note amber, or every
 * file its checks couldn't read when they don't.
 */
export function unreadForCard(
  all: readonly UnreadFile[],
  narrow: readonly UnreadFile[],
  state: NoteState | null,
): readonly UnreadFile[] {
  return state?.unreadMatters === true ? narrow : all;
}
