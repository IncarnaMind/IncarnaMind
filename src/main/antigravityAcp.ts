/**
 * Antigravity CLI (`agy acp`) settings for the general ACP adapter (./acpAdapter; #4049,
 * ADR-0026, ADR-0034):
 * - Note conversations run `agy acp` by its resolved full binary path (never a shell alias) in
 *   IncarnaMind's own conversation folder, attaching IncarnaMind's per-session grant server through
 *   `session/new` / `session/resume` / `session/load`.
 * - Antigravity 1.5.20 exposes no full-access ACP session mode (its `auto` mode is a per-call
 *   classifier). In "Asks first" or your own setting, `--dangerously-skip-permissions` is never
 *   passed and every ask becomes a card. In "On its own", `agy acp --dangerously-skip-permissions`
 *   skips most checks and IncarnaMind answers `allow_once` to asks that still arrive (except in
 *   `plan` mode, for question asks such as `interaction_` ids, or when no `allow_once` is offered).
 * - Sealed background Checks are not offered on Antigravity 1.5.20 (`agy acp` exposes no built-in
 *   Tool allowlist flag); the Check button in a Note asks in the conversation instead.
 */
import { isAbsolute } from "node:path";
import type { OwnAiEnd, OwnAiFailure } from "../core/adapters";
import { CHECK_RUN_TOOLS } from "../core/agents/askedChecks";
import { NOTE_SESSION_SERVER } from "../shared/agentSocket";
import {
  type AcpConversationRun,
  type AcpPreparedRun,
  type AcpPreparedSealedCheck,
  type AcpProgram,
  type AcpSealedCheckProgram,
  type AcpSealedCheckRun,
  acpStdioMcpServer,
  defaultAcpFailure,
  runAcpConversation,
  runAcpSealedCheck,
} from "./acpAdapter";
import { GENERAL_ACP_ASKS } from "./acpAsks";
import { createAcpCheckScratch } from "./acpCheckScratch";
import { writeAntigravityCheckHooks } from "./acpCheckSeal";
import { formatAcpFirstPrompt } from "./acpManagedSettings";
import { normalizeAcpConversationMode } from "./acpPermissionMode";
import { geminiCliMcpMetaOf } from "./acpToolNames";
import { object } from "./agentCommand";

/** Per-session server name in Antigravity Note conversations, distinct from standing `"incarnamind"`. */
export const ANTIGRAVITY_NOTE_SERVER = NOTE_SESSION_SERVER;

const AGY_SKIP_PERMISSIONS_FLAG = "--dangerously-skip-permissions";
const CHECK_TOOL_SET = new Set<string>(CHECK_RUN_TOOLS);

const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Recognizes our per-session Check Tools in Antigravity 1.5.20 check workers, where `agy acp`
 * emits `kind: "other"` and `title: "Run mcp_<server>_<tool>"` without `name` or `_meta`.
 * Used ONLY in background check runs (never in Note conversations, where asks remain cards).
 */
export function antigravityCheckTool(
  toolCall: Record<string, unknown>,
  server: string,
): string | null {
  const direct = GENERAL_ACP_ASKS.directOurTool(toolCall, server);
  if (direct !== null) return direct;
  // Never fall back to title when an explicit tool identity is present (fail closed on foreign tools).
  const meta = object(toolCall._meta);
  if (
    text(toolCall.name) !== "" ||
    text(meta.toolName) !== "" ||
    text(meta.tool) !== "" ||
    geminiCliMcpMetaOf(toolCall) !== null
  ) {
    return null;
  }
  const kind = text(toolCall.kind);
  if (kind !== "" && kind !== "other") return null;
  const input = object(toolCall.rawInput);
  if (text(input.CommandLine) !== "" || text(input.command) !== "" || text(input.cmd) !== "") {
    return null;
  }
  const title = text(toolCall.title).trim();
  for (const prefix of [`Run mcp_${server}_`, `mcp_${server}_`]) {
    if (title.startsWith(prefix)) {
      const tool = title.slice(prefix.length);
      return CHECK_TOOL_SET.has(tool) ? tool : null;
    }
  }
  return null;
}

export function classifyAntigravityError(error: unknown): OwnAiFailure {
  const base = defaultAcpFailure(error);
  if (base !== "service") return base;
  const message = text(object(error).message);
  if (
    /authentication required|not authenticated|unauthenticated|login required|please log ?in|log ?in to continue|oauth.*(?:required|expired)|sign in to.*antigravity/i.test(
      message,
    )
  ) {
    return "signed-out";
  }
  return "service";
}

async function prepareAntigravityRun(run: AcpConversationRun): Promise<AcpPreparedRun> {
  if (!isAbsolute(run.path)) {
    return { kind: "failed", reason: "missing" };
  }
  const startInActs = normalizeAcpConversationMode(run.modes?.start) === "acts";
  return {
    kind: "ready",
    args: startInActs ? ["acp", AGY_SKIP_PERMISSIONS_FLAG] : ["acp"],
    env: {},
    mcpServers: [acpStdioMcpServer(ANTIGRAVITY_NOTE_SERVER, run.server)],
    instructions: { kind: "prompt", format: formatAcpFirstPrompt },
    inspectMode: async (activeMode) =>
      activeMode === "auto" || activeMode === "yolo" || activeMode === "accept-edits"
        ? activeMode
        : null,
  };
}

/** Antigravity CLI program settings for Note conversations over the general ACP adapter. */
export const ANTIGRAVITY_ACP_PROGRAM: AcpProgram = {
  agent: "Antigravity",
  serverName: ANTIGRAVITY_NOTE_SERVER,
  asks: GENERAL_ACP_ASKS,
  defaultMode: "default",
  listsToolsPerSession: true,
  // Antigravity has no full-access ACP session mode; `--dangerously-skip-permissions` skips most
  // checks in "On its own" and IncarnaMind answers remaining asks with `allow_once`.
  permissionModes: {
    values: { ask: "default" },
    actsModes: new Set(),
    answersRequestsInActs: true,
    actsUsesLaunchFlag: true,
  },
  classifyError: classifyAntigravityError,
  prepareRun: prepareAntigravityRun,
};

/** Runs a Note conversation turn on the User's own Antigravity CLI over ACP v1. */
export function runAntigravityConversation(run: AcpConversationRun): Promise<OwnAiEnd> {
  return runAcpConversation(ANTIGRAVITY_ACP_PROGRAM, run);
}

async function prepareAntigravityCheck(run: AcpSealedCheckRun): Promise<AcpPreparedSealedCheck> {
  if (!isAbsolute(run.path)) {
    return { kind: "failed", reason: "missing" };
  }
  const { cwd, cleanup } = await createAcpCheckScratch(
    "incarnamind-antigravity-check-",
    run.scratchRoot,
  );
  try {
    await writeAntigravityCheckHooks(cwd, ANTIGRAVITY_NOTE_SERVER, run.tools);
  } catch (error) {
    await cleanup();
    throw error;
  }
  return {
    kind: "ready",
    args: ["acp"],
    env: {},
    cwd,
    mcpServers: [acpStdioMcpServer(ANTIGRAVITY_NOTE_SERVER, run.server)],
    replaceEnv: false,
    instructionsInPrompt: true,
    allowOurToolsInPermission: true,
    desiredMode: "default",
    cleanup,
  };
}

export const ANTIGRAVITY_CHECK_PROGRAM: AcpSealedCheckProgram = {
  agent: "Antigravity",
  serverName: ANTIGRAVITY_NOTE_SERVER,
  asks: { ...GENERAL_ACP_ASKS, directOurTool: antigravityCheckTool },
  classifyError: classifyAntigravityError,
  prepareCheck: prepareAntigravityCheck,
};

/** Runs one parallel whole-Note Check worker on Antigravity CLI over ACP v1 (#4213). */
export function runAntigravityCheck(run: AcpSealedCheckRun): Promise<OwnAiEnd> {
  return runAcpSealedCheck(ANTIGRAVITY_CHECK_PROGRAM, run);
}
