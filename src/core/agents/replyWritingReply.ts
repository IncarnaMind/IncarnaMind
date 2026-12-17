import type { OwnAiEnd } from "../adapters";
import type { NoteTurnEvent } from "../api";
import { stripWrittenSegments } from "./replyWritingStrip";
import type {
  ActiveReplyWriting,
  ReplySegment,
  ReplyWritingLandResult,
  ReplyWritingTurn,
  TurnReplyWritingState,
} from "./replyWritingTypes";

export { stripWrittenSegments } from "./replyWritingStrip";

/**
 * Whether a turn that already started its clean finish landed its writing in the Note with no
 * writing cut off by Stop (#4392).
 */
export function isCleanlyLandedOnStop(
  state: TurnReplyWritingState | undefined,
  hasLanded: boolean,
): boolean {
  if (
    !state?.used ||
    !state.cleanFinishStarted ||
    state.abortedInWriting ||
    (!hasLanded && state.landedByMind.size === 0)
  ) {
    return false;
  }
  return !state.segments.some(
    (seg) => seg.kind === "writing" && seg.stoppedText !== undefined && seg.stoppedText !== "",
  );
}

/** Resolves a turn's outcome when Stop or lost access overrides its normal answer (#4392). */
export function endedTurnOutcome(
  lost: NoteTurnEvent["problem"] | null,
  aborted: boolean,
  end: OwnAiEnd,
  fallback: () => Pick<NoteTurnEvent, "state" | "problem" | "limit">,
  cleanlyLanded = false,
): Pick<NoteTurnEvent, "state" | "problem" | "limit"> {
  if (lost) return { state: "failed", problem: lost };
  if (aborted && !cleanlyLanded && !(end.kind === "finished" && end.backgroundStopped)) {
    return { state: "stopped", problem: null };
  }
  return fallback();
}

const NO_REPLY_PROBLEMS: ReadonlySet<string> = new Set(["access", "local-mode"]);

function segmentReplyParts(segments: readonly ReplySegment[], includeStopped = false): string[] {
  const parts: string[] = [];
  for (const seg of segments) {
    if (seg.kind === "prose") {
      const text = seg.text.trim();
      if (text !== "") parts.push(text);
    } else if (seg.fallback !== undefined && seg.fallback !== "") {
      parts.push(seg.fallback);
    } else if (includeStopped && seg.stoppedText !== undefined && seg.stoppedText !== "") {
      parts.push(seg.stoppedText);
    }
  }
  return parts;
}

function containsPartsInOrder(text: string, parts: readonly string[]): boolean {
  let pos = 0;
  for (const part of parts) {
    const idx = text.indexOf(part, pos);
    if (idx === -1) return false;
    pos = idx + part.length;
  }
  return true;
}

function mergeSegmentsWithStripped(segments: readonly ReplySegment[], stripped: string): string {
  const parts = segmentReplyParts(segments);
  if (stripped === "") return parts.join("\n\n");
  if (parts.length === 0) return stripped;

  const lastSeg = segments.at(-1);
  if (lastSeg?.kind === "prose") {
    const lastText = lastSeg.text.trim();
    if (lastText !== "" && stripped.startsWith(lastText)) {
      return [...parts.slice(0, -1), stripped].join("\n\n");
    }
  }

  const proseParts = segments
    .filter((seg) => seg.kind === "prose")
    .map((seg) => seg.text.trim())
    .filter((text) => text !== "");
  let remainder = stripped;
  for (const prose of proseParts) {
    if (remainder === prose) {
      remainder = "";
      break;
    }
    if (remainder.startsWith(prose)) {
      remainder = remainder.slice(prose.length).trimStart();
    }
  }
  if (remainder === "") return parts.join("\n\n");
  return `${parts.join("\n\n")}\n\n${remainder}`;
}

export function resolveTurnReplyAfterWriting<TTurn extends ReplyWritingTurn>(
  enabled: boolean,
  state: TurnReplyWritingState | undefined,
  of: TTurn,
  end: OwnAiEnd,
  outcomeState: NoteTurnEvent["state"],
  problem?: string | null,
): string {
  const fallback =
    end.kind === "finished"
      ? end.reply.trim() || (outcomeState !== "landed" ? of.written.trim() : "")
      : problem === "read-only"
        ? ""
        : of.written.trim();
  if (!enabled || !state?.used) return fallback;
  const keepStopped =
    outcomeState === "stopped" && !(problem != null && NO_REPLY_PROBLEMS.has(problem));
  const replyParts = segmentReplyParts(state.segments, keepStopped);
  const joined = replyParts.join("\n\n");
  if (
    state.abortedInWriting ||
    state.endedInUnplacedWriting ||
    outcomeState === "stopped" ||
    end.kind !== "finished" ||
    (problem != null && NO_REPLY_PROBLEMS.has(problem))
  ) {
    return joined;
  }
  const stripped = stripWrittenSegments(end.reply, state.segments);
  if (state.landingFailed || state.fallbackReplies.length > 0) {
    return mergeSegmentsWithStripped(state.segments, stripped);
  }
  if (stripped === "") return joined;
  if (replyParts.length > 0 && !containsPartsInOrder(stripped, replyParts)) {
    return mergeSegmentsWithStripped(state.segments, stripped);
  }
  return stripped;
}

export function resolveEffectiveEnd<TTurn extends ReplyWritingTurn>(
  enabled: boolean,
  state: TurnReplyWritingState | undefined,
  of: TTurn,
  end: OwnAiEnd,
  hasLanded: boolean,
): OwnAiEnd {
  if (!enabled || !state?.used || end.kind !== "finished") return end;
  if (state.landingFailed && !((of.readOnly || of.keptYours || of.newerVersion) && !hasLanded)) {
    return { kind: "failed", reason: "other" };
  }
  const reply = resolveTurnReplyAfterWriting(enabled, state, of, end, "landed");
  return reply === end.reply ? end : { ...end, reply };
}

export function resolveTurnOutcome(
  enabled: boolean,
  state: TurnReplyWritingState | undefined,
  outcome: Pick<NoteTurnEvent, "state" | "problem" | "limit">,
): Pick<NoteTurnEvent, "state" | "problem" | "limit"> {
  if (!enabled || !state?.used) return outcome;
  if (outcome.state === "landed" && outcome.problem === null && state.fallbackReplies.length > 0) {
    return { ...outcome, problem: "writing-in-reply" };
  }
  return outcome;
}

export function finalizeWritingTurn<TTurn extends ReplyWritingTurn>(
  enabled: boolean,
  state: TurnReplyWritingState | undefined,
  of: TTurn,
  end: OwnAiEnd,
  hasLanded: boolean,
  computeOutcome: (
    effective: OwnAiEnd,
    used: boolean,
    cleanlyLanded: boolean,
  ) => Pick<NoteTurnEvent, "state" | "problem" | "limit">,
  defaultReply?: (outcome: Pick<NoteTurnEvent, "state" | "problem" | "limit">) => string,
): { outcome: Pick<NoteTurnEvent, "state" | "problem" | "limit">; reply: string } {
  const used = enabled && state?.used === true;
  const effective = used ? resolveEffectiveEnd(enabled, state, of, end, hasLanded) : end;
  const cleanlyLanded = used && isCleanlyLandedOnStop(state, hasLanded);
  const outcome = resolveTurnOutcome(
    enabled,
    state,
    computeOutcome(effective, used, cleanlyLanded),
  );
  const reply = used
    ? resolveTurnReplyAfterWriting(enabled, state, of, end, outcome.state, outcome.problem)
    : defaultReply
      ? defaultReply(outcome)
      : end.kind === "finished"
        ? end.reply.trim() || (outcome.state !== "landed" ? of.written.trim() : "")
        : outcome.problem === "read-only"
          ? ""
          : of.written.trim();
  return { outcome, reply };
}

export function recordLandedVersion<TTurn extends ReplyWritingTurn>(
  state: TurnReplyWritingState,
  entry: ActiveReplyWriting<TTurn>,
  landed: ReplyWritingLandResult,
): void {
  const prev = state.landedByMind.get(entry.mindId);
  const accepted = new Set(prev?.acceptedFromVersions ?? []);
  accepted.add(entry.inputVersion);
  accepted.add(entry.version);
  accepted.add(landed.version);
  state.landedByMind.set(entry.mindId, {
    acceptedFromVersions: accepted,
    landedVersion: landed.version,
    landedSettled: landed.settled,
  });
}
