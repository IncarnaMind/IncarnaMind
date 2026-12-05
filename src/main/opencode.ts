/**
 * The User's own OpenCode command line for a Note's conversation (#3653, ADR-0026, ADR-0034):
 * finding `opencode` on the login shell's PATH or in `~/.opencode/bin`, gating ACP on `>= 2.4.2`
 * and a live `initialize` handshake before any conversation runs (so older versions never contact
 * port 49374), and reading compiled permissions through `opencode debug agents --standalone`.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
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

/** Dedicated primary agent id used for sealed background Checks on OpenCode. */
export const OPENCODE_CHECK_AGENT = "incarnamind_check";

/** Environment flags that disable project config, auto-updates, Claude Code bridges, watchers and remote model fetches during sealed Checks. */
export const OPENCODE_CHECK_DISABLED_ENV: Readonly<Record<string, string>> = {
  OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_CLAUDE_CODE: "1",
  OPENCODE_DISABLE_FILEWATCHER: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
};

/** Temporary directories that isolate an OpenCode Check from the User's global config and data dirs. */
export interface OpenCodeIsolatedDirs {
  home: string;
  config: string;
  data: string;
  state: string;
  cache: string;
}

/**
 * Environment overrides that point OpenCode at an empty temporary config home and data dir and
 * neutralize `OPENCODE_CONFIG` / `OPENCODE_CONFIG_DIR` so global plugins, instructions and MCP
 * servers cannot load during a sealed Check.
 */
export function openCodeIsolatedCheckEnv(
  dirs: OpenCodeIsolatedDirs,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  return {
    ...OPENCODE_CHECK_DISABLED_ENV,
    HOME: dirs.home,
    XDG_CONFIG_HOME: dirs.config,
    XDG_DATA_HOME: dirs.data,
    XDG_STATE_HOME: dirs.state,
    XDG_CACHE_HOME: dirs.cache,
    OPENCODE_CONFIG: "",
    OPENCODE_CONFIG_DIR: "",
    ...(platform === "win32" && {
      USERPROFILE: dirs.home,
      APPDATA: dirs.config,
      LOCALAPPDATA: dirs.data,
    }),
  };
}

/** Only model and provider selection keys carry over from inherited `OPENCODE_CONFIG_CONTENT` into a sealed Check. */
const OPENCODE_SEALED_INHERITED_KEYS = [
  "model",
  "small_model",
  "provider",
  "providers",
  "enabled_providers",
  "disabled_providers",
] as const;

/** Built-in OpenCode actions that must resolve to `"deny"` during a sealed background Check. */
const OPENCODE_SEALED_DENIED_ACTIONS = [
  "*",
  "shell",
  "bash",
  "edit",
  "write",
  "patch",
  "apply_patch",
  "read",
  "glob",
  "grep",
  "list",
  "ls",
  "webfetch",
  "websearch",
  "web_search",
  "skill",
  "task",
  "question",
  "execute",
  "browser",
  "external_directory",
] as const;

const OPENCODE_STANDALONE_CONFIG = JSON.stringify({
  snapshots: false,
  share: "disabled",
  update: "disable",
});

/** Environment for non-conversation OpenCode ACP invocations (probe, session deletion). */
export const OPENCODE_STANDALONE_ENV: Readonly<Record<string, string>> = {
  OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_CONFIG_CONTENT: OPENCODE_STANDALONE_CONFIG,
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

function mcpServerNamesFrom(mcp: unknown): string[] {
  if (!isPlainObject(mcp)) return [];
  if ("servers" in mcp && isPlainObject(mcp.servers)) {
    return Object.keys(mcp.servers);
  }
  return Object.entries(mcp)
    .filter(([, value]) => isPlainObject(value))
    .map(([name]) => name);
}

function isInsideRoot(candidate: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function hasAnyPlugin(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string") return value !== "";
  return true;
}

function hasEnabledMcpServer(mcp: unknown): boolean {
  if (mcp === undefined || mcp === null) return false;
  if (!isPlainObject(mcp)) return true;
  const entries =
    "servers" in mcp && isPlainObject(mcp.servers)
      ? Object.values(mcp.servers)
      : Object.values(mcp).filter(isPlainObject);
  return entries.some((entry) => {
    if (!isPlainObject(entry)) return true;
    return entry.disabled !== true && entry.enabled !== false;
  });
}

/**
 * Verifies `opencode debug config --standalone` output for a sealed Check running in an isolated
 * config home: every config directory must sit inside `allowedRoots`, no file-backed config
 * document may load (`path` must be absent), and inline config documents may hold no plugins, no
 * enabled MCP servers (the Check's own server is attached only after probing), and no instructions
 * outside `instructionsFile`. Returns `false` on any unrecognized or leaking output.
 */
export function isOpenCodeIsolatedConfig(
  stdout: string,
  allowedRoots: readonly string[],
  instructionsFile?: string,
): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return false;
  }
  if (!Array.isArray(parsed)) return false;
  for (const raw of parsed) {
    if (!isPlainObject(raw) || typeof raw.type !== "string") return false;
    if (raw.type === "directory") {
      if (typeof raw.path !== "string" || raw.path === "") return false;
      if (!allowedRoots.some((root) => isInsideRoot(raw.path as string, root))) return false;
      continue;
    }
    if (raw.type !== "document" || !isPlainObject(raw.info)) return false;
    if (typeof raw.path === "string" && raw.path !== "") return false;
    if (hasAnyPlugin(raw.info.plugin) || hasAnyPlugin(raw.info.plugins)) return false;
    if (hasEnabledMcpServer(raw.info.mcp)) return false;
    if (raw.info.instructions !== undefined) {
      if (!Array.isArray(raw.info.instructions)) return false;
      for (const item of raw.info.instructions) {
        if (
          typeof item !== "string" ||
          instructionsFile === undefined ||
          item !== instructionsFile
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

/**
 * Probes `opencode debug config --standalone` inside the Check's isolated config home and data dir.
 * Fails closed (`"unsupported"`) if the binary exits non-zero, prints unrecognized output, or loads
 * any config directory, file, plugin, instruction or enabled MCP server outside the isolated run.
 */
export async function verifyOpenCodeConfigIsolation(
  path: string,
  cwd: string,
  allowedRoots: readonly string[],
  instructionsFile: string,
  configContent: string,
  isolatedEnv: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<"ok" | "unsupported"> {
  const result = await short(path, ["debug", "config", "--standalone"], {
    cwd,
    env: {
      ...isolatedEnv,
      OPENCODE_CONFIG_CONTENT: configContent,
    },
    ...(signal && { signal }),
  });
  if (signal?.aborted || result.kind !== "exited" || result.code !== 0) return "unsupported";
  return isOpenCodeIsolatedConfig(result.stdout, allowedRoots, instructionsFile)
    ? "ok"
    : "unsupported";
}

/**
 * Builds `OPENCODE_CONFIG_CONTENT` for a sealed background Check: keeps only model/provider
 * selection keys from inherited `OPENCODE_CONFIG_CONTENT`, defines a dedicated `incarnamind_check`
 * primary agent denying `*` and allowing only `${runServer}_${tool}` for `tools`, sets
 * `instructions` to `instructionsFile` alone, and disables `incarnamind` plus any inherited MCP
 * server names.
 */
export function mergeOpenCodeSealedCheckConfig(
  inherited: string | undefined,
  runServer: string,
  tools: readonly string[],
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

  const merged: Record<string, unknown> = {};
  for (const key of OPENCODE_SEALED_INHERITED_KEYS) {
    if (key in base) merged[key] = base[key];
  }

  const sealedRules: OpenCodePermissionRule[] = [
    { action: "*", resource: "*", effect: "deny" },
    ...tools.map((tool) => ({
      action: `${runServer}_${tool}`,
      resource: "*",
      effect: "allow" as const,
    })),
  ];
  merged.default_agent = OPENCODE_CHECK_AGENT;
  merged.permissions = sealedRules;
  merged.agents = {
    [OPENCODE_CHECK_AGENT]: {
      mode: "primary",
      permissions: sealedRules,
    },
  };
  if (instructionsFile !== undefined) {
    merged.instructions = [instructionsFile];
  }

  const disableServer = {
    type: "local",
    command: ["true"],
    disabled: true,
  };
  const servers: Record<string, unknown> = {
    [SERVER_KEY]: disableServer,
  };
  for (const name of mcpServerNamesFrom(base.mcp)) {
    if (name !== "" && name !== runServer) servers[name] = disableServer;
  }
  if (server !== undefined) {
    servers[runServer] = {
      type: "local",
      command: [...server.command],
      environment: { ...server.environment },
      codemode: false,
      protocol: "legacy",
    };
  }
  merged.mcp = { servers };
  merged.snapshots = false;
  merged.share = "disabled";
  merged.update = "disable";
  return { kind: "ok", content: JSON.stringify(merged) };
}

/**
 * Verifies compiled permissions for `OPENCODE_CHECK_AGENT`: `*`, every built-in action and any
 * non-check MCP tool resolve to `"deny"`, no rule after the final `*` deny allows or asks anything
 * outside the exact `${runServer}_${tool}` allowlist, and each allowed tool resolves to `"allow"`.
 */
export function isOpenCodeSealedPermissions(
  permissions: readonly OpenCodePermissionRule[],
  runServer: string,
  tools: readonly string[],
): boolean {
  if (tools.length === 0) return false;
  const allowedActions = new Set(tools.map((tool) => `${runServer}_${tool}`));
  let lastWildcardDeny = -1;
  for (let i = 0; i < permissions.length; i++) {
    const rule = permissions[i];
    if (rule && rule.action === "*" && rule.resource === "*" && rule.effect === "deny") {
      lastWildcardDeny = i;
    }
  }
  if (lastWildcardDeny < 0) return false;
  for (let i = lastWildcardDeny + 1; i < permissions.length; i++) {
    const rule = permissions[i];
    if (!rule || rule.effect === "deny") continue;
    if (!allowedActions.has(rule.action)) return false;
  }
  for (const action of OPENCODE_SEALED_DENIED_ACTIONS) {
    if (effectiveActionEffect(permissions, action) !== "deny") return false;
  }
  if (effectiveActionEffect(permissions, `${runServer}_list_minds`) !== "deny") return false;
  return [...allowedActions].every(
    (action) => effectiveActionEffect(permissions, action) === "allow",
  );
}

/**
 * Verifies through `opencode debug agents --standalone` that the sealed Check config compiles to
 * deny-all-except-`tools` on `OPENCODE_CHECK_AGENT`. Fails closed before `opencode acp` spawns.
 */
export async function verifyOpenCodeSealedPermissions(
  path: string,
  cwd: string,
  runServer: string,
  tools: readonly string[],
  configContent: string,
  signal?: AbortSignal,
  isolatedEnv: Readonly<Record<string, string>> = OPENCODE_CHECK_DISABLED_ENV,
): Promise<"ok" | "isolation" | "unsupported"> {
  const result = await short(path, ["debug", "agents", "--standalone"], {
    cwd,
    env: {
      ...isolatedEnv,
      OPENCODE_CONFIG_CONTENT: configContent,
    },
    ...(signal && { signal }),
  });
  if (signal?.aborted || result.kind !== "exited" || result.code !== 0) return "unsupported";
  const agents = parseOpenCodeAgents(result.stdout);
  if (!agents) return "unsupported";
  const checkAgent = agents.find(
    (each) => each.id === OPENCODE_CHECK_AGENT && (each.mode === "primary" || each.mode === "all"),
  );
  if (!checkAgent) return "isolation";
  return isOpenCodeSealedPermissions(checkAgent.permissions, runServer, tools) ? "ok" : "isolation";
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

export interface OpenCodeIsolatedHome {
  work: string;
  env: Record<string, string>;
}

async function withOpenCodeIsolatedHome<T>(
  scratchRoot: string | undefined,
  run: (isolated: OpenCodeIsolatedHome) => Promise<T>,
): Promise<T> {
  const parent = scratchRoot ?? tmpdir();
  if (scratchRoot !== undefined) await mkdir(parent, { recursive: true, mode: 0o700 });
  const root = await mkdtemp(join(parent, `incarnamind-opencode-probe-${process.pid}-`));
  const work = join(root, "work");
  const dirs: OpenCodeIsolatedDirs = {
    home: join(root, "home"),
    config: join(root, "config"),
    data: join(root, "data"),
    state: join(root, "state"),
    cache: join(root, "cache"),
  };
  try {
    for (const dir of [work, dirs.home, dirs.config, dirs.data, dirs.state, dirs.cache]) {
      await mkdir(dir, { mode: 0o700 });
    }
    return await run({ work, env: openCodeIsolatedCheckEnv(dirs) });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.warn("Could not remove the temporary folder of an OpenCode status probe.");
    });
  }
}

/**
 * Checks `opencode --version` against `LOWEST_OPENCODE`. Must pass before `opencode acp` is ever
 * invoked so an older binary can never contact port 49374. Runs inside an isolated temporary home
 * so user config, plugins and MCP servers never load during probing.
 */
export async function opencodeVersion(
  path: string,
  signal?: AbortSignal,
  isolated?: OpenCodeIsolatedHome,
  scratchRoot?: string,
): Promise<OpenCodeVersionResult> {
  const run = async (home: OpenCodeIsolatedHome): Promise<OpenCodeVersionResult> => {
    const result = await short(path, ["--version"], {
      cwd: home.work,
      env: {
        ...home.env,
        OPENCODE_CONFIG_CONTENT: OPENCODE_STANDALONE_CONFIG,
      },
      ...(signal && { signal }),
    });
    if (result.kind === "absent") return { kind: "absent" };
    const found = result.kind === "exited" ? result.stdout.match(/\d+\.\d+\.\d+/)?.[0] : undefined;
    if (result.kind !== "exited" || result.code !== 0 || !found || older(found, LOWEST_OPENCODE)) {
      return { kind: "unsupported", ...(found !== undefined && { found }) };
    }
    return { kind: "ok", version: found };
  };
  return isolated ? run(isolated) : withOpenCodeIsolatedHome(scratchRoot, run);
}

/**
 * Verifies that `opencode acp` is present and answers ACP v1 `initialize` with no model call and
 * no session created, inside an isolated temporary home so user plugins, instructions and MCP
 * servers cannot load. Caller must verify `opencodeVersion(path)` is `>= 2.4.2` first.
 */
export function probeOpenCodeAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  isolated?: OpenCodeIsolatedHome,
  scratchRoot?: string,
): Promise<boolean> {
  const run = (home: OpenCodeIsolatedHome) =>
    probeAcp({
      agent: "OpenCode",
      path,
      args: ["acp"],
      cwd: home.work,
      env: {
        ...home.env,
        OPENCODE_CONFIG_CONTENT: OPENCODE_STANDALONE_CONFIG,
      },
      ...(signal && { signal }),
      ...(notedProcesses && { notedProcesses }),
    });
  return isolated ? run(isolated) : withOpenCodeIsolatedHome(scratchRoot, run);
}

/**
 * Whether OpenCode can run here: `--version >= 2.4.2` and `opencode acp` completing the ACP v1
 * `initialize` handshake inside an isolated temporary home. Anything else returns `unsupported` so
 * the request falls back to IncarnaMind's Tools only (link/clipboard handoff).
 */
export async function opencodeStatus(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  return withOpenCodeIsolatedHome(scratchRoot, async (isolated) => {
    const version = await opencodeVersion(path, signal, isolated);
    if (version.kind === "absent") return { status: { kind: "missing" } };
    if (version.kind === "unsupported") {
      console.info(
        `OpenCode ${version.found ?? "(no version)"} runs no conversation here (needs ${LOWEST_OPENCODE} or later).`,
      );
      if (version.found !== undefined && older(version.found, LOWEST_OPENCODE)) {
        return { status: { kind: "too-old", found: version.found, lowest: LOWEST_OPENCODE } };
      }
      return { status: { kind: "unsupported" } };
    }
    if (!(await probeOpenCodeAcp(path, signal, notedProcesses, isolated))) {
      console.info(`OpenCode ${version.version} has no working ACP server here.`);
      return { status: { kind: "unsupported" } };
    }
    return { status: { kind: "ready" }, version: version.version };
  });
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
