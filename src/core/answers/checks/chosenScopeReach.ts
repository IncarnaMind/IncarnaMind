import { isUserLibraryCheck } from "../../../shared/claimChecks";
import type { MessageKey, MessageParams } from "../../../shared/i18n";
import { mindScopeIn } from "../../../shared/mindScope";
import type { SentenceRow } from "../../../shared/workbookNotFound";
import type { ClaimCheckAttributes, ClaimCheckScope, SearchScope } from "../../api";
import type { EvidenceScope } from "../../documents/evidence";
import type { MindContent } from "../../mindContent";
import { readsWithin, type Searched } from "./judgedOutside";
import type { NoDocuments } from "./verify";

export type ChosenScopeCovered = (chosen: SearchScope) => boolean;

/** Chosen Documents dropped from a Note's Search scope because they were deleted or walled (#4292). */
export interface OmittedChosenDocuments {
  deleted: number;
  walled: number;
}

/**
 * Whether every live Document a check mark's chosen Search scope actually searched lies within
 * `reach` (#4275, #4292). A deleted or walled Document in `chosen.documentIds` was never searched,
 * so it does not mask verdicts made from the remaining reachable Documents; an empty or unresolved
 * chosen scope still stays outside reach.
 */
export function isChosenScopeWithinReach(
  _chosen: SearchScope,
  resolvedIds: readonly string[] | null,
  reach: ReadonlySet<string>,
): boolean {
  if (resolvedIds === null || resolvedIds.length === 0) return false;
  return resolvedIds.every((id) => reach.has(id));
}

/** Counts Documents named in `chosen.documentIds` that were dropped as deleted or walled (#4292). */
export function classifyOmittedChosenDocuments(
  chosen: SearchScope | null,
  resolvedIds: readonly string[] | null,
  liveDocumentIds: ReadonlySet<string>,
  walledOutsideNote: (documentId: string) => boolean,
): OmittedChosenDocuments {
  if (!chosen || chosen.documentIds.length === 0) return { deleted: 0, walled: 0 };
  const resolved = new Set(resolvedIds ?? []);
  let deleted = 0;
  let walled = 0;
  for (const id of chosen.documentIds) {
    if (resolved.has(id)) continue;
    if (!liveDocumentIds.has(id)) deleted += 1;
    else if (walledOutsideNote(id)) walled += 1;
  }
  return { deleted, walled };
}

/** Builds `chosenScopeWithin` and `chosenScopeOmitted` for `createAgentAccess` (#4275, #4292). */
export function chosenScopeAccess(
  content: Pick<MindContent, "readSettings">,
  resolveScope: (scope: SearchScope, mindId: string) => readonly string[] | null,
  documents: { ids(filter: { ids: string[] }): string[] },
  wall: {
    walledFolder(mindId: string): string | null;
    walledDocument(documentId: string): string | null;
  },
): {
  chosenScopeWithin(mindId: string, chosen: SearchScope, reach: ReadonlySet<string>): boolean;
  chosenScopeOmitted(mindId: string): OmittedChosenDocuments;
} {
  return {
    chosenScopeWithin: (mindId, chosen, reach) =>
      isChosenScopeWithinReach(chosen, resolveScope(chosen, mindId), reach),
    chosenScopeOmitted: (mindId) => {
      const chosen = content.readSettings(mindId, mindScopeIn);
      if (!chosen || chosen.documentIds.length === 0) return { deleted: 0, walled: 0 };
      const liveIds = new Set(documents.ids({ ids: chosen.documentIds }));
      const ownWall = wall.walledFolder(mindId);
      return classifyOmittedChosenDocuments(chosen, resolveScope(chosen, mindId), liveIds, (id) => {
        const docWall = wall.walledDocument(id);
        return docWall !== null && docWall !== ownWall;
      });
    },
  };
}

/**
 * A check mark's scope in the User's chosen Search scope: `searched` without the chosen Documents it
 * couldn't search, deleted, walled, blank or not read yet, so no record names them as searched
 * (#4292). `resolved`: what the chosen scope resolves to now; null for every Document.
 */
export function chosenMark(
  folderId: string | null,
  chosen: SearchScope,
  resolved: readonly string[] | null,
  searchable: Searched,
): ClaimCheckScope {
  const mark = { folderId, widened: false, chosen };
  if (chosen.documentIds.length === 0) return mark;
  const inScope = resolved === null ? null : new Set(resolved);
  const named = chosen.documentIds.filter((id) => inScope === null || inScope.has(id));
  const read = new Set(searchable(named));
  const documentIds = chosen.documentIds.filter((id) => read.has(id));
  if (documentIds.length === chosen.documentIds.length) return mark;
  return { ...mark, searched: { ...chosen, documentIds } };
}

/** Plain line telling the AI that chosen Documents in a Note's Search scope weren't searched (#4292). */
export function omittedChosenNotices(
  omitted: OmittedChosenDocuments | undefined,
  t: (key: MessageKey, params?: MessageParams) => string,
  allGone: boolean,
): string[] {
  if (!omitted || (omitted.deleted === 0 && omitted.walled === 0)) return [];
  return [t(allGone ? "agents.check.chosenOmitted.all" : "agents.check.chosenOmitted")];
}

/** Whether a check mark's scope lies beyond an outside agent's reach (#4275, #4292). */
export function isMarkScopeBeyondReach(
  scope: ClaimCheckScope,
  userLibrary: boolean,
  chosenCovered?: ChosenScopeCovered,
): boolean {
  const subset = scope.chosen ?? scope.searched;
  return scope.widened || userLibrary || (subset != null && !(chosenCovered?.(subset) ?? false));
}

/** Picks `theUsers` for a User-made check mark and `theAgents` for one inside `reach` (#4275). */
export function markReaderFor<T>(
  check: ClaimCheckAttributes,
  reach: ReadonlySet<string> | null,
  resolveScope: ((scope: SearchScope, mindId?: string | null) => string[] | null) | undefined,
  mindId: string,
  theUsers: T,
  theAgents: T,
): T {
  const chosenCovered: ChosenScopeCovered | undefined = reach
    ? (c) => isChosenScopeWithinReach(c, resolveScope?.(c, mindId) ?? null, reach)
    : undefined;
  return isMarkScopeBeyondReach(check.scope, isUserLibraryCheck(check), chosenCovered)
    ? theUsers
    : theAgents;
}

/**
 * Admits a Note check's Documents for an outside agent with `reach` (#4275, #4292).
 * A Note in no Folder with no chosen scope checks against everything the AI was given.
 */
export function admitReachDocuments<
  TCheck extends { scope: EvidenceScope; marked: ClaimCheckScope },
>(
  check: TCheck,
  reach: ReadonlySet<string>,
  searched: Searched,
  allDocuments = false,
):
  | { ok: true; documentIds: Set<string>; check: TCheck }
  | { ok: false; reason: "beyond-reach" | "no-documents" } {
  const { scope, marked } = check;
  if (!allDocuments && marked.folderId === null && !marked.chosen && !marked.widened) {
    const all = [...searched(scope.documentIds)];
    const admitted = all.filter((id) => reach.has(id));
    if (admitted.length === 0) return { ok: false, reason: "no-documents" };
    const nextMarked: ClaimCheckScope =
      admitted.length < all.length
        ? { ...marked, searched: { folderIds: [], tagIds: [], documentIds: admitted } }
        : marked;
    return {
      ok: true,
      documentIds: new Set(admitted),
      check: { ...check, scope: { ...scope, documentIds: admitted }, marked: nextMarked },
    };
  }
  const admitted = readsWithin(scope, reach, searched, Boolean(marked.chosen));
  if (admitted === null) {
    return {
      ok: false,
      reason: !allDocuments && marked.widened ? "no-documents" : "beyond-reach",
    };
  }
  return {
    ok: true,
    documentIds: new Set(admitted),
    check: { ...check, scope: { ...scope, documentIds: admitted } },
  };
}

type EmptyCheck = { scope: EvidenceScope; marked: ClaimCheckScope };

/** A Note's chosen Search scope reaches past what the AI may read. */
export type BeyondReach = { kind: "beyond-reach" };

/** Why a Check is refused before it starts: nothing to search, or a scope past reach. */
export type ScopeRefusal = NoDocuments | BeyondReach;

/**
 * Why a run with `reach` would search no Document of this check, as `admitReachDocuments` refuses
 * it, told before any request is spent (#4292); null when it would search one, or refuse otherwise.
 * A Note in no Folder is refused here for a chosen scope beyond reach too, since the run it would
 * start could mark nothing.
 */
export function emptyInReach(
  found: { empty: NoDocuments | null; check: EmptyCheck; folderId: string | null },
  reach: ReadonlySet<string> | undefined,
  searched: Searched,
  allDocuments: boolean,
  documents: { unsearchable(documentIds: readonly string[]): { reading: number } },
): ScopeRefusal | null {
  const { empty, check, folderId } = found;
  if (empty || reach === undefined) return empty;
  const admitted = admitReachDocuments(check, reach, searched, allDocuments);
  if (admitted.ok) return null;
  if (admitted.reason === "beyond-reach") {
    // `reach` holds only searchable Documents, so a chosen one not read yet doesn't count here.
    const past = searched(check.scope.documentIds).some((id) => !reach.has(id));
    return folderId === null && check.marked.chosen && past ? { kind: "beyond-reach" } : null;
  }
  const wanted = check.scope.documentIds;
  const inReach = [...reach].filter((id) => wanted === null || wanted.includes(id));
  const none: NoDocuments = { kind: "no-documents", folderId };
  return documents.unsearchable(inReach).reading > 0 ? { ...none, unsearchable: "reading" } : none;
}

/**
 * Admits a Note check's scope for an outside agent with `reach` (#4275, #4292).
 * Returns the narrowed Document ids and check scope to search, or the `NotAskedReason` to refuse with.
 */
export function admitOutsideCheckDocuments<
  TCheck extends { scope: EvidenceScope; marked: ClaimCheckScope },
>(
  found: TCheck,
  reach: ReadonlySet<string>,
  searched: Searched,
  sent: { widened: ReadonlySet<unknown>; userOwned: ReadonlySet<unknown> },
):
  | { ok: true; documentIds: Set<string>; check: TCheck }
  | { ok: false; reason: "beyond-reach" | "no-documents" } {
  if (sent.widened.size > 0 || sent.userOwned.size > 0)
    return { ok: false, reason: "beyond-reach" };
  if (found.marked.widened) return { ok: false, reason: "no-documents" };
  return admitReachDocuments(found, reach, searched, false);
}

/** Told as not checked when the mark's scope lies beyond the agent's reach (#4275). */
export function toldCheckRow(
  item: { scope: ClaimCheckScope; userLibrary?: true; row: SentenceRow | null },
  chosenCovered?: ChosenScopeCovered,
): SentenceRow | null {
  return isMarkScopeBeyondReach(item.scope, item.userLibrary === true, chosenCovered)
    ? "toCheck"
    : item.row;
}

export interface CountedCheckSummary {
  supported?: number;
  needLook?: number;
  notFound?: number;
  notChecked?: number;
  canBeCited?: number;
  ownViews?: number;
  worksOut?: number;
}

interface CountedItem {
  scope: ClaimCheckScope;
  userLibrary?: true;
  leftOut?: true;
  row: SentenceRow | null;
}

/** What of a Note's check record its counts are made from: its page's card counts the same places (#4138). */
export interface CountedRecord<TItem extends CountedItem = CountedItem> {
  sentences: readonly TItem[];
  notChecked?: number;
  unlisted?: { supported: number; look: number };
}

/** Counts a Note's check record rows as an outside agent may be told (#4275), omitting empty rows (#4138). */
export function countNoteCheckRows(
  { sentences, notChecked: unmarked = 0, unlisted }: CountedRecord,
  chosenCovered?: ChosenScopeCovered,
): CountedCheckSummary {
  const counted = (row: SentenceRow) =>
    sentences.filter((item) => toldCheckRow(item, chosenCovered) === row).length;
  const supported = counted("supported") + (unlisted?.supported ?? 0);
  const needLook = counted("look") + (unlisted?.look ?? 0);
  const notFound = counted("notFound");
  const notChecked = counted("toCheck") + counted("cantCheck") + unmarked;
  const canBeCited = counted("notYetCited");
  const ownViews = counted("ownViews");
  const worksOut = counted("worksOut");
  return {
    ...(supported > 0 && { supported }),
    ...(needLook > 0 && { needLook }),
    ...(notFound > 0 && { notFound }),
    ...(notChecked > 0 && { notChecked }),
    ...(canBeCited > 0 && { canBeCited }),
    ...(ownViews > 0 && { ownViews }),
    ...(worksOut > 0 && { worksOut }),
  };
}

/** Whether a sentence overlaps any User-made Library check mark (#2525, #4275). */
export function sentenceHasUserLibraryMark(
  marks: readonly { element: unknown; from: number; to: number; check: ClaimCheckAttributes }[],
  sentence: { element: unknown; from: number; to: number },
): boolean {
  return marks.some(
    (mark) =>
      mark.element === sentence.element &&
      mark.from < sentence.to &&
      mark.to > sentence.from &&
      isUserLibraryCheck(mark.check),
  );
}

/** Builds the check-end counts and needing-a-look list as an outside agent may be told (#4275). */
export function summarizeCheckEnd<
  TItem extends CountedItem & {
    text: string;
    result: string;
    verdictWord?: TVerdict;
  },
  TVerdict extends string = NonNullable<TItem["verdictWord"]>,
>(
  record: CountedRecord<TItem>,
  chosenCovered: ChosenScopeCovered | undefined,
  firstWords: (text: string) => string,
  claimResultOf: (result: TItem["result"]) => TVerdict,
  lookListed: number,
) {
  const look = record.sentences.flatMap((item, at) =>
    !item.leftOut && toldCheckRow(item, chosenCovered) === "look"
      ? [
          {
            n: at + 1,
            words: firstWords(item.text),
            result: item.verdictWord ?? claimResultOf(item.result),
          },
        ]
      : [],
  );
  const toLook = look.slice(0, lookListed);
  const counts = countNoteCheckRows(record, chosenCovered);
  const toLookMore = (counts.needLook ?? 0) - toLook.length;
  return {
    counts,
    toLook,
    ...(toLookMore > 0 && { toLookMore }),
  };
}
