/**
 * `read_passages` of one Passage by `passageId`, with the Passages around it, as many as a Tool
 * result holds (#3989).
 */

import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { WindowedPassage } from "../documents/search";
import type {
  AdmittedPairing,
  AgentAccessDeps,
  AgentReadInput,
  AgentReadResult,
  DocumentState,
  Done,
} from "./access";
import {
  formatCitedTimedText,
  formatCitedWindow,
  type PassageCiteRegistry,
  type PassagePlace,
} from "./passageCites";
import type { PassageReading } from "./passageWindowFormat";
import type { RunCallRead } from "./readCoverage";
import { AgentRefusedError, NotReachedError, whole } from "./refusals";
import { type ResultBound, resultFits as resultFitsBound } from "./resultBound";
import { notePassageMeta } from "./sessionPassages";

/** Specific Passages read across more than one Document (`read_passages` with `passageIds`, #3989). */
export interface AgentReadManyPassagesResult {
  documents: {
    documentId: string;
    document: string;
    passages: { passageId: string; location: string | null; text: string; timedText?: string }[];
    state: string;
  }[];
  left?: string;
  notRead?: string;
}

export interface PassageReadTools {
  deps: Pick<AgentAccessDeps, "documentsNamed" | "notCited" | "passagesBetween">;
  t: (key: MessageKey, params?: MessageParams) => string;
  bound: ResultBound;
  maxAround: number;
  passageCites: PassageCiteRegistry;
  clip: (text: string, max: number) => string;
  scopeOf: (pairing: AdmittedPairing, folderIds: unknown) => string[];
  passageInScope: (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    passageId: unknown,
    notFound?: (id: string) => string,
  ) => WindowedPassage;
  passageReading: (
    passage: WindowedPassage,
    window?: { start: number; end: number },
  ) => PassageReading;
  placeOf: (passage: WindowedPassage) => PassagePlace;
  partialFor: (documentIds: readonly string[]) => { id: string; name: string; notRead: string }[];
  passagesFrom: (documentId: string, from: number) => number;
  stateSaid: (state: DocumentState) => string;
  readCall: <T>(
    input: AgentReadInput,
    run: (pairing: AdmittedPairing) => Done<T> | Promise<Done<T>>,
    failedSummary?: () => string,
  ) => Promise<T>;
  currentPartBound: () => ResultBound;
  readOn: (
    pairing: AdmittedPairing,
    reach: ReadonlySet<string>,
    given: unknown,
    cited: boolean,
    inDocument?: string,
    limit?: ResultBound,
  ) => { result: AgentReadResult; read: RunCallRead };
  readStart: (
    pairing: AdmittedPairing,
    reach: ReadonlySet<string>,
    given: unknown,
    cited: boolean,
    limit?: ResultBound,
  ) => Promise<{ result: AgentReadResult; read: RunCallRead }>;
  partOf: (
    pairing: AdmittedPairing,
    documentId: string,
    position: number,
    cited: boolean,
    from?: number,
    until?: number,
  ) => { result: AgentReadResult; read: RunCallRead };
}

export const START_FROM_ALIASES = /^(?:0|start|beginning|first|top)$/i;

export function createReadOnePassage(tools: PassageReadTools) {
  const {
    deps,
    t,
    bound,
    maxAround: MAX_AROUND,
    passageCites,
    clip,
    scopeOf,
    readCall,
    currentPartBound,
    readOn,
    readStart,
    passageInScope,
    passageReading,
    placeOf,
    partialFor,
    passagesFrom,
    stateSaid,
    partOf,
  } = tools;
  const resultFits = (value: object) => resultFitsBound(value, bound);
  const formatReadPassage = (
    pairing: AdmittedPairing,
    each: WindowedPassage,
    cited: boolean,
  ): AgentReadResult["passages"][number] => {
    const reading = passageReading(each);
    let textShown = each.text;
    let timedShown = reading.timedText;
    if (cited && !deps.notCited(each.passageId)) {
      const indexed = passageCites.indexPassage(
        pairing.id,
        each.passageId,
        each.contentHash,
        each.text,
        placeOf(each),
        each.documentKind,
      );
      textShown = formatCitedWindow(each.text, 0, each.text.length, indexed);
      if (timedShown !== undefined) {
        timedShown = formatCitedTimedText(timedShown, indexed);
      }
    }
    if (reading.sheetRows) textShown = reading.sheetRows(textShown, 0);
    const entry: AgentReadResult["passages"][number] = {
      passageId: each.passageId,
      location: reading.location,
      ...(timedShown !== undefined && { timedText: timedShown }),
      text: textShown,
    };
    notePassageMeta(entry, { contentHash: each.contentHash, whole: cited });
    return entry;
  };

  const readSinglePassage = (
    pairing: AdmittedPairing,
    reach: ReadonlySet<string>,
    singlePassageId: unknown,
    inDocument: string | undefined,
    before: number,
    after: number,
    cited: boolean,
  ): Done<AgentReadResult> => {
    const passage = passageInScope(pairing, reach, singlePassageId, (id) =>
      inDocument !== undefined && reach.has(inDocument)
        ? t("agents.read.passageUnknown", { passageId: clip(id, 60) })
        : t("agents.problem.not-found"),
    );
    const documentId = passage.documentId;
    const from = Math.max(0, passage.position - before);
    const to = passage.position + after;
    const read = deps.passagesBetween(documentId, Math.max(0, from - 1), to + 1);
    const inRange = read.filter((each) => each.position >= from && each.position <= to);
    const first = inRange[0];
    if (!first) throw new NotReachedError(t("agents.problem.not-found"));
    const previous = read.find((each) => each.position === from - 1)?.passageId ?? null;
    const next = read.find((each) => each.position === to + 1)?.passageId ?? null;
    const notRead = partialFor([documentId])[0]?.notRead ?? null;
    const rest = next === null ? 0 : passagesFrom(documentId, to + 1);
    const state: DocumentState =
      next !== null
        ? { kind: "next", count: rest, total: to + 1 + rest }
        : previous === null
          ? { kind: "whole" }
          : { kind: "end" };
    const asked: AgentReadResult = {
      documentId,
      document: first.documentName,
      passages: inRange.map((each) => formatReadPassage(pairing, each, cited)),
      previous,
      next,
      state: stateSaid(state),
      ...(notRead !== null && { notRead }),
    };
    // Too long beside its neighbours: the Passage asked for, read on from it as a part is (#3941).
    const part = resultFits(asked) ? null : partOf(pairing, documentId, passage.position, cited);
    const result = part ? part.result : asked;
    const readRecord: RunCallRead = part
      ? part.read
      : {
          documentId,
          contentHash: first.contentHash,
          totalParts: next === null ? (inRange.at(-1)?.position ?? 0) + 1 : to + 1 + rest,
          ...(notRead !== null && { incomplete: true }),
          parts: inRange.map((each) => ({
            position: each.position,
            start: 0,
            end: each.text.length,
            requiredStart: 0,
            requiredEnd: each.text.length,
          })),
        };
    return {
      result,
      count: result.passages.length,
      documentIds: [documentId],
      summary: first.documentName.trim(),
      reads: [readRecord],
    };
  };

  const readRun = async (
    pairing: AdmittedPairing,
    input: AgentReadInput,
    limit: ResultBound,
    failed: (summary: string) => void,
  ): Promise<Done<AgentReadResult>> => {
    if (input?.part !== undefined) {
      throw new AgentRefusedError(
        "invalid",
        t(
          input.passageId !== undefined ||
            input.passageIds !== undefined ||
            input.from !== undefined
            ? "agents.read.partsOrOne"
            : "agents.read.partOfWhat",
        ),
      );
    }
    if (input?.passageIds !== undefined || Array.isArray(input?.passageId)) {
      throw new AgentRefusedError("invalid", t("agents.read.passageIdOrList"));
    }
    const reach = new Set(scopeOf(pairing, undefined));
    const cited = input?.cited === true;
    const inDocument = typeof input?.documentId === "string" ? input.documentId : undefined;
    const around = (given: unknown, what: string) =>
      Math.min(MAX_AROUND, whole(given, what, 0, Number.MAX_SAFE_INTEGER, 0));

    if (input?.passageId === undefined) {
      if (input?.from === undefined && input?.documentId === undefined) {
        throw new AgentRefusedError("invalid", t("agents.read.missingTarget"));
      }
      try {
        const rawFrom = typeof input?.from === "number" ? String(input.from) : input?.from;
        const startAlias =
          inDocument !== undefined &&
          typeof rawFrom === "string" &&
          (rawFrom.trim() === "" || START_FROM_ALIASES.test(rawFrom.trim()));
        const { result, read } =
          input?.from !== undefined && !startAlias
            ? readOn(pairing, reach, rawFrom, cited, inDocument, limit)
            : await readStart(pairing, reach, input?.documentId, cited, limit);
        const restart =
          typeof rawFrom === "string" && rawFrom !== "" && !startAlias
            ? rawFrom
            : result.passages[0]?.passageId;
        const readCursor =
          result.next !== null || restart !== undefined
            ? {
                ...(result.next !== null && { next: result.next }),
                ...(restart !== undefined && { restart }),
              }
            : undefined;
        // The Document it read, by its name: what the Note's line says it is reading (#3677).
        return {
          result,
          bound: limit,
          count: result.passages.length,
          documentIds: [result.documentId],
          summary: result.document.trim(),
          ...(readCursor && { readCursor }),
          reads: [read],
        };
      } catch (error) {
        if (typeof input?.documentId === "string" && reach.has(input.documentId)) {
          failed(deps.documentsNamed([input.documentId])[0]?.name ?? "");
        }
        throw error;
      }
    }
    return readSinglePassage(
      pairing,
      reach,
      input.passageId,
      inDocument,
      around(input.before, "before"),
      around(input.after, "after"),
      cited,
    );
  };

  const readPassages = (input: AgentReadInput): Promise<AgentReadResult> => {
    const limit = currentPartBound();
    let failedSummary = "";
    return readCall(
      input,
      (pairing) =>
        readRun(pairing, input, limit, (name) => {
          failedSummary = name;
        }),
      () => failedSummary,
    );
  };

  return { formatReadPassage, readSinglePassage, readPassages };
}
