import { withShownName } from "../../../shared/citations";
import { mindName } from "../../../shared/naming";
import type { ChosenScopeCovered } from "../../answers/checks/chosenScopeReach";
import type { Looking } from "../ask";
import { CITATION_TOKEN } from "../citations";
import { parseSentenceHandle } from "../inlineCitations";
import { AgentRefusedError, NotReachedError, text } from "../refusals";
import type { RequestNamed } from "../requests";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCheckTargets } from "./checkTargets";
import type { createCitationCore } from "./citationCore";
import { MAX_RECORD_READS, READ_DOCUMENTS } from "./constants";
import type { createAccessDeckCanvasTools } from "./deckCanvasTools";
import type { AgentAccess } from "./interface";
import type { createNotePaging } from "./notePaging";
import type { AdmittedPairing } from "./noteTypes";
import { deckReachedByPairing, documentsReadBy, reachedFolders } from "./reach";
import type { AgentShowInput } from "./readTypes";
import type { createAccessScope } from "./scope";

export function createAccessShow(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  notePagingMod: ReturnType<typeof createNotePaging>,
  checkTargetsMod: ReturnType<typeof createCheckTargets>,
  deckCanvasToolsMod: ReturnType<typeof createAccessDeckCanvasTools>,
) {
  const { call, deps, pairingId, t } = base;
  const { label } = callFormatMod;
  const { scopeOf } = scopeMod;
  const { checkReach, resolveLiveSentenceHandle, usable } = citationCoreMod;
  const { mindInScope } = notePagingMod;
  const { checkTargetInScope, libraryVersionOf, pressedTargetInScope } = checkTargetsMod;
  const { canvasTools } = deckCanvasToolsMod;
  /** What `show_citation` is asked to show again without a Citation (#3534), the first named. */
  const shownItem = (input: AgentShowInput | undefined) => {
    for (const kind of ["note", "file", "canvas"] as const)
      if (input?.[kind] !== undefined) return { kind, id: input[kind] };
    return null;
  };
  /**
   * Shows a Note, the check of a handed-over file's newest version, or a Canvas in front, as a
   * Citation is shown: it changes nothing, and an id the pairing doesn't reach is not found.
   */
  const showItem = ({ kind, id }: { kind: "note" | "file" | "canvas"; id: unknown }) =>
    call("show_citation", typeof id === "string" ? id : "", [READ_DOCUMENTS], (pairing) => {
      const given = text(id, kind, 200);
      if (kind === "canvas") {
        const canvas = canvasTools.reached(pairing, given);
        deps.opened({ item: { kind: "canvas", canvasId: canvas.id }, front: true });
        return {
          result: { shown: true as const, document: canvas.title, location: null },
          count: 1,
          documentIds: [],
        };
      }
      const mind =
        kind === "file"
          ? checkTargetInScope(pairing, deps.handedNote(given) ?? "")
          : mindInScope(pairing, given);
      deps.opened({ item: { kind: "mind", mindId: mind.id }, front: true });
      return {
        result: { shown: true as const, document: mindName(mind), location: null },
        count: 1,
        documentIds: [],
      };
    });
  /**
   * What a request named, as it is now: each Document and Folder that was deleted since is left
   * out, and one that exists but isn't this pairing's to read now refuses the request, as a Note
   * out of reach does, which then waits for the User to share it again.
   */
  const lookingNow = (pairing: AdmittedPairing, named: RequestNamed): Looking => {
    const reached = reachedFolders(deps, pairing);
    const readable = documentsReadBy(deps, pairing, reached);
    const folders = new Map(deps.folders().map((folder) => [folder.id, folder.name]));
    const documents = new Map(
      deps.documentsNamed([...named.open, ...named.documents]).map((each) => [each.id, each.name]),
    );
    const outOfReach = () =>
      new AgentRefusedError("outside-scope", t("agents.problem.requestOutOfReach"));
    const still = (
      ids: readonly string[],
      nameOf: (id: string) => string | undefined,
      reads: (id: string) => boolean,
    ) =>
      ids.flatMap((id) => {
        const name = nameOf(id);
        if (name === undefined) return [];
        if (!reads(id)) throw outOfReach();
        return [{ id, name }];
      });
    const document = (id: string) => documents.get(id);
    const canReadDoc = (id: string) =>
      readable.has(id) || deckReachedByPairing(deps, pairing, id, reached)?.kind === "pptx";
    return {
      open: still(named.open, document, canReadDoc),
      folders: still(
        named.folders,
        (id) => folders.get(id),
        (id) => reached.has(id),
      ),
      documents: still(named.documents, document, canReadDoc),
    };
  };
  /** A Note's check record as this agent reaches it, and what it reaches. */
  const reachedRecord = async (mindId: string) => {
    // What the agent reaches may have changed while a Check ran, and again while its record is
    // read: a result resting on a Document the agent doesn't reach doesn't stand for it, so the
    // record is read again with what it reaches once it is read, and nothing told goes beyond.
    let granted = deps.admit(pairingId);
    pressedTargetInScope(granted, mindId);
    let inScope = checkReach(granted);
    let libVersion = libraryVersionOf(granted, mindId);
    let record = await deps.checkRecord(mindId, inScope, libVersion);
    for (let reads = 1; ; reads++) {
      granted = deps.admit(pairingId);
      pressedTargetInScope(granted, mindId);
      const now = checkReach(granted);
      const nowLib = libraryVersionOf(granted, mindId);
      if (
        now.size === inScope.size &&
        [...now].every((id) => inScope.has(id)) &&
        nowLib === libVersion
      )
        break;
      if (reads >= MAX_RECORD_READS) {
        throw new AgentRefusedError("outside-scope", t("agents.problem.reachChanged"));
      }
      inScope = now;
      libVersion = nowLib;
      record = await deps.checkRecord(mindId, inScope, libVersion);
    }
    const chosenCovered: ChosenScopeCovered = (chosen) =>
      deps.chosenScopeWithin?.(mindId, chosen, inScope) ?? false;
    return { record, granted, inScope, libVersion, chosenCovered };
  };
  const methods: Pick<AgentAccess, "showCitation"> & ThisType<AgentAccess> = {
    showCitation(input) {
      const item = input?.cite === undefined ? shownItem(input) : null;
      if (item) return showItem(item);
      const given = typeof input?.cite === "string" ? input.cite : "";
      return call("show_citation", given, [READ_DOCUMENTS], (pairing) => {
        const tag = text(input?.cite, "cite", 100);
        const sentence = parseSentenceHandle(tag);
        if (sentence) {
          const inScope = new Set(scopeOf(pairing, undefined));
          const resolved = resolveLiveSentenceHandle(pairing, inScope, sentence);
          if (resolved.status === "changed") {
            throw new NotReachedError(
              resolved.document
                ? t("agents.problem.passageChanged", { document: resolved.document })
                : t("agents.problem.not-found"),
            );
          }
          if (resolved.status !== "found" || !resolved.citation || !resolved.passage) {
            throw new NotReachedError(t("agents.problem.not-found"));
          }
          const location = resolved.citation.location;
          const where = label(
            location,
            resolved.citation.pageFrom,
            resolved.citation.pageTo,
            resolved.passage.documentId,
            resolved.citation.quote,
          );
          deps.show({
            documentId: resolved.passage.documentId,
            ...(resolved.citation.pageFrom !== null && { pageFrom: resolved.citation.pageFrom }),
            ...(resolved.citation.pageTo !== null && { pageTo: resolved.citation.pageTo }),
            quote: resolved.citation.quote,
            citation: {
              check: "found",
              ...(where && { label: where }),
              contentHash: resolved.passage.contentHash,
              ...(location && { location }),
            },
          });
          return {
            result: {
              shown: true as const,
              document: resolved.citation.documentName,
              location: where,
            },
            count: 1,
            documentIds: [resolved.passage.documentId],
          };
        }
        const token = [...tag.matchAll(CITATION_TOKEN)][0]?.[1] ?? tag;
        const kept = deps.citations.find(pairing.id, token);
        if (!kept || !usable(new Set(scopeOf(pairing, undefined)), kept.documentId)) {
          throw new NotReachedError(t("agents.problem.not-found"));
        }
        const now = deps.recheck({
          documentId: kept.documentId,
          quote: kept.quote,
          pageFrom: kept.pageFrom,
          pageTo: kept.pageTo,
          location: kept.location,
        });
        if (now.contentHash === null) {
          throw new NotReachedError(t("agents.problem.not-found"));
        }
        const location = now.location ?? kept.location;
        const where = label(location, now.pageFrom, now.pageTo, kept.documentId, kept.quote);
        deps.show({
          documentId: kept.documentId,
          ...(now.pageFrom !== null && { pageFrom: now.pageFrom }),
          ...(now.pageTo !== null && { pageTo: now.pageTo }),
          quote: kept.quote,
          citation: {
            check: now.check,
            ...(where && { label: where }),
            contentHash: now.contentHash,
            ...(location && { location }),
          },
        });
        return {
          result: {
            shown: true as const,
            document: withShownName(kept, deps.liveDocuments()).documentName,
            location: where,
          },
          count: 1,
          documentIds: [kept.documentId],
        };
      });
    },
  };
  return { shownItem, showItem, lookingNow, reachedRecord, ...methods };
}
