/**
 * `read_passages` of a list of Passages by `passageIds`, within one Document or across several,
 * in what a Tool result holds (#3989).
 */

import { notReadSummary } from "../documents/notRead";
import type { WindowedPassage } from "../documents/search";
import type {
  AdmittedPairing,
  AgentReadInput,
  AgentReadNamedRef,
  AgentReadResult,
  Done,
} from "./access";
import type { RunCallRead } from "./readCoverage";
import type {
  AgentReadManyPassagesResult,
  createReadOnePassage,
  PassageReadTools,
} from "./readOnePassage";
import { AgentRefusedError, text, whole } from "./refusals";
import { fitWhile as fitWhileBound } from "./resultBound";

export function createReadManyPassages(
  tools: PassageReadTools,
  one: ReturnType<typeof createReadOnePassage>,
) {
  const { deps, t, bound, maxAround: MAX_AROUND, clip, scopeOf, readCall } = tools;
  const { passageInScope, partialFor, passagesFrom, partOf } = tools;
  const fitWhile = <R extends object>(total: number, build: (count: number) => R) =>
    fitWhileBound(total, build, bound);
  const { formatReadPassage, readSinglePassage } = one;
  const readMany = (
    pairing: AdmittedPairing,
    input: AgentReadInput,
  ): Done<AgentReadResult | AgentReadManyPassagesResult> => {
    const rawPassageList =
      input?.passageIds !== undefined
        ? input.passageIds
        : Array.isArray(input?.passageId)
          ? input.passageId
          : undefined;
    if (input?.part !== undefined) {
      throw new AgentRefusedError("invalid", t("agents.read.partsOrOne"));
    }
    if (
      input?.passageIds !== undefined &&
      input?.passageId !== undefined &&
      !Array.isArray(input.passageId)
    ) {
      throw new AgentRefusedError("invalid", t("agents.read.passageIdOrList"));
    }
    if (!Array.isArray(rawPassageList) || rawPassageList.length === 0) {
      throw new AgentRefusedError("invalid", t("agents.read.emptyPassageIds"));
    }
    const reach = new Set(scopeOf(pairing, undefined));
    const cited = input?.cited === true;
    const inDocument = typeof input?.documentId === "string" ? input.documentId : undefined;
    const around = (given: unknown, what: string) =>
      Math.min(MAX_AROUND, whole(given, what, 0, Number.MAX_SAFE_INTEGER, 0));
    const before = around(input?.before, "before");
    const after = around(input?.after, "after");
    const uniqueIds = [...new Set(rawPassageList.map((each) => text(each, "passageId", 200)))];
    if (uniqueIds.length === 1) {
      return readSinglePassage(pairing, reach, uniqueIds[0], inDocument, before, after, cited);
    }
    const byDocument = new Map<
      string,
      { document: string; passages: Map<number, WindowedPassage> }
    >();
    for (const id of uniqueIds) {
      const found = passageInScope(pairing, reach, id, (unknownId) =>
        inDocument !== undefined && reach.has(inDocument)
          ? t("agents.read.passageUnknown", { passageId: clip(unknownId, 60) })
          : t("agents.problem.not-found"),
      );
      let bucket = byDocument.get(found.documentId);
      if (!bucket) {
        bucket = { document: found.documentName, passages: new Map() };
        byDocument.set(found.documentId, bucket);
      }
      if (before === 0 && after === 0) {
        bucket.passages.set(found.position, found);
      } else {
        const fromPos = Math.max(0, found.position - before);
        const toPos = found.position + after;
        for (const each of deps.passagesBetween(found.documentId, fromPos, toPos)) {
          bucket.passages.set(each.position, each);
        }
      }
    }
    const grouped = [...byDocument.entries()].map(([docId, bucket]) => ({
      documentId: docId,
      document: bucket.document,
      passages: [...bucket.passages.values()].sort((a, b) => a.position - b.position),
    }));
    const orderedEntries = grouped.flatMap((group) =>
      group.passages.map((passage) => ({
        documentId: group.documentId,
        document: group.document,
        passage,
        formatted: formatReadPassage(pairing, passage, cited),
      })),
    );
    const allDocIds = grouped.map((group) => group.documentId);
    const partialById = new Map(partialFor(allDocIds).map((each) => [each.id, each]));
    const notReadFor = (docIds: readonly string[]) =>
      notReadSummary(
        docIds.flatMap((id) => {
          const partial = partialById.get(id);
          return partial ? [partial] : [];
        }),
      );
    const readRecordFor = (
      documentId: string,
      passages: readonly WindowedPassage[],
    ): RunCallRead | null => {
      const first = passages[0];
      const last = passages.at(-1);
      if (!first || !last) return null;
      return {
        documentId,
        contentHash: first.contentHash,
        totalParts: last.position + 1 + passagesFrom(documentId, last.position + 1),
        ...(partialById.has(documentId) && { incomplete: true }),
        parts: passages.map((each) => ({
          position: each.position,
          start: 0,
          end: each.text.length,
          requiredStart: 0,
          requiredEnd: each.text.length,
        })),
      };
    };
    const leftFor = (omitted: number) =>
      omitted > 0
        ? t(omitted === 1 ? "agents.read.passageIdsLeft.one" : "agents.read.passageIdsLeft.other", {
            count: omitted,
          })
        : undefined;

    if (grouped.length === 1 && grouped[0]) {
      const only = grouped[0];
      const notRead = notReadFor([only.documentId]);
      const buildOne = (count: number): AgentReadResult => {
        const kept = orderedEntries.slice(0, count);
        const firstKept = kept[0]?.passage;
        const lastKept = kept.at(-1)?.passage;
        const previous =
          firstKept && firstKept.position > 0
            ? (deps.passagesBetween(
                only.documentId,
                firstKept.position - 1,
                firstKept.position - 1,
              )[0]?.passageId ?? null)
            : null;
        const next = lastKept
          ? (deps.passagesBetween(only.documentId, lastKept.position + 1, lastKept.position + 1)[0]
              ?.passageId ?? null)
          : null;
        const leftLine = leftFor(orderedEntries.length - kept.length);
        return {
          documentId: only.documentId,
          document: only.document,
          passages: kept.map((each) => each.formatted),
          previous,
          next,
          state: t(
            kept.length === 1
              ? "agents.read.selectedPassages.one"
              : "agents.read.selectedPassages.other",
            { count: kept.length },
          ),
          ...(leftLine !== undefined && { left: leftLine }),
          ...(notRead !== null && { notRead }),
        };
      };
      const fitted = fitWhile(orderedEntries.length, buildOne);
      const overflowLeft = fitted.count === 0 ? leftFor(orderedEntries.length - 1) : undefined;
      const firstPosition = orderedEntries[0]?.passage.position ?? 0;
      const sliced =
        fitted.count > 0
          ? null
          : partOf(pairing, only.documentId, firstPosition, cited, 0, firstPosition);
      const result: AgentReadResult = sliced
        ? {
            ...sliced.result,
            ...(overflowLeft !== undefined && { left: overflowLeft }),
          }
        : fitted.result;
      const readRecord = sliced
        ? sliced.read
        : readRecordFor(
            only.documentId,
            orderedEntries.slice(0, fitted.count).map((each) => each.passage),
          );
      return {
        result,
        count: result.passages.length,
        documentIds: [only.documentId],
        summary: only.document.trim(),
        ...(readRecord && { reads: [readRecord] }),
      };
    }

    const buildMany = (count: number): AgentReadManyPassagesResult => {
      const kept = orderedEntries.slice(0, count);
      const docs = new Map<
        string,
        {
          documentId: string;
          document: string;
          passages: AgentReadResult["passages"];
        }
      >();
      for (const item of kept) {
        let doc = docs.get(item.documentId);
        if (!doc) {
          doc = { documentId: item.documentId, document: item.document, passages: [] };
          docs.set(item.documentId, doc);
        }
        doc.passages.push(item.formatted);
      }
      const leftLine = leftFor(orderedEntries.length - kept.length);
      const shownNotRead = notReadFor([...docs.keys()]);
      return {
        documents: [...docs.values()].map((doc) => ({
          ...doc,
          state: t(
            doc.passages.length === 1
              ? "agents.read.selectedPassages.one"
              : "agents.read.selectedPassages.other",
            { count: doc.passages.length },
          ),
        })),
        ...(leftLine !== undefined && { left: leftLine }),
        ...(shownNotRead !== null && { notRead: shownNotRead }),
      };
    };
    const fitted = fitWhile(orderedEntries.length, buildMany);
    if (fitted.count === 0 && orderedEntries[0]) {
      const first = orderedEntries[0];
      const sliced = partOf(
        pairing,
        first.documentId,
        first.passage.position,
        cited,
        0,
        first.passage.position,
      );
      const leftLine = leftFor(orderedEntries.length - 1);
      const result: AgentReadResult = {
        ...sliced.result,
        ...(leftLine !== undefined && { left: leftLine }),
      };
      return {
        result,
        count: result.passages.length,
        documentIds: [first.documentId],
        summary: first.document.trim(),
        reads: [sliced.read],
      };
    }
    const result = fitted.result;
    const shownDocIds = result.documents.map((doc) => doc.documentId);
    const keptEntries = orderedEntries.slice(0, fitted.count);
    const reads = shownDocIds.flatMap((docId) => {
      const passages = keptEntries.filter((e) => e.documentId === docId).map((e) => e.passage);
      const record = readRecordFor(docId, passages);
      return record ? [record] : [];
    });
    const summary = result.documents
      .slice(0, 2)
      .map((doc) => doc.document.trim())
      .join(" · ");
    return {
      result,
      count: result.documents.reduce((sum, doc) => sum + doc.passages.length, 0),
      documentIds: shownDocIds,
      summary,
      ...(reads.length > 0 && { reads }),
    };
  };

  return (input: AgentReadInput): Promise<AgentReadResult | AgentReadManyPassagesResult> =>
    readCall(input, (pairing) => readMany(pairing, input));
}

const nonEmptyIds = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((id): id is string => typeof id === "string" && id !== "") : [];

/** Target reference for the live step before a `read_passages` call finishes (#3989). */
export function readStartingRef(
  input: AgentReadInput,
  planRef: (plan: string) => AgentReadNamedRef | null,
): AgentReadNamedRef | null {
  const passageId = [input.passageId, input.from].find((each) => typeof each === "string");
  if (typeof passageId === "string") return { passageId };
  const passageIds = nonEmptyIds(
    input.passageIds ?? (Array.isArray(input.passageId) ? input.passageId : undefined),
  );
  if (passageIds.length > 0) return { passageIds };
  if (typeof input.documentId === "string") return { documentId: input.documentId };
  const documentIds = nonEmptyIds(input.documentIds);
  if (documentIds.length > 0) return { documentIds };
  if (typeof input.folderId === "string") return { folderId: input.folderId };
  return typeof input.plan === "string" ? planRef(input.plan.trim()) : null;
}
