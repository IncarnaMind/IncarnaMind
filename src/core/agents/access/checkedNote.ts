import { liveDocumentOf } from "../../../shared/citations";
import { LIBRARY_FACTS, libraryRow, sourceWords } from "../../../shared/libraryFacts";
import {
  type ChosenScopeCovered,
  countNoteCheckRows,
  isMarkScopeBeyondReach,
  summarizeCheckEnd,
  toldCheckRow,
} from "../../answers/checks/chosenScopeReach";
import { citationOf } from "../citationAttributes";
import { citeTag } from "../citations";
import type { AccessStage4 } from "./base";
import type {
  AgentCheckedClaim,
  AgentCheckedClaimPart,
  AgentCheckedNote,
  CheckEnd,
} from "./checkTypes";
import type { createCitationCore } from "./citationCore";
import {
  CLAIM_GROUPS,
  CLAIM_RESULTS,
  EXPLANATION_CHARS,
  LOCATION_CHARS,
  LOOK_LISTED,
  MAX_CHECKED_CLAIMS,
  READY_QUOTE_CHARS,
} from "./constants";
import type { createAccessShow } from "./show";
import { type AgentCheckRecord, clip, firstWords } from "./text";

export function createCheckedNote(
  base: AccessStage4,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  showMod: ReturnType<typeof createAccessShow>,
) {
  const { deps, fitWhile, t } = base;
  const { mint } = citationCoreMod;
  const { reachedRecord } = showMod;
  const checkEnd = (record: AgentCheckRecord, chosenCovered?: ChosenScopeCovered): CheckEnd =>
    summarizeCheckEnd(
      record.sentences,
      record.notChecked,
      chosenCovered,
      firstWords,
      (result) => CLAIM_RESULTS[result],
      LOOK_LISTED,
    );
  const countedNote = (record: AgentCheckRecord, chosenCovered?: ChosenScopeCovered) =>
    countNoteCheckRows(record.sentences, record.notChecked, chosenCovered);
  /**
   * The results a Note holds, as its page counts them, and what a Document says of each sentence
   * that needs a look: what this agent reaches only. The Documents read are in `read`.
   */
  const checkedNote = async (
    mindId: string,
  ): Promise<{ note: AgentCheckedNote; listed: number; read: string[]; readsUnknown: boolean }> => {
    const { record, granted, inScope, libVersion, chosenCovered } = await reachedRecord(mindId);
    const liveDocs = deps.liveDocuments();
    const read = new Set<string>();
    let readsUnknown = false;
    const noteReasonReads = (item: (typeof record.sentences)[number], showedSays: boolean) => {
      for (const docId of item.readDocumentIds ?? []) read.add(docId);
      if (showedSays && item.readSetUnknown) readsUnknown = true;
    };
    const listed = CLAIM_GROUPS.flatMap(([rows, group]) =>
      record.sentences
        .filter((item) => rows.some((row) => row === toldCheckRow(item, chosenCovered)))
        .map((item) => ({ ...item, group })),
    );
    const claims = listed.slice(0, MAX_CHECKED_CLAIMS).map((item): AgentCheckedClaim => {
      const unsaid = { says: null, document: null, location: null, quote: null, cite: null };
      const sentence = clip(item.text, READY_QUOTE_CHARS);
      const { group } = item;
      if (isMarkScopeBeyondReach(item.scope, item.userLibrary === true, chosenCovered)) {
        return {
          sentence,
          group,
          result: "not-checked",
          reason: "beyond-reach",
          ...unsaid,
          ...(item.walledReason && { says: item.says ?? t("agents.check.reasonKeptInside") }),
        };
      }
      // What the page calls Supported, not yet cited reads Supported here, not as the Not checked, found elsewhere it is stored as.
      const claim = {
        sentence,
        group,
        result:
          group === "canBeCited"
            ? ("supported" as const)
            : (item.verdictWord ?? CLAIM_RESULTS[item.result]),
        reason: group === "canBeCited" ? null : item.reason,
      };
      // A sentence whose check no longer stands (including after a grant or Library change) keeps no prior explanation or evidence.
      if (group === "notChecked") {
        if (item.walledReason) {
          return {
            ...claim,
            result: "not-checked",
            reason: "beyond-reach",
            ...unsaid,
            says: item.says ?? t("agents.check.reasonKeptInside"),
          };
        }
        return { ...claim, ...unsaid };
      }
      // A sentence judged in parts keeps nothing at the head and lists each part's word, reason and Document inside reach.
      if (group === "needLook" && item.parts && item.parts.length > 0) {
        const language = deps.language();
        const parts = item.parts.map((part): AgentCheckedClaimPart => {
          const partJudgedOn = part.judgedOn ? citationOf(part.judgedOn) : null;
          if (partJudgedOn?.documentId === LIBRARY_FACTS && part.evidence) {
            if (
              libVersion === null ||
              partJudgedOn.contentHash !== libVersion ||
              partJudgedOn.location?.kind !== "library" ||
              partJudgedOn.location.source.kind !== "scope"
            ) {
              return { word: part.word, says: null, document: null };
            }
            return {
              word: part.word,
              says:
                part.supported || part.says === null ? null : clip(part.says, EXPLANATION_CHARS),
              document: sourceWords(partJudgedOn.location.source, t, language),
            };
          }
          const resolvedPartDocId =
            (part.judgedOn ? liveDocumentOf(part.judgedOn, liveDocs)?.id : undefined) ??
            partJudgedOn?.documentId ??
            "";
          if (
            !partJudgedOn ||
            !part.evidence ||
            resolvedPartDocId === "" ||
            !inScope.has(resolvedPartDocId)
          ) {
            return { word: part.word, says: null, document: null };
          }
          read.add(resolvedPartDocId);
          return {
            word: part.word,
            says: part.supported || part.says === null ? null : clip(part.says, EXPLANATION_CHARS),
            document: part.evidence.name,
          };
        });
        const showedPartSays = parts.some((part) => part.says !== null);
        if (showedPartSays || parts.some((part) => part.document !== null)) {
          noteReasonReads(item, showedPartSays);
        }
        return { ...claim, ...unsaid, parts };
      }
      // A sentence that can be cited is given the Passage an Add would cite, not the one it rests on.
      const passage = group === "canBeCited" ? item.toCite : item;
      const judgedOn = passage?.judgedOn ? citationOf(passage.judgedOn) : null;
      if (passage && judgedOn?.documentId === LIBRARY_FACTS && passage.evidence) {
        if (
          libVersion === null ||
          judgedOn.contentHash !== libVersion ||
          judgedOn.location?.kind !== "library" ||
          judgedOn.location.source.kind !== "scope"
        ) {
          return { ...claim, ...unsaid };
        }
        const language = deps.language();
        const says = passage.says === null ? null : clip(passage.says, EXPLANATION_CHARS);
        noteReasonReads(item, says !== null);
        return {
          ...claim,
          says,
          document: sourceWords(judgedOn.location.source, t, language),
          location: clip(libraryRow(judgedOn.location, t, language), LOCATION_CHARS),
          quote: null,
          cite: null,
        };
      }
      // What a Document outside the pairing's Folders says stays there.
      const resolvedDocId =
        (passage?.judgedOn ? liveDocumentOf(passage.judgedOn, liveDocs)?.id : undefined) ??
        judgedOn?.documentId ??
        "";
      if (
        !passage ||
        !judgedOn ||
        !passage.evidence ||
        resolvedDocId === "" ||
        !inScope.has(resolvedDocId)
      ) {
        return { ...claim, ...unsaid };
      }
      read.add(resolvedDocId);
      const says = passage.says === null ? null : clip(passage.says, EXPLANATION_CHARS);
      noteReasonReads(item, says !== null);
      const resolvedJudgedOn =
        judgedOn.documentId === resolvedDocId
          ? judgedOn
          : { ...judgedOn, documentId: resolvedDocId };
      const { quote } = passage.evidence;
      const found =
        quote !== null &&
        resolvedJudgedOn.quote !== "" &&
        resolvedJudgedOn.passageId !== "" &&
        !deps.notCited(resolvedJudgedOn.passageId) &&
        deps.recheck(resolvedJudgedOn).check === "found";
      return {
        ...claim,
        says,
        document: passage.evidence.name,
        location:
          passage.evidence.location === null
            ? null
            : clip(passage.evidence.location, LOCATION_CHARS),
        quote: quote === null ? null : clip(quote, READY_QUOTE_CHARS),
        cite: found ? citeTag(mint(granted, { ...judgedOn, check: "found" }).token) : null,
      };
    });
    return {
      note: { models: record.models, ...countedNote(record, chosenCovered), claims },
      listed: listed.length,
      read: [...read],
      readsUnknown,
    };
  };
  /** Fits a checked Note's `claims` inside the enclosing result `wrap` (#3941). */
  const fitChecked = <R extends object>(
    note: AgentCheckedNote,
    totalListed: number,
    wrap: (fitted: AgentCheckedNote) => R,
  ): R =>
    fitWhile(note.claims.length, (count) => {
      const omitted = totalListed - count;
      return wrap({
        ...note,
        claims: note.claims.slice(0, count),
        ...(count < note.claims.length && {
          left: t(omitted === 1 ? "agents.check.claimsLeft.one" : "agents.check.claimsLeft.other", {
            count: omitted,
            total: totalListed,
          }),
        }),
      });
    }).result;
  return { checkEnd, countedNote, checkedNote, fitChecked };
}
