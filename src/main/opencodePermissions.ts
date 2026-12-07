/**
 * Compiled permission inspection and rule evaluation for OpenCode (#3653, #4049).
 */
import { short } from "./agentCommand";

/** Mode emitted when OpenCode's compiled permissions allow write, edit or shell without asking. */
export const OPENCODE_UNASKED_MODE = "never";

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

export interface OpenCodePermissionState {
  /** Warning label when edit/write OR shell/bash runs unasked. */
  readonly mode: typeof OPENCODE_UNASKED_MODE | null;
  /** True only when edit/write AND shell/bash are allowed with no effective `ask` left on other actions. */
  readonly acts: boolean;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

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
    if (
      !names.some((each) => (each === "*" ? rule.action === "*" : wildcardMatch(rule.action, each)))
    ) {
      continue;
    }
    if (rule.resource === "*") {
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
 * Whether any of `edit`/`write` or `shell`/`bash` runs unasked (for the progress warning label).
 * OpenCode v2.4.2 compiles both `edit` and `write` rules into `action: "edit"` (and legacy `bash`
 * alongside `shell`), so each pair shares last-match-wins resolution.
 */
export function opencodeAsksNothing(permissions: readonly OpenCodePermissionRule[]): boolean {
  return (
    effectiveActionEffect(permissions, ["edit", "write"]) === "allow" ||
    effectiveActionEffect(permissions, ["shell", "bash"]) === "allow"
  );
}

/**
 * Strict full-access check for confirming "Acts" mode on OpenCode: edit/write AND shell/bash AND
 * baseline `*` must all resolve to `"allow"`, and no explicit `ask` rule may still resolve to `"ask"`.
 */
export function opencodeAllowsAllActs(permissions: readonly OpenCodePermissionRule[]): boolean {
  if (effectiveActionEffect(permissions, ["edit", "write"]) !== "allow") return false;
  if (effectiveActionEffect(permissions, ["shell", "bash"]) !== "allow") return false;
  if (effectiveActionEffect(permissions, "*") !== "allow") return false;
  for (let i = 0; i < permissions.length; i++) {
    const rule = permissions[i];
    if (rule?.effect !== "ask" || rule.action === "*") continue;
    if (!rule.action.includes("*") && !rule.action.includes("?")) {
      if (effectiveActionEffect(permissions, rule.action) === "ask") return false;
      continue;
    }
    const coveredLater = permissions
      .slice(i + 1)
      .some(
        (later) =>
          later.effect !== "ask" &&
          (later.action === "*" || later.action === rule.action) &&
          later.resource === "*",
      );
    if (!coveredLater) return false;
  }
  return true;
}

/** Inspects all primary/`all` agents' compiled permissions once, returning both warning mode and strict Acts confirmation. */
export async function readAllOpenCodePermissionStates(
  path: string,
  cwd: string,
  version: string,
  signal?: AbortSignal,
  timeoutMs?: number,
  configContent?: string,
): Promise<Map<string, OpenCodePermissionState> | undefined> {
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
  const byId = new Map<string, OpenCodePermissionState>();
  for (const agent of agents) {
    if (agent.mode === "primary" || agent.mode === "all") {
      byId.set(agent.id, {
        mode: opencodeAsksNothing(agent.permissions) ? OPENCODE_UNASKED_MODE : null,
        acts: opencodeAllowsAllActs(agent.permissions),
      });
    }
  }
  return byId;
}

/** Inspects all primary/`all` agents' compiled warning modes (`OPENCODE_UNASKED_MODE` or `null`). */
export async function readAllOpenCodePermissions(
  path: string,
  cwd: string,
  version: string,
  signal?: AbortSignal,
  timeoutMs?: number,
  configContent?: string,
): Promise<Map<string, typeof OPENCODE_UNASKED_MODE | null> | undefined> {
  const states = await readAllOpenCodePermissionStates(
    path,
    cwd,
    version,
    signal,
    timeoutMs,
    configContent,
  );
  if (!states) return undefined;
  return new Map([...states.entries()].map(([id, state]) => [id, state.mode]));
}

/** Inspects one OpenCode agent's compiled warning mode and strict Acts confirmation. */
export async function readOpenCodePermissionState(
  path: string,
  cwd: string,
  activeAgentId: string,
  version: string,
  signal?: AbortSignal,
  timeoutMs?: number,
  configContent?: string,
): Promise<OpenCodePermissionState | undefined> {
  const all = await readAllOpenCodePermissionStates(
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

/** Inspects one OpenCode agent's compiled warning mode (`OPENCODE_UNASKED_MODE`, `null`, or `undefined`). */
export async function readOpenCodePermissions(
  path: string,
  cwd: string,
  activeAgentId: string,
  version: string,
  signal?: AbortSignal,
  timeoutMs?: number,
  configContent?: string,
): Promise<typeof OPENCODE_UNASKED_MODE | null | undefined> {
  return (
    await readOpenCodePermissionState(
      path,
      cwd,
      activeAgentId,
      version,
      signal,
      timeoutMs,
      configContent,
    )
  )?.mode;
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
