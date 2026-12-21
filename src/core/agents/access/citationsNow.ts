import { liveDocumentOf, withShownName } from "../../../shared/citations";
import type { Citation, CitationRecheck, NoteCitation } from "../../api";
import { type AgentCitation, citeTag, unlinkedReplyCitationEntry } from "../citations";
import { parseSentenceHandle, sentenceRefTag } from "../inlineCitations";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCitationCore } from "./citationCore";
import type { createCitationTokens } from "./citationTokens";
import type { AgentCheckedCitation } from "./readTypes";
import type { createAccessScope } from "./scope";

const unknownEntry = (token: string): { report: AgentCheckedCitation; citation: null } => ({
  report: {
    cite: citeTag(token),
    check: "unknown",
    document: null,
    location: null,
    quote: null,
    changed: false,
  },
  citation: null,
});

const recheckCitationEntry = (
  deps: AccessStage4["deps"],
  label: ReturnType<typeof createCallFormat>["label"],
  token: string,
  targetDocumentId: string,
  documentName: string,
  base: Citation,
  quote: string,
  shownQuote: string,
): { report: AgentCheckedCitation; citation: Citation } => {
  const now = deps.recheck({
    documentId: targetDocumentId,
    quote,
    pageFrom: base.pageFrom,
    pageTo: base.pageTo,
    location: base.location,
  });
  const check = now.check === "found" || now.check === "cant-check" ? now.check : "not-found";
  const liveCitation: Citation =
    check === "found" && now.contentHash !== null
      ? {
          ...base,
          documentId: targetDocumentId,
          passageId: now.passageId ?? base.passageId,
          documentName,
          contentHash: now.contentHash,
          pageFrom: now.pageFrom,
          pageTo: now.pageTo,
          location: now.location ?? base.location,
          check: "found",
          checkReason: null,
        }
      : {
          ...base,
          documentId: targetDocumentId,
          documentName,
          check,
          checkReason: now.checkReason,
        };
  const { location, pageFrom, pageTo } = liveCitation;
  return {
    report: {
      cite: citeTag(token),
      check,
      document: documentName,
      location: label(location, pageFrom, pageTo, targetDocumentId, shownQuote),
      quote: shownQuote,
      changed: now.contentHash !== null && now.contentHash !== base.contentHash,
    },
    citation: liveCitation,
  };
};

/**
 * Read-only hydration of stored Citations on older Note conversation replies (#3889, #4392):
 * checks each token against its live Document within reach (or retained unlinked text) without
 * admitting a tool call or minting new tokens.
 */
export function createCitationsNow(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  citationTokensMod: ReturnType<typeof createCitationTokens>,
) {
  const { deps, pairingId } = base;
  const { label } = callFormatMod;
  const { scopeOf } = scopeMod;
  const { recheckKept, resolveLiveSentenceHandle, usable } = citationCoreMod;
  const { checkToken } = citationTokensMod;
  const rechecked = new Map<string, { hash: string | null; now: CitationRecheck }>();

  return function citationsNow(
    tokens: readonly string[],
    stored?: ReadonlyMap<string, NoteCitation>,
  ): { report: AgentCheckedCitation; citation: Citation | null }[] {
    const pairing = deps.reachOf(pairingId);
    const inScope = new Set(scopeOf(pairing, undefined));
    const live = deps.liveDocuments();
    const keptTexts = deps.keptCitationTexts?.() ?? [];
    const liveById = new Map(live.map((document) => [document.id, document]));
    const hashes = new Map(live.map((document) => [document.id, document.contentHash]));
    const recheck = (kept: AgentCitation) => {
      const hash = hashes.get(kept.documentId) ?? null;
      const was = rechecked.get(kept.token);
      if (was && was.hash === hash) return was.now;
      const now = recheckKept(kept);
      rechecked.set(kept.token, { hash, now });
      return now;
    };
    return tokens.map((token) => {
      const sentence = parseSentenceHandle(token);
      if (sentence) {
        const resolved = resolveLiveSentenceHandle(pairing, inScope, sentence);
        const cite = sentenceRefTag(sentence);
        if (resolved.citation && resolved.passage) {
          const check =
            resolved.status === "found" || resolved.status === "cant-check"
              ? resolved.status
              : "not-found";
          return {
            report: {
              cite,
              check,
              document: resolved.citation.documentName,
              location: label(
                resolved.citation.location,
                resolved.citation.pageFrom,
                resolved.citation.pageTo,
                resolved.passage.documentId,
                resolved.citation.quote,
              ),
              quote: resolved.citation.quote,
              changed: resolved.changed,
            },
            citation: resolved.citation,
          };
        }
        if (resolved.status === "changed") {
          return {
            report: {
              cite,
              check: "not-found",
              document: resolved.document,
              location: null,
              quote: null,
              changed: true,
            },
            citation: null,
          };
        }
        return {
          report: {
            cite,
            check: "unknown",
            document: null,
            location: null,
            quote: null,
            changed: false,
          },
          citation: null,
        };
      }
      const kept = deps.citations.find(pairing.id, token);
      if (kept) {
        const replacement = !liveById.has(kept.documentId) ? liveDocumentOf(kept, live) : null;
        if (replacement) {
          if (!usable(inScope, replacement.id)) return unknownEntry(token);
          const documentName = replacement.name ?? kept.documentName;
          return recheckCitationEntry(
            deps,
            label,
            token,
            replacement.id,
            documentName,
            {
              passageId: kept.passageId,
              documentId: replacement.id,
              documentName,
              contentHash: kept.contentHash,
              pageFrom: kept.pageFrom,
              pageTo: kept.pageTo,
              location: kept.location,
              quote: kept.quote,
              check: "not-found",
              checkReason: null,
            },
            kept.quote,
            kept.quote,
          );
        }
        if (usable(inScope, kept.documentId)) {
          const { report, found } = checkToken(pairing, inScope, live, token, recheck);
          if (found) return { report, citation: found };
          const now = recheck(kept);
          const check = now.check === "cant-check" ? "cant-check" : "not-found";
          return {
            report,
            citation: {
              passageId: kept.passageId,
              documentId: kept.documentId,
              documentName: withShownName(kept, live).documentName,
              contentHash: kept.contentHash,
              pageFrom: kept.pageFrom,
              pageTo: kept.pageTo,
              location: kept.location,
              quote: kept.quote,
              check,
              checkReason: now.checkReason,
            },
          };
        }
        if (!liveById.has(kept.documentId)) {
          return unlinkedReplyCitationEntry(
            token,
            kept,
            kept.documentName,
            label(kept.location, kept.pageFrom, kept.pageTo, kept.documentId, kept.quote),
            keptTexts,
          );
        }
        return unknownEntry(token);
      }
      const saved = stored?.get(token);
      if (saved) {
        const { citation } = saved;
        if (!citation.documentId) {
          const check = citation.check === "cant-check" ? "cant-check" : "not-found";
          return {
            report: {
              cite: citeTag(token),
              check,
              document: null,
              location: null,
              quote: saved.quote || null,
              changed: false,
            },
            citation,
          };
        }
        const replacement = !liveById.has(citation.documentId)
          ? liveDocumentOf(citation, live)
          : null;
        const targetDocumentId = replacement?.id ?? citation.documentId;
        if (usable(inScope, targetDocumentId)) {
          const documentName =
            replacement?.name ??
            liveById.get(targetDocumentId)?.name ??
            citation.documentName ??
            saved.documentName;
          const quote = citation.quote || saved.quote;
          if (quote.trim() === "") {
            const check = citation.check === "cant-check" ? "cant-check" : "not-found";
            const liveHash = liveById.get(targetDocumentId)?.contentHash ?? null;
            return {
              report: {
                cite: citeTag(token),
                check,
                document: documentName,
                location: null,
                quote: null,
                changed: liveHash !== null && liveHash !== citation.contentHash,
              },
              citation: {
                ...citation,
                documentId: targetDocumentId,
                documentName,
                check,
                checkReason: citation.checkReason ?? null,
              },
            };
          }
          return recheckCitationEntry(
            deps,
            label,
            token,
            targetDocumentId,
            documentName,
            citation,
            quote,
            saved.quote,
          );
        }
        if (!replacement && !liveById.has(citation.documentId)) {
          return unlinkedReplyCitationEntry(
            token,
            { ...citation, quote: saved.quote },
            citation.documentName ?? saved.documentName,
            label(
              citation.location,
              citation.pageFrom,
              citation.pageTo,
              citation.documentId,
              saved.quote,
            ),
            keptTexts,
            citation.check === "found",
          );
        }
      }
      return unknownEntry(token);
    });
  };
}
