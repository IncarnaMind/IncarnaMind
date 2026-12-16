import type { OwnAiEnd } from "../adapters";
import type { NoteTurnEvent } from "../api";
import type {
  ActiveReplyWriting,
  ReplySegment,
  ReplyWritingLandResult,
  ReplyWritingTurn,
  TurnReplyWritingState,
} from "./replyWritingTypes";

const GLUE_PUNCT = /[\s：:，,。！？；—\-(（[]/;

function spliceRemovedRanges(
  text: string,
  removals: readonly { start: number; end: number }[],
): string {
  let out = text;
  for (let i = removals.length - 1; i >= 0; i -= 1) {
    const range = removals[i];
    if (!range) continue;
    const before = out.slice(0, range.start);
    const after = out.slice(range.end);
    if (before.trim() === "") {
      out = after.replace(/^\s+/, "");
    } else if (after.trim() === "") {
      out = before.replace(/\s+$/, "");
    } else if (before.endsWith("\n") || after.startsWith("\n")) {
      const sep =
        before.endsWith("\n\n") ||
        after.startsWith("\n\n") ||
        (before.endsWith("\n") && after.startsWith("\n"))
          ? "\n\n"
          : "\n";
      out = `${before.replace(/\n+$/, "")}${sep}${after.replace(/^\n+/, "")}`;
    } else {
      out = `${before}${after}`;
    }
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

function findWrittenRange(
  raw: string,
  target: string,
  pos: number,
  nextProse: string | null,
): { start: number; end: number } | null {
  let searchFrom = pos;
  while (searchFrom <= raw.length) {
    const idx = raw.indexOf(target, searchFrom);
    if (idx === -1) break;
    const endIdx = idx + target.length;
    const immediatelyAfterAnchor = raw.slice(pos, idx).trim() === "";
    const lineOrEndBefore = idx === 0 || raw[idx - 1] === "\n";
    const lineOrEndAfter = endIdx === raw.length || raw[endIdx] === "\n";
    const followedByNextProse =
      nextProse !== null && raw.slice(endIdx).trimStart().startsWith(nextProse);
    const beforeOk =
      lineOrEndBefore ||
      immediatelyAfterAnchor ||
      (followedByNextProse && (pos > 0 || GLUE_PUNCT.test(raw[idx - 1] ?? "")));
    const afterOk =
      lineOrEndAfter ||
      (followedByNextProse && !(nextProse !== null && raw.slice(idx).startsWith(nextProse)));
    if (beforeOk && afterOk) return { start: idx, end: endIdx };
    searchFrom = idx + 1;
  }
  return null;
}

/**
 * Removes each written segment at its recorded position in the reply stream (at most once per
 * writing), leaving earlier and later prose — including closing sentences that repeat words from
 * the writing — untouched (#4392).
 */
export function stripWrittenSegments(reply: string, segments: readonly ReplySegment[]): string {
  const raw = reply.trim();
  if (raw === "") return "";
  const nonEmpty = segments
    .map((seg) => ({
      kind: seg.kind,
      text: seg.text.trim(),
      parts: (seg.parts ?? []).map((each) => each.trim()).filter((each) => each !== ""),
    }))
    .filter((seg) => seg.text !== "");
  const lastWriteIdx = nonEmpty.findLastIndex((seg) => seg.kind === "writing");
  if (lastWriteIdx === -1) return raw;

  const allProse = nonEmpty.filter((seg) => seg.kind === "prose").map((seg) => seg.text);
  const postProse = nonEmpty
    .slice(lastWriteIdx + 1)
    .filter((seg) => seg.kind === "prose")
    .map((seg) => seg.text);
  const matchesJoined = (parts: readonly string[]) =>
    parts.length > 0 &&
    (raw === parts.join("\n\n") ||
      raw === parts.join("\n") ||
      raw === parts.join(" ") ||
      raw === parts.join(""));
  if (
    matchesJoined(allProse) ||
    (postProse.length > 0 && (raw === postProse.at(-1) || matchesJoined(postProse)))
  ) {
    return raw;
  }

  let pos = 0;
  const removals: { start: number; end: number }[] = [];
  for (let i = 0; i < nonEmpty.length; i += 1) {
    const seg = nonEmpty[i];
    if (!seg) continue;
    if (seg.kind === "prose") {
      const idx = raw.indexOf(seg.text, pos);
      if (idx !== -1) pos = idx + seg.text.length;
      continue;
    }
    const nextProse = nonEmpty.slice(i + 1).find((each) => each.kind === "prose")?.text ?? null;
    const whole = findWrittenRange(raw, seg.text, pos, nextProse);
    if (whole) {
      removals.push(whole);
      pos = whole.end;
      continue;
    }
    if (seg.parts.length > 1) {
      for (const part of seg.parts) {
        const range = findWrittenRange(raw, part, pos, nextProse);
        if (range) {
          removals.push(range);
          pos = range.end;
        }
      }
    }
  }
  return removals.length === 0 ? raw : spliceRemovedRanges(raw, removals);
}

const NO_REPLY_PROBLEMS: ReadonlySet<string> = new Set(["access", "local-mode"]);

function segmentReplyParts(segments: readonly ReplySegment[]): string[] {
  const parts: string[] = [];
  for (const seg of segments) {
    if (seg.kind === "prose") {
      const text = seg.text.trim();
      if (text !== "") parts.push(text);
    } else if (seg.fallback !== undefined && seg.fallback !== "") {
      parts.push(seg.fallback);
    }
  }
  return parts;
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
  const joined = segmentReplyParts(state.segments).join("\n\n");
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
  if (state.endedInWriting || state.suppressEndReply) {
    return stripped !== "" ? stripped : joined;
  }
  return stripped || (outcomeState !== "landed" ? joined : "");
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
  ) => Pick<NoteTurnEvent, "state" | "problem" | "limit">,
  defaultReply?: (outcome: Pick<NoteTurnEvent, "state" | "problem" | "limit">) => string,
): { outcome: Pick<NoteTurnEvent, "state" | "problem" | "limit">; reply: string } {
  const used = enabled && state?.used === true;
  const effective = used ? resolveEffectiveEnd(enabled, state, of, end, hasLanded) : end;
  const outcome = resolveTurnOutcome(enabled, state, computeOutcome(effective, used));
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
