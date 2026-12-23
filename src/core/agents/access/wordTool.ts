import { mindName } from "../../../shared/naming";
import { createWordFileTool } from "../wordFiles";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { CitationAdvice, createCitationAdvice } from "./citationAdvice";
import type { createCitationCore } from "./citationCore";
import type { createCitationInline, ResolvedInlineFiles } from "./citationInline";
import type { createCitationTell } from "./citationTell";
import type { createCitationTokens, PendingAdvice } from "./citationTokens";
import type { createAccessHandedTool } from "./handedTool";
import type { AgentAccess } from "./interface";
import type { createNotePaging } from "./notePaging";
import type { AdmittedPairing } from "./noteTypes";
import type { AgentCheckedCitation } from "./readTypes";
import type { createAccessScope } from "./scope";
import { joinLeft, underItsTitle } from "./text";

export function createAccessWordTool(
  base: AccessStage4,
  citationTellMod: ReturnType<typeof createCitationTell>,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  citationAdviceMod: ReturnType<typeof createCitationAdvice>,
  citationTokensMod: ReturnType<typeof createCitationTokens>,
  citationInlineMod: ReturnType<typeof createCitationInline>,
  notePagingMod: ReturnType<typeof createNotePaging>,
  handedToolMod: ReturnType<typeof createAccessHandedTool>,
  resolveInlineCitations: (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    texts: readonly string[],
    files: ResolvedInlineFiles,
    deferAdvice?: boolean,
  ) => {
    texts: string[];
    extraReports: AgentCheckedCitation[];
    extraReportSources: ReadonlyMap<
      AgentCheckedCitation,
      { documentId?: string; pendingAdvice?: PendingAdvice }
    >;
    read: string[];
    disclosed: string[];
  },
) {
  const {
    cleanWritten,
    conversationFiles,
    deps,
    fitWhile,
    grant,
    opened,
    pairingId,
    resultFits,
    t,
  } = base;
  const { leftOut, tellCitations, visualsFor } = citationTellMod;
  const { fitResult } = callFormatMod;
  const { scopeOf, stillReaching } = scopeMod;
  const { recheckKept } = citationCoreMod;
  const { malformedTagAdvice, unknownHandleAdvice, unknownTokenAdvice } = citationAdviceMod;
  const { tokensIn } = citationTokensMod;
  const { resolveInlineFileCitations } = citationInlineMod;
  const { draftBlocks, draftText, draftTitle, mindInScope, placeToWriteIn } = notePagingMod;
  const { handedFileTool } = handedToolMod;
  const wordFileTool = createWordFileTool({
    t,
    handOver: handedFileTool.handOver,
    noteName: (mindId) => {
      const known = deps.minds().find((mind) => mind.id === mindId);
      return known ? mindName(known) : "";
    },
    noteInScope: mindInScope,
    placeToWriteIn,
    // Not `checkReach`: a file another agent cited by its path is one read_mind hides from this one.
    reaches: (pairing) => {
      const own = deps.citations.documentsOf(pairing.id);
      const reach = new Set([
        ...scopeOf(pairing, undefined),
        ...deps.citedFiles().filter((documentId) => own.has(documentId)),
      ]);
      return (documentId) => reach.has(documentId);
    },
    draftTitle,
    draftText,
    draftBlocks: async (title, written) => {
      const visuals = await visualsFor([written]);
      const inlineFiles = await resolveInlineFileCitations([written]);
      // What the User grants may have changed while the pictures and cited files were read.
      const pairing =
        inlineFiles.read.length > 0
          ? stillReaching(inlineFiles.read.filter((documentId) => !deps.citedOutside(documentId)))
          : deps.admit(pairingId);
      const inScope = new Set(scopeOf(pairing, undefined));
      const inline = resolveInlineCitations(pairing, inScope, [written], inlineFiles, true);
      const resolved = cleanWritten(inline.texts[0] ?? "");
      const tokens = tokensIn(pairing, inScope, [resolved], true);
      const made = draftBlocks(resolved, tokens, visuals);
      const cited = [...tokens.values()];
      return {
        nodes: underItsTitle(title, made.nodes).nodes,
        finalizeCitations: () => {
          let livePairing: AdmittedPairing | null = null;
          try {
            livePairing = deps.admit(pairingId);
          } catch {
            livePairing = null;
          }
          const liveScope = livePairing
            ? new Set(scopeOf(livePairing, undefined))
            : new Set<string>();
          const liveDocs = livePairing ? deps.liveDocuments() : [];
          const liveOwnFiles = livePairing
            ? new Set(
                deps
                  .citedFiles()
                  .filter((id) => deps.citations.documentsOf(livePairing.id).has(id)),
              )
            : new Set<string>();
          const disclosedDocumentIds: string[] = [];
          const resolvePending = (
            report: AgentCheckedCitation,
            pending: PendingAdvice,
          ): AgentCheckedCitation => {
            if (!livePairing) return report;
            let advice: CitationAdvice;
            if (pending.kind === "token") {
              const keptNow = deps.citations.find(livePairing.id, pending.token);
              advice =
                pending.existed || keptNow !== null
                  ? {
                      text: t(
                        conversationFiles
                          ? "agents.propose.citationUnknownFilesPath"
                          : "agents.propose.citationUnknownToken",
                      ),
                    }
                  : unknownTokenAdvice(
                      livePairing,
                      liveScope,
                      liveDocs,
                      pending.token,
                      recheckKept,
                    );
            } else if (pending.kind === "handle") {
              advice = unknownHandleAdvice(livePairing, liveScope, pending.ref);
            } else {
              advice = malformedTagAdvice(
                livePairing,
                liveScope,
                liveDocs,
                pending.raw,
                recheckKept,
              );
            }
            if (advice.documentId !== undefined) disclosedDocumentIds.push(advice.documentId);
            return { ...report, text: advice.text };
          };
          const redactIfRevoked = (
            report: AgentCheckedCitation,
            documentId: string | undefined,
          ): AgentCheckedCitation => {
            if (documentId === undefined) return report;
            const allowed =
              report.check === "found"
                ? liveScope.has(documentId) || liveOwnFiles.has(documentId)
                : liveScope.has(documentId);
            if (allowed) return report;
            return {
              cite: report.cite,
              check: report.check,
              document: null,
              location: null,
              quote: null,
              changed: false,
            };
          };
          const citations = [
            ...cited.map((each) =>
              each.pendingAdvice
                ? resolvePending(each.report, each.pendingAdvice)
                : redactIfRevoked(each.report, each.cited?.minted.documentId),
            ),
            ...inline.extraReports.map((report) => {
              const source = inline.extraReportSources.get(report);
              if (source?.pendingAdvice) return resolvePending(report, source.pendingAdvice);
              return redactIfRevoked(report, source?.documentId);
            }),
          ];
          return { citations, disclosedDocumentIds };
        },
        refused: leftOut(made.refused),
        documentIds: [
          ...cited.flatMap((each) => (each.cited ? [each.cited.minted.documentId] : [])),
          ...inline.read,
        ],
      };
    },
    wordFile: (source, at, reaches) => deps.wordFile(source, at, reaches),
    // A Note's own conversation runs with the User at its window, who can answer where a file goes.
    saveWordFile: (source, fileName, data) =>
      deps.saveWordFile(source, fileName, data, grant?.kind === "conversation"),
  });
  const methods: Pick<AgentAccess, "saveAsWord"> & ThisType<AgentAccess> = {
    async saveAsWord(input) {
      const saved = await wordFileTool.saveAsWord(input);
      if (saved.mindId !== null) opened({ kind: "mind", mindId: saved.mindId });
      const result = tellCitations(
        { kind: "word", mindId: saved.mindId },
        saved.citations,
        saved.refused,
        (told, refused) => ({ ...saved, ...told, refused }),
        saved.left,
      );
      if (resultFits(result)) return result;
      const claimsFitted = fitWhile(result.claims.length, (kept) => {
        const omitted = result.claims.length - kept;
        const claimsLeft =
          omitted > 0
            ? saved.mindId !== null
              ? t(omitted === 1 ? "agents.handOver.left.one" : "agents.handOver.left.other", {
                  count: omitted,
                  mindId: saved.mindId,
                })
              : t(
                  omitted === 1
                    ? "agents.handOver.leftNoNote.one"
                    : "agents.handOver.leftNoNote.other",
                  { count: omitted },
                )
            : undefined;
        const left = joinLeft(result.left, claimsLeft);
        return {
          ...result,
          claims: result.claims.slice(0, kept),
          ...(left !== undefined && { left }),
        };
      }).result;
      return fitResult(claimsFitted);
    },
  };
  return { wordFileTool, ...methods };
}
