import { restsOn } from "../../../shared/claimChecks";
import { versionsWithLibrary } from "../../../shared/libraryFacts";
import { mindScopeIn } from "../../../shared/mindScope";
import { addedCouldChange, newerCouldChange } from "../../../shared/outOfDate";
import { readsOtherwise, stillRecording } from "../../../shared/readAlike";
import type { ClaimCheckAttributes } from "../../api";
import type { JoinedDocument } from "../../documents/joinedAfter";
import { keywordTerms } from "../../documents/keywords";
import type { PicturesRead } from "../../documents/pictures/readSince";
import type { SharedTexts } from "../../documents/sharedTexts";
import { type LibraryLists, libraryVersion } from "../../library/lists";
import type { MindContent } from "../../mindContent";
import { matchingTerms } from "../citing";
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
      folderIds: readonly string[],
    ): JoinedDocument[];
    /** What was read from the pictures of those Documents (null: of all) after `since`. */
    picturesReadSince(documentIds: readonly string[] | null, since: string): PicturesRead[];
    /** For each Document, those of `others` that share its text, as a new draft of a file does (#5011). */
    sharingAmong(documentIds: readonly string[], others: readonly string[]): SharedTexts;
    sharingAmongInSlices(
      documentIds: readonly string[],
      others: readonly string[],
    ): Promise<SharedTexts>;
  };
}

/**
 * The Documents a check's scope gained since it was made, whose newer version came since, or whose
 * pictures were read since and hold words of its sentence.
 */
export interface SinceCheck {
  added: string[];
  changed: string[];
  pictures: string[];
}

export type DocumentsSince = ReturnType<typeof createDocumentsSince>;

const restedOn = (check: ClaimCheckAttributes): Set<string> =>
  new Set(
    [...restsOn(check), ...(check.readDocuments ?? [])].flatMap(({ documentId }) =>
      documentId === null ? [] : [documentId],
    ),
  );

/** Whether words read from a picture hold half of what a sentence is searched by. */
function speakOf(words: string, sentence: string): boolean {
  const terms = keywordTerms(sentence);
  return terms.length > 0 && matchingTerms(terms, words).length >= terms.length / 2;
}

/**
 * The checks of a Note or a file that Documents could change since, and which: one that found
 * nothing, by any Document added or changed (#993), or by a picture read since (#5038); one with evidence, by a Document added that may
 * be the newer version of what it rests on. A result its own Document's change put out of date is
 * asked again as it is, so it isn't among them.
 */
export function createDocumentsSince(options: DocumentsSinceOptions) {
  const askedOf = (mindId: string) => {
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
    const since = changeable.map(({ check }) => check.checkedAt).sort()[0] ?? "";
    const joined = new Map<boolean, JoinedDocument[]>();
    const joinedIn = (widened: boolean) => {
      const cached = joined.get(widened);
      if (cached !== undefined) return cached;
      const { check } = options.scopeOf(mindId, widened);
      const { chosen, folderId } = check.marked;
      const searched = chosen ? chosen.folderIds : folderId === null ? [] : [folderId];
      const known = options.documents.joinedAfter(
        check.scope.documentIds,
        since,
        widened ? [] : searched,
      );
      joined.set(widened, known);
      return known;
    };
    const pictures = new Map<boolean, PicturesRead[]>();
    const picturesIn = (widened: boolean) => {
      const cached = pictures.get(widened);
      if (cached !== undefined) return cached;
      const { documentIds } = options.scopeOf(mindId, widened).check.scope;
      const read = options.documents.picturesReadSince(documentIds, since);
      pictures.set(widened, read);
      return read;
    };
    const rested = new Set<string>();
    const newer = new Set<string>();
    for (const { check, backed } of changeable) {
      if (!backed) continue;
      for (const id of restedOn(check)) rested.add(id);
      for (const { id, joinedAt } of joinedIn(check.scope.widened)) {
        if (joinedAt > check.checkedAt) newer.add(id);
      }
    }
    return { versions, changeable, joinedIn, picturesIn, rested: [...rested], newer: [...newer] };
  };

  const found = (
    { versions, changeable, joinedIn, picturesIn }: ReturnType<typeof askedOf>,
    sharing: SharedTexts,
  ): Map<string, SinceCheck> => {
    const since = new Map<string, SinceCheck>();
    for (const { check, backed } of changeable) {
      const read = new Map(check.versions.map((each) => [each.documentId, each.contentHash]));
      const documents = joinedIn(check.scope.widened);
      const added = documents.filter(({ joinedAt }) => joinedAt > check.checkedAt);
      const on = backed ? restedOn(check) : null;
      const of: SinceCheck = {
        added: added
          .filter(({ id }) => on === null || [...on].some((each) => sharing.get(id)?.has(each)))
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
        pictures: [],
      };
      if (!backed) {
        const later = new Set([...of.added, ...of.changed]);
        const read = picturesIn(check.scope.widened).filter(
          ({ documentId, readAt, text }) =>
            readAt > check.checkedAt && !later.has(documentId) && speakOf(text, check.text),
        );
        of.pictures = [...new Set(read.map(({ documentId }) => documentId))];
      }
      if (of.added.length + of.changed.length + of.pictures.length > 0) since.set(check.id, of);
    }
    return since;
  };

  return {
    now(mindId: string): Map<string, SinceCheck> {
      const asked = askedOf(mindId);
      return found(asked, options.documents.sharingAmong(asked.newer, asked.rested));
    },

    /** The same, giving way to other work: a Library's many new Documents take a while to compare. */
    async inSlices(mindId: string): Promise<Map<string, SinceCheck>> {
      const asked = askedOf(mindId);
      return found(asked, await options.documents.sharingAmongInSlices(asked.newer, asked.rested));
    },
  };
}
