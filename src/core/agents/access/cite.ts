import { isRecord } from "../../errors";
import { citeTag } from "../citations";
import { excerpt } from "../passageWindowFormat";
import { AgentRefusedError, MAX_PATH_CHARS, text } from "../refusals";
import { resultSize } from "../resultBound";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCitationCore } from "./citationCore";
import { MAX_CITES, MAX_QUOTE_CHARS, READ_DOCUMENTS, WORKINGS_NOT_CITED } from "./constants";
import type { AgentAccess } from "./interface";
import type { AgentCited } from "./readTypes";
import type { createAccessScope } from "./scope";

export function createAccessCite(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
): Pick<AgentAccess, "cite"> & ThisType<AgentAccess> {
  const { bound, call, checkedItem, deps, grant, pairingId, t } = base;
  const { clipLabel, label, notShared } = callFormatMod;
  const { findPassageInScope, readScopeOf, sharedLeftOut, stillReaching } = scopeMod;
  const { mint } = citationCoreMod;
  return {
    cite(input) {
      const list: unknown[] = Array.isArray(input?.citations) ? input.citations : [];
      const summary = list
        .map((each) =>
          typeof each === "object" && each !== null && "quote" in each ? String(each.quote) : "",
        )
        .filter(Boolean)
        .join(" · ");
      return call("cite", summary, [READ_DOCUMENTS], async (pairing) => {
        if (list.length === 0) {
          throw new AgentRefusedError(
            "invalid",
            "citations must list at least one quote, with its passageId or path.",
          );
        }
        if (grant && list.some((each) => isRecord(each) && each.path !== undefined)) {
          throw new AgentRefusedError(
            "invalid",
            t(grant.kind === "check" ? "agents.problem.checkRunPath" : "agents.problem.runNoPath"),
          );
        }
        const reachNow = () => new Set(readScopeOf(deps.admit(pairingId), undefined));
        let inScope = new Set(readScopeOf(pairing, undefined));
        let cachedNotShared: string | null | undefined;
        const extraNotShared = () => {
          if (cachedNotShared === undefined) cachedNotShared = notShared();
          return cachedNotShared;
        };
        const leftOutLine = (document: string) =>
          t("agents.read.leftOutOfCheck", { document: clipLabel(document) });
        const notCited = (passageId: string | null, quote: string, text: string): AgentCited => ({
          passageId,
          quote,
          check: "not-found",
          cite: null,
          document: null,
          location: null,
          text,
        });
        const read: string[] = [];
        const citations: AgentCited[] = [];
        // Each answer gives back its quote, and a quote not found up to `PASSAGE_CHARS` of its
        // Passage, so the result is bounded by its size, as a part of a Document is. A list past
        // what one call checks is never refused: the agent is told how many to send again (#3585).
        const leftLine = (count: number) =>
          t(count === 1 ? "agents.cite.left.one" : "agents.cite.left.other", {
            count,
            total: list.length,
          });
        let size = resultSize({ citations, left: leftLine(list.length) });
        let left = 0;
        const fits = (answer: AgentCited, at: number) => {
          const cost = resultSize(answer);
          const tokens = size.tokens + cost.tokens + 1;
          const bytes = size.bytes + cost.bytes + 1;
          if (citations.length > 0 && (tokens > bound.tokens || bytes > bound.bytes)) {
            left = list.length - at;
            return false;
          }
          citations.push(answer);
          size = { ...size, tokens, bytes };
          return true;
        };
        for (const [at, entry] of list.entries()) {
          if (at === MAX_CITES) {
            left = list.length - at;
            break;
          }
          const record = (typeof entry === "object" && entry !== null ? entry : {}) as Record<
            string,
            unknown
          >;
          if (record.passageId === undefined && record.path !== undefined) {
            const quote = text(record.quote, "quote", MAX_QUOTE_CHARS);
            const filed = await deps.citeFile(
              text(record.path, "path", MAX_PATH_CHARS),
              quote,
              pairing.name,
              (documentId) => reachNow().has(documentId),
            );
            // What the User shares may have changed while the file was read (#3458).
            inScope = reachNow();
            cachedNotShared = undefined;
            if (checkedItem.leftOut().has(filed.documentId)) {
              if (!fits(notCited(null, quote, leftOutLine(filed.name)), at)) break;
              continue;
            }
            read.push(filed.documentId);
            const found = filed.citation;
            if (found && deps.notCited(found.passageId)) {
              throw new AgentRefusedError("invalid", WORKINGS_NOT_CITED);
            }
            const minted = found ? mint(pairing, found) : null;
            const answer: AgentCited = {
              passageId: found?.passageId ?? null,
              quote: found?.quote ?? quote,
              check: found ? "found" : "not-found",
              cite: minted ? citeTag(minted.token) : null,
              document: filed.name,
              location: found
                ? label(found.location, found.pageFrom, found.pageTo, filed.documentId, found.quote)
                : null,
              // The agent has the file: IncarnaMind gives back nothing of it but where its quote is.
              text: null,
              ...(!found && filed.notRead ? { notRead: filed.notRead } : {}),
            };
            if (!fits(answer, at)) break;
            continue;
          }
          if (typeof record.passageId !== "string") {
            throw new AgentRefusedError("invalid", t("agents.problem.citeWithoutPassage"));
          }
          const id = text(record.passageId, "passageId", 200);
          const quote = text(record.quote, "quote", MAX_QUOTE_CHARS);
          const passage = findPassageInScope(pairing, inScope, id);
          if (passage && deps.notCited(passage.passageId)) {
            throw new AgentRefusedError("invalid", WORKINGS_NOT_CITED);
          }
          const citation = passage ? deps.citing.citeQuote(passage.passageId, quote) : null;
          // Each quote is answered on its own so one unknown passageId never loses the rest (#3597).
          if (!passage || !citation) {
            const left = passage ? null : findPassageInScope(pairing, sharedLeftOut(pairing), id);
            const extra = left ? null : extraNotShared();
            const why = left
              ? leftOutLine(left.documentName)
              : t("agents.problem.citeNotFound", { passageId: id });
            if (!fits(notCited(id, quote, extra ? `${why} ${extra}` : why), at)) break;
            continue;
          }
          read.push(passage.documentId);
          const check =
            citation.check === "found" || citation.check === "cant-check"
              ? citation.check
              : "not-found";
          const minted = check === "found" ? mint(pairing, citation) : null;
          const answer: AgentCited = {
            passageId: passage.passageId,
            quote: citation.quote,
            check,
            cite: minted ? citeTag(minted.token) : null,
            document: citation.documentName,
            location: label(
              citation.location,
              citation.pageFrom,
              citation.pageTo,
              passage.documentId,
              citation.quote,
            ),
            text: check === "found" ? null : excerpt(passage.text, null),
          };
          if (!fits(answer, at)) break;
        }
        // Nothing read under an earlier grant goes out under one that leaves it out (#3458).
        stillReaching(read.filter((documentId) => !deps.citedOutside(documentId)));
        return {
          result: {
            citations,
            ...(left > 0 && { left: leftLine(left) }),
          },
          count: citations.filter((each) => each.check === "found").length,
          documentIds: read,
        };
      });
    },
  };
}
