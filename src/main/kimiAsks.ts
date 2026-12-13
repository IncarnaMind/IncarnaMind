/**
 * Kimi Code CLI (`kimi acp`, >= 2.3.1) tool-call and permission-card translation (#4049):
 * - Real Kimi 2.3.1 streams tool arguments as JSON text inside `tool_call_update.content` before
 *   sending `session/request_permission` whose `toolCall` carries only `toolCallId`, `title`
 *   (`"Bash"`, `"Write"`, `"Edit"`), and `"Requesting approval to ..."` text content (no `kind`,
 *   no `name`, and no `rawInput`; `rawInput` arrives only in a later `tool_call_update`).
 * - Preserves parsed JSON arguments across `mergeKimiToolCall` and also parses standalone
 *   `"Requesting approval to ..."` lines so command cards, file cards, and steering marks work
 *   identically whether or not a prior `tool_call_update` arrived.
 */
import type { NoteAction } from "../core/api";
import type { AcpQuestion, AcpToolAsks } from "./acpAdapter";
import {
  actionOfAcpTool,
  allowOnceOfAcp,
  directOurAcpTool,
  mergeAcpToolCall,
  questionOfAcp,
  refusalOfAcp,
} from "./acpAsks";
import { object } from "./agentCommand";
import type { agentSteering, Places } from "./ownPlaces";

type Steering = ReturnType<typeof agentSteering>;

const text = (value: unknown) => (typeof value === "string" ? value : "");

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const KIMI_TITLE_TO_NAME: Readonly<Record<string, string>> = {
  bash: "bash",
  shell: "shell",
  write: "write",
  writefile: "write",
  edit: "edit",
  strreplacefile: "edit",
  read: "read",
  readfile: "read",
  fetchurl: "webfetch",
};

function contentTextBlocks(toolCall: Record<string, unknown>): string[] {
  if (!Array.isArray(toolCall.content)) return [];
  const out: string[] = [];
  for (const item of toolCall.content) {
    const rec = object(item);
    if (rec.type === "content") {
      const inner = object(rec.content);
      if (inner.type === "text" && typeof inner.text === "string" && inner.text.trim() !== "") {
        out.push(inner.text.trim());
      }
    } else if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim() !== "") {
      out.push(rec.text.trim());
    }
  }
  return out;
}

function parseJsonObjectFromContent(
  toolCall: Record<string, unknown>,
): Record<string, unknown> | null {
  for (const block of contentTextBlocks(toolCall)) {
    if (!block.startsWith("{") || !block.endsWith("}")) continue;
    try {
      const parsed: unknown = JSON.parse(block);
      if (isPlainObject(parsed) && Object.keys(parsed).length > 0) return parsed;
    } catch {
      // Not valid JSON; keep looking at other blocks.
    }
  }
  return null;
}

function parseApprovalSummary(
  toolCall: Record<string, unknown>,
): { kind?: string; name?: string; rawInput?: Record<string, unknown> } | null {
  for (const block of contentTextBlocks(toolCall)) {
    const match = /^Requesting approval to\s+(.+)$/is.exec(block);
    const body = match?.[1]?.trim();
    if (!body) continue;
    const runMatch = /^(?:Running|Run):\s*(.+)$/is.exec(body);
    if (runMatch?.[1]) {
      return { kind: "execute", name: "bash", rawInput: { command: runMatch[1].trim() } };
    }
    const writeMatch = /^(?:Writing|Creating)\s+(.+)$/is.exec(body);
    if (writeMatch?.[1]) {
      return { kind: "edit", name: "write", rawInput: { path: writeMatch[1].trim() } };
    }
    const editMatch = /^(?:Editing|Modifying)\s+(.+)$/is.exec(body);
    if (editMatch?.[1]) {
      return { kind: "edit", name: "edit", rawInput: { path: editMatch[1].trim() } };
    }
    const readMatch = /^Reading\s+(.+)$/is.exec(body);
    if (readMatch?.[1]) {
      return { kind: "read", name: "read", rawInput: { path: readMatch[1].trim() } };
    }
    const fetchMatch = /^Fetching\s+(https?:\/\/\S+)$/i.exec(body);
    if (fetchMatch?.[1]) {
      return { kind: "fetch", name: "webfetch", rawInput: { url: fetchMatch[1].trim() } };
    }
  }
  return null;
}

function enrichKimiToolCall(toolCall: Record<string, unknown>): Record<string, unknown> {
  const existingInput = object(toolCall.rawInput);
  const hasRawInput = Object.keys(existingInput).length > 0;
  const jsonInput = hasRawInput ? null : parseJsonObjectFromContent(toolCall);
  const summary = parseApprovalSummary(toolCall);
  const titleName = KIMI_TITLE_TO_NAME[text(toolCall.title).trim().toLowerCase()];

  const nextInput = hasRawInput
    ? existingInput
    : (jsonInput ?? (summary?.rawInput ? summary.rawInput : null));
  const nextKind = text(toolCall.kind) || summary?.kind || "";
  const nextName = text(toolCall.name) || summary?.name || (nextInput ? (titleName ?? "") : "");

  if (
    nextInput === existingInput &&
    nextKind === text(toolCall.kind) &&
    nextName === text(toolCall.name)
  ) {
    return toolCall;
  }
  return {
    ...toolCall,
    ...(nextKind !== "" && { kind: nextKind }),
    ...(nextName !== "" && { name: nextName }),
    ...(nextInput !== null && { rawInput: nextInput }),
  };
}

/**
 * Merges Kimi Code updates while lifting streamed JSON text arguments from earlier
 * `tool_call_update.content` into `rawInput` before `session/request_permission` replaces
 * `content` with `"Requesting approval to ..."`.
 */
export function mergeKimiToolCall(
  previous: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const enrichedPrev = previous ? enrichKimiToolCall(previous) : undefined;
  const merged = mergeAcpToolCall(enrichedPrev, incoming);
  return enrichKimiToolCall(merged);
}

export function actionOfKimiTool(
  toolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
  options?: { forCard?: boolean },
): NoteAction | null {
  return actionOfAcpTool(enrichKimiToolCall(toolCall), places, steering, server, options);
}

export function questionOfKimi(
  params: Record<string, unknown>,
  mergedToolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
): AcpQuestion | null {
  return questionOfAcp(params, enrichKimiToolCall(mergedToolCall), places, steering, server, {
    scopeProgram: "kimi",
  });
}

export const KIMI_ACP_ASKS: AcpToolAsks = {
  mergeToolCall: mergeKimiToolCall,
  directOurTool: directOurAcpTool,
  isOnlyOurServer: (toolCall, server) => directOurAcpTool(toolCall, server) !== null,
  actionOfTool: actionOfKimiTool,
  allowOnce: allowOnceOfAcp,
  refusal: refusalOfAcp,
  question: questionOfKimi,
};
