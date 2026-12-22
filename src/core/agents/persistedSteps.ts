import type { NoteReadBatch } from "../../shared/noteRead";
import { isOwnToolDescriptionRead } from "../../shared/ownToolDescriptionRead";
import {
  AGENT_TOOLS,
  type AgentHandedFileInfo,
  type AgentToolName,
  NOTE_WRITE_PROBLEMS,
  type NoteAction,
  type NoteActionLibrary,
  type NoteAnswered,
  type NoteStep,
} from "../api";
import { isRecord } from "../errors";
import { parseOurTool } from "./ourToolAskTarget";
import { parseCheckStep } from "./wholeCheckStep";

const KNOWN_TOOLS = new Set<string>(AGENT_TOOLS);
const OWN_ANSWERED = new Set<string>([
  "deny",
  "once",
  "suggested",
  "request",
  "stopped",
  "closed",
  "refused",
]);
const ACTION_KINDS = new Set<string>([
  "command",
  "write",
  "change",
  "read",
  "find",
  "list",
  "web",
  "search",
  "tool",
  "skill",
  "other",
]);
const ACTION_SIZE_KINDS = new Set<string>([
  "new",
  "whole",
  "changes",
  "everywhere",
  "cellNew",
  "cellWhole",
  "cellGone",
]);
const HANDED_KINDS = new Set<string>(["docx", "pptx", "xlsx", "pdf", "csv", "md", "txt"]);
const HANDED_STATUSES = new Set<string>(["checked", "running", "not-checked"]);

const parseDurationMs = (raw: unknown): number | undefined =>
  typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : undefined;

const parseActionLibrary = (raw: unknown): NoteActionLibrary | undefined => {
  if (!isRecord(raw) || typeof raw.kind !== "string") return undefined;
  const query = typeof raw.query === "string" && raw.query !== "" ? raw.query : undefined;
  if (raw.kind === "library") return { kind: "library" };
  if (raw.kind === "documents") return { kind: "documents", ...(query && { query }) };
  if (raw.kind === "folder" && typeof raw.name === "string" && raw.name !== "") {
    return { kind: "folder", name: raw.name };
  }
  if (raw.kind === "document" && typeof raw.name === "string" && raw.name !== "") {
    return { kind: "document", name: raw.name, ...(query && { query }) };
  }
  return undefined;
};

function parseReadBatch(raw: unknown): NoteReadBatch | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.names) || typeof raw.total !== "number") {
    return undefined;
  }
  const names = raw.names.filter((each): each is string => typeof each === "string");
  return {
    names,
    total: raw.total,
    ...(typeof raw.folderId === "string" && { folderId: raw.folderId }),
    ...(typeof raw.folder === "string" && { folder: raw.folder }),
  };
}

function parseActionSize(raw: unknown): NoteAction["size"] | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.kind !== "string" ||
    !ACTION_SIZE_KINDS.has(raw.kind) ||
    typeof raw.count !== "number"
  ) {
    return undefined;
  }
  return {
    kind: raw.kind as NonNullable<NoteAction["size"]>["kind"],
    count: raw.count,
  };
}

function parseHandedFile(raw: unknown): AgentHandedFileInfo | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.fileId !== "string" ||
    (raw.documentId !== null && typeof raw.documentId !== "string") ||
    (raw.mindId !== null && typeof raw.mindId !== "string") ||
    typeof raw.kind !== "string" ||
    !HANDED_KINDS.has(raw.kind) ||
    typeof raw.title !== "string" ||
    typeof raw.version !== "number" ||
    typeof raw.status !== "string" ||
    !HANDED_STATUSES.has(raw.status) ||
    (raw.why !== null && typeof raw.why !== "string")
  ) {
    return undefined;
  }
  return {
    fileId: raw.fileId,
    documentId: raw.documentId,
    mindId: raw.mindId,
    kind: raw.kind as AgentHandedFileInfo["kind"],
    title: raw.title,
    version: raw.version,
    status: raw.status as AgentHandedFileInfo["status"],
    why: raw.why,
  };
}

/**
 * Reduces steps to an explicit display-field allowlist before persisting `own_ai_turns.steps`:
 * drops transient `said` text, file paths, write bodies, command values/descriptions, and raw Tool inputs.
 */
export function persistedStepsOf(steps: readonly NoteStep[], stoppedTurn = false): NoteStep[] {
  const out: NoteStep[] = [];
  for (const step of steps) {
    if (step.kind === "said" || step.kind === "reasoning") continue;
    // A turn Stop ended keeps the calls it cut off, so it reads the same reopened; in any other
    // turn such a call never ran. A program's own step or a whole-Note check step always stays.
    const keepStoppedCheck = step.kind === "call" && step.check !== undefined;
    if (
      (step.kind === "call" || step.kind === "libraryIndex") &&
      step.stopped &&
      !stoppedTurn &&
      !keepStoppedCheck
    ) {
      continue;
    }
    if (step.kind === "libraryIndex") {
      const durationMs = parseDurationMs(step.durationMs);
      out.push({
        kind: "libraryIndex",
        ...(typeof step.done === "boolean" && { done: step.done }),
        ...(durationMs !== undefined && { durationMs }),
        ...(step.stopped && { stopped: true as const }),
      });
      continue;
    }
    if (step.kind === "own") {
      if (isOwnToolDescriptionRead(step.action)) continue;
      const size = parseActionSize(step.action.size);
      const library = parseActionLibrary(step.action.library);
      const ourTool = step.action.kind === "tool" ? parseOurTool(step.action.ourTool) : undefined;
      const by = step.by !== undefined && OWN_ANSWERED.has(step.by) ? step.by : undefined;
      const durationMs = parseDurationMs(step.durationMs);
      out.push({
        kind: "own",
        action: {
          kind: step.action.kind,
          value: "",
          ...(size !== undefined && { size }),
          ...(library !== undefined && { library }),
          ...(ourTool !== undefined && { ourTool }),
        },
        ...(by !== undefined && { by }),
        ...(step.failed === true && { failed: true as const }),
        ...(durationMs !== undefined && { durationMs }),
        ...(step.stopped && { stopped: true as const }),
      });
      continue;
    }
    const readBatch = parseReadBatch(step.readBatch);
    const handed = parseHandedFile(step.handed);
    const check = parseCheckStep(step.check);
    const durationMs = parseDurationMs(step.durationMs);
    const documentIds = step.documentIds?.filter((id) => typeof id === "string");
    out.push({
      kind: "call",
      tool: step.tool,
      summary: step.summary,
      ...(check?.state === "checking" && { going: true as const }),
      ...(readBatch && { readBatch }),
      ...(typeof step.documentId === "string" && { documentId: step.documentId }),
      ...(documentIds && documentIds.length > 0 && { documentIds }),
      ...(typeof step.part === "number" && { part: step.part }),
      ...(typeof step.next === "string" && step.next !== "" && { next: step.next }),
      ...(typeof step.mindId === "string" && { mindId: step.mindId }),
      ...(typeof step.waiting === "number" && { waiting: step.waiting }),
      ...(typeof step.done === "boolean" && { done: step.done }),
      ...(step.stillStarting && { stillStarting: true as const }),
      ...(step.pythonBusy && { pythonBusy: true as const }),
      ...(durationMs !== undefined && { durationMs }),
      ...(step.writeProblem && { writeProblem: step.writeProblem }),
      ...(handed && { handed }),
      ...(check && { check }),
      ...(step.stopped && { stopped: true as const }),
    });
  }
  return out;
}

/** Parses a persisted `own_ai_turns.steps` JSON array back into `NoteStep[]`. */
export function parseTurnSteps(raw: string | null | undefined): NoteStep[] {
  if (!raw || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: NoteStep[] = [];
    for (const each of parsed) {
      if (!isRecord(each) || typeof each.kind !== "string") continue;
      if (each.kind === "libraryIndex") {
        const durationMs = parseDurationMs(each.durationMs);
        out.push({
          kind: "libraryIndex",
          ...(typeof each.done === "boolean" && { done: each.done }),
          ...(durationMs !== undefined && { durationMs }),
          ...(each.stopped === true && { stopped: true as const }),
        });
      } else if (
        each.kind === "own" &&
        isRecord(each.action) &&
        typeof each.action.kind === "string" &&
        ACTION_KINDS.has(each.action.kind)
      ) {
        const actionKind = each.action.kind as NoteAction["kind"];
        const size = parseActionSize(each.action.size);
        const library = parseActionLibrary(each.action.library);
        const ourTool = actionKind === "tool" ? parseOurTool(each.action.ourTool) : undefined;
        const by =
          typeof each.by === "string" && OWN_ANSWERED.has(each.by)
            ? (each.by as NoteAnswered)
            : undefined;
        const durationMs = parseDurationMs(each.durationMs);
        out.push({
          kind: "own",
          action: {
            kind: actionKind,
            value: "",
            ...(size !== undefined && { size }),
            ...(library !== undefined && { library }),
            ...(ourTool !== undefined && { ourTool }),
          },
          ...(by !== undefined && { by }),
          ...(each.failed === true && { failed: true as const }),
          ...(durationMs !== undefined && { durationMs }),
          ...(each.stopped === true && { stopped: true as const }),
        });
      } else if (
        each.kind === "call" &&
        typeof each.tool === "string" &&
        KNOWN_TOOLS.has(each.tool) &&
        typeof each.summary === "string"
      ) {
        const readBatch = parseReadBatch(each.readBatch);
        const handed = parseHandedFile(each.handed);
        const check = parseCheckStep(each.check);
        const durationMs = parseDurationMs(each.durationMs);
        const writeProblem = NOTE_WRITE_PROBLEMS.find((problem) => problem === each.writeProblem);
        const documentIds = Array.isArray(each.documentIds)
          ? each.documentIds.filter((id): id is string => typeof id === "string")
          : undefined;
        out.push({
          kind: "call",
          tool: each.tool as AgentToolName,
          summary: each.summary,
          ...(check?.state === "checking" && { going: true as const }),
          ...(readBatch && { readBatch }),
          ...(typeof each.documentId === "string" && { documentId: each.documentId }),
          ...(documentIds && documentIds.length > 0 && { documentIds }),
          ...(typeof each.part === "number" && { part: each.part }),
          ...(typeof each.next === "string" && each.next !== "" && { next: each.next }),
          ...(typeof each.mindId === "string" && { mindId: each.mindId }),
          ...(typeof each.waiting === "number" && { waiting: each.waiting }),
          ...(typeof each.done === "boolean" && { done: each.done }),
          ...(each.stillStarting === true && { stillStarting: true as const }),
          ...(each.pythonBusy === true && { pythonBusy: true as const }),
          ...(durationMs !== undefined && { durationMs }),
          ...(writeProblem && { writeProblem }),
          ...(handed && { handed }),
          ...(check && { check }),
          ...(each.stopped === true && { stopped: true as const }),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}
