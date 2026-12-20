import { type LiveDocument, withShownName } from "../../../shared/citations";
import { cleanQuote } from "../../../shared/quotedSpans";
import { normaliseText } from "../../../shared/text";
import { locateQuote, matchingOf } from "../../answers/citations";
import type { CitationLocation, CitationRecheck } from "../../api";
import { isRecord } from "../../errors";
import { CITATION_TOKEN, citeTag } from "../citations";
import { AgentRefusedError } from "../refusals";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCitationCore } from "./citationCore";
import type { createCitationTell } from "./citationTell";
import {
  type AgentCitationUnits,
  citationFingerprint,
  citationUnits,
  parseCitationUnitsInput,
  parseFingerprintPrefix,
} from "./citationVersion";
import { FOR_CHAT, MAX_QUOTE_CHARS } from "./constants";
import type { AdmittedPairing, Done } from "./noteTypes";
import { reachedFolders } from "./reach";
import type { AgentCheckedCitation, AgentCheckResult } from "./readTypes";
import type { createAccessScope } from "./scope";
import { brief } from "./text";

/** Maximum Citations checked in one structured `check_citations` call (#406). */
export const MAX_CHECK_CITATIONS = 200;

interface ParsedCitationItem {
  rawCite: string;
  token: string | null;
  fingerprintPrefix: string | null;
  units: AgentCitationUnits | null | undefined;
  quote: string;
}

function parseItem(entry: unknown): ParsedCitationItem {
  if (!isRecord(entry)) {
    throw new AgentRefusedError("invalid", "Each entry in citations must be an object.");
  }
  if (typeof entry.quote !== "string") {
    throw new AgentRefusedError("invalid", "quote must be text.");
  }
  if (entry.quote.length > MAX_QUOTE_CHARS) {
    throw new AgentRefusedError("invalid", `quote is longer than ${MAX_QUOTE_CHARS} characters.`);
  }
  if (entry.cite !== undefined && typeof entry.cite !== "string") {
    throw new AgentRefusedError("invalid", "cite must be text.");
  }
  const rawCite = typeof entry.cite === "string" ? entry.cite.trim() : "";
  const token = rawCite === "" ? null : ([...rawCite.matchAll(CITATION_TOKEN)][0]?.[1] ?? rawCite);
  const fingerprintPrefix = parseFingerprintPrefix(entry.fingerprint);
  const units = parseCitationUnitsInput(entry.units);
  return { rawCite, token, fingerprintPrefix, units, quote: entry.quote };
}

const quotesDiffer = (keptQuote: string, givenQuote: string): boolean =>
  normaliseText(cleanQuote(keptQuote)) !== normaliseText(cleanQuote(givenQuote));

const unknownEntry = (rawCite: string): AgentCheckedCitation => ({
  cite: rawCite,
  check: "unknown",
  document: null,
  location: null,
  quote: null,
  changed: false,
  quoteEdited: false,
  fingerprint: null,
  units: null,
  passageId: null,
});

export function createStructuredCitationCheck(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  citationTellMod: ReturnType<typeof createCitationTell>,
) {
  const { deps, grant, t } = base;
  const { label } = callFormatMod;
  const { scopeOf } = scopeMod;
  const { usable } = citationCoreMod;
  const { listWhileFits } = citationTellMod;

  const checkLive = (
    documentId: string,
    quote: string,
    pageFrom: number | null,
    pageTo: number | null,
    location?: CitationLocation | null,
  ): { now: CitationRecheck; check: "found" | "not-found" | "cant-check" } => {
    const now = deps.recheck({ documentId, quote, pageFrom, pageTo, location });
    let check: "found" | "not-found" | "cant-check" =
      now.check === "found" || now.check === "cant-check" ? now.check : "not-found";
    if (check === "not-found" && now.contentHash !== null && pageFrom !== null && pageTo !== null) {
      const pages = deps.pageTexts(documentId, now.contentHash, pageFrom, pageTo);
      if (pages.length > 0 && pages.every((page) => page.text.trim() === "")) {
        check = "cant-check";
      }
    }
    return { now, check };
  };

  return {
    checkStructured(
      pairing: AdmittedPairing,
      rawList: unknown,
      from: number,
    ): Done<AgentCheckResult> {
      if (!Array.isArray(rawList)) {
        throw new AgentRefusedError("invalid", "citations must be a list.");
      }
      if (rawList.length > MAX_CHECK_CITATIONS) {
        throw new AgentRefusedError(
          "invalid",
          t("agents.check.tooManyCitations", { max: MAX_CHECK_CITATIONS }),
        );
      }
      const items = rawList.map(parseItem);
      const scopeIds = scopeOf(pairing, undefined);
      const inScope = new Set(scopeIds);
      const reached = reachedFolders(deps, pairing);
      const live: readonly LiveDocument[] = deps.liveDocuments();
      let liveByHash:
        | { id: string; name: string; contentHash: string; lowerHash: string }[]
        | null = null;
      const getLiveByHash = () => {
        if (liveByHash === null) {
          liveByHash = deps
            .documentsNamed(scopeIds)
            .filter((doc): doc is typeof doc & { contentHash: string } => Boolean(doc.contentHash))
            .map((doc) => ({
              id: doc.id,
              name: doc.name,
              contentHash: doc.contentHash,
              lowerHash: doc.contentHash.toLowerCase(),
            }))
            .sort((a, b) => a.id.localeCompare(b.id));
        }
        return liveByHash;
      };

      const checkedDocs: string[] = [];
      const results: AgentCheckedCitation[] = [];

      for (const item of items) {
        const kept = item.token !== null ? deps.citations.find(pairing.id, item.token) : null;
        if (kept) {
          if (usable(inScope, kept.documentId)) {
            checkedDocs.push(kept.documentId);
            const { now, check } = checkLive(
              kept.documentId,
              item.quote,
              kept.pageFrom,
              kept.pageTo,
              kept.location,
            );
            const changed = now.contentHash !== null && now.contentHash !== kept.contentHash;
            results.push({
              cite: item.rawCite || citeTag(kept.token),
              check,
              document: withShownName(kept, live).documentName,
              location: label(
                now.location ?? kept.location,
                now.pageFrom,
                now.pageTo,
                kept.documentId,
                item.quote,
              ),
              quote: item.quote,
              changed,
              quoteEdited: quotesDiffer(kept.quote, item.quote),
              fingerprint: citationFingerprint(kept.contentHash),
              units: citationUnits(kept.pageFrom, kept.pageTo),
              passageId: now.passageId,
            });
            continue;
          }
          const removed = deps.removedDocument?.(kept.documentId, reached, !grant) ?? null;
          if (removed) {
            results.push({
              cite: item.rawCite || citeTag(kept.token),
              check: "cant-check",
              document: kept.documentName,
              location: label(
                kept.location,
                kept.pageFrom,
                kept.pageTo,
                kept.documentId,
                kept.quote,
              ),
              quote: item.quote,
              changed: false,
              quoteEdited: quotesDiffer(kept.quote, item.quote),
              fingerprint: citationFingerprint(kept.contentHash),
              units: citationUnits(kept.pageFrom, kept.pageTo),
              passageId: null,
            });
            continue;
          }
          results.push(unknownEntry(item.rawCite));
          continue;
        }

        if (item.fingerprintPrefix !== null) {
          const prefix = item.fingerprintPrefix;
          const liveMatches = getLiveByHash().filter((doc) => doc.lowerHash.startsWith(prefix));
          const uniqueLiveHash = new Set(liveMatches.map((doc) => doc.lowerHash));
          if (liveMatches.length > 0 && uniqueLiveHash.size === 1) {
            const doc = liveMatches[0] as (typeof liveMatches)[number];
            checkedDocs.push(doc.id);
            let pageFrom: number | null;
            let pageTo: number | null;
            if (item.units !== undefined) {
              pageFrom = item.units?.from ?? null;
              pageTo = item.units?.to ?? null;
            } else {
              const allUnits = deps.pageTexts(doc.id, doc.contentHash, null, null);
              if (allUnits.length === 1 && allUnits[0]?.kind === "text") {
                pageFrom = null;
                pageTo = null;
              } else {
                const located = locateQuote(allUnits, cleanQuote(item.quote), matchingOf(allUnits));
                pageFrom = located?.pageFrom ?? null;
                pageTo = located?.pageTo ?? null;
              }
            }
            const { now, check } = checkLive(doc.id, item.quote, pageFrom, pageTo);
            results.push({
              cite: item.rawCite,
              check,
              document: doc.name,
              location: label(now.location, now.pageFrom, now.pageTo, doc.id, item.quote),
              quote: item.quote,
              changed: false,
              quoteEdited: false,
              fingerprint: citationFingerprint(doc.contentHash),
              units: citationUnits(now.pageFrom, now.pageTo),
              passageId: now.passageId,
            });
            continue;
          }
          if (liveMatches.length === 0) {
            const removedMatches = deps.removedByFingerprint?.(prefix, reached) ?? [];
            const uniqueRemovedHash = new Set(
              removedMatches.map((doc) => doc.contentHash.toLowerCase()),
            );
            if (removedMatches.length > 0 && uniqueRemovedHash.size === 1) {
              const rem = removedMatches[0] as (typeof removedMatches)[number];
              results.push({
                cite: item.rawCite,
                check: "cant-check",
                document: rem.name,
                location: null,
                quote: item.quote,
                changed: false,
                quoteEdited: false,
                fingerprint: citationFingerprint(rem.contentHash),
                units: item.units ?? null,
                passageId: null,
              });
              continue;
            }
          }
        }

        results.push(unknownEntry(item.rawCite));
      }

      const checkLeft = (count: number, next: number) =>
        t(count === 1 ? "agents.check.left.one" : "agents.check.left.other", {
          count,
          from: next,
        });
      return {
        result: listWhileFits(results.map(brief), from, checkLeft, (listed, left) => ({
          citations: listed,
          uncited: [],
          forChat: FOR_CHAT,
          ...(left !== undefined && { left }),
        })),
        count: results.length,
        documentIds: [],
        disclosedDocumentIds: checkedDocs,
      };
    },
  };
}
