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
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { OwnAiEnd, OwnAiFailure } from "../core/adapters";
import { NOTE_SESSION_SERVER } from "../shared/agentSocket";
import {
  type AcpConversationRun,
  type AcpPreparedRun,
  type AcpProgram,
  acpStdioMcpServer,
  defaultAcpFailure,
  runAcpConversation,
} from "./acpAdapter";
import { GENERAL_ACP_ASKS } from "./acpAsks";
import { formatAcpFirstPrompt } from "./acpManagedSettings";
import { normalizeAcpConversationMode } from "./acpPermissionMode";
import { object } from "./agentCommand";

/** Per-session server name in Antigravity Note conversations, distinct from standing `"incarnamind"`. */
export const ANTIGRAVITY_NOTE_SERVER = NOTE_SESSION_SERVER;

const AGY_SKIP_PERMISSIONS_FLAG = "--dangerously-skip-permissions";

const text = (value: unknown) => (typeof value === "string" ? value : "");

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

// agy 1.6.1 reports an exhausted plan as one text message followed by end_turn.
export function antigravityReplyError(reply: string): { message: string } | undefined {
  const warning =
    /^⚠ Individual quota reached\. Please upgrade your subscription to increase your limits\.(?: Resets in (?:\d+h)?(?:\d+m)?\d+s\.)?$/;
  return warning.test(reply.trim()) ? { message: reply } : undefined;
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
  replyError: antigravityReplyError,
  prepareRun: prepareAntigravityRun,
};

/** Canonicalizes Antigravity's conversation folder so symlinked paths don't register two workspace roots (#4253). */
export const canonicalAntigravityCwd = (cwd: string): Promise<string> =>
  cwd === "" ? Promise.resolve(cwd) : realpath(cwd).catch(() => cwd);

/** Runs a Note conversation turn on the User's own Antigravity CLI over ACP v1. */
export async function runAntigravityConversation(run: AcpConversationRun): Promise<OwnAiEnd> {
  const cwd = await canonicalAntigravityCwd(run.cwd);
  return runAcpConversation(ANTIGRAVITY_ACP_PROGRAM, cwd === run.cwd ? run : { ...run, cwd });
}
