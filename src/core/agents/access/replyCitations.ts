import type { Citation, NoteCitation } from "../../api";
import type { CitedPlace } from "../../citedPages";
import { citeTag, randomCiteCode } from "../citations";
import { recordReplyCitations, unverifiedReplyCitation } from "../citedPlaces";
import {
  rewriteInlineQuoteTags,
  type SentenceRef,
  sentenceRefKey,
  trimIncompleteCitationTail,
} from "../inlineCitations";
import {
  appendPreviewMintedCitations,
  previewScopeStamp,
  rememberPreviewResult,
  syncPreviewCache,
} from "../previewCitationCache";
import type { AccessStage4 } from "./base";
import type { createCitationCore } from "./citationCore";
import type { createCitationInline } from "./citationInline";
import { MAX_QUOTE_CHARS } from "./constants";
import type { AgentAccess } from "./interface";
import type { createNotePaging } from "./notePaging";
import type { PersistedReplyCitations } from "./readTypes";
import type { createAccessScope } from "./scope";

export function createReplyCitations(
  base: AccessStage4,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  citationInlineMod: ReturnType<typeof createCitationInline>,
  notePagingMod: ReturnType<typeof createNotePaging>,
) {
  const { deps, pairingId, passageCites } = base;
  const { findPassageInScope, scopeOf } = scopeMod;
  const { mint, resolveLiveSentenceHandle } = citationCoreMod;
  const { codeSpanHandleOptions } = citationInlineMod;
  const { reportHookError } = notePagingMod;
  const resolveReplyCitations = (
    reply: string,
    persist: boolean,
    cache?: Map<string, Citation | null>,
    resolveMinted?: (tokens: readonly string[]) => Array<{ citation: Citation | null }>,
  ): PersistedReplyCitations => {
    const safe = trimIncompleteCitationTail(reply, { landed: persist });
    if (!safe.includes("[cite:") && !safe.includes("[:")) {
      return { reply: safe, citations: [] };
    }
    const pairing = deps.reachOf(pairingId);
    const scopeIds = scopeOf(pairing, undefined);
    const inScope = new Set(scopeIds);
    let stamp: string | null = null;
    if (!persist && cache) {
      const issued = passageCites.issuedVersion(pairing.id);
      stamp = previewScopeStamp(scopeIds, deps.liveDocuments(), issued);
      const cachedResult = syncPreviewCache(cache, stamp, safe, deps.notCited);
      if (cachedResult) return cachedResult;
    }
    const citations: NoteCitation[] = [];
    const made: CitedPlace[] = [];
    const usedTokens = new Set<string>();
    const previewTokens = new Map<string, string>();
    let seq = 0;

    const syntheticToken = () => {
      for (;;) {
        const token = `r${randomCiteCode(9)}`;
        if (!usedTokens.has(token)) {
          usedTokens.add(token);
          return token;
        }
      }
    };

    const emitCitation = (cacheKey: string, citation: Citation, confirmed: boolean): string => {
      if (persist) {
        if (citation.documentId && citation.contentHash) made.push(citation);
        if (confirmed) return citeTag(mint(pairing, citation).token);
        const token = syntheticToken();
        citations.push({
          token,
          documentName: citation.documentName,
          quote: citation.quote,
          citation,
        });
        return citeTag(token);
      }
      const existing = previewTokens.get(cacheKey);
      if (existing) return citeTag(existing);
      const token = `s${++seq}`;
      previewTokens.set(cacheKey, token);
      citations.push({
        token,
        documentName: citation.documentName,
        quote: citation.quote,
        citation,
      });
      return citeTag(token);
    };

    const unverifiedCitation = unverifiedReplyCitation;

    const resolveSentence = (ref: SentenceRef): string | null => {
      const key = `sent:${sentenceRefKey(ref)}`;
      let citation: Citation | null;
      if (!persist && cache?.has(key)) {
        citation = cache.get(key) ?? null;
      } else {
        const resolved = resolveLiveSentenceHandle(pairing, inScope, ref, persist);
        if (resolved.status === "found" && resolved.citation) {
          citation = resolved.citation;
        } else if (
          (resolved.status === "cant-check" || resolved.status === "not-found") &&
          resolved.citation
        ) {
          citation = resolved.citation;
        } else if (resolved.status === "changed") {
          citation = unverifiedCitation(
            "not-found",
            "",
            resolved.documentId ?? "",
            resolved.document ?? "",
          );
        } else {
          // Short handles carry a check bigram; a wrong-check or unresolved short handle is stripped
          // with nothing stored rather than keeping a synthetic empty not-found Citation (#4065).
          citation = ref.passageNumber !== undefined ? null : unverifiedCitation("not-found", "");
        }
        if (!persist) cache?.set(key, citation);
      }
      return citation ? emitCitation(key, citation, citation.check === "found") : null;
    };

    const resolvePassage = (ref: string, quote: string): string => {
      const key = `passage:${ref}\u0000${quote}`;
      let citation: Citation;
      if (!persist && cache?.has(key)) {
        citation = cache.get(key) ?? unverifiedCitation("not-found", quote);
      } else if (ref === "" || quote === "" || quote.length > MAX_QUOTE_CHARS) {
        citation = unverifiedCitation("not-found", quote);
        if (!persist) cache?.set(key, citation);
      } else {
        const passage = findPassageInScope(pairing, inScope, ref);
        const cited =
          passage && !deps.notCited(passage.passageId)
            ? deps.citing.citeQuote(passage.passageId, quote)
            : null;
        citation = cited ?? unverifiedCitation("not-found", quote);
        if (!persist) cache?.set(key, citation);
      }
      return emitCitation(key, citation, citation.check === "found");
    };

    const scanOptions = codeSpanHandleOptions(pairing, inScope, persist ? undefined : cache);
    const rewritten =
      rewriteInlineQuoteTags(
        [safe],
        (tag) => {
          if (tag.kind === "malformed") return null;
          if (tag.kind === "sentence") return resolveSentence(tag);
          if (tag.kind === "sentence-list") {
            const out: string[] = [];
            const seen = new Set<string>();
            for (const ref of tag.refs) {
              const tok = resolveSentence(ref);
              if (tok !== null && !seen.has(tok)) {
                seen.add(tok);
                out.push(tok);
              }
            }
            return out.length > 0 ? out.join(" ") : null;
          }
          if (tag.kind === "passage") return resolvePassage(tag.ref, tag.quote);
          // File-path tags cannot be read synchronously during reply persistence; mark them
          // cannot-check rather than falsely claiming "Quote not found" (#3889).
          const fileKey = `file:${tag.raw}`;
          return emitCitation(fileKey, unverifiedCitation("cant-check", tag.quote), false);
        },
        scanOptions,
      )[0] ?? safe;

    if (!persist && resolveMinted) {
      appendPreviewMintedCitations(rewritten, citations, cache, resolveMinted);
    }

    if (persist) {
      recordReplyCitations(
        made,
        rewritten,
        pairing.id,
        (id, tok) => deps.citations.find(id, tok),
        deps.citationsMade,
        (error) => reportHookError("citationsMade", "(reply)", pairing, error),
      );
    }

    const result = { reply: rewritten, citations };
    if (!persist && cache && stamp !== null) rememberPreviewResult(cache, stamp, safe, result);
    return result;
  };
  const methods: Pick<AgentAccess, "persistReplyCitations" | "previewReplyCitations"> &
    ThisType<AgentAccess> = {
    /**
     * Resolves sentence handles and inline quotes in a completed Note conversation reply into
     * durable Citation tokens before the reply is persisted (#3753, #3889). Confirmed quotes are
     * minted in `agent_citations`; unfound or cant-check quotes get reply-local tokens so they
     * render as not-found / cant-check chips instead of being silently dropped.
     */
    persistReplyCitations(reply: string): PersistedReplyCitations {
      return resolveReplyCitations(reply, true);
    },
    previewReplyCitations(
      reply: string,
      cache?: Map<string, Citation | null>,
    ): PersistedReplyCitations {
      return resolveReplyCitations(reply, false, cache, (tokens) => this.citationsNow(tokens));
    },
  };
  return { resolveReplyCitations, ...methods };
}
