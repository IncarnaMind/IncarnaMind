import { createCanvasTools } from "../canvases";
import { createDeckEditTools } from "../deckEdits";
import { parseSentenceHandle } from "../inlineCitations";
import { AgentRefusedError, NotReachedError } from "../refusals";
import type { AccessStage4 } from "./base";
import type { createCitationCore } from "./citationCore";
import type { createCitationInline } from "./citationInline";
import type { createNotePaging } from "./notePaging";
import { deckReachedByPairing, reachedFolders } from "./reach";
import type { createAccessScope } from "./scope";

export function createAccessDeckCanvasTools(
  base: AccessStage4,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  citationInlineMod: ReturnType<typeof createCitationInline>,
  notePagingMod: ReturnType<typeof createNotePaging>,
) {
  const { bound, call, deps, grant, opened, pairingId, t } = base;
  const { scopeOf } = scopeMod;
  const { mint, resolveLiveSentenceHandle, usable } = citationCoreMod;
  const { codeSpanHandleOptions } = citationInlineMod;
  const { placeToWriteIn } = notePagingMod;
  const deckEditTools = createDeckEditTools({
    bound,
    t,
    call,
    recheck: (id, needsWrite) => {
      const admitted = deps.admit(id);
      if (needsWrite && !admitted.propose) {
        throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
      }
      return admitted;
    },
    documentInScope: (pairing, documentId) => {
      if (pairing.folderIds.length === 0) {
        throw new AgentRefusedError("no-folders", t("agents.problem.no-folders"));
      }
      const doc = deckReachedByPairing(deps, pairing, documentId);
      if (!doc) throw new NotReachedError(t("agents.problem.not-found"));
      return doc;
    },
    readDeckBytes: (documentId) => {
      if (!deps.readDeckBytes) {
        throw new AgentRefusedError("invalid", t("agents.deck.notAvailable"));
      }
      return deps.readDeckBytes(documentId);
    },
    reachesDocument: (pairing, documentId) => {
      const inScope = new Set(scopeOf(pairing, undefined));
      return inScope.has(documentId);
    },
    lookupCitation: (documentId, passageId) => {
      if (passageId) {
        const passage = deps.passage(passageId);
        if (!passage || passage.documentId !== documentId) return null;
        return {
          document: passage.documentName,
          location: passage.pageFrom !== null ? `p. ${passage.pageFrom}` : null,
          quote: passage.text,
        };
      }
      const doc = deps.deckDocument?.(documentId) ?? null;
      return doc ? { document: doc.name, location: null, quote: "" } : null;
    },
    resolveCitation: (pairing, token) => {
      const inScope = new Set(scopeOf(pairing, undefined));
      const sentence = parseSentenceHandle(token);
      if (sentence) {
        const resolved = resolveLiveSentenceHandle(pairing, inScope, sentence);
        return resolved.status === "found" && resolved.citation
          ? mint(pairing, resolved.citation)
          : null;
      }
      const kept = deps.citations.find(pairing.id, token);
      if (!kept || !usable(inScope, kept.documentId)) return null;
      return kept;
    },
    codeSpanScanOptions: (pairing) =>
      codeSpanHandleOptions(pairing, new Set(scopeOf(pairing, undefined))),
    propose: (input) => {
      if (!deps.proposeDeckChanges) {
        throw new AgentRefusedError("invalid", t("agents.deck.notAvailable"));
      }
      return deps.proposeDeckChanges(input);
    },
  });
  const canvasTools = createCanvasTools({
    bound,
    filesByPath: grant === undefined,
    deps: {
      ...deps,
      canvasChanged: (change) => {
        deps.canvasChanged(change);
        if (change.kind === "published") opened({ kind: "canvas", canvasId: change.canvasId });
      },
    },
    t,
    call,
    reached: (pairing) => reachedFolders(deps, pairing),
    placeToWriteIn,
    again: () => deps.admit(pairingId),
    userName: () =>
      grant?.kind === "conversation"
        ? {
            name: grant.front.userName?.() ?? null,
            options: !grant.front.meetingNotes ? { exactOnly: true } : undefined,
          }
        : { name: null },
    cited: async (pairing, html) => {
      const { citedTokens } = await import("../../canvases/markers");
      const inScope = new Set(scopeOf(pairing, undefined));
      return citedTokens(html).map((token) => {
        const kept = deps.citations.find(pairing.id, token);
        if (!kept || !usable(inScope, kept.documentId)) return { token, citation: null };
        const { pairingId: _, ...citation } = kept;
        return { token, citation };
      });
    },
  });
  return { deckEditTools, canvasTools };
}
