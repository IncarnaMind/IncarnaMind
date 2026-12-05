/**
 * The User's own OpenCode command line for a Note's conversation (#3653, ADR-0026, ADR-0034):
 * finding `opencode` on the login shell's PATH or in `~/.opencode/bin`, gating ACP on `>= 2.4.2`
 * and a live `initialize` handshake before any conversation runs (so older versions never contact
 * port 49374), and reading compiled permissions through `opencode debug agents --standalone`.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { SERVER_KEY } from "../core/agents/clients";
import { OPENCODE_TOOL_OUTPUT } from "../core/agents/resultBound";
import type { AgentLaunch } from "../core/api";
import { AGENT_TOKEN_ENV } from "../shared/agentSocket";
import { probeAcp } from "./acpAdapter";
import { findOnPath, older, processes, short } from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";

/**
 * Lowest OpenCode version whose `opencode acp` unconditionally starts a private standalone server
 * (`serve --stdio --port 0`, never contacting port 49374) and reports `configOptions` for model
 * and mode.
 */
export const LOWEST_OPENCODE = "2.4.2";

/** Mode emitted when OpenCode's compiled permissions allow write, edit or shell without asking. */
export const OPENCODE_UNASKED_MODE = "never";

/** Environment for non-conversation OpenCode ACP invocations (probe, session deletion). */
export const OPENCODE_STANDALONE_ENV: Readonly<Record<string, string>> = {
  OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_CONFIG_CONTENT: JSON.stringify({
    snapshots: false,
    share: "disabled",
    update: "disable",
  }),
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Matches OpenCode's `ConfigVariable.substitute` tokens (`{env:...}` / `{file:...}`). */
const OPENCODE_SUBSTITUTION = /\{(?:env|file):/;

export const hasOpenCodeSubstitution = (value: string): boolean =>
  OPENCODE_SUBSTITUTION.test(value);

export interface OpenCodeMcpServer {
  command: readonly string[];
  environment: Readonly<Record<string, string>>;
}

/**
 * Whether `path` can sit inside an OpenCode `{file:...}` substitution: OpenCode substitutes on the
 * raw JSON text before parsing it, so `{`, `}` and `"` would break out of the token or the string,
 * and a control character (`U+0000`–`U+001F`) is escaped by JSON and no longer names the file.
 */
const usableInFileSubstitution = (path: string) =>
  path !== "" && ![...path].some((char) => char.charCodeAt(0) < 0x20 || '{}"'.includes(char));

/**
 * Builds the `OPENCODE_CONFIG_CONTENT` local MCP entry for IncarnaMind's per-run grant server,
 * replacing the literal grant token with OpenCode's `{file:...}` substitution pointing at a `0o600`
 * token file so `OPENCODE_CONFIG_CONTENT` never carries the literal token into `shell` tools
 * (#3966). Returns `null` (fail closed) when `tokenFile` is empty or holds a control character
 * (`U+0000`–`U+001F`, tab and line breaks among them), `{`, `}` or `"`, or when the command, an
 * argument or a non-token environment value holds `{env:` or `{file:`.
 */
export function openCodeMcpServerFor(
  server: AgentLaunch,
  tokenFile: string,
): OpenCodeMcpServer | null {
  const command = [server.command, ...server.args];
  if (command.some((part) => OPENCODE_SUBSTITUTION.test(part))) return null;
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(server.env)) {
    if (key === AGENT_TOKEN_ENV) {
      if (!usableInFileSubstitution(tokenFile)) return null;
      environment[key] = `{file:${tokenFile.replaceAll("\\", "/")}}`;
      continue;
    }
    if (OPENCODE_SUBSTITUTION.test(value)) return null;
    environment[key] = value;
  }
  return { command, environment };
}

/**
 * Merges IncarnaMind's per-run OpenCode settings onto the User's inherited `OPENCODE_CONFIG_CONTENT`
 * (if set), preserving every User key (`permission`, `permissions`, `provider`, `model`, `agent`,
 * `mcp`, `instructions`, etc.). When `server` is provided, registers `runServer` with
 * `codemode: false` (and `protocol: "legacy"` in v2) so IncarnaMind's Tools are called directly
 * without affecting any other User MCP server (#3966). Returns `{ kind: "invalid" }` when the
 * inherited value is non-empty and does not parse as a plain JSON object so callers fail closed
 * before spawning.
 */
export function mergeOpenCodeConfig(
  inherited: string | undefined,
  runServer: string,
  instructionsFile?: string,
  server?: OpenCodeMcpServer,
  toolOutput: Readonly<{ max_bytes: number; max_lines: number }> | null = OPENCODE_TOOL_OUTPUT,
): { kind: "ok"; content: string } | { kind: "invalid" } {
  let base: Record<string, unknown> = {};
  if (inherited !== undefined && inherited.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(inherited);
    } catch {
      return { kind: "invalid" };
    }
    if (!isPlainObject(parsed)) return { kind: "invalid" };
    base = parsed;
  }

  const merged: Record<string, unknown> = { ...base };

  if (instructionsFile !== undefined) {
    if (Array.isArray(base.instructions)) {
      merged.instructions = [...base.instructions, instructionsFile];
    } else if (typeof base.instructions === "string" && base.instructions !== "") {
      merged.instructions = [base.instructions, instructionsFile];
    } else {
      merged.instructions = [instructionsFile];
    }
  }

  const disableStanding = {
    type: "local",
    command: ["true"],
    disabled: true,
  };
  const v2RunServer =
    server === undefined
      ? undefined
      : {
          type: "local",
          command: [...server.command],
          environment: { ...server.environment },
          codemode: false,
          protocol: "legacy",
        };
  const userMcp = isPlainObject(base.mcp) ? base.mcp : null;
  if (userMcp === null) {
    merged.mcp = {
      servers: {
        [SERVER_KEY]: disableStanding,
        ...(v2RunServer !== undefined && { [runServer]: v2RunServer }),
      },
    };
  } else if ("servers" in userMcp && isPlainObject(userMcp.servers)) {
    merged.mcp = {
      ...userMcp,
      servers: {
        ...userMcp.servers,
        [SERVER_KEY]: disableStanding,
        ...(v2RunServer !== undefined && { [runServer]: v2RunServer }),
      },
    };
  } else {
    // Legacy v1 `mcp.<name>` map: OpenCode v2 migrates `enabled` and `codemode` while ignoring v2's `protocol`.
    merged.mcp = {
      ...userMcp,
      [SERVER_KEY]: { type: "local", command: ["true"], enabled: false },
      ...(server !== undefined && {
        [runServer]: {
          type: "local",
          command: [...server.command],
          environment: { ...server.environment },
          enabled: true,
          codemode: false,
        },
      }),
    };
  }

  if (Array.isArray(base.permissions)) {
    merged.permissions = [
      ...base.permissions,
      { action: runServer, resource: "*", effect: "allow" },
      { action: `${runServer}_*`, resource: "*", effect: "allow" },
    ];
  } else if (typeof base.permission === "string") {
    merged.permission = {
      "*": base.permission,
      [runServer]: "allow",
      [`${runServer}_*`]: "allow",
    };
  } else if (isPlainObject(base.permission)) {
    merged.permission = {
      ...base.permission,
      [runServer]: "allow",
      [`${runServer}_*`]: "allow",
    };
  } else {
    merged.permissions = [
      { action: runServer, resource: "*", effect: "allow" },
      { action: `${runServer}_*`, resource: "*", effect: "allow" },
    ];
  }

  delete merged.snapshot;
  merged.snapshots = false;
  merged.share = "disabled";
  merged.update = "disable";
  if (toolOutput !== null) {
    merged.tool_output = {
      max_bytes: toolOutput.max_bytes,
      max_lines: toolOutput.max_lines,
    };
  }
  return { kind: "ok", content: JSON.stringify(merged) };
}

export type OpenCodePermissionEffect = "allow" | "ask" | "deny";

export interface OpenCodePermissionRule {
  action: string;
  resource: string;
  effect: OpenCodePermissionEffect;
}

export interface OpenCodeAgentSummary {
  id: string;
  mode: string;
  permissions: OpenCodePermissionRule[];
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Resolves `command` on the login shell's PATH first, falling back to `~/.opencode/bin/opencode`. */
export async function findOpenCode(command: string): Promise<string | null> {
  const found = await findOnPath(command);
  if (found !== null) return found;
  if (command !== "opencode") return null;
  const environment = await processes.environment();
  const home = environment.HOME || environment.USERPROFILE || homedir();
  const local = join(
    home,
    ".opencode",
    "bin",
    process.platform === "win32" ? "opencode.exe" : "opencode",
  );
  return (await isRunnableFile(local, process.platform)) ? local : null;
}

export type OpenCodeVersionResult =
  | { kind: "ok"; version: string }
  | { kind: "absent" }
  | { kind: "unsupported"; found?: string };

/**
 * Checks `opencode --version` against `LOWEST_OPENCODE`. Must pass before `opencode acp` is ever
 * invoked so an older binary can never contact port 49374.
 */
export async function opencodeVersion(
  path: string,
  signal?: AbortSignal,
): Promise<OpenCodeVersionResult> {
  const result = await short(path, ["--version"], {
    env: {
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
    },
    ...(signal && { signal }),
  });
  if (result.kind === "absent") return { kind: "absent" };
  const found = result.kind === "exited" ? result.stdout.match(/\d+\.\d+\.\d+/)?.[0] : undefined;
  if (result.kind !== "exited" || result.code !== 0 || !found || older(found, LOWEST_OPENCODE)) {
    return { kind: "unsupported", ...(found !== undefined && { found }) };
  }
  return { kind: "ok", version: found };
}

/**
 * Verifies that `opencode acp` is present and answers ACP v1 `initialize` with no model call and
 * no session created. Caller must verify `opencodeVersion(path)` is `>= 2.4.2` first.
 */
export function probeOpenCodeAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
): Promise<boolean> {
  return probeAcp({
    agent: "OpenCode",
    path,
    args: ["acp"],
    env: { ...OPENCODE_STANDALONE_ENV },
    ...(signal && { signal }),
    ...(notedProcesses && { notedProcesses }),
  });
}

/**
 * Whether OpenCode can run a Note's conversation here: `--version >= 2.4.2` and `opencode acp`
 * completing the ACP v1 `initialize` handshake. Anything else returns `unsupported` so the request
 * falls back to IncarnaMind's Tools only (link/clipboard handoff).
 */
export async function opencodeStatus(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await opencodeVersion(path, signal);
  if (version.kind === "absent") return { status: { kind: "missing" } };
  if (version.kind === "unsupported") {
    console.info(
      `OpenCode ${version.found ?? "(no version)"} runs no conversation here (needs ${LOWEST_OPENCODE} or later).`,
    );
    return { status: { kind: "unsupported" } };
  }
  if (!(await probeOpenCodeAcp(path, signal, notedProcesses))) {
    console.info(`OpenCode ${version.version} has no working ACP server here.`);
    return { status: { kind: "unsupported" } };
  }
  return { status: { kind: "ready" }, version: version.version };
}

const isEffect = (value: unknown): value is OpenCodePermissionEffect =>
  value === "allow" || value === "ask" || value === "deny";

/**
 * Parses ONLY `id`, `mode` and `permissions` from `opencode debug agents --standalone` output,
 * ignoring `request` (headers) and `system`. Returns `null` on any unrecognized shape.
 */
export function parseOpenCodeAgents(stdout: string): OpenCodeAgentSummary[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const agents: OpenCodeAgentSummary[] = [];
  for (const raw of parsed) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.id !== "string" || entry.id === "") return null;
    if (typeof entry.mode !== "string" || entry.mode === "") return null;
    if (!Array.isArray(entry.permissions)) return null;
    const permissions: OpenCodePermissionRule[] = [];
    for (const rule of entry.permissions) {
      if (rule === null || typeof rule !== "object" || Array.isArray(rule)) return null;
      const item = rule as Record<string, unknown>;
      if (typeof item.action !== "string" || typeof item.resource !== "string") return null;
      if (!isEffect(item.effect)) return null;
      permissions.push({
        action: item.action,
        resource: item.resource,
        effect: item.effect,
      });
    }
    agents.push({ id: entry.id, mode: entry.mode, permissions });
  }
  return agents;
}

function wildcardMatch(pattern: string, value: string): boolean {
  if (pattern === "*") return true;
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*")
    .replaceAll("?", ".");
  return new RegExp(`^${escaped}$`, "s").test(value);
}

/**
 * Effective permission for `action` across OpenCode's last-match-wins permission rules. A general
 * `*` rule sets the baseline; a later narrower `ask` rule for the same action prevents treating
 * the action as unasked unless overridden by a subsequent general rule.
 */
export function effectiveActionEffect(
  permissions: readonly OpenCodePermissionRule[],
  action: string | readonly string[],
): OpenCodePermissionEffect | null {
  const names = typeof action === "string" ? [action] : action;
  let effect: OpenCodePermissionEffect | null = null;
  let narrowAsk = false;
  for (const rule of permissions) {
    if (!names.some((each) => wildcardMatch(rule.action, each))) continue;
    if (wildcardMatch(rule.resource, "*")) {
      effect = rule.effect;
      narrowAsk = false;
    } else if (rule.effect === "ask") {
      narrowAsk = true;
    }
  }
  if (effect === "allow" && narrowAsk) return "ask";
  return effect;
}

/**
 * Whether any of `edit`/`write` or `shell`/`bash` runs unasked. OpenCode v2.4.2 compiles both
 * `edit` and `write` rules into `action: "edit"` (and legacy `bash` alongside `shell`), so each
 * pair shares last-match-wins resolution.
 */
export function opencodeAsksNothing(permissions: readonly OpenCodePermissionRule[]): boolean {
  return (
    effectiveActionEffect(permissions, ["edit", "write"]) === "allow" ||
    effectiveActionEffect(permissions, ["shell", "bash"]) === "allow"
  );
}

/**
 * Inspects all primary/`all` agents' compiled effective permissions through
 * `opencode debug agents --standalone` once, returning a map from agent id to `OPENCODE_UNASKED_MODE`
 * or `null` (confirmed asking), or `undefined` when inspection fails.
 */
export async function readAllOpenCodePermissions(
  path: string,
  cwd: string,
  version: string,
  signal?: AbortSignal,
  timeoutMs?: number,
  configContent?: string,
): Promise<Map<string, typeof OPENCODE_UNASKED_MODE | null> | undefined> {
  const warn = (reason: string) => {
    console.warn(
      `Could not read OpenCode (${version || "unknown"}) compiled permissions (${reason}).`,
    );
    return undefined;
  };
  const result = await short(path, ["debug", "agents", "--standalone"], {
    cwd,
    env: {
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      ...(configContent !== undefined && { OPENCODE_CONFIG_CONTENT: configContent }),
    },
    ...(signal && { signal }),
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
  if (signal?.aborted) return undefined;
  if (result.kind === "absent") return warn("binary missing");
  if (result.kind === "no-answer") return warn("no answer or timed out");
  if (result.code !== 0) return warn(`exit code ${result.code ?? "unknown"}`);
  const agents = parseOpenCodeAgents(result.stdout);
  if (!agents) return warn("unrecognized JSON shape");
  const byId = new Map<string, typeof OPENCODE_UNASKED_MODE | null>();
  for (const agent of agents) {
    if (agent.mode === "primary" || agent.mode === "all") {
      byId.set(agent.id, opencodeAsksNothing(agent.permissions) ? OPENCODE_UNASKED_MODE : null);
    }
  }
  return byId;
}

/**
 * Inspects OpenCode's compiled effective permissions through `opencode debug agents --standalone`
 * without touching any model, port 49374, or `~/.config/opencode` directly. Distinguishes
 * confirmed asking (`null`) from unreadable/failed inspection (`undefined`) so callers never clear
 * a shown unasked-mode warning when inspection fails.
 */
export async function readOpenCodePermissions(
  path: string,
  cwd: string,
  activeAgentId: string,
  version: string,
  signal?: AbortSignal,
  timeoutMs?: number,
  configContent?: string,
): Promise<typeof OPENCODE_UNASKED_MODE | null | undefined> {
  const all = await readAllOpenCodePermissions(
    path,
    cwd,
    version,
    signal,
    timeoutMs,
    configContent,
  );
  if (!all) return undefined;
  const target = activeAgentId || "build";
  if (!all.has(target)) {
    console.warn(
      `Could not read OpenCode (${version || "unknown"}) compiled permissions (agent "${text(target)}" not found).`,
    );
    return undefined;
  }
  return all.get(target);
}

/**
 * Inspects OpenCode's compiled effective permissions through `opencode debug agents --standalone`
 * without touching any model, port 49374, or `~/.config/opencode` directly. Fails soft on any
 * error or unrecognized JSON shape (logs one warning with the OpenCode version and returns `null`).
 */
export async function inspectOpenCodePermissions(
  path: string,
  cwd: string,
  activeAgentId: string,
  version: string,
  signal?: AbortSignal,
  timeoutMs?: number,
  configContent?: string,
): Promise<typeof OPENCODE_UNASKED_MODE | null> {
  const result = await readOpenCodePermissions(
    path,
    cwd,
    activeAgentId,
    version,
    signal,
    timeoutMs,
    configContent,
  );
  return result ?? null;
}
