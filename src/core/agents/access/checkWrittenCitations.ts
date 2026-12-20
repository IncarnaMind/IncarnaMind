import * as Y from "yjs";
import { liveDocumentOf, withShownName } from "../../../shared/citations";
import { CITATION_NODE, type Mind } from "../../api";
import { canvasReached } from "../canvases";
import { citationOf } from "../citationAttributes";
import { citeTag } from "../citations";
import { AgentRefusedError, NotReachedError, text } from "../refusals";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCitationCore } from "./citationCore";
import type { createCitationTell } from "./citationTell";
import { citationFingerprint, citationUnits } from "./citationVersion";
import { FOR_CHAT } from "./constants";
import type { createNotePaging } from "./notePaging";
import type { AdmittedPairing, Done } from "./noteTypes";
import { reachedFolders } from "./reach";
import type { AgentCheckedCitation, AgentCheckResult } from "./readTypes";
import type { createAccessScope } from "./scope";
import { brief } from "./text";

export function createWrittenCitationCheck(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  citationTellMod: ReturnType<typeof createCitationTell>,
  notePagingMod: ReturnType<typeof createNotePaging>,
) {
  const { deps, grant, pairingId, t } = base;
  const { label } = callFormatMod;
  const { scopeOf } = scopeMod;
  const { mint, usable } = citationCoreMod;
  const { listWhileFits, writtenLeft } = citationTellMod;
  const { mindInScope, reaches } = notePagingMod;

  return {
    async checkWritten(
      pairing: AdmittedPairing,
      rawWritten: unknown,
      from: number,
    ): Promise<Done<AgentCheckResult>> {
      const written = text(rawWritten, "written", 200);
      const checkLiveNote = (mind: Mind): Done<AgentCheckResult> => {
        const inScope = new Set(scopeOf(pairing, undefined));
        const own = deps.citations.documentsOf(pairing.id);
        const live = deps.liveDocuments();
        const attrsList: Record<string, unknown>[] = [];
        const walk = (container: Y.XmlFragment | Y.XmlElement) => {
          for (const child of container.toArray()) {
            if (!(child instanceof Y.XmlElement)) continue;
            if (child.nodeName === CITATION_NODE) attrsList.push(child.getAttributes());
            else walk(child);
          }
        };
        deps.mindBlocks(mind.id, (blocks) => {
          walk(blocks);
        });
        const needing: AgentCheckedCitation[] = [];
        const checkedDocs: string[] = [];
        for (const attrs of attrsList) {
          const kept = citationOf(attrs);
          const docId = liveDocumentOf(kept, live)?.id ?? kept.documentId;
          const allowed =
            inScope.has(docId) || (!grant && deps.citedOutside(docId) && own.has(docId));
          if (!allowed) {
            needing.push({
              cite: "[kept]",
              check: "unknown",
              document: null,
              location: null,
              quote: null,
              changed: false,
            });
            continue;
          }
          checkedDocs.push(docId);
          const now = deps.recheck({
            documentId: docId,
            quote: kept.quote,
            pageFrom: kept.pageFrom,
            pageTo: kept.pageTo,
            location: kept.location,
          });
          const check =
            now.check === "found" || now.check === "cant-check" ? now.check : "not-found";
          const changed = now.contentHash !== null && now.contentHash !== kept.contentHash;
          if (check === "found" && !changed) continue;
          const cite =
            kept.passageId !== "" && kept.quote !== ""
              ? citeTag(mint(pairing, { ...kept, documentId: docId }).token)
              : "[cite:not-found]";
          needing.push(
            brief({
              cite,
              check,
              document: withShownName({ ...kept, documentId: docId }, live).documentName,
              location: label(
                now.location ?? kept.location,
                now.pageFrom,
                now.pageTo,
                docId,
                kept.quote,
              ),
              quote: kept.quote,
              changed,
              fingerprint: citationFingerprint(kept.contentHash),
              units: citationUnits(kept.pageFrom, kept.pageTo),
            }),
          );
        }
        if (from >= needing.length) {
          return {
            result: {
              citations: [],
              uncited: [],
              forChat: FOR_CHAT,
              left: t("agents.written.nothingLeftNote", { mindId: mind.id }),
            },
            count: 0,
            documentIds: [],
            disclosedDocumentIds: checkedDocs,
          };
        }
        return {
          result: listWhileFits(
            needing,
            from,
            writtenLeft({ kind: "note", id: mind.id }),
            (listed, left) => ({
              citations: listed,
              uncited: [],
              forChat: FOR_CHAT,
              ...(left !== undefined && { left }),
            }),
          ),
          count: Math.max(0, needing.length - from),
          documentIds: [],
          disclosedDocumentIds: checkedDocs,
        };
      };
      const noteMind = deps.minds().find((each) => each.id === written);
      if (noteMind) {
        if (!reaches(pairing, noteMind)) {
          throw new NotReachedError(t("agents.problem.not-found"));
        }
        return checkLiveNote(noteMind);
      }
      const canvas = deps.canvases.get(written);
      if (canvas) {
        if (!canvasReached(canvas, pairing, reachedFolders(deps, pairing))) {
          throw new NotReachedError(t("agents.problem.not-found"));
        }
        const version = await deps.canvases.version(canvas.id);
        const nowPairing = deps.admit(pairingId);
        if (
          !canvasReached(
            deps.canvases.get(canvas.id) ?? canvas,
            nowPairing,
            reachedFolders(deps, nowPairing),
          )
        ) {
          throw new AgentRefusedError("outside-scope", t("agents.problem.reachChanged"));
        }
        const inScope = new Set(scopeOf(nowPairing, undefined));
        const live = deps.liveDocuments();
        const { citedTokens } = await import("../../canvases/markers");
        const needing: AgentCheckedCitation[] = [];
        const checkedDocs: string[] = [];
        for (const token of citedTokens(version.html)) {
          const kept = deps.citations.find(nowPairing.id, token);
          if (!kept || !usable(inScope, kept.documentId)) {
            needing.push({
              cite: citeTag(token),
              check: "unknown",
              document: null,
              location: null,
              quote: null,
              changed: false,
            });
            continue;
          }
          checkedDocs.push(kept.documentId);
          const now = deps.recheck({
            documentId: kept.documentId,
            quote: kept.quote,
            pageFrom: kept.pageFrom,
            pageTo: kept.pageTo,
            location: kept.location,
          });
          const check =
            now.check === "found" || now.check === "cant-check" ? now.check : "not-found";
          const changed = now.contentHash !== null && now.contentHash !== kept.contentHash;
          if (check === "found" && !changed) continue;
          needing.push(
            brief({
              cite: citeTag(token),
              check,
              document: withShownName(kept, live).documentName,
              location: label(
                now.location ?? kept.location,
                now.pageFrom,
                now.pageTo,
                kept.documentId,
                kept.quote,
              ),
              quote: kept.quote,
              changed,
              fingerprint: citationFingerprint(kept.contentHash),
              units: citationUnits(kept.pageFrom, kept.pageTo),
            }),
          );
        }
        if (from >= needing.length) {
          return {
            result: {
              citations: [],
              uncited: [],
              forChat: FOR_CHAT,
              left: t("agents.written.nothingLeftCanvas", { canvasId: canvas.id }),
            },
            count: 0,
            documentIds: [],
            disclosedDocumentIds: checkedDocs,
          };
        }
        return {
          result: listWhileFits(
            needing,
            from,
            writtenLeft({ kind: "canvas", id: canvas.id }),
            (listed, left) => ({
              citations: listed,
              uncited: [],
              forChat: FOR_CHAT,
              ...(left !== undefined && { left }),
            }),
          ),
          count: Math.max(0, needing.length - from),
          documentIds: [],
          disclosedDocumentIds: checkedDocs,
        };
      }
      const handedMindId = deps.handedNote(written);
      if (handedMindId !== null) {
        const handedMind = mindInScope(pairing, handedMindId);
        return checkLiveNote(handedMind);
      }
      throw new NotReachedError(t("agents.problem.not-found"));
    },
  };
}
