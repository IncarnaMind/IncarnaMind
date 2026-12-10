import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AcpPreparedSealedCheck, AcpSealedCheckRun, AcpToolAsks } from "./acpAdapter";
import { formatAcpFirstPrompt } from "./acpManagedSettings";
import { object } from "./agentCommand";

const text = (value: unknown) => (typeof value === "string" ? value : "");

const SEALED_PASSIVE_UPDATES = new Set([
  "available_commands_update",
  "usage_update",
  "session_info_update",
]);
const CHECK_PASSIVE_UPDATES = new Set([
  "current_mode_update",
  "config_option_update",
  "plan",
  "user_message_chunk",
]);

/** Creates a private empty working folder for an ephemeral ACP check worker and removes it on cleanup. */
export async function createAcpCheckScratch(
  prefix: string,
  scratchRoot?: string,
): Promise<{ cwd: string; cleanup: () => Promise<void> }> {
  const raw = await mkdtemp(join(scratchRoot ?? tmpdir(), prefix));
  try {
    const cwd = await realpath(raw);
    await chmod(cwd, 0o700);
    return {
      cwd,
      cleanup: async () => {
        await rm(raw, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      },
    };
  } catch (error) {
    await rm(raw, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    throw error;
  }
}

/**
 * Approves a `session/request_permission` ask during an ACP background check ONLY when the ask
 * directly names one of IncarnaMind's own check Tools in `allowedTools` and offers `allow_once`.
 */
export function allowCheckToolPermission(
  asks: Pick<AcpToolAsks, "mergeToolCall" | "directOurTool" | "allowOnce">,
  toolCalls: Map<string, Record<string, unknown>>,
  serverName: string,
  allowedTools: readonly string[],
  params: Record<string, unknown>,
): Record<string, unknown> | null {
  const incoming = object(params.toolCall);
  const callId = text(incoming.toolCallId);
  const merged = asks.mergeToolCall(callId !== "" ? toolCalls.get(callId) : undefined, incoming);
  if (callId !== "") toolCalls.set(callId, merged);
  const directTool = asks.directOurTool(merged, serverName);
  if (directTool === null || !allowedTools.includes(directTool)) return null;
  return asks.allowOnce(params);
}

/** Whether `kind` is a harmless passive ACP session update for this check worker. */
export const isCheckPassiveUpdate = (
  kind: string,
  prepared: Extract<AcpPreparedSealedCheck, { kind: "ready" }>,
): boolean =>
  SEALED_PASSIVE_UPDATES.has(kind) ||
  (Boolean(prepared.allowOurToolsInPermission) &&
    prepared.expectedMode === undefined &&
    CHECK_PASSIVE_UPDATES.has(kind));

/** Formats the `session/prompt` text for an ACP check worker. */
export const acpCheckPromptText = (
  prepared: Extract<AcpPreparedSealedCheck, { kind: "ready" }>,
  run: Pick<AcpSealedCheckRun, "instructions" | "prompt">,
): string =>
  prepared.instructionsInPrompt ? formatAcpFirstPrompt(run.instructions, run.prompt) : run.prompt;
