/**
 * GitHub Copilot CLI ACP tool-call and permission-card translation (#4049):
 * - Real Copilot CLI 1.0.121 `tool_call` updates identify MCP calls via `title: "<server>-<tool>"`
 *   (including our own `incarnamind_note-<tool>`), while the follow-up `session/request_permission`
 *   sends only the bare `title: "<tool>"` with `kind: "other"`, `rawInput`, no `name` and no `_meta`.
 * - One shell `toolCallId` can raise several asks in sequence (URL, path, command); every card on
 *   that `toolCallId` keeps and shows the full shell command alongside the ask's target.
 */
import { AGENT_TOOLS, type NoteAction } from "../core/api";
import type { AcpQuestion, AcpToolAsks } from "./acpAdapter";
import {
  actionOfAcpTool,
  allowOnceOfAcp,
  directOurAcpTool,
  mergeAcpToolCall,
  refusalOfAcp,
} from "./acpAsks";
import { withLastingScopes } from "./acpLastingScope";
import { answerOfferedOption, offeredOptionsOfAcp } from "./acpOfferedOptions";
import { BUILTIN_TOOL_NAMES, isQuestionAcpCall } from "./acpToolNames";
import { object } from "./agentCommand";
import type { agentSteering, Places } from "./ownPlaces";

type Steering = ReturnType<typeof agentSteering>;

const KNOWN_AGENT_TOOLS = new Set<string>(AGENT_TOOLS);
const MCP_SERVER_TOOL_TITLE = /^([A-Za-z0-9_.-]+)-([A-Za-z][A-Za-z0-9_]*)$/;

const text = (value: unknown) => (typeof value === "string" ? value : "");

const commandOf = (input: Record<string, unknown>) =>
  text(input.command) || text(input.cmd) || text(input.CommandLine);

const inputEntriesOf = (input: Record<string, unknown>) =>
  Object.entries(input).map(([key, value]) => ({
    name: key,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));

function copilotMcpMetaOf(
  toolCall: Record<string, unknown>,
): { server: string; tool: string } | null {
  const meta = object(object(toolCall._meta).copilotMcp);
  const server = text(meta.server);
  const tool = text(meta.tool);
  return server !== "" && tool !== "" ? { server, tool } : null;
}

function copilotMcpFromTitle(
  toolCall: Record<string, unknown>,
  ourServer: string,
): { server: string; tool: string } | null {
  const title = text(toolCall.title);
  if (title === "" || /\s/.test(title) || BUILTIN_TOOL_NAMES.has(title)) return null;
  if (title.startsWith(`${ourServer}-`) && title.length > ourServer.length + 1) {
    return { server: ourServer, tool: title.slice(ourServer.length + 1) };
  }
  const match = MCP_SERVER_TOOL_TITLE.exec(title);
  const server = match?.[1];
  const tool = match?.[2];
  return server && tool ? { server, tool } : null;
}

/**
 * Merges Copilot CLI updates while preserving:
 * 1. The prior `tool_call`'s `"<server>-<tool>"` identity when `session/request_permission` sends
 *    only the bare `"<tool>"` title (storing structured `_meta.copilotMcp`).
 * 2. An execute call's shell command across multi-ask permission requests (URL/path/command) on
 *    the same `toolCallId`.
 */
export function mergeCopilotToolCall(
  previous: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const merged = mergeAcpToolCall(previous, incoming);
  if (!previous) return merged;

  const prevTitle = text(previous.title);
  const nextTitle = text(incoming.title);
  const prevMcp = copilotMcpMetaOf(previous);
  if (prevMcp) {
    merged._meta = { ...object(merged._meta), copilotMcp: prevMcp };
    if (nextTitle === prevMcp.tool || nextTitle === "") merged.title = prevTitle;
  } else if (
    prevTitle !== "" &&
    nextTitle !== "" &&
    !/\s/.test(prevTitle) &&
    !/\s/.test(nextTitle) &&
    prevTitle.endsWith(`-${nextTitle}`) &&
    prevTitle.length > nextTitle.length + 1
  ) {
    const server = prevTitle.slice(0, prevTitle.length - nextTitle.length - 1);
    merged.title = prevTitle;
    merged._meta = { ...object(merged._meta), copilotMcp: { server, tool: nextTitle } };
  }

  const prevInput = object(previous.rawInput);
  const nextInput = object(incoming.rawInput);
  const prevCommand = commandOf(prevInput);
  if (prevCommand !== "" && (text(previous.kind) === "execute" || commandOf(nextInput) !== "")) {
    merged.kind = "execute";
    const incomingCommand = commandOf(nextInput);
    merged.rawInput = incomingCommand !== "" ? nextInput : { ...nextInput, command: prevCommand };
    if (nextTitle !== "" && nextTitle !== prevCommand && nextTitle === "Running command") {
      merged.title = prevCommand;
    }
  }

  return merged;
}

/** Recognizes IncarnaMind's own Tools arriving as `incarnamind_note-<tool>` on Copilot CLI. */
export function directOurCopilotTool(
  toolCall: Record<string, unknown>,
  server: string,
): string | null {
  const meta = copilotMcpMetaOf(toolCall);
  if (meta) return meta.server === server && KNOWN_AGENT_TOOLS.has(meta.tool) ? meta.tool : null;
  const base = directOurAcpTool(toolCall, server);
  if (base !== null) return base;
  const title = text(toolCall.title);
  const prefix = `${server}-`;
  if (!title.startsWith(prefix)) return null;
  const tool = title.slice(prefix.length);
  return KNOWN_AGENT_TOOLS.has(tool) ? tool : null;
}

export function actionOfCopilotTool(
  toolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
  { forCard = false, isQuestion = false }: { forCard?: boolean; isQuestion?: boolean } = {},
): NoteAction | null {
  if (isQuestion) {
    return actionOfAcpTool(toolCall, places, steering, server, { forCard, isQuestion: true });
  }
  const input = object(toolCall.rawInput);
  const kind = text(toolCall.kind);
  const mcp =
    copilotMcpMetaOf(toolCall) ??
    (kind === "execute" ? null : copilotMcpFromTitle(toolCall, server));

  // External MCP tools always keep their server card with the whole input (never local file
  // change/write and never rejected without a card).
  if (mcp && mcp.server !== server) {
    return {
      kind: "tool",
      value: mcp.tool,
      server: mcp.server,
      input: inputEntriesOf(input),
    };
  }

  const command = commandOf(input);
  if (command !== "" && (kind === "execute" || forCard)) {
    const base = actionOfAcpTool(toolCall, places, steering, server, { forCard });
    if (base && base.kind === "command") {
      const target = text(input.url) || text(input.path);
      if (target !== "" && !base.description?.includes(target) && base.value !== target) {
        return {
          ...base,
          description: base.description ? `${base.description}\n${target}` : target,
        };
      }
      return base;
    }
  }

  if (forCard && mcp && mcp.server === server && KNOWN_AGENT_TOOLS.has(mcp.tool)) {
    return {
      kind: "tool",
      value: mcp.tool,
      server,
      input: inputEntriesOf(input),
    };
  }

  const base = actionOfAcpTool(toolCall, places, steering, server, { forCard });
  if (base !== null) return base;

  // In "Asks first", an ask that is neither a command nor a broken built-in becomes a tool card
  // with the whole input rather than being rejected without a card.
  if (forCard) {
    const title = text(toolCall.title).trim();
    if (title !== "" && !BUILTIN_TOOL_NAMES.has(title) && kind !== "execute") {
      return {
        kind: "tool",
        value: title,
        input: inputEntriesOf(input),
      };
    }
  }
  return null;
}

export function questionOfCopilot(
  params: Record<string, unknown>,
  mergedToolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
): AcpQuestion | null {
  const offered = offeredOptionsOfAcp(params);
  if (!offered) return null;
  const action = actionOfCopilotTool(mergedToolCall, places, steering, server, {
    forCard: true,
    isQuestion: isQuestionAcpCall(mergedToolCall, text(params.kind)),
  });
  if (!action) return null;
  const incomingToolCall = object(params.toolCall);
  const incomingKind = text(incomingToolCall.kind);
  const isExtensionLaunch =
    text(mergedToolCall.toolCallId).startsWith("extension-launch-") ||
    typeof object(mergedToolCall.rawInput).extensionName === "string" ||
    typeof object(incomingToolCall.rawInput).extensionName === "string";
  const askKind =
    incomingKind === "read" || incomingKind === "fetch"
      ? incomingKind
      : isExtensionLaunch
        ? "extension"
        : incomingKind;
  const scopeToolCall =
    askKind !== ""
      ? {
          ...mergedToolCall,
          _meta: { ...object(mergedToolCall._meta), copilotAskKind: askKind },
        }
      : mergedToolCall;
  const scoped = withLastingScopes(offered, "copilot", action, scopeToolCall);
  const step = text(mergedToolCall.toolCallId) || null;
  return {
    step,
    action,
    suggested: [],
    options: scoped,
    answer: (given) => answerOfferedOption(scoped, given),
  };
}

export const COPILOT_ACP_ASKS: AcpToolAsks = {
  mergeToolCall: mergeCopilotToolCall,
  directOurTool: directOurCopilotTool,
  isOnlyOurServer: (toolCall, server) => directOurCopilotTool(toolCall, server) !== null,
  actionOfTool: actionOfCopilotTool,
  allowOnce: allowOnceOfAcp,
  refusal: refusalOfAcp,
  question: questionOfCopilot,
};
