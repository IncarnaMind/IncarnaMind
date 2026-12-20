import type { NoteAction } from "../api";
import type { OwnAiProgress } from "./ownAiProgress";
import type {
  ActiveReplyWriting,
  ReplySegment,
  ReplyWritingTurn,
  TurnReplyWritingState,
} from "./replyWritingTypes";

const START_WRITING_OWN_LABEL =
  /^(?:(?:mcp\s+tool\s+|(?:mcp[_:])?[a-z0-9][a-z0-9_.-]*(?:__|[_:./]))?start_writing(?:\s+\([^)]*\))?)$/i;
const NOTE_WRITE_OWN_LABEL =
  /^(?:(?:mcp\s+tool\s+|(?:mcp[_:])?[a-z0-9][a-z0-9_.-]*(?:__|[_:./]))?(?:start_writing|propose_changes)(?:\s+\([^)]*\))?)$/i;

/** O(1) non-whitespace check for typical text without flattening/copying long streaming strings. */
export function hasNonWhitespace(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 32 && code !== 0xa0 && code !== 0xfeff && code !== 0x3000) return true;
  }
  return /\S/.test(text);
}

function claimLateStartNotice<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  id?: string,
): boolean {
  if (entry.receivedSaid) return false;
  if (!id) return true;
  if (entry.lateStartToolId !== null) return false;
  entry.lateStartToolId = id;
  entry.seenToolIdsAtStart.add(id);
  entry.seenOwnIdsAtStart.add(id);
  return true;
}

/**
 * Whether an active writing should ignore a not-done `tool` progress step because it belongs to
 * the `start_writing` call that opened it rather than a new Tool call (#4392).
 */
export function isStartWritingNotice<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  step: { readonly name: string; readonly id?: string },
): boolean {
  if (step.id && (entry.seenToolIdsAtStart.has(step.id) || entry.seenOwnIdsAtStart.has(step.id))) {
    return true;
  }
  if (step.name !== "start_writing") return false;
  return claimLateStartNotice(entry, step.id);
}

/**
 * Whether an active writing should ignore an `own` progress step (including a title-only preview)
 * because it is a notice of the `start_writing` call that opened it rather than another tool call
 * (#4392).
 */
export function isOwnStartWritingNotice<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  step: { readonly id?: string; readonly action: Pick<NoteAction, "kind" | "value"> },
): boolean {
  if (step.id && (entry.seenOwnIdsAtStart.has(step.id) || entry.seenToolIdsAtStart.has(step.id))) {
    return true;
  }
  const matches =
    step.action.kind === "tool"
      ? step.action.value === "start_writing"
      : (step.action.kind === "other" || step.action.kind === "command") &&
        START_WRITING_OWN_LABEL.test(step.action.value.trim());
  return matches && claimLateStartNotice(entry, step.id);
}

export const isNoteWriteTool = (tool?: string): boolean =>
  tool === "start_writing" || tool === "propose_changes";

export function isOwnNoteWriteNotice(step: {
  readonly action: Pick<NoteAction, "kind" | "value">;
}): boolean {
  if (step.action.kind === "tool") return isNoteWriteTool(step.action.value);
  return (
    (step.action.kind === "other" || step.action.kind === "command") &&
    NOTE_WRITE_OWN_LABEL.test(step.action.value.trim())
  );
}

/** Advances the active writing's first-line-break gate so drawing starts from its first `\n` (#4392). */
export function hasWritingLineBreak<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  delta: string,
): boolean {
  if (entry.hasLineBreak) return true;
  if (entry.seenText) {
    if (delta.includes("\n")) entry.hasLineBreak = true;
  } else if (hasNonWhitespace(delta)) {
    entry.seenText = true;
    if (delta.trimStart().includes("\n")) entry.hasLineBreak = true;
  }
  return entry.hasLineBreak;
}

/**
 * Leaves an undrawn writing open across a non-writing Tool step and turns any single-line talk
 * buffered before that step into ordinary conversation prose (#4392).
 */
export function keepOpenOnOtherTool<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn> | null,
  of: TTurn,
  stateOf: (of: TTurn) => TurnReplyWritingState,
): boolean {
  if (!entry || entry.of !== of || entry.started) return false;
  const talk = entry.chunks.join("").trim();
  entry.chunks = [];
  entry.segmentText = "";
  entry.segmentLength = 0;
  entry.partId = undefined;
  entry.emittedText = "";
  entry.receivedSaid = false;
  entry.seenText = false;
  entry.hasLineBreak = false;
  entry.segment.text = "";
  delete entry.segment.parts;
  if (talk !== "") {
    const state = stateOf(of);
    const idx = state.segments.lastIndexOf(entry.segment);
    const prose: ReplySegment = { kind: "prose", text: talk };
    if (idx >= 0) state.segments.splice(idx, 0, prose);
    else state.segments.push(prose);
    state.suppressEndReply = false;
    entry.priorSegments.push(talk);
    entry.replyBeforeStart = talk;
    of.steps?.push({ kind: "said", text: talk });
    of.written = talk;
  }
  return true;
}

/** Handles one `tool` progress step and returns whether the active writing must now end and land (#4392). */
export function shouldEndOnToolProgress<TTurn extends ReplyWritingTurn>(
  active: ActiveReplyWriting<TTurn> | null,
  of: TTurn,
  stateOf: (of: TTurn) => TurnReplyWritingState,
  step: Extract<OwnAiProgress, { kind: "tool" }>,
): boolean {
  if (step.done) return false;
  const state = stateOf(of);
  if (step.id) state.seenToolIds.add(step.id);
  if (!active || active.of !== of || isStartWritingNotice(active, step)) return false;
  if (!isNoteWriteTool(step.name) && keepOpenOnOtherTool(active, of, stateOf)) {
    if (step.id) active.seenToolIdsAtStart.add(step.id);
    return false;
  }
  return true;
}

/** Handles one `own` progress step and returns whether the active writing must now end and land (#4392). */
export function shouldEndOnOwnProgress<TTurn extends ReplyWritingTurn>(
  active: ActiveReplyWriting<TTurn> | null,
  of: TTurn,
  stateOf: (of: TTurn) => TurnReplyWritingState,
  step: Extract<OwnAiProgress, { kind: "own" }>,
): boolean {
  const startsNew = step.preview ? step.state !== "dropped" : step.state === "going";
  if (!startsNew) return false;
  const state = stateOf(of);
  if (step.id) state.seenOwnIds.add(step.id);
  if (!active || active.of !== of || isOwnStartWritingNotice(active, step)) return false;
  if (!isOwnNoteWriteNotice(step) && keepOpenOnOtherTool(active, of, stateOf)) {
    if (step.id) active.seenOwnIdsAtStart.add(step.id);
    return false;
  }
  return true;
}
