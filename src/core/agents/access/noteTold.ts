import { type LiveDocument, liveDocumentOf } from "../../../shared/citations";
import { type LibrarySource, NOT_IN_A_FOLDER_ID } from "../../api";
import { citationOf } from "../citationAttributes";
import { citeTag } from "../citations";
import { type ChangeEnd, mergeReadKnown, nextWriteSeq } from "../namedNotePlaces";
import type { NamedNote, Settled } from "../proposals";
import type { AgentReach, WorkFor } from "../workings";
import type { AccessStage3 } from "./base";
import { rowsSaid } from "./changeParse";
import type { createCitationCore } from "./citationCore";
import { MAX_TOLD } from "./constants";
import type { createNotePaging } from "./notePaging";
import type { AdmittedPairing } from "./noteTypes";
import { grantedFolders, reachedFolders } from "./reach";
import type { createAccessScope } from "./scope";
import { forgetTold } from "./text";

export function createNoteTold(
  base: AccessStage3,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  notePagingMod: ReturnType<typeof createNotePaging>,
) {
  const { conversationFiles, deps, grant, t } = base;
  const { scopeOf } = scopeMod;
  const { mint } = citationCoreMod;
  const { reaches } = notePagingMod;
  const realReads = new Map<string, Set<number> | null>();
  const conversationId = grant?.kind === "conversation" ? grant.front.conversationId : undefined;
  /** Keeps the version a pairing is told of a Note, the Blocks it names and its settled version. */
  const told = (
    key: string,
    note: NamedNote,
    settled: Settled,
    update:
      | { act: "read"; readNumbers: readonly number[] | null }
      | { act: "given"; readNumbers: readonly number[] | null }
      | {
          act: "applied";
          endedAt: string | null;
          known: ReadonlySet<number>;
          movedFrom: number | null;
          rawVersion: string;
          neutralSettled: string;
        }
      | {
          act: "waiting";
          waitingRequest: string;
          waitingEnd: ChangeEnd | null;
          known: ReadonlySet<number>;
          movedFrom: number | null;
          rawVersion: string;
          neutralSettled: string;
        },
  ) => {
    const live = new Set(deps.minds().map((mind) => mind.id));
    forgetTold(deps.versions, (_, mindId) => !live.has(mindId));
    const kept = deps.versions.get(key);
    const blocks = new Map(
      note.paragraphs.map((paragraph) => [Number(paragraph.name.slice(1)), paragraph.blockId]),
    );
    const knownInfo =
      update.act === "read" || update.act === "given"
        ? mergeReadKnown({
            existing: kept,
            version: note.version,
            settled: settled.version,
            blocks,
            readNumbers: update.readNumbers,
          })
        : { known: update.known, movedFrom: update.movedFrom };
    if (update.act === "read") {
      const rk = `${key}\u0001${note.version}`;
      if (update.readNumbers === null) {
        realReads.set(rk, null);
      } else {
        const existingReal = realReads.get(rk);
        if (existingReal !== null) {
          const nextReal = existingReal ?? new Set<number>();
          for (const n of update.readNumbers) nextReal.add(n);
          realReads.set(rk, nextReal);
        }
      }
    }
    const existing = kept?.told.find((each) => each.version === note.version);
    const createdEntry = {
      version: note.version,
      settled: settled.version,
      kept: settled.kept,
      blocks,
      act: update.act,
      ...(update.act === "applied" && update.endedAt !== null && { endedAt: update.endedAt }),
      ...(update.act === "waiting" && {
        waitingRequest: update.waitingRequest,
        ...(update.waitingEnd !== null && { waitingEnd: update.waitingEnd }),
      }),
      known: knownInfo.known,
      movedFrom: knownInfo.movedFrom,
    };
    const nextTold =
      update.act === "given" && existing
        ? (kept?.told ?? []).map((each) =>
            each.version === note.version
              ? { ...each, known: knownInfo.known, movedFrom: knownInfo.movedFrom }
              : each,
          )
        : [
            ...(kept?.told ?? []).filter((each) => each.version !== note.version),
            createdEntry,
          ].slice(-MAX_TOLD);
    const nextByConv =
      conversationId !== undefined && update.act !== "given"
        ? new Map(kept?.lastCallByConversation)
        : kept?.lastCallByConversation;
    if (conversationId !== undefined && update.act !== "given" && nextByConv) {
      nextByConv.delete(conversationId);
      nextByConv.set(conversationId, createdEntry);
      if (nextByConv.size > 50) {
        const oldest = nextByConv.keys().next().value;
        if (oldest !== undefined) nextByConv.delete(oldest);
      }
    }
    deps.versions.set(key, {
      wrote:
        update.act === "read" || update.act === "given" ? (kept?.wrote ?? null) : settled.version,
      wroteRaw:
        update.act === "read" || update.act === "given"
          ? (kept?.wroteRaw ?? null)
          : update.rawVersion,
      wroteNeutral:
        update.act === "read" || update.act === "given"
          ? (kept?.wroteNeutral ?? null)
          : update.neutralSettled,
      wroteSeq:
        update.act === "read" || update.act === "given"
          ? (kept?.wroteSeq ?? 0)
          : nextWriteSeq(deps.versions, key),
      told: nextTold,
      ...(nextByConv && { lastCallByConversation: nextByConv }),
    });
  };
  /** Records a preloaded Note delivery and returns a rollback that undoes it if the turn fails (#4852). */
  const toldGiven = (
    key: string,
    note: NamedNote,
    settled: Settled,
    readNumbers: readonly number[] | null,
  ): (() => void) => {
    const prior = deps.versions.get(key)?.told.find((each) => each.version === note.version);
    const hadEntry = prior !== undefined;
    const prevKnown = prior ? (prior.known === null ? null : new Set(prior.known)) : null;
    const prevMovedFrom = prior?.movedFrom ?? null;
    const version = note.version;
    told(key, note, settled, { act: "given", readNumbers });
    return () => {
      const real = realReads.get(`${key}\u0001${version}`);
      if (real === null) return;
      const state = deps.versions.get(key);
      if (!state) return;
      const idx = state.told.findIndex((each) => each.version === version);
      if (idx < 0) return;
      const current = state.told[idx];
      if (!current) return;
      if (real !== undefined && real.size > 0) {
        const restoredKnown =
          hadEntry && prevKnown === null
            ? null
            : new Set<number>([
                ...(prevKnown ?? []),
                ...[...real].filter((n) => current.blocks.has(n)),
              ]);
        const nextTold = state.told.map((each, i) =>
          i === idx ? { ...each, known: restoredKnown, movedFrom: prevMovedFrom } : each,
        );
        deps.versions.set(key, { ...state, told: nextTold });
        return;
      }
      if (!hadEntry) {
        if (current.act !== "given") return;
        const nextTold = state.told.filter((_, i) => i !== idx);
        if (
          nextTold.length === 0 &&
          state.wrote === null &&
          (state.lastCallByConversation?.size ?? 0) === 0
        ) {
          deps.versions.delete(key);
        } else {
          deps.versions.set(key, { ...state, told: nextTold });
        }
        return;
      }
      const nextTold = state.told.map((each, i) =>
        i === idx ? { ...each, known: prevKnown, movedFrom: prevMovedFrom } : each,
      );
      deps.versions.set(key, { ...state, told: nextTold });
    };
  };
  /** Whether the pairing reaches a Citation's Document, as `namedWords` reads it. */
  const reachesIn =
    (inScope: ReadonlySet<string>, live: readonly LiveDocument[]) =>
    (attributes: Record<string, unknown>) => {
      const kept = citationOf(attributes);
      return inScope.has(liveDocumentOf(kept, live)?.id ?? kept.documentId);
    };
  /**
   * How an agent reads a Note by name: each Citation of its Folders that was found as its
   * token, to keep or cite again, and the others as handles that only keep them. `cited`
   * hears the Documents.
   */
  const namedWords = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    cited: string[],
    live: readonly LiveDocument[] = deps.liveDocuments(),
  ) => ({
    citation: (attributes: Record<string, unknown>) => {
      const kept = citationOf(attributes);
      // A Document deleted and added again is its Citations' source, as read_mind names it: the
      // token is of its Passage that holds the quote.
      const documentId = liveDocumentOf(kept, live)?.id ?? kept.documentId;
      if (!inScope.has(documentId) || kept.check !== "found" || kept.passageId === "") return null;
      if (conversationFiles) {
        cited.push(documentId);
        return null;
      }
      const replacement =
        documentId === kept.documentId
          ? null
          : deps
              .passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER)
              .find((passage) => kept.quote !== "" && passage.text.includes(kept.quote));
      if (replacement === undefined) return null;
      const citation = replacement
        ? {
            ...kept,
            documentId,
            passageId: replacement.passageId,
            documentName: replacement.documentName,
            contentHash: replacement.contentHash,
          }
        : kept;
      cited.push(documentId);
      return citeTag(mint(pairing, citation).token);
    },
    waiting: t("agents.mind.waiting"),
    busy: t("agents.mind.busy"),
    yours: t("agents.mind.yours"),
    yoursRemoved: t("agents.mind.yoursRemoved"),
    table: (rows: number) => t("agents.mind.table", { rows: rowsSaid(rows, t) }),
    untitledTab: (number: number) => t("noteTabs.defaultTitle", { n: number }),
  });
  /** Everything the pairing may read now: its Documents, its Folders and the Notes there it reaches. */
  const reachOf = (pairing: AdmittedPairing) => {
    let minds: Set<string> | null = null;
    const reached = reachedFolders(deps, pairing);
    return {
      documentIds: new Set(scopeOf(pairing, undefined)),
      folderIds: new Set([...reached].filter((id) => id !== NOT_IN_A_FOLDER_ID)),
      unfiled: reached.has(NOT_IN_A_FOLDER_ID),
      get mindIds(): Set<string> {
        minds ??= new Set(
          deps
            .minds()
            .filter((mind) => reaches(pairing, mind, reached))
            .map((mind) => mind.id),
        );
        return minds;
      },
    };
  };
  /**
   * What a figure is worked out over for the pairing: its Documents, and the Library's lists of
   * those, its Folders and the other Notes it reaches, named as its Folders are (#3363).
   */
  const workFor = (pairing: AdmittedPairing): WorkFor => {
    const reach = reachOf(pairing);
    return {
      pairingId: pairing.id,
      documentIds: reach.documentIds,
      lists(checking) {
        const read: AgentReach = {
          documentIds: [...reach.documentIds],
          folderIds: [...reach.folderIds],
          mindIds: [...reach.mindIds].filter((id) => id !== checking),
        };
        // Named as the User granted them: a Folder inside one is part of it.
        const granted = grantedFolders(deps, pairing);
        const names = [
          ...deps
            .folders()
            .filter((folder) => granted.includes(folder.id))
            .map((folder) => folder.name),
          ...(reach.unfiled ? [t("library.unsorted")] : []),
        ];
        const source: LibrarySource = {
          kind: "scope",
          name: names[0] ?? "",
          more: Math.max(0, names.length - 1),
        };
        return {
          lists: deps.libraryLists({ ...read, source }),
          read,
          version: checking === null ? null : deps.libraryVersion(checking),
        };
      },
    };
  };
  return { told, toldGiven, reachesIn, namedWords, reachOf, workFor };
}
