import type * as Y from "yjs";
import type { DocumentStatus, UnreadFile, UnreadReason } from "../../core/api";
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

type DocumentLike = { id: string; status?: DocumentStatus };

/**
 * Only a workbook whose sole unread part is `hiddenSheets` stays calm on the Check button; rows
 * cut at the limit, unread or damaged sheets, unsure characters/encoding, unworked formulas,
 * unknown parts, or any non-hidden part keep the button amber.
 */
export function isHiddenSheetsOnly(file: Pick<UnreadFile, "reason" | "parts">): boolean {
  if (file.reason !== "parts" || !file.parts) return false;
  const p = file.parts;
  return (
    p.hiddenSheets.length > 0 &&
    p.rowsCut.length === 0 &&
    p.sheetsNotRead.length === 0 &&
    (p.damagedSheets?.length ?? 0) === 0 &&
    (p.chartSheets?.length ?? 0) === 0 &&
    (p.notWorkedFormulas ?? 0) === 0 &&
    p.characters !== true &&
    !p.encoding &&
    (p.attachments?.length ?? 0) === 0 &&
    (p.embedded?.length ?? 0) === 0 &&
    p.hiddenText !== true &&
    p.headers !== true &&
    p.slideFooters !== true
  );
}

/** Whether a narrow-scope unread record keeps the Check button amber (evaluated before dedup). */
export function keepsCheckAmber(
  documents?: readonly DocumentLike[] | null,
): (file: Omit<UnreadFile, "id">) => boolean {
  const noTextIds = new Set(
    (documents ?? []).filter((each) => each.status === "no-text").map((each) => each.id),
  );
  return (file) =>
    !isHiddenSheetsOnly(file) || (file.documentId !== null && noTextIds.has(file.documentId));
}

/** Whether an unread record says a source a result rests on was saved since it was read. */
export const isStaleSource =
  (sources: ReadonlySet<string>) =>
  (file: Pick<UnreadFile, "reason" | "documentId">): boolean =>
    SAVED_SINCE.has(file.reason) && file.documentId !== null && sources.has(file.documentId);

/**
 * The files that keep a Note amber: those a narrower check couldn't read (excluding readable
 * workbooks whose only unread part is hidden sheets), and in any scope one that was saved since
 * its text was read, where a result rests on that older text.
 */
export const keepAmber = (
  all: readonly UnreadFile[],
  narrow: readonly UnreadFile[],
  sources: ReadonlySet<string>,
  documents?: readonly DocumentLike[] | null,
  stale: readonly UnreadFile[] = [],
): UnreadFile[] => {
  const keeps = keepsCheckAmber(documents);
  const older = isStaleSource(sources);
  const byId = new Map<string, UnreadFile>();
  for (const file of stale) {
    if (older(file)) byId.set(file.id, file);
  }
  for (const file of narrow.filter(keeps)) {
    if (!byId.has(file.id)) byId.set(file.id, file);
  }
  return all.flatMap((file) => {
    const matched = byId.get(file.id);
    if (matched) return [matched];
    return older(file) ? [file] : [];
  });
};

/** The files the checks of these sentences couldn't read, and of them those that keep it amber. */
export function unreadInChecks(
  doc: Y.Doc,
  claims: readonly ShownClaim[],
  documents?: readonly DocumentLike[] | null,
) {
  const allRequests = requestsOf(claims);
  const unread = checkUnreadOf(doc, allRequests);
  if (unread.length === 0) return { unread, narrowUnread: unread };
  const sources = new Set(restOn(claims));
  const narrow = checkUnreadOf(doc, requestsOf(claims, true), keepsCheckAmber(documents));
  const stale = checkUnreadOf(doc, allRequests, isStaleSource(sources));
  return { unread, narrowUnread: keepAmber(unread, narrow, sources, documents, stale) };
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
