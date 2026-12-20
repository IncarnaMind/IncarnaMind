import { summarizeNoteRead } from "../../../shared/noteRead";
import { withoutOverlap } from "../../answers/documentText";
import { NOT_IN_A_FOLDER_ID } from "../../api";
import type { WindowedPassage } from "../../documents/search";
import { summarizeFolderParts } from "../noteSearchScope";
import {
  MAX_PHRASE_CHARS,
  MAX_PHRASE_PARTS,
  MAX_PHRASES,
  type Phrase,
  phrasesFrom,
} from "../phraseMatches";
import { type PartSegment, wordsPrint } from "../readParts";
import { AgentRefusedError, text } from "../refusals";
import type { ResultBound } from "../resultBound";
import { partReadCursor } from "../runCallTypes";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import { MAX_LISTED_PART_CHARS, MAX_TAIL_PARTS, READ_DOCUMENTS } from "./constants";
import type { AgentAccess } from "./interface";
import { type PartPlan, TAIL_BATCH } from "./partPlan";
import { hasUnlentExamples, reachedFolders } from "./reach";
import type { createReadDocument } from "./readDocument";
import type { createAccessReadNamed } from "./readNamed";
import type { createReadParts } from "./readParts";
import type { createReadState } from "./readState";
import type { createAccessScope } from "./scope";
import { joinLeft } from "./text";

export function createReadTools(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  readStateMod: ReturnType<typeof createReadState>,
  readDocumentMod: ReturnType<typeof createReadDocument>,
  readPartsMod: ReturnType<typeof createReadParts>,
  readNamedMod: ReturnType<typeof createAccessReadNamed>,
) {
  const { call, currentPartBound, deps, pairingId, phraseSearch, readPart, t } = base;
  const { clipLabel } = callFormatMod;
  const { scopeOf, unreadLine, unreadOf } = scopeMod;
  const { repeatedOf } = readStateMod;
  const { handOver } = readDocumentMod;
  const { filedIn, partsOf } = readPartsMod;
  const { readStarting } = readNamedMod;
  /**
   * The Passages a Document holds past `last` now, read in batches while what they show, without
   * what each repeats of the one before, could still fit one part, and while what they hold could
   * fit a few, as Passages that repeat each other show nothing; and the first Passage past those
   * read, if the Document holds more, so the part always says where to read on (#3970).
   */
  const tailOf = (
    documentId: string,
    last: WindowedPassage | undefined,
    after: number,
    limit: ResultBound,
  ): { tail: WindowedPassage[]; beyond?: WindowedPassage } => {
    const tail: WindowedPassage[] = [];
    let previous = last;
    let shown = 0;
    let held = 0;
    let from = after + 1;
    const room = () => shown <= limit.bytes && held <= MAX_TAIL_PARTS * limit.bytes;
    while (room()) {
      const batch = deps.passagesBetween(documentId, from, from + TAIL_BATCH - 1);
      if (batch.length === 0) return { tail };
      const trimmed = withoutOverlap(previous ? [previous, ...batch] : batch, repeatedOf);
      const lengths = new Map(trimmed.map((each) => [each.passageId, each.text.length]));
      for (const passage of batch) {
        if (!room()) break;
        tail.push(passage);
        shown += lengths.get(passage.passageId) ?? 0;
        held += passage.text.length;
      }
      previous = tail.at(-1);
      from = (previous?.position ?? from) + 1;
    }
    const beyond = deps.passagesBetween(documentId, from, from + TAIL_BATCH - 1)[0];
    return { tail, ...(beyond && { beyond }) };
  };
  /**
   * Whether a later part of a Document split over parts finds the words before it other than those
   * counted, as when it was edited near its start, not yet named in this plan. Words, not Passage
   * ids: each version stores every Passage again under a new id, so an end added since, as a
   * Meeting being recorded adds, leaves the words before as they were (#3970).
   */
  const changedBefore = (served: PartPlan, segment: PartSegment, version: string | undefined) => {
    const counted = served.split.get(segment.documentId);
    if (!counted || counted.version === version || served.reread.has(segment.documentId)) {
      return false;
    }
    const before = counted.passages.filter((each) => each.position < segment.from);
    if (before.length === 0) return false;
    const now = deps.passagesBetween(segment.documentId, 0, segment.from - 1);
    return (
      now.length !== before.length ||
      now.some(
        (each, at) =>
          each.position !== before[at]?.position || wordsPrint(each.text) !== before[at]?.words,
      )
    );
  };
  /**
   * The phrases a search takes (#3970): each taken apart at its sentence ends, none twice. Given
   * more than one call takes, the first ones, and a line naming the rest by place (#4033).
   */
  const phrasesOf = (given: unknown): { phrases: Phrase[]; unsearched: string | undefined } => {
    if (!Array.isArray(given) || given.length === 0) {
      throw new AgentRefusedError("invalid", "phrases must list the words a sentence uses.");
    }
    const taken = phrasesFrom(given, (each) => text(each, "Each phrase", MAX_PHRASE_CHARS));
    if (taken.phrases.length === 0) {
      throw new AgentRefusedError("invalid", "phrases must list the words a sentence uses.");
    }
    const first = taken.whole + (taken.inPart ? 2 : 1);
    const limits = { phrases: MAX_PHRASES, sentences: MAX_PHRASE_PARTS };
    const unsearched = joinLeft(
      taken.inPart
        ? t("agents.search.phraseInPart", { phrase: taken.whole + 1, ...limits })
        : undefined,
      first > given.length
        ? undefined
        : t(
            first === given.length
              ? "agents.search.phrasesUnsearched.one"
              : "agents.search.phrasesUnsearched.other",
            { first, last: given.length, given: given.length, ...limits },
          ),
    );
    return { phrases: taken.phrases, unsearched };
  };
  const methods: Pick<
    AgentAccess,
    "searchPhrases" | "readParts" | "folderParts" | "noteFolderParts" | "examplesNotShared"
  > &
    ThisType<AgentAccess> = {
    searchPhrases(input, signal) {
      const given: unknown = input?.phrases;
      const summary = Array.isArray(given)
        ? given.filter((each) => typeof each === "string").join(" · ")
        : "";
      return call("search", summary, [READ_DOCUMENTS], (pairing) =>
        phraseSearch(pairing, input, signal),
      );
    },
    readParts(input) {
      const limit = currentPartBound();
      return call(
        "read_passages",
        "",
        [READ_DOCUMENTS],
        async (pairing) => {
          const reach = new Set(scopeOf(pairing, undefined));
          const { result, passages, folder, disclosedDocumentIds, reads, declared, chosen } =
            await readPart(pairing, reach, input, limit);
          const named = summarizeNoteRead(
            result.documents.map((each) => ({ id: each.documentId, name: each.document })),
            folder,
            t,
          );
          return {
            result,
            bound: limit,
            count: passages,
            documentIds: [...named.documentIds],
            ...(disclosedDocumentIds.length > 0 && { disclosedDocumentIds }),
            summary: named.summary,
            ...(named.readBatch && { readBatch: named.readBatch }),
            readCursor: partReadCursor(result, { ...chosen, cited: input.cited }),
            ...(reads.length > 0 && { reads }),
            ...(declared && { declared }),
          };
        },
        undefined,
        (pairing) => readStarting(pairing, input),
      );
    },
    folderParts(folderId) {
      const pairing = deps.reachOf(pairingId);
      if (!reachedFolders(deps, pairing).has(folderId)) return null;
      const docIds = filedIn(folderId, new Set(scopeOf(pairing, undefined)));
      if (docIds.length === 0) return null;
      const unread = unreadOf(docIds);
      const line = unreadLine(unread, docIds.length);
      const raw =
        folderId === NOT_IN_A_FOLDER_ID ? "" : deps.folders().find((f) => f.id === folderId)?.name;
      const asked = { asked: { folderId }, cited: true, listed: false } as const;
      const count = (ids: string[]) => partsOf(pairing, ids, line, asked, MAX_LISTED_PART_CHARS);
      return summarizeFolderParts(
        folderId,
        clipLabel(raw ?? ""),
        docIds,
        unread,
        line,
        count,
        handOver,
      );
    },
    noteFolderParts(mindId) {
      const mind = deps.minds().find((each) => each.id === mindId);
      return mind ? this.folderParts(mind.folderId ?? NOT_IN_A_FOLDER_ID) : null;
    },
    examplesNotShared() {
      try {
        return hasUnlentExamples(deps, deps.admit(pairingId))
          ? t("agents.read.examplesNotShared")
          : null;
      } catch (error) {
        if (error instanceof AgentRefusedError) return null;
        throw error;
      }
    },
  };
  return { tailOf, changedBefore, phrasesOf, ...methods };
}
