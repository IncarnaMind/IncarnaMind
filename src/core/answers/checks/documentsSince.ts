import { restsOn } from "../../../shared/claimChecks";
import { versionsWithLibrary } from "../../../shared/libraryFacts";
import { mindScopeIn } from "../../../shared/mindScope";
import { addedCouldChange, newerCouldChange } from "../../../shared/outOfDate";
import { readsOtherwise, stillRecording } from "../../../shared/readAlike";
import { oneFolderOf } from "../../../shared/searchScope";
import type { ClaimCheckAttributes } from "../../api";
import type { JoinedDocument } from "../../documents/joinedAfter";
import { type LibraryLists, libraryVersion } from "../../library/lists";
import type { MindContent } from "../../mindContent";
import { checkedSentences } from "./sentences";
import { readingOf } from "./standing";
import type { MindCheckScope } from "./verify";

export interface DocumentsSinceOptions {
  content: Pick<MindContent, "read" | "readSettings">;
  mindFolder(mindId: string): string | null;
  mindTitle?(mindId: string): string;
  /** Each live Document's version now, for which checks need a re-check. */
  documentVersions(): ReadonlyMap<string, string>;
  /** The Library's lists on this Note's side of the Folder walls (#2525). */
  libraryLists?(mindId: string | null): LibraryLists;
  scopeOf(mindId: string, allDocuments: boolean): MindCheckScope;
  documents: {
    /** See `joinedAfter`, of the Documents with Passages to search (null: of all). */
    joinedAfter(
      documentIds: readonly string[] | null,
      since: string,
      folderId: string | null,
    ): JoinedDocument[];
    /** Those of `others` that share a text with a Document, as a new draft of a file does (#5011). */
    sharing(documentId: string, others: readonly string[]): string[];
  };
}

/** The Documents a check's scope gained since it was made, or whose newer version came since. */
export interface SinceCheck {
  added: string[];
  changed: string[];
}

const restedOn = (check: ClaimCheckAttributes): Set<string> =>
  new Set(
    [...restsOn(check), ...(check.readDocuments ?? [])].flatMap(({ documentId }) =>
      documentId === null ? [] : [documentId],
    ),
  );

/**
 * The checks of a Note or a file that Documents could change since, and which: one that found
 * nothing, by any Document added or changed (#993); one with evidence, by a Document added that may
 * be the newer version of what it rests on. A result its own Document's change put out of date is
 * asked again as it is, so it isn't among them.
 */
export const createDocumentsSince =
  (options: DocumentsSinceOptions) =>
  (mindId: string): Map<string, SinceCheck> => {
    const versions = versionsWithLibrary(
      options.documentVersions(),
      options.libraryLists ? libraryVersion(options.libraryLists(mindId)) : null,
    );
    const folderId = options.mindFolder(mindId);
    const scope = options.content.readSettings(mindId, mindScopeIn);
    const title = options.mindTitle?.(mindId) ?? "";
    const changeable = options.content.read(mindId, (blocks) => {
      const reading = readingOf(blocks, { versions, folderId, scope, reach: null, title });
      return checkedSentences(blocks).flatMap((marked) => {
        const { check } = marked;
        const shown = reading.ofMarked(marked, check);
        if (addedCouldChange(check, shown)) return [{ check, backed: false }];
        return newerCouldChange(check, shown) ? [{ check, backed: true }] : [];
      });
    });
    const found = new Map<string, SinceCheck>();
    const since = changeable.map(({ check }) => check.checkedAt).sort()[0];
    if (since === undefined) return found;
    const joined = new Map<boolean, JoinedDocument[]>();
    const joinedIn = (widened: boolean) => {
      const cached = joined.get(widened);
      if (cached !== undefined) return cached;
      const { check } = options.scopeOf(mindId, widened);
      const known = options.documents.joinedAfter(
        check.scope.documentIds,
        since,
        widened
          ? null
          : check.marked.chosen
            ? oneFolderOf(check.marked.chosen)
            : check.marked.folderId,
      );
      joined.set(widened, known);
      return known;
    };
    const rested = new Set(
      changeable.flatMap(({ check, backed }) => (backed ? [...restedOn(check)] : [])),
    );
    const near = new Map<string, readonly string[]>();
    const nearTo = (documentId: string) => {
      const cached = near.get(documentId);
      if (cached !== undefined) return cached;
      const others = [...rested].filter((id) => id !== documentId);
      const known = others.length === 0 ? [] : options.documents.sharing(documentId, others);
      near.set(documentId, known);
      return known;
    };
    for (const { check, backed } of changeable) {
      const read = new Map(check.versions.map((each) => [each.documentId, each.contentHash]));
      const documents = joinedIn(check.scope.widened);
      const added = documents.filter(({ joinedAt }) => joinedAt > check.checkedAt);
      const on = backed ? restedOn(check) : null;
      const of: SinceCheck = {
        added: added
          .filter(({ id }) => on === null || nearTo(id).some((each) => on.has(each)))
          .map(({ id }) => id),
        changed: on
          ? []
          : documents
              .filter(
                ({ id, joinedAt, versionSince }) =>
                  joinedAt <= check.checkedAt &&
                  versionSince > check.checkedAt &&
                  !stillRecording(versions, id) &&
                  (!read.has(id) || readsOtherwise(versions, id, read.get(id) ?? "")),
              )
              .map(({ id }) => id),
      };
      if (of.added.length + of.changed.length > 0) found.set(check.id, of);
    }
    return found;
  };
