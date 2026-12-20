import { withShownName } from "../../../shared/citations";
import { CITATION_TOKEN, citeTag } from "../citations";
import {
  findInlineQuoteTags,
  rewriteInlineQuoteTags,
  type SentenceRef,
  sentenceRefTag,
} from "../inlineCitations";
import { AgentRefusedError, text, whole } from "../refusals";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import { createStructuredCitationCheck } from "./checkStructuredCitations";
import { createWrittenCitationCheck } from "./checkWrittenCitations";
import type { createCitationAdvice } from "./citationAdvice";
import type { createCitationCore } from "./citationCore";
import type { createCitationTell } from "./citationTell";
import { citationFingerprint, citationUnits } from "./citationVersion";
import { FOR_CHAT, MAX_DRAFT_CHARS, READ_DOCUMENTS } from "./constants";
import type { AgentAccess } from "./interface";
import type { createNotePaging } from "./notePaging";
import type { AgentCheckedCitation } from "./readTypes";
import type { createAccessScope } from "./scope";
import { brief, clip, joinLeft, uncitedIn } from "./text";

export function createAccessCheckCitations(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  citationAdviceMod: ReturnType<typeof createCitationAdvice>,
  citationTellMod: ReturnType<typeof createCitationTell>,
  notePagingMod: ReturnType<typeof createNotePaging>,
): Pick<AgentAccess, "checkCitations"> & ThisType<AgentAccess> {
  const { call, conversationFiles, deps, t } = base;
  const { label } = callFormatMod;
  const { scopeOf } = scopeMod;
  const { recheckKept, resolveLiveSentenceHandle, usable } = citationCoreMod;
  const { unknownHandleAdvice, unknownTokenAdvice } = citationAdviceMod;
  const { listWhileFits } = citationTellMod;
  const { checkWritten } = createWrittenCitationCheck(
    base,
    callFormatMod,
    scopeMod,
    citationCoreMod,
    citationTellMod,
    notePagingMod,
  );
  const { checkStructured } = createStructuredCitationCheck(
    base,
    callFormatMod,
    scopeMod,
    citationCoreMod,
    citationTellMod,
  );

  return {
    checkCitations(input) {
      return call("check_citations", "", [READ_DOCUMENTS], async (pairing) => {
        const from = whole(input?.from, "from", 0, Number.MAX_SAFE_INTEGER, 0);
        if (input?.written !== undefined) {
          return checkWritten(pairing, input.written, from);
        }
        if (input?.citations !== undefined) {
          if (input.text !== undefined) {
            throw new AgentRefusedError("invalid", "Pass either text or citations, not both.");
          }
          return checkStructured(pairing, input.citations, from);
        }
        const draft = text(input?.text, "text", MAX_DRAFT_CHARS);
        const inScope = new Set(scopeOf(pairing, undefined));
        const live = deps.liveDocuments();
        const seen = new Set<string>();
        const citations: AgentCheckedCitation[] = [];
        const checkedDocs: string[] = [];
        for (const match of draft.matchAll(CITATION_TOKEN)) {
          const token = match[1] as string;
          if (seen.has(token)) continue;
          seen.add(token);
          const kept = deps.citations.find(pairing.id, token);
          if (!kept || !usable(inScope, kept.documentId)) {
            const advice = kept
              ? {
                  text: t(
                    conversationFiles
                      ? "agents.propose.citationUnknownFilesPath"
                      : "agents.propose.citationUnknownToken",
                  ),
                }
              : unknownTokenAdvice(pairing, inScope, live, token, recheckKept);
            if (advice.documentId !== undefined) checkedDocs.push(advice.documentId);
            citations.push({
              cite: citeTag(token),
              check: "unknown",
              document: null,
              location: null,
              quote: null,
              changed: false,
              text: advice.text,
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
          citations.push({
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
            changed: now.contentHash !== null && now.contentHash !== kept.contentHash,
            fingerprint: citationFingerprint(kept.contentHash),
            units: citationUnits(kept.pageFrom, kept.pageTo),
          });
        }
        const confirmedHandles = new Set<string>();
        const checkOneHandle = (ref: SentenceRef, raw: string): boolean => {
          if (seen.has(raw)) return confirmedHandles.has(raw);
          seen.add(raw);
          const resolved = resolveLiveSentenceHandle(pairing, inScope, ref);
          if (resolved.status === "unknown") {
            const advice = unknownHandleAdvice(pairing, inScope, ref);
            if (advice.documentId !== undefined) checkedDocs.push(advice.documentId);
            citations.push({
              cite: raw,
              check: "unknown",
              document: null,
              location: null,
              quote: null,
              changed: false,
              text: advice.text,
            });
            return false;
          }
          if (resolved.status === "changed") {
            if (resolved.documentId) checkedDocs.push(resolved.documentId);
            citations.push({
              cite: raw,
              check: "not-found",
              document: resolved.document,
              location: null,
              quote: null,
              changed: true,
              text: resolved.document
                ? t("agents.check.handleChanged", { document: resolved.document })
                : t("agents.propose.citationHandleChanged"),
            });
            return false;
          }
          if (!resolved.citation || !resolved.passage) {
            citations.push({
              cite: raw,
              check: "unknown",
              document: null,
              location: null,
              quote: null,
              changed: false,
            });
            return false;
          }
          checkedDocs.push(resolved.passage.documentId);
          if (resolved.status === "found") confirmedHandles.add(raw);
          citations.push({
            cite: raw,
            check: resolved.status,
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
            fingerprint: citationFingerprint(resolved.citation.contentHash),
            units: citationUnits(resolved.citation.pageFrom, resolved.citation.pageTo),
          });
          return resolved.status === "found";
        };
        const inlineTags = findInlineQuoteTags([draft]);
        for (const tag of inlineTags) {
          if (tag.kind === "sentence") {
            checkOneHandle(tag, tag.raw);
          } else if (tag.kind === "sentence-list") {
            for (const ref of tag.refs) {
              checkOneHandle(ref, sentenceRefTag(ref));
            }
          } else if (tag.kind === "malformed" && tag.raw.startsWith("[:") && !seen.has(tag.raw)) {
            seen.add(tag.raw);
            citations.push({
              cite: clip(tag.raw, 120),
              check: "unknown",
              document: null,
              location: null,
              quote: null,
              changed: false,
              text: t("agents.propose.citationMalformed"),
            });
          }
        }
        const draftForUncited =
          rewriteInlineQuoteTags([draft], (tag) => {
            if (tag.kind === "sentence") {
              return confirmedHandles.has(tag.raw) ? "[cite:00000000]" : "[cite:00000001]";
            }
            if (tag.kind === "sentence-list") {
              const anyFound = tag.refs.some((ref) => confirmedHandles.has(sentenceRefTag(ref)));
              return anyFound ? "[cite:00000000]" : "[cite:00000001]";
            }
            if (tag.kind === "malformed" && tag.raw.startsWith("[:")) {
              return "[cite:00000001]";
            }
            return tag.raw;
          })[0] ?? draft;
        const { listed: uncited, more: uncitedMore } = uncitedIn(
          [draftForUncited],
          (token) => token !== "00000001",
        );
        const uncitedLeft =
          uncitedMore > 0
            ? t(
                uncitedMore === 1
                  ? "agents.check.uncitedLeft.one"
                  : "agents.check.uncitedLeft.other",
                { count: uncitedMore },
              )
            : undefined;
        const checkLeft = (count: number, next: number) =>
          t(count === 1 ? "agents.check.left.one" : "agents.check.left.other", {
            count,
            from: next,
          });
        return {
          result: listWhileFits(citations.map(brief), from, checkLeft, (listed, citeLeft) => {
            const left = joinLeft(citeLeft, uncitedLeft);
            return {
              citations: listed,
              uncited,
              forChat: FOR_CHAT,
              ...(left !== undefined && { left }),
            };
          }),
          count: citations.length,
          documentIds: [],
          disclosedDocumentIds: checkedDocs,
        };
      });
    },
  };
}
