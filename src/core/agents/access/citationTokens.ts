import { type LiveDocument, withShownName } from "../../../shared/citations";
import type { Citation, CitationRecheck } from "../../api";
import { type AgentCitation, CITATION_TOKEN, citeTag } from "../citations";
import { checkedTokenAttributes } from "../citedPlaces";
import type { SentenceRef } from "../inlineCitations";
import type { CitedToken } from "../proposals";
import type { AccessStage3 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCitationAdvice } from "./citationAdvice";
import type { createCitationCore } from "./citationCore";
import type { AdmittedPairing } from "./noteTypes";
import type { AgentCheckedCitation } from "./readTypes";

export type PendingAdvice =
  | { kind: "token"; token: string; existed: boolean }
  | { kind: "handle"; ref: SentenceRef }
  | { kind: "malformed"; raw: string };

export function createCitationTokens(
  base: AccessStage3,
  callFormatMod: ReturnType<typeof createCallFormat>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  citationAdviceMod: ReturnType<typeof createCitationAdvice>,
) {
  const { conversationFiles, deps, t } = base;
  const { label } = callFormatMod;
  const { foundNow, recheckKept, usable } = citationCoreMod;
  const { unknownTokenAdvice } = citationAdviceMod;
  /**
   * A token in proposed text, looked up for this pairing and checked again against its
   * Document as it is now: found, Needs re-check once the Document changed, or Quote not found.
   * One that isn't this agent's, or not of its Folders, cites nothing (`cited` null).
   */
  const checkToken = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    live: readonly LiveDocument[],
    token: string,
    recheck: (kept: AgentCitation) => CitationRecheck = recheckKept,
    deferAdvice = false,
  ): {
    cited: CitedToken | null;
    report: AgentCheckedCitation;
    found: Citation | null;
    disclosedDocumentId?: string;
    pendingAdvice?: PendingAdvice;
  } => {
    if (conversationFiles) {
      return {
        cited: null,
        found: null,
        report: {
          cite: citeTag(token),
          check: "unknown",
          document: null,
          location: null,
          quote: null,
          changed: false,
          text: t("agents.propose.citationUnknownFilesPath"),
        },
      };
    }
    const kept = deps.citations.find(pairing.id, token);
    if (!kept || !usable(inScope, kept.documentId)) {
      if (deferAdvice) {
        return {
          cited: null,
          found: null,
          pendingAdvice: { kind: "token", token, existed: kept !== null },
          report: {
            cite: citeTag(token),
            check: "unknown",
            document: null,
            location: null,
            quote: null,
            changed: false,
            text: t("agents.propose.citationUnknownToken"),
          },
        };
      }
      const advice = kept
        ? { text: t("agents.propose.citationUnknownToken") }
        : unknownTokenAdvice(pairing, inScope, live, token, recheck);
      return {
        cited: null,
        found: null,
        ...(advice.documentId !== undefined && { disclosedDocumentId: advice.documentId }),
        report: {
          cite: citeTag(token),
          check: "unknown",
          document: null,
          location: null,
          quote: null,
          changed: false,
          text: advice.text,
        },
      };
    }
    const now = recheck(kept);
    const check = now.check === "found" || now.check === "cant-check" ? now.check : "not-found";
    const changed = now.contentHash !== null && now.contentHash !== kept.contentHash;
    // Found in the Document now: cited as it is now. Not found after the Document changed: the
    // version it was found in, which the Note shows as needing a check again.
    const found = foundNow(kept, now);
    const attributes = checkedTokenAttributes(
      kept,
      now,
      found,
      withShownName(kept, live).documentName,
      changed,
      check,
    );
    return {
      cited: {
        minted: { documentId: kept.documentId, quote: kept.quote, pageFrom: kept.pageFrom },
        attributes,
        citable: !deps.notCited(kept.passageId),
      },
      found,
      report: {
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
      },
    };
  };
  /** Each token in `texts`, once, as `checkToken` checks it for the pairing now. */
  const tokensIn = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    texts: readonly string[],
    deferAdvice = false,
  ) => {
    const live = deps.liveDocuments();
    const tokens = new Map<
      string,
      {
        cited: CitedToken | null;
        report: AgentCheckedCitation;
        disclosedDocumentId?: string;
        pendingAdvice?: PendingAdvice;
      }
    >();
    for (const each of texts) {
      for (const match of each.matchAll(CITATION_TOKEN)) {
        const token = match[1] ?? "";
        if (!tokens.has(token)) {
          tokens.set(token, checkToken(pairing, inScope, live, token, recheckKept, deferAdvice));
        }
      }
    }
    return tokens;
  };
  return { checkToken, tokensIn };
}
