import { type LiveDocument, withShownName } from "../../../shared/citations";
import type { Citation, CitationRecheck } from "../../api";
import type { WindowedPassage } from "../../documents/search";
import { formatClosestAdvice, type NearCitationCandidate } from "../citationAdvice";
import { type AgentCitation, citeTag } from "../citations";
import { foundCitationNow } from "../citedPlaces";
import { closestOf, givenNear, type NearGiven } from "../handleRepair";
import { extractCitationToken, parseSentenceHandle, type SentenceRef } from "../inlineCitations";
import type { PassageCiteLookup, PassagePlace } from "../passageCites";
import { citeSpansOf } from "../passageSentences";
import type { AccessStage2 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { AdmittedPairing } from "./noteTypes";
import type { createAccessScope } from "./scope";

export function createCitationCore(
  base: AccessStage2,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
) {
  const { deps, given, grant, passageCites, t } = base;
  const { label } = callFormatMod;
  const { findPassageInScope, scopeOf, textBefore } = scopeMod;
  /** Mints the token of a Citation the check found. */
  const mint = (pairing: AdmittedPairing, citation: Citation): AgentCitation =>
    deps.citations.mint(pairing.id, citation);
  /**
   * Whether a Citation the pairing was given may be used: of a Document it reaches, or of a file it
   * cited by its path (#3509), whose tokens only it was given; a check run, which cites no path,
   * rests on its Folders alone.
   */
  const usable = (inScope: ReadonlySet<string>, documentId: string) =>
    inScope.has(documentId) || (!grant && deps.citedOutside(documentId));
  /**
   * The Documents a check's results may rest on for the pairing: those it reaches, and files cited
   * by path (#3509), which hold no more than the quotes cited from them and are no source.
   */
  const checkReach = (pairing: AdmittedPairing): Set<string> =>
    new Set([...scopeOf(pairing, undefined), ...deps.citedFiles()]);
  /**
   * What an agent's write leaves unchecked: with checking as it lands on, to check now; else that
   * it waits for the User's Check or their asking (#3576). A new Note says why it is to be checked:
   * nothing else tells the agent to check what it just wrote.
   */
  const leftToCheck = (unchecked: number, made: boolean): string | null => {
    if (unchecked === 0) return null;
    const [one, more] = !deps.checksWritten()
      ? (["agents.write.waits.one", "agents.write.waits"] as const)
      : made
        ? (["agents.write.checkNow.one", "agents.write.checkNow"] as const)
        : (["agents.propose.unchecked.one", "agents.propose.unchecked"] as const);
    return t(unchecked === 1 ? one : more, { count: unchecked });
  };
  const citeSentence = (
    passage: WindowedPassage,
    sentence: string | null,
    at?: { start: number; end: number },
  ) =>
    sentence && !deps.notCited(passage.passageId)
      ? deps.citing.citeQuote(passage.passageId, sentence, at)
      : null;
  const recheckKept = (kept: AgentCitation) =>
    deps.recheck({
      documentId: kept.documentId,
      quote: kept.quote,
      pageFrom: kept.pageFrom,
      pageTo: kept.pageTo,
      location: kept.location,
    });
  const foundNow = foundCitationNow;
  const isNotCitedPlace = (passageId: string, place?: PassagePlace): boolean => {
    if (deps.notCited(passageId)) return true;
    if (!place) return false;
    const atPlace =
      deps.passagesBetween(place.documentId, place.position, place.position)[0] ??
      deps.passagesBetween(place.documentId, 0, 0)[0];
    return atPlace !== undefined && deps.notCited(atPlace.passageId);
  };
  const passageSnapshot = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    passageId: string,
    place?: PassagePlace,
  ) => {
    const byId = findPassageInScope(pairing, inScope, passageId);
    if (byId) return byId;
    if (!place || !inScope.has(place.documentId)) return null;
    return deps.passagesBetween(place.documentId, place.position, place.position)[0] ?? null;
  };
  /**
   * The Passage a handle's sentence is in now: its own; or, a Transcript stored again since, as one
   * being recorded is with each word said, the one at its place, while every word of the Transcript
   * up to that sentence still stands (#3970). Words alike are not enough: a short sentence such as
   * "Carried." repeats, and an edit above it moves another one into its place. "changed" when the
   * Document is reached and the sentence can't be found where it was.
   */
  const handledPassage = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    looked: PassageCiteLookup,
  ): WindowedPassage | "changed" | null => {
    const own = findPassageInScope(pairing, inScope, looked.passageId);
    if (own) return own;
    const place = looked.place;
    if (!place || !inScope.has(place.documentId)) return null;
    const now = deps.passagesBetween(place.documentId, place.position, place.position)[0];
    if (!now || place.before === undefined) return "changed";
    const said = citeSpansOf(now.text);
    const stands =
      looked.leading.every((sentence, at) => said[at]?.text === sentence) &&
      textBefore(now.documentId, now.contentHash)?.[now.position] === place.before;
    return stands ? now : "changed";
  };
  const resolvePassageCite = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    ref: SentenceRef,
    touch = true,
  ) =>
    ref.passageNumber !== undefined && ref.check !== undefined
      ? passageCites.resolveShort(
          pairing.id,
          ref.passageNumber,
          ref.index,
          ref.check,
          (id, place) => passageSnapshot(pairing, inScope, id, place),
          { touch },
        )
      : passageCites.resolve(
          pairing.id,
          ref.handle,
          ref.index,
          (id, place) => passageSnapshot(pairing, inScope, id, place),
          { touch },
        );
  /**
   * Resolves a pairing-scoped sentence handle (`handle.index`) against live reach and `citeQuote`,
   * shared by `propose_deck_changes`, `check_citations`, `show_citation`, `report_check`, and
   * conversation reply citations (#3753).
   */
  const resolveLiveSentenceHandle = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    ref: SentenceRef,
    touch = true,
  ): {
    status: "found" | "cant-check" | "not-found" | "changed" | "unknown";
    passage: WindowedPassage | null;
    citation: Citation | null;
    changed: boolean;
    document: string | null;
    documentId: string | null;
  } => {
    const unknownResult = () => ({
      status: "unknown" as const,
      passage: null,
      citation: null,
      changed: false,
      document: null,
      documentId: null,
    });
    const looked = resolvePassageCite(pairing, inScope, ref, touch);
    if (looked.status === "unknown") return unknownResult();
    const changedResult = (passageId: string, place: PassagePlace | undefined) => {
      if (place && inScope.has(place.documentId) && !isNotCitedPlace(passageId, place)) {
        const document = deps.documentsNamed([place.documentId])[0]?.name ?? null;
        return {
          status: "changed" as const,
          passage: null,
          citation: null,
          changed: true,
          document,
          documentId: place.documentId,
        };
      }
      return unknownResult();
    };
    if (looked.status === "changed") return changedResult(looked.passageId, looked.place);
    const found = handledPassage(pairing, inScope, looked);
    if (found === "changed") return changedResult(looked.passageId, looked.place);
    if (!found || deps.notCited(found.passageId)) return unknownResult();
    const citation = deps.citing.citeQuote(found.passageId, looked.quote, looked.span);
    if (!citation) return unknownResult();
    const status =
      citation.check === "found" || citation.check === "cant-check" ? citation.check : "not-found";
    return {
      status,
      passage: found,
      citation,
      changed: found.contentHash !== looked.contentHash,
      document: found.documentName,
      documentId: found.documentId,
    };
  };
  /** The name of the Document a handle or token given to the pairing cites. */
  const documentOfCite =
    (pairing: AdmittedPairing, inScope: ReadonlySet<string>) =>
    (tag: string): string | null => {
      const sentence = parseSentenceHandle(tag);
      return sentence
        ? resolveLiveSentenceHandle(pairing, inScope, sentence, false).document
        : nameOfKept(inScope, deps.citations.find(pairing.id, extractCitationToken(tag)));
    };
  /** One no longer shared goes by the name the AI was given with the Citation, never a newer one. */
  const nameOfKept = (inScope: ReadonlySet<string>, kept: AgentCitation | null | undefined) =>
    kept
      ? ((inScope.has(kept.documentId)
          ? deps.documentsNamed([kept.documentId])[0]?.name
          : undefined) ?? kept.documentName)
      : null;
  /**
   * Finds a unique live, in-scope, citable Citation token of this pairing at edit distance 1 from
   * `rawInner` (#4033). Returns null whenever 0 or >= 2 candidates match, and never crosses
   * pairings or reveals walled/unshared/cited-outside Documents. A sentence handle is compared only
   * with the handles its conversation was given (`givenLive`, #4131).
   */
  const uniqueNearCitation = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    live: readonly LiveDocument[],
    rawInner: string,
    recheck: (kept: AgentCitation) => CitationRecheck = recheckKept,
  ): (NearCitationCandidate & { documentId: string }) | null => {
    const byCite = new Map<string, NearCitationCandidate & { documentId: string }>();
    for (const kept of deps.citations.near(pairing.id, rawInner)) {
      if (!inScope.has(kept.documentId) || deps.notCited(kept.passageId)) continue;
      const now = recheck(kept);
      if (now.check !== "found") continue;
      const cite = citeTag(kept.token);
      if (byCite.has(cite)) continue;
      byCite.set(cite, {
        cite,
        quote: kept.quote,
        document: withShownName(kept, live).documentName,
        documentId: kept.documentId,
        location: label(
          now.location ?? kept.location,
          now.pageFrom,
          now.pageTo,
          kept.documentId,
          kept.quote,
        ),
      });
      if (byCite.size > 1) return null;
    }
    if (byCite.size !== 1) return null;
    return byCite.values().next().value ?? null;
  };
  /** A given handle near a slipped one, while its Document is in reach at the write (#4131). */
  const givenLive =
    (pairing: AdmittedPairing, inScope: ReadonlySet<string>) => (each: NearGiven) => {
      const now = resolveLiveSentenceHandle(pairing, inScope, each.ref, false);
      return now.status === "found" && now.citation && now.passage
        ? {
            cite: each.cite,
            quote: now.citation.quote,
            document: now.citation.documentName,
          }
        : null;
    };
  /** The closest given handles to a slipped one, or null when none given is close (#4131). */
  const closestGiven = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    typed: string,
    most = 2,
  ) => {
    const closest = closestOf(givenNear(typed, given(), most), givenLive(pairing, inScope));
    const text = formatClosestAdvice(typed, closest, t);
    return text === null ? null : { text };
  };
  return {
    mint,
    usable,
    checkReach,
    leftToCheck,
    citeSentence,
    recheckKept,
    foundNow,
    isNotCitedPlace,
    passageSnapshot,
    handledPassage,
    resolvePassageCite,
    resolveLiveSentenceHandle,
    documentOfCite,
    uniqueNearCitation,
    givenLive,
    closestGiven,
  };
}
