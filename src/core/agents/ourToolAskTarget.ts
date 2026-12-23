import { NOTE_SESSION_SERVER } from "../../shared/agentSocket";
import {
  AGENT_TOOLS,
  type AgentToolName,
  type NoteAction,
  type NoteActionOurTool,
  type NoteStep,
} from "../api";
import { isRecord } from "../errors";
import { handedTitleOf } from "./handedFiles";

export interface OurToolTargetContext {
  currentMindId: string;
  titleOf(mindId: string): string;
  documentNameOf(documentId: string): string;
}

const KNOWN_TOOLS = new Set<string>(AGENT_TOOLS);
const ALLOWED = new Set(["once", "suggested", "request"]);

const fieldOf = (input: NoteAction["input"], name: string): string =>
  input?.find((entry) => entry.name === name)?.value.trim() ?? "";

function parseDocumentIdList(single: string, listRaw: string): string[] {
  const ids: string[] = [];
  const push = (id: string) => {
    const trimmed = id.trim();
    if (trimmed !== "" && !ids.includes(trimmed)) ids.push(trimmed);
  };
  if (single !== "") push(single);
  if (listRaw !== "") {
    try {
      const parsed: unknown = JSON.parse(listRaw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string") push(item);
        }
      } else if (typeof parsed === "string") {
        push(parsed);
      }
    } catch {
      push(listRaw);
    }
  }
  return ids;
}

/**
 * Resolves the target Note, Document(s), file, or query for an ask card or step targeting one of
 * IncarnaMind's own Tools (#4850, #4862). Actions without `ourTool` are returned unchanged.
 */
export function enrichOurToolAction(action: NoteAction, ctx: OurToolTargetContext): NoteAction {
  if (action.kind !== "tool" || !action.ourTool) return action;
  const { tool } = action.ourTool;
  const enriched = resolveOurTool(tool, action.input, ctx);
  return { ...action, ourTool: enriched };
}

function resolveOurTool(
  tool: NoteActionOurTool["tool"],
  input: NoteAction["input"],
  ctx: OurToolTargetContext,
): NoteActionOurTool {
  if (tool === "check_this_note") {
    const title = ctx.titleOf(ctx.currentMindId).trim();
    return {
      tool,
      mindId: ctx.currentMindId,
      thisNote: true,
      ...(title !== "" && { target: title }),
    };
  }
  if (
    tool === "read_mind" ||
    tool === "propose_changes" ||
    tool === "check_mind" ||
    tool === "check_mind_yourself"
  ) {
    const targetMindId = fieldOf(input, "mindId");
    if (targetMindId === "") return { tool };
    const title = ctx.titleOf(targetMindId).trim();
    return {
      tool,
      mindId: targetMindId,
      ...(targetMindId === ctx.currentMindId && { thisNote: true as const }),
      ...(title !== "" && { target: title }),
    };
  }
  if (tool === "create_mind") {
    const title = fieldOf(input, "title");
    return title !== "" ? { tool, target: title } : { tool };
  }
  if (tool === "read_passages") {
    if (fieldOf(input, "folderId") !== "") return { tool };
    const docIds = parseDocumentIdList(fieldOf(input, "documentId"), fieldOf(input, "documentIds"));
    if (docIds.length === 0) return { tool };
    const names = docIds.map((id) => ctx.documentNameOf(id).trim());
    if (names.some((name) => name === "")) return { tool };
    const [first, ...rest] = names;
    return rest.length > 0
      ? { tool, documentIds: docIds, target: first, more: rest.length }
      : { tool, documentIds: docIds, target: first };
  }
  if (tool === "read_deck" || tool === "propose_deck_changes") {
    const docId = fieldOf(input, "documentId");
    const name = docId !== "" ? ctx.documentNameOf(docId).trim() : "";
    return name !== "" ? { tool, documentIds: [docId], target: name } : { tool };
  }
  if (tool === "search") {
    const query = fieldOf(input, "query");
    return query !== "" ? { tool, target: query } : { tool };
  }
  if (tool === "hand_over_file") {
    const path = fieldOf(input, "path");
    const name = path !== "" ? handedTitleOf(path) : "";
    return name !== "" ? { tool, target: name } : { tool };
  }
  if (tool === "save_as_word") {
    const title = fieldOf(input, "title");
    const targetMindId = fieldOf(input, "mindId");
    if (title !== "") return { tool, target: title };
    if (targetMindId === "") return { tool };
    const name = ctx.titleOf(targetMindId).trim();
    return { tool, mindId: targetMindId, ...(name !== "" && { target: name }) };
  }
  return { tool };
}

/**
 * Merges a newer progress/ask `NoteAction` onto an existing one without dropping resolved `ourTool`
 * target metadata when a later stream update omits tool inputs (#4862).
 */
export function mergeOurToolAction(prev: NoteAction, next: NoteAction): NoteAction {
  const prevOur = prev.kind === "tool" ? prev.ourTool : undefined;
  const nextOur = next.kind === "tool" ? next.ourTool : undefined;
  if (!prevOur) return next;
  if (!nextOur) {
    if (next.kind === "other") return prev;
    return next.kind === "tool" ? { ...next, ourTool: prevOur } : next;
  }
  if (prevOur.tool !== nextOur.tool) return next;
  const merged: NoteActionOurTool = {
    tool: nextOur.tool,
    ...(nextOur.mindId !== undefined
      ? { mindId: nextOur.mindId }
      : prevOur.mindId !== undefined
        ? { mindId: prevOur.mindId }
        : {}),
    ...(nextOur.thisNote === true || prevOur.thisNote === true ? { thisNote: true as const } : {}),
    ...(nextOur.documentIds !== undefined
      ? { documentIds: nextOur.documentIds }
      : prevOur.documentIds !== undefined
        ? { documentIds: prevOur.documentIds }
        : {}),
    ...(nextOur.target !== undefined
      ? { target: nextOur.target }
      : prevOur.target !== undefined
        ? { target: prevOur.target }
        : {}),
    ...(nextOur.more !== undefined
      ? { more: nextOur.more }
      : nextOur.target === undefined && prevOur.more !== undefined
        ? { more: prevOur.more }
        : {}),
  };
  return { ...next, ourTool: merged };
}

/** Validates persisted `NoteActionOurTool` data (either an object or a JSON string). */
export function parseOurTool(raw: unknown): NoteActionOurTool | undefined {
  let value: unknown = raw;
  if (typeof value === "string") {
    if (value === "") return undefined;
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!isRecord(value) || typeof value.tool !== "string" || !KNOWN_TOOLS.has(value.tool)) {
    return undefined;
  }
  const more =
    typeof value.more === "number" && Number.isInteger(value.more) && value.more > 0
      ? value.more
      : undefined;
  const documentIds = Array.isArray(value.documentIds)
    ? value.documentIds.filter((id): id is string => typeof id === "string" && id.trim() !== "")
    : [];
  return {
    tool: value.tool as AgentToolName,
    ...(typeof value.mindId === "string" && value.mindId !== "" && { mindId: value.mindId }),
    ...(value.thisNote === true && { thisNote: true as const }),
    ...(documentIds.length > 0 && { documentIds }),
    ...(typeof value.target === "string" && value.target !== "" && { target: value.target }),
    ...(more !== undefined && { more }),
  };
}

function legacyClosedOurTool(legacy?: {
  kind: NoteAction["kind"];
  value: string;
  server: string | null;
}): NoteActionOurTool | undefined {
  if (legacy?.kind !== "tool" || legacy.server !== NOTE_SESSION_SERVER) return undefined;
  let tool = legacy.value.trim();
  for (const prefix of [
    `mcp__${NOTE_SESSION_SERVER}__`,
    `mcp_${NOTE_SESSION_SERVER}_`,
    `${NOTE_SESSION_SERVER}__`,
    `${NOTE_SESSION_SERVER}_`,
  ]) {
    if (tool.startsWith(prefix)) {
      tool = tool.slice(prefix.length);
      break;
    }
  }
  return KNOWN_TOOLS.has(tool) ? { tool: tool as AgentToolName } : undefined;
}

/**
 * Parses stored `our_tool` JSON (or recovers IncarnaMind's own Tool from pre-0201 rows) and
 * refreshes any targeted Note title or visible Document name(s) from live state (#4862, #4887).
 */
export function hydrateClosedOurTool(
  raw: string | null,
  statusOf: (mindId: string, fallback: string) => { title: string; deleted: boolean },
  legacy?: { kind: NoteAction["kind"]; value: string; server: string | null },
  documentNames?: (documentIds: readonly string[]) => readonly string[] | null,
): NoteActionOurTool | undefined {
  const parsed = parseOurTool(raw) ?? legacyClosedOurTool(legacy);
  if (!parsed) return undefined;
  if (parsed.mindId) {
    const liveTitle = statusOf(parsed.mindId, parsed.target ?? "").title;
    const { target: _old, ...rest } = parsed;
    return liveTitle !== "" ? { ...rest, target: liveTitle } : rest;
  }
  if (parsed.documentIds && parsed.documentIds.length > 0 && documentNames) {
    const names = documentNames(parsed.documentIds);
    if (names === null) return parsed;
    const { target: _oldTarget, more: _oldMore, ...rest } = parsed;
    const trimmed = names.map((name) => name.trim());
    if (trimmed.length === 0 || trimmed.some((name) => name === "")) return rest;
    const [first, ...more] = trimmed;
    return more.length > 0
      ? { ...rest, target: first, more: more.length }
      : { ...rest, target: first };
  }
  return parsed;
}

/**
 * When IncarnaMind's own server refuses or fails a Tool call, marks the matching in-flight allowed
 * `own` step for that Tool as failed so programs that still report `completed` (e.g. Gemini CLI)
 * never claim the action succeeded (#4862).
 */
export function markRefusedOurToolStep(
  steps: NoteStep[],
  tool: AgentToolName,
  mindId?: string,
): void {
  const candidates = steps.filter(
    (step): step is Extract<NoteStep, { kind: "own" }> =>
      step.kind === "own" &&
      step.going === true &&
      step.by !== undefined &&
      ALLOWED.has(step.by) &&
      step.action.kind === "tool" &&
      step.action.ourTool?.tool === tool,
  );
  if (candidates.length === 1) {
    const only = candidates[0];
    const stepMindId = only?.action.kind === "tool" ? only.action.ourTool?.mindId : undefined;
    if (only && (!mindId || !stepMindId || stepMindId === mindId)) {
      only.failed = true;
    }
    return;
  }
  if (candidates.length > 1 && mindId) {
    const matching = candidates.filter(
      (step) => step.action.kind === "tool" && step.action.ourTool?.mindId === mindId,
    );
    if (matching.length === 1 && matching[0]) {
      matching[0].failed = true;
    }
  }
}
