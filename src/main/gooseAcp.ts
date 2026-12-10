/**
 * Goose CLI (`goose acp`) settings for the general ACP adapter (./acpAdapter; #4049, ADR-0026,
 * ADR-0034):
 * - Always launches with `GOOSE_MODE=approve` (manual approval) rather than Goose's default
 *   unasked `auto` mode, so every permission ask waits for the conversation's mode.
 * - Goose 1.61.1 has no per-run or workspace server trust setting outside standing
 *   `~/.config/goose/permission.yaml`, so in "Asks first" every `session/request_permission`
 *   (including IncarnaMind's own Tools) becomes a card for the User; in "Acts", IncarnaMind
 *   answers `allow_once` only when both sides confirm `auto` (never `smart_approve` or `chat`).
 * - Sealed background Checks are not offered on Goose 1.61.1; the Check button asks in the Note's
 *   conversation instead.
 */
import type { OwnAiEnd, OwnAiFailure } from "../core/adapters";
import { NOTE_SESSION_SERVER } from "../shared/agentSocket";
import {
  type AcpConversationRun,
  type AcpPreparedRun,
  type AcpPreparedSealedCheck,
  type AcpProgram,
  type AcpSealedCheckProgram,
  type AcpSealedCheckRun,
  type AcpToolAsks,
  acpStdioMcpServer,
  defaultAcpFailure,
  runAcpConversation,
  runAcpSealedCheck,
} from "./acpAdapter";
import {
  actionOfAcpTool,
  directOurAcpTool,
  GENERAL_ACP_ASKS,
  mergeAcpToolCall,
  questionOfAcp,
} from "./acpAsks";
import { createAcpCheckScratch } from "./acpCheckScratch";
import { stripGooseSessionExtensions } from "./acpCheckSeal";
import { formatAcpFirstPrompt } from "./acpManagedSettings";
import { object } from "./agentCommand";

/** Per-session server name in Goose Note conversations, distinct from standing `"incarnamind"`. */
export const GOOSE_NOTE_SERVER = NOTE_SESSION_SERVER;

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function classifyGooseError(error: unknown): OwnAiFailure {
  const base = defaultAcpFailure(error);
  if (base !== "service") return base;
  const message = text(object(error).message);
  if (
    /authentication required|not authenticated|unauthenticated|configure provider|goose configure|provider.*not configured/i.test(
      message,
    )
  ) {
    return "signed-out";
  }
  return "service";
}

function gooseToolMetaOf(
  toolCall: Record<string, unknown>,
): { toolName: string; extensionName: string } | null {
  const gooseTool = object(object(object(toolCall._meta).goose).toolCall);
  const toolName = text(gooseTool.toolName);
  if (toolName === "") return null;
  return { toolName, extensionName: text(gooseTool.extensionName) };
}

function withGooseToolMeta(
  toolCall: Record<string, unknown>,
  server: string,
): Record<string, unknown> {
  if (text(toolCall.name) !== "") return toolCall;
  const meta = gooseToolMetaOf(toolCall);
  if (!meta) return toolCall;
  const { toolName, extensionName } = meta;
  if (extensionName === server) {
    const name = toolName.startsWith(`${server}__`) ? toolName : `${server}__${toolName}`;
    return { ...toolCall, name };
  }
  const shortTool =
    extensionName !== "" && toolName.startsWith(`${extensionName}__`)
      ? toolName.slice(extensionName.length + 2)
      : toolName;
  if (extensionName === "developer" || extensionName === "") {
    return { ...toolCall, name: shortTool };
  }
  return { ...toolCall, name: `mcp__${extensionName}__${shortTool}` };
}

function mergeGooseToolCall(
  previous: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const merged = mergeAcpToolCall(previous, incoming);
  const prevMeta = previous ? gooseToolMetaOf(previous) : null;
  if (!prevMeta || gooseToolMetaOf(incoming)) return merged;
  const prevTitle = previous ? text(previous.title) : "";
  const incomingTitle = text(incoming.title);
  if (incomingTitle !== "" && prevTitle !== "" && incomingTitle !== prevTitle) {
    const meta = { ...object(merged._meta) };
    delete meta.goose;
    return { ...merged, _meta: meta };
  }
  if (!gooseToolMetaOf(merged)) {
    const prevGoose = object(object(previous?._meta).goose);
    const nextMeta = object(merged._meta);
    return {
      ...merged,
      _meta: { ...nextMeta, goose: { ...object(nextMeta.goose), toolCall: prevGoose.toolCall } },
    };
  }
  return merged;
}

function hasExplicitIdentity(toolCall: Record<string, unknown>): boolean {
  if (text(toolCall.name) !== "") return true;
  const meta = object(toolCall._meta);
  return text(meta.toolName) !== "" || text(meta.tool) !== "" || gooseToolMetaOf(toolCall) !== null;
}

function directGooseTool(toolCall: Record<string, unknown>, server: string): string | null {
  if (!hasExplicitIdentity(toolCall)) return null;
  return directOurAcpTool(withGooseToolMeta(toolCall, server), server);
}

/** Goose tool/card bundle: normalizes `_meta.goose.toolCall` for truthful cards and steps. */
export const GOOSE_ACP_ASKS: AcpToolAsks = {
  ...GENERAL_ACP_ASKS,
  mergeToolCall: mergeGooseToolCall,
  directOurTool: directGooseTool,
  isOnlyOurServer(toolCall, server) {
    return directGooseTool(toolCall, server) !== null;
  },
  actionOfTool(toolCall, places, steering, server, options) {
    return actionOfAcpTool(withGooseToolMeta(toolCall, server), places, steering, server, options);
  },
  question(params, mergedToolCall, places, steering, server) {
    return questionOfAcp(
      params,
      withGooseToolMeta(mergedToolCall, server),
      places,
      steering,
      server,
      { scopeProgram: "goose" },
    );
  },
};

function formatGooseFirstPrompt(instructions: string, prompt: string): string {
  const guard =
    "Only edit or write into a Note (propose_changes, create_mind) when the User explicitly asks to edit or write into it. Answer plain questions in your reply without editing the Note.";
  const combined = instructions.trim() === "" ? guard : `${instructions.trim()}\n\n${guard}`;
  return formatAcpFirstPrompt(combined, prompt);
}

async function prepareGooseRun(run: AcpConversationRun): Promise<AcpPreparedRun> {
  return {
    kind: "ready",
    args: ["acp"],
    // Manual approval mode (ADR-0026, #4049): never leave Goose in its default unasked `auto` mode.
    env: { GOOSE_MODE: "approve" },
    mcpServers: [acpStdioMcpServer(GOOSE_NOTE_SERVER, run.server)],
    instructions: { kind: "prompt", format: formatGooseFirstPrompt },
    inspectMode: async (activeMode) =>
      activeMode === "auto" || activeMode === "smart_approve" ? activeMode : null,
  };
}

/** Goose CLI program settings for Note conversations over the general ACP adapter. */
export const GOOSE_ACP_PROGRAM: AcpProgram = {
  agent: "Goose",
  serverName: GOOSE_NOTE_SERVER,
  asks: GOOSE_ACP_ASKS,
  defaultMode: "approve",
  permissionModes: {
    values: { ask: "approve", acts: "auto" },
    actsModes: new Set(["auto"]),
    planModes: new Set(["plan", "chat"]),
  },
  classifyError: classifyGooseError,
  prepareRun: prepareGooseRun,
};

/** Runs a Note conversation turn on the User's own Goose CLI over ACP v1. */
export function runGooseConversation(run: AcpConversationRun): Promise<OwnAiEnd> {
  return runAcpConversation(GOOSE_ACP_PROGRAM, run);
}

async function prepareGooseCheck(run: AcpSealedCheckRun): Promise<AcpPreparedSealedCheck> {
  const { cwd, cleanup } = await createAcpCheckScratch("incarnamind-goose-check-", run.scratchRoot);
  return {
    kind: "ready",
    args: ["acp"],
    env: { GOOSE_MODE: "approve" },
    cwd,
    mcpServers: [acpStdioMcpServer(GOOSE_NOTE_SERVER, run.server)],
    replaceEnv: false,
    instructionsInPrompt: true,
    allowOurToolsInPermission: true,
    desiredMode: "approve",
    sealSession: (sessionId, request) =>
      stripGooseSessionExtensions(sessionId, GOOSE_NOTE_SERVER, request),
    cleanup,
  };
}

export const GOOSE_CHECK_PROGRAM: AcpSealedCheckProgram = {
  agent: "Goose",
  serverName: GOOSE_NOTE_SERVER,
  asks: GOOSE_ACP_ASKS,
  classifyError: classifyGooseError,
  prepareCheck: prepareGooseCheck,
};

/** Runs one parallel whole-Note Check worker on Goose CLI over ACP v1 (#4213). */
export function runGooseCheck(run: AcpSealedCheckRun): Promise<OwnAiEnd> {
  return runAcpSealedCheck(GOOSE_CHECK_PROGRAM, run);
}
