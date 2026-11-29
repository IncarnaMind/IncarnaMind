/**
 * The User's own OpenCode command line for a Note's conversation (#3653, ADR-0026, ADR-0034):
 * finding `opencode` on the login shell's PATH or in `~/.opencode/bin`, gating ACP on `>= 2.4.2`
 * and a live `initialize` handshake before any conversation runs (so older versions never contact
 * port 49374), and reading compiled permissions through `opencode debug agents --standalone`.
 */
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { findOnPath, object, older, processes, readJsonLines, short } from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";

/**
 * Lowest OpenCode version whose `opencode acp` unconditionally starts a private standalone server
 * (`serve --stdio --port 0`, never contacting port 49374) and reports `configOptions` for model
 * and mode.
 */
export const LOWEST_OPENCODE = "2.4.2";

/** Mode emitted when OpenCode's compiled permissions allow write, edit, shell and webfetch unasked. */
export const OPENCODE_UNASKED_MODE = "opencode_unasked";

const PROBE_MS = 15_000;
const CORE_ACTIONS = ["write", "edit", "shell", "webfetch"] as const;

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
  const found = result.kind === "exited" ? result.out.match(/\d+\.\d+\.\d+/)?.[0] : undefined;
  if (result.kind !== "exited" || result.code !== 0 || !found || older(found, LOWEST_OPENCODE)) {
    return { kind: "unsupported", ...(found !== undefined && { found }) };
  }
  return { kind: "ok", version: found };
}

/**
 * Verifies that `opencode acp` is present and answers ACP v1 `initialize` with no model call and
 * no session created. Caller must verify `opencodeVersion(path)` is `>= 2.4.2` first.
 */
export async function probeOpenCodeAcp(path: string, signal?: AbortSignal): Promise<boolean> {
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
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ share: "disabled", update: "disable" }),
      },
      processGroup: true,
    });
  } catch {
    return false;
  }
  try {
    return await readJsonLines<boolean>(child, {
      agent: "OpenCode",
      signal: combined,
      maxBytes: 256 * 1024,
      rawMaxBytes: 1024 * 1024,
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
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await opencodeVersion(path, signal);
  if (version.kind === "absent") return { status: { kind: "missing" } };
  if (version.kind === "unsupported") {
    console.info(
      `OpenCode ${version.found ?? "(no version)"} runs no conversation here (needs ${LOWEST_OPENCODE} or later).`,
    );
    return { status: { kind: "unsupported" } };
  }
  if (!(await probeOpenCodeAcp(path, signal))) {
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
  action: string,
): OpenCodePermissionEffect | null {
  let effect: OpenCodePermissionEffect | null = null;
  let narrowAsk = false;
  for (const rule of permissions) {
    if (!wildcardMatch(rule.action, action)) continue;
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

/** Whether none of `write`, `edit`, `shell` (or legacy `bash`) and `webfetch` asks and all four core actions resolve to `allow`. */
export function opencodeAsksNothing(permissions: readonly OpenCodePermissionRule[]): boolean {
  return (
    CORE_ACTIONS.every((action) => effectiveActionEffect(permissions, action) === "allow") &&
    effectiveActionEffect(permissions, "bash") !== "ask"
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
