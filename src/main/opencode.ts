/**
 * The User's own OpenCode command line for a Note's conversation (#3653, ADR-0026, ADR-0034):
 * finding `opencode` on the login shell's PATH or in `~/.opencode/bin`, gating ACP on `>= 2.4.2`
 * and a live `initialize` handshake before any conversation runs (so older versions never contact
 * port 49374), and reading compiled permissions through `opencode debug agents --standalone`.
 */
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { SERVER_KEY } from "../core/agents/clients";
import type { AgentLaunch } from "../core/api";
import { AGENT_TOKEN_ENV } from "../shared/agentSocket";
import {
  findOnPath,
  object,
  older,
  processes,
  readJsonLines,
  short,
  wholeTree,
} from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";
import { keptBytes } from "./keptBytes";

/**
 * Lowest OpenCode version whose `opencode acp` unconditionally starts a private standalone server
 * (`serve --stdio --port 0`, never contacting port 49374) and reports `configOptions` for model
 * and mode.
 */
export const LOWEST_OPENCODE = "2.4.2";

/** Mode emitted when OpenCode's compiled permissions allow write, edit or shell without asking. */
export const OPENCODE_UNASKED_MODE = "never";

/** Dedicated sealed primary agent and MCP server name for OpenCode background Checks (#3967). */
export const OPENCODE_CHECK_AGENT = "incarnamind_check";
export const OPENCODE_CHECK_SERVER = "incarnamind_check";

const NO_MCP_CONFIGURED = "No MCP servers configured";
const CHECK_TOOL_OUTPUT = { max_lines: 10_000, max_bytes: 524_288 } as const;
const FORBIDDEN_CHECK_ACTIONS = [
  "shell",
  "bash",
  "read",
  "write",
  "edit",
  "patch",
  "apply_patch",
  "grep",
  "glob",
  "webfetch",
  "websearch",
  "browser",
  "subagent",
  "question",
  "skill",
  "todowrite",
  "execute",
] as const;

const PROBE_MS = 15_000;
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
  return { kind: "ok", content: JSON.stringify(merged) };
}

/**
 * Builds the sealed `OPENCODE_CONFIG_CONTENT` for a background Check on OpenCode (#3967):
 * preserves inherited provider/model fields so OpenCode uses the User's default model, forces the
 * dedicated `incarnamind_check` primary agent denying every tool except `incarnamind_check_*`,
 * disables standing `incarnamind` and all ambient features, and raises `tool_output` past the
 * default 50 KiB cap. Returns `{ kind: "invalid" }` if inherited config is not valid JSON or if
 * `instructions` contains an OpenCode substitution token.
 */
export function mergeOpenCodeCheckConfig(
  inherited: string | undefined,
  instructions: string,
  server?: OpenCodeMcpServer,
): { kind: "ok"; content: string } | { kind: "invalid" } {
  if (hasOpenCodeSubstitution(instructions)) return { kind: "invalid" };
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
  delete merged.snapshot;
  delete merged.permission;
  delete merged.agent;
  delete merged.plugins;
  delete merged.plugin;
  delete merged.hooks;
  delete merged.instructions;

  const sealedPermissions: OpenCodePermissionRule[] = [
    { action: "*", resource: "*", effect: "deny" },
    { action: `${OPENCODE_CHECK_SERVER}_*`, resource: "*", effect: "allow" },
  ];

  merged.default_agent = OPENCODE_CHECK_AGENT;
  merged.agents = {
    title: { disabled: true },
    [OPENCODE_CHECK_AGENT]: {
      mode: "primary",
      system: instructions,
      permissions: sealedPermissions,
    },
  };
  merged.permissions = sealedPermissions;
  merged.policies = [
    { action: "mcp.use", resource: "*", effect: "deny" },
    { action: "mcp.use", resource: OPENCODE_CHECK_SERVER, effect: "allow" },
    { action: "skill.use", resource: "*", effect: "deny" },
    { action: "plugin.use", resource: "*", effect: "deny" },
    { action: "websearch.use", resource: "*", effect: "deny" },
    { action: "tool.use", resource: "*", effect: "deny" },
    { action: "tool.use", resource: `${OPENCODE_CHECK_SERVER}_*:*`, effect: "allow" },
  ];
  merged.mcp = {
    servers: {
      [SERVER_KEY]: { type: "local", command: ["true"], disabled: true },
      ...(server !== undefined && {
        [OPENCODE_CHECK_SERVER]: {
          type: "local",
          command: [...server.command],
          environment: { ...server.environment },
          codemode: false,
          protocol: "legacy",
        },
      }),
    },
  };
  merged.automations = false;
  merged.lsp = false;
  merged.formatter = false;
  merged.websearch = false;
  merged.warming = false;
  merged.snapshots = false;
  merged.share = "disabled";
  merged.update = "disable";
  merged.tool_output = { ...CHECK_TOOL_OUTPUT };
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
export async function probeOpenCodeAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
): Promise<boolean> {
  const timeout = AbortSignal.timeout(PROBE_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (combined.aborted) return false;
  let child: Awaited<ReturnType<typeof processes.spawn>>;
  try {
    child = await processes.spawn(path, ["acp"], {
      cwd: tmpdir(),
      env: {
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          snapshots: false,
          share: "disabled",
          update: "disable",
        }),
      },
      processGroup: true,
    });
  } catch {
    return false;
  }
  const closed = new Promise((resolve) => child.once("close", resolve));
  const tree = wholeTree(child, closed, notedProcesses);
  try {
    return await readJsonLines<boolean>(child, {
      agent: "OpenCode",
      signal: combined,
      end: () => tree.end(),
      kept: keptBytes(256 * 1024),
      lineMaxBytes: 1024 * 1024,
      begin(stdin) {
        stdin.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: 1,
              clientCapabilities: {},
              clientInfo: { name: "incarnamind", version: "1" },
            },
          })}\n`,
        );
      },
      onMessage(message) {
        if ("method" in message || message.id !== 1) return undefined;
        if (message.error !== undefined) return false;
        return object(message.result).protocolVersion === 1;
      },
    });
  } catch {
    return false;
  }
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
  const warn = (reason: string) => {
    console.warn(
      `Could not read OpenCode (${version || "unknown"}) compiled permissions (${reason}).`,
    );
    return null;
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
  if (signal?.aborted) return null;
  if (result.kind === "absent") return warn("binary missing");
  if (result.kind === "no-answer") return warn("no answer or timed out");
  if (result.code !== 0) return warn(`exit code ${result.code ?? "unknown"}`);
  const agents = parseOpenCodeAgents(result.stdout);
  if (!agents) return warn("unrecognized JSON shape");
  const target = activeAgentId || "build";
  const agent = agents.find(
    (each) => each.id === target && (each.mode === "primary" || each.mode === "all"),
  );
  if (!agent) return warn(`agent "${text(target)}" not found`);
  return opencodeAsksNothing(agent.permissions) ? OPENCODE_UNASKED_MODE : null;
}

/**
 * Verifies that `incarnamind_check`'s compiled permissions deny every built-in and third-party
 * action while allowing only `incarnamind_check_*` (#3967).
 */
export function isSealedOpenCodeCheckPermissions(
  permissions: readonly OpenCodePermissionRule[],
): boolean {
  let lastDenyAll = -1;
  for (let i = 0; i < permissions.length; i += 1) {
    const rule = permissions[i];
    if (rule && rule.action === "*" && rule.resource === "*" && rule.effect === "deny") {
      lastDenyAll = i;
    }
  }
  if (lastDenyAll < 0) return false;
  let allowsCheck = false;
  for (let i = lastDenyAll + 1; i < permissions.length; i += 1) {
    const rule = permissions[i];
    if (!rule) return false;
    if (rule.effect === "deny") continue;
    const isCheckAction =
      rule.action === `${OPENCODE_CHECK_SERVER}_*` ||
      rule.action.startsWith(`${OPENCODE_CHECK_SERVER}_`);
    if (!isCheckAction) return false;
    if (rule.effect === "allow") allowsCheck = true;
  }
  if (!allowsCheck) return false;
  return (
    effectiveActionEffect(permissions, `${OPENCODE_CHECK_SERVER}_check_mind_yourself`) ===
      "allow" &&
    FORBIDDEN_CHECK_ACTIONS.every((action) => effectiveActionEffect(permissions, action) === "deny")
  );
}

/** What each OpenCode start of a sealed check sets beside its config (#3967). */
export const OPENCODE_CHECK_SEAL_ENV: Readonly<Record<string, string>> = {
  OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_CLAUDE_CODE: "1",
  OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "1",
  OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1",
  OPENCODE_DISABLE_FILEWATCHER: "1",
};

/**
 * What a sealed check's short starts of OpenCode, the preflight's and the sign-in hand-over's, set:
 * the seal, and no refresh of OpenCode's model catalog from the network, which none of them needs
 * and which the export, racing its own end, would cache in the User's database (#3967). The check's
 * own `acp` keeps it: a model newer than the catalog OpenCode was built with is known only from a
 * fetched one.
 */
export const OPENCODE_CHECK_SHORT_ENV: Readonly<Record<string, string>> = {
  ...OPENCODE_CHECK_SEAL_ENV,
  OPENCODE_DISABLE_MODELS_FETCH: "1",
};

/**
 * Free offline preflight before spawning a sealed OpenCode background Check (#3967):
 * 1. `opencode mcp list --standalone` with the sealed config (no IncarnaMind server attached) must
 *    report zero configured MCP servers, catching user `opencode.json` `policies` overriding `mcp.use`.
 * 2. `opencode debug agents --standalone` must report `incarnamind_check` as a primary agent whose
 *    compiled permissions deny everything outside `incarnamind_check_*`.
 */
export async function preflightOpenCodeCheck(
  path: string,
  cwd: string,
  preflightConfigContent: string,
  signal?: AbortSignal,
  timeoutMs?: number,
  extraEnv?: Readonly<Record<string, string>>,
): Promise<boolean> {
  const env: Record<string, string> = {
    ...extraEnv,
    ...OPENCODE_CHECK_SHORT_ENV,
    OPENCODE_CONFIG_CONTENT: preflightConfigContent,
  };
  const mcp = await short(path, ["mcp", "list", "--standalone"], {
    cwd,
    env,
    ...(signal && { signal }),
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
  if (signal?.aborted) return false;
  if (mcp.kind !== "exited" || mcp.code !== 0 || mcp.stdout.trim() !== NO_MCP_CONFIGURED) {
    console.info("OpenCode check preflight failed on mcp list; falling back to link.");
    return false;
  }
  const agentsResult = await short(path, ["debug", "agents", "--standalone"], {
    cwd,
    env,
    ...(signal && { signal }),
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
  if (signal?.aborted) return false;
  if (agentsResult.kind !== "exited" || agentsResult.code !== 0) {
    console.info("OpenCode check preflight failed on debug agents; falling back to link.");
    return false;
  }
  const agents = parseOpenCodeAgents(agentsResult.stdout);
  const checkAgent = agents?.find(
    (each) => each.id === OPENCODE_CHECK_AGENT && (each.mode === "primary" || each.mode === "all"),
  );
  if (!checkAgent || !isSealedOpenCodeCheckPermissions(checkAgent.permissions)) {
    console.info(
      "OpenCode check preflight did not confirm sealed incarnamind_check permissions; falling back to link.",
    );
    return false;
  }
  return true;
}
