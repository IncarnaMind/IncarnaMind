import { withoutOverlap } from "../../answers/documentText";
import type { WindowedPassage } from "../../documents/search";
import type { RunCallRead, RunCallReadPart } from "../readCoverage";
import { NotReachedError } from "../refusals";
import {
  fitWhile as fitWhileBound,
  joinedTokens,
  jsonSize,
  type ResultBound,
  resultSize,
} from "../resultBound";
import { notePassageMeta } from "../sessionPassages";
import type { AccessStage2 } from "./base";
import { PART_BATCH, PIECE } from "./constants";
import type { AdmittedPairing } from "./noteTypes";
import { ANY_STATE, type DocumentState, type LaterParts } from "./partPlan";
import type { createReadState } from "./readState";
import type { AgentReadResult } from "./readTypes";
import type { createAccessScope } from "./scope";
import { pieceEnd } from "./text";

export function createReadPartOf(
  base: AccessStage2,
  scopeMod: ReturnType<typeof createAccessScope>,
  readStateMod: ReturnType<typeof createReadState>,
) {
  const { bound, deps, t } = base;
  const { partialFor } = scopeMod;
  const { passagesFrom, readEntry, repeatedOf, segmentNext, stateSaid, widestSaid } = readStateMod;
  /**
   * A part of a Document, from the Passage at `position` on (from its character `from` when a part
   * before ended inside it): its Passages in reading order, each without what it repeats of the one
   * before (Passages overlap), as many as fit in the bound as the result is sent, and always some;
   * up to the Passage at `until` when given, a planned segment's last, whose later `parts` give
   * the rest. A Passage longer than a part, as in a Document with no paragraph breaks, is read a
   * piece at a time (#3941).
   */
  const partOf = (
    pairing: AdmittedPairing,
    documentId: string,
    position: number,
    cited: boolean,
    from = 0,
    until?: number,
    parts?: LaterParts,
    limit: ResultBound = bound,
  ): { result: AgentReadResult; read: RunCallRead } => {
    const passages: AgentReadResult["passages"] = [];
    const readParts: RunCallReadPart[] = [];
    let contentHash: string | null = null;
    let lastPosition = -1;
    let behind = position > 0 ? deps.passagesBetween(documentId, position - 1, position - 1) : [];
    const previous = behind[0]?.passageId ?? null;
    let document: string | null = null;
    let next: string | null = null;
    let nextAt = 0;
    let size = { tokens: 0, bytes: 0 };
    const onward = (passage: WindowedPassage, at: number, measuring = false) =>
      until !== undefined
        ? segmentNext(passage, at, until, parts, measuring)
        : at > 0
          ? `${passage.passageId}${PIECE}${at}`
          : passage.passageId;
    const widest = widestSaid(...ANY_STATE);
    const room = jsonSize({ state: widest });
    const entryOf = (passage: WindowedPassage, window: { start: number; end: number }) => {
      const entry = readEntry(pairing, passage, window, cited);
      notePassageMeta(entry, {
        contentHash: passage.contentHash,
        whole: cited && window.start === 0 && window.end === passage.text.length,
      });
      return entry;
    };
    const fits = (cost: { tokens: number; bytes: number }) =>
      size.tokens + cost.tokens <= limit.tokens && size.bytes + cost.bytes <= limit.bytes;
    const notRead = partialFor([documentId])[0]?.notRead ?? null;
    for (let at = position; next === null && at <= (until ?? at); at += PART_BATCH) {
      const batch = deps.passagesBetween(
        documentId,
        at,
        Math.min(at + PART_BATCH - 1, until ?? Number.MAX_SAFE_INTEGER),
      );
      const first = batch[0];
      if (!first) break;
      if (document === null) {
        document = first.documentName;
        const opening = resultSize(
          {
            documentId,
            document,
            passages,
            previous,
            next: onward(first, first.text.length, true),
            ...(notRead !== null && { notRead }),
          },
          limit,
        );
        size = {
          tokens: opening.tokens + joinedTokens([room], limit),
          bytes: opening.bytes + room.bytes,
        };
      }
      const shown = new Map(
        withoutOverlap([...behind, ...batch], repeatedOf).map((each) => [
          each.passageId,
          each.text,
        ]),
      );
      for (const passage of batch) {
        const rawText = shown.get(passage.passageId);
        if (rawText === undefined) continue;
        const requiredStart = passage.text.length - rawText.length;
        const window = {
          start: Math.max(requiredStart, passage.position === position ? from : 0),
          end: passage.text.length,
        };
        const entry = entryOf(passage, window);
        const cost = resultSize(entry, limit);
        if (fits(cost)) {
          passages.push(entry);
          readParts.push({
            position: passage.position,
            start: window.start,
            end: window.end,
            requiredStart,
            requiredEnd: passage.text.length,
          });
          if (contentHash === null) contentHash = passage.contentHash;
          lastPosition = passage.position;
          size = { tokens: size.tokens + cost.tokens + 1, bytes: size.bytes + cost.bytes + 1 };
          continue;
        }
        next = onward(passage, 0);
        nextAt = passage.position;
        if (passages.length === 0) {
          const span = window.end - window.start;
          const endFor = (chars: number) => {
            const raw = Math.min(window.end, window.start + Math.max(1, chars));
            if (raw >= window.end) return window.end;
            const snapped = pieceEnd(passage.text, raw);
            const bounded = snapped > window.start ? snapped : raw;
            const code = passage.text.charCodeAt(bounded - 1);
            return bounded > window.start + 1 && code >= 0xd800 && code <= 0xdbff
              ? bounded - 1
              : bounded;
          };
          const piece = fitWhileBound(
            span,
            (chars) => {
              const end = endFor(chars);
              return {
                documentId,
                document,
                passages: [entryOf(passage, { start: window.start, end })],
                previous,
                next: onward(passage, end, true),
                state: widest,
                ...(notRead !== null && { notRead }),
              };
            },
            limit,
          );
          const end = endFor(piece.count);
          passages.push(entryOf(passage, { start: window.start, end }));
          readParts.push({
            position: passage.position,
            start: window.start,
            end,
            requiredStart,
            requiredEnd: passage.text.length,
          });
          if (contentHash === null) contentHash = passage.contentHash;
          lastPosition = passage.position;
          if (end < window.end) {
            next = onward(passage, end);
          } else {
            next = null;
            continue;
          }
        }
        break;
      }
      behind = batch.slice(-1);
    }
    if (document === null) throw new NotReachedError(t("agents.problem.not-found"));
    // An agent that writes from a part it skimmed or stopped at is told, as it reads, what it hasn't.
    const later =
      until !== undefined &&
      parts !== undefined &&
      deps.passagesBetween(documentId, until + 1, until + 1).length > 0
        ? parts
        : undefined;
    let state: DocumentState;
    let totalParts: number;
    if (next === null) {
      state = later
        ? { kind: "later", parts: later }
        : position === 0 && from === 0
          ? { kind: "whole" }
          : { kind: "end" };
      totalParts = later
        ? Math.max(lastPosition + 2, (until ?? lastPosition) + 2)
        : lastPosition >= 0
          ? lastPosition + 1
          : 0;
    } else if (until !== undefined && later) {
      state = { kind: "nextLater", count: until - nextAt + 1, parts: later };
      totalParts = Math.max(lastPosition + 2, until + 2);
    } else {
      const rest = passagesFrom(documentId, nextAt);
      state = { kind: "next", count: rest, total: nextAt + rest };
      totalParts = nextAt + rest;
    }
    return {
      result: {
        documentId,
        document,
        passages,
        previous,
        next,
        state: stateSaid(state),
        ...(notRead !== null && { notRead }),
      },
      read: {
        documentId,
        contentHash: contentHash ?? "",
        totalParts,
        parts: readParts,
        ...(notRead !== null && { incomplete: true }),
      },
    };
  };
  return { partOf };
}
