/**
 * Core orchestration for saving, probing, enabling, and clearing the User's custom ACP v1
 * command-line AI ("Another program…"; #4049, ADR-0022, ADR-0026).
 */
import { splitCommand } from "../../shared/splitCommand";
import type { OwnAiRunner } from "../adapters";
import type { AgentClientId, AgentSettings, CustomAcpSetResult } from "../api";
import { AGENT_CLIENT_DEFINITIONS } from "./clientDefinitions";

export const CUSTOM_ACP_COMMAND_KEY = "customAcpCommand";
const MAX_CUSTOM_PROGRAM_NAME = 48;
const ANOTHER_PROGRAM_PREFIX = "Another program: ";

// Strip ASCII/C1 control characters and Unicode format/bidi override characters.
const UNSAFE_NAME_CHARS = /[\p{Cc}\p{Cf}]/gu;

const normalizeForMatch = (value: string): string =>
  value
    .toLocaleLowerCase()
    .replace(/[^a-z0-9\p{L}\p{N}]+/gu, " ")
    .trim();

const KNOWN_PROGRAM_NAMES: ReadonlySet<string> = new Set([
  ...AGENT_CLIENT_DEFINITIONS.flatMap((def) => [def.name, ...(def.otherNames ?? [])])
    .map(normalizeForMatch)
    .filter((each) => each !== ""),
  "codex",
  "claude",
  "copilot",
  "github copilot",
  "github copilot cli",
  "cursor cli",
  "goose",
]);

function stripAndCollapse(raw: string): string {
  return raw.replace(UNSAFE_NAME_CHARS, "").replace(/\s+/g, " ").trim();
}

/**
 * Sanitizes an external program's reported `agentInfo` name for display and pairing storage:
 * strips control and bidi characters, caps length, and wraps any name that matches a known
 * program in IncarnaMind's catalog as `"Another program: <name>"`.
 */
export function sanitizeCustomProgramName(raw: string, fallback = "ACP program"): string {
  const cleaned = stripAndCollapse(raw) || stripAndCollapse(fallback) || "ACP program";
  const disambiguated = KNOWN_PROGRAM_NAMES.has(normalizeForMatch(cleaned))
    ? `${ANOTHER_PROGRAM_PREFIX}${cleaned}`
    : cleaned;
  return disambiguated.slice(0, MAX_CUSTOM_PROGRAM_NAME).trim() || "ACP program";
}

/** Picks a unique pairing name within `maxChars`, appending ` 2`, ` 3`, ... on collision. */
export function pickUniquePairingName(
  desired: string,
  existingNames: readonly string[],
  maxChars: number,
): string {
  const base =
    desired
      .trim()
      .slice(0, maxChars - 6)
      .trim() || "ACP program";
  const taken = new Set(existingNames.map((each) => each.toLocaleLowerCase()));
  let candidate = base;
  for (let n = 2; taken.has(candidate.toLocaleLowerCase()); n += 1) candidate = `${base} ${n}`;
  return candidate;
}

/** Renames an existing custom-ACP pairing cleanly when a new probe returns a different name. */
export function renameCustomPairing(
  db: { run(sql: string, params: readonly string[]): unknown },
  now: () => string,
  pairing: { id: string; name: string },
  desired: string,
  allNames: readonly { id: string; name: string }[],
  maxChars: number,
): void {
  const others = allNames.filter((each) => each.id !== pairing.id).map((each) => each.name);
  const nextName = pickUniquePairingName(desired, others, maxChars);
  if (pairing.name === nextName) return;
  db.run("UPDATE agent_pairings SET name = ?, updated_at = ? WHERE id = ?", [
    nextName,
    now(),
    pairing.id,
  ]);
  pairing.name = nextName;
}

export interface CustomAcpDeviceStore {
  readDeviceValue(key: string): unknown;
  writeDeviceValue(key: string, value: unknown): void;
  deleteDeviceValue(key: string): void;
}

/** Reads the saved custom ACP command from per-device storage, ignoring non-string or invalid values. */
export function readCustomAcpCommand(
  settings: Pick<CustomAcpDeviceStore, "readDeviceValue">,
): string | null {
  const saved = settings.readDeviceValue(CUSTOM_ACP_COMMAND_KEY);
  if (typeof saved !== "string") return null;
  const trimmed = saved.trim();
  if (trimmed === "" || !splitCommand(trimmed).ok) return null;
  return trimmed;
}

export interface CustomAcpCoreDeps {
  runner: OwnAiRunner | undefined;
  settings: CustomAcpDeviceStore;
  agents: {
    setOwnAiProgram(
      client: AgentClientId,
      enabled: boolean,
      customName?: string,
    ): Promise<{ settings: AgentSettings; newlyConnected: boolean }>;
    settings(): AgentSettings;
  };
  ownAiConversations: {
    stopPairing(pairingId: string): Promise<void>;
    resetPairingModes?(pairingId: string): void;
  };
  invalidateClientPreflight(client: AgentClientId): void;
  recordAiConnected(client: AgentClientId): void;
  dataFlowsChanged(): Promise<void>;
}

const stopClientPairings = (deps: CustomAcpCoreDeps, next: AgentSettings, client: AgentClientId) =>
  Promise.all(
    next.pairings
      .filter((each) => each.client === client)
      .map((each) => deps.ownAiConversations.stopPairing(each.id)),
  );

const resetClientModes = (
  deps: CustomAcpCoreDeps,
  before: AgentSettings,
  after: AgentSettings,
  client: AgentClientId,
) => {
  const ids = new Set(
    [...before.pairings, ...after.pairings]
      .filter((each) => each.client === client)
      .map((each) => each.id),
  );
  for (const id of ids) deps.ownAiConversations.resetPairingModes?.(id);
};

export function createOwnProgramHandlers(deps: CustomAcpCoreDeps) {
  return {
    setOwnAiProgram: async (client: AgentClientId, enabled: boolean): Promise<AgentSettings> => {
      const { settings: next, newlyConnected } = await deps.agents.setOwnAiProgram(client, enabled);
      deps.invalidateClientPreflight(client);
      if (newlyConnected) deps.recordAiConnected(client);
      await deps.dataFlowsChanged();
      if (!enabled) await stopClientPairings(deps, next, client);
      return next;
    },
    setCustomAcpCommand: (command: unknown): Promise<CustomAcpSetResult> =>
      applyCustomAcpCommand(deps, command),
  };
}

const customCommandTokens = new WeakMap<CustomAcpCoreDeps["settings"], number>();

const takeCustomCommandToken = (settings: CustomAcpCoreDeps["settings"]): number => {
  const next = (customCommandTokens.get(settings) ?? 0) + 1;
  customCommandTokens.set(settings, next);
  return next;
};

const isLatestCustomCommandToken = (
  settings: CustomAcpCoreDeps["settings"],
  token: number,
): boolean => customCommandTokens.get(settings) === token;

/**
 * Probes `command` with ACP `initialize` and, when it speaks ACP v1 with per-session MCP server
 * support, creates/updates the `"custom-acp"` pairing first and only then stores the command in
 * per-device storage (outside `updateSettings`). Passing `null` or blank clears it and stops runs.
 */
export async function applyCustomAcpCommand(
  deps: CustomAcpCoreDeps,
  commandInput: unknown,
): Promise<CustomAcpSetResult> {
  const beforeSettings = deps.agents.settings();
  if (commandInput === null || (typeof commandInput === "string" && commandInput.trim() === "")) {
    const token = takeCustomCommandToken(deps.settings);
    deps.settings.deleteDeviceValue(CUSTOM_ACP_COMMAND_KEY);
    deps.runner?.setCustomAcpCommand?.(null);
    resetClientModes(deps, beforeSettings, beforeSettings, "custom-acp");
    const { settings: next } = await deps.agents.setOwnAiProgram("custom-acp", false);
    if (!isLatestCustomCommandToken(deps.settings, token)) {
      return {
        result: { kind: "cleared" },
        settings: {
          ...deps.agents.settings(),
          customAcpCommand: readCustomAcpCommand(deps.settings),
        },
      };
    }
    deps.invalidateClientPreflight("custom-acp");
    await deps.dataFlowsChanged();
    if (!isLatestCustomCommandToken(deps.settings, token)) {
      return {
        result: { kind: "cleared" },
        settings: {
          ...deps.agents.settings(),
          customAcpCommand: readCustomAcpCommand(deps.settings),
        },
      };
    }
    resetClientModes(deps, beforeSettings, next, "custom-acp");
    await stopClientPairings(deps, next, "custom-acp");
    if (isLatestCustomCommandToken(deps.settings, token)) {
      resetClientModes(deps, beforeSettings, next, "custom-acp");
    }
    return {
      result: { kind: "cleared" },
      settings: {
        ...next,
        customAcpCommand: isLatestCustomCommandToken(deps.settings, token)
          ? null
          : readCustomAcpCommand(deps.settings),
      },
    };
  }
  const savedCommand = readCustomAcpCommand(deps.settings);
  if (typeof commandInput !== "string") {
    return {
      result: { kind: "invalid-command", reason: "empty" },
      settings: { ...deps.agents.settings(), customAcpCommand: savedCommand },
    };
  }
  const trimmed = commandInput.trim();
  if (!deps.runner?.probeCustomAcp) {
    return {
      result: { kind: "failed" },
      settings: { ...deps.agents.settings(), customAcpCommand: savedCommand },
    };
  }
  const token = takeCustomCommandToken(deps.settings);
  const probed = await deps.runner.probeCustomAcp(trimmed);
  if (!isLatestCustomCommandToken(deps.settings, token) || probed.kind !== "ready") {
    return {
      result: probed,
      settings: {
        ...deps.agents.settings(),
        customAcpCommand: readCustomAcpCommand(deps.settings),
      },
    };
  }
  const safeName = sanitizeCustomProgramName(probed.name, probed.program);
  const { settings: next, newlyConnected } = await deps.agents.setOwnAiProgram(
    "custom-acp",
    true,
    safeName,
  );
  if (!isLatestCustomCommandToken(deps.settings, token)) {
    return {
      result: { ...probed, name: safeName },
      settings: {
        ...deps.agents.settings(),
        customAcpCommand: readCustomAcpCommand(deps.settings),
      },
    };
  }
  // Re-read the active command right before writing (with no await between check and write) so
  // overlapping saves stay last-to-start and still clear mode picks before and after stopping.
  const changed = readCustomAcpCommand(deps.settings) !== probed.command;
  if (changed) {
    resetClientModes(deps, beforeSettings, next, "custom-acp");
  }
  // Persist and activate the command only after the pairing succeeded.
  deps.settings.writeDeviceValue(CUSTOM_ACP_COMMAND_KEY, probed.command);
  deps.runner.setCustomAcpCommand?.(probed.command);
  deps.invalidateClientPreflight("custom-acp");
  if (changed) {
    await stopClientPairings(deps, next, "custom-acp");
    if (isLatestCustomCommandToken(deps.settings, token)) {
      resetClientModes(deps, beforeSettings, next, "custom-acp");
    }
  }
  if (newlyConnected) deps.recordAiConnected("custom-acp");
  await deps.dataFlowsChanged();
  return {
    result: { ...probed, name: safeName },
    settings: {
      ...next,
      customAcpCommand: isLatestCustomCommandToken(deps.settings, token)
        ? probed.command
        : readCustomAcpCommand(deps.settings),
    },
  };
}
