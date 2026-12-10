import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { OwnAiEnd, OwnAiFailure } from "../core/adapters";
import { acpConfigOf, parseAcpModeSelector } from "./acpConfig";
import { replaceWorkspaceSettingsFile } from "./acpManagedSettings";
import { acpModeWriteRequest } from "./acpPermissionMode";
import type { acpWriter } from "./acpWriter";
import { object } from "./agentCommand";

const text = (value: unknown) => (typeof value === "string" ? value : "");
const SEAL_RPC_TIMEOUT_MS = 10_000;

export type AcpSealedRpcRequest = (
  method: string,
  params: Record<string, unknown>,
) => Promise<Record<string, unknown> | null>;

export type AcpSealedSessionHook = (
  sessionId: string,
  request: AcpSealedRpcRequest,
) => Promise<OwnAiFailure | null>;

/** Documented Kimi Code built-in tools denied in `.kimi-code/local.toml` during a Check (#4335). */
export const KIMI_BUILTIN_TOOLS = [
  "Read",
  "Write",
  "Edit",
  "Grep",
  "Glob",
  "ReadMediaFile",
  "Bash",
  "WebSearch",
  "FetchURL",
  "Agent",
  "AgentSwarm",
  "AskUserQuestion",
  "NotifyUser",
  "Skill",
  "TodoList",
  "TaskList",
  "TaskOutput",
  "TaskStop",
  "WaitFor",
  "CronCreate",
  "CronList",
  "CronDelete",
  "ExitPlanMode",
] as const;

function antigravityHookCommand(execPath: string): string {
  if (process.platform === "win32") {
    return `set ELECTRON_RUN_AS_NODE=1&& "${execPath}" .\\sealed-check-hook.mjs`;
  }
  const quoted = `'${execPath.replace(/'/g, "'\\''")}'`;
  return `ELECTRON_RUN_AS_NODE=1 ${quoted} ./sealed-check-hook.mjs`;
}

/**
 * Writes a workspace `.agents/hooks.json` `PreToolUse` gate for Antigravity Check workers so
 * built-in tools (including `read_file`) and foreign MCP servers are denied before execution.
 */
export async function writeAntigravityCheckHooks(
  cwd: string,
  serverName: string,
  tools: readonly string[],
  execPath = process.execPath,
): Promise<void> {
  const agentsDir = join(cwd, ".agents");
  await mkdir(agentsDir, { recursive: true, mode: 0o700 });
  const scriptPath = join(agentsDir, "sealed-check-hook.mjs");
  const script = `import { readFileSync } from "node:fs";
const SERVER = ${JSON.stringify(serverName)};
const PREFIX = "mcp_" + SERVER + "_";
const ALLOWED = new Set(${JSON.stringify([...tools])});
const deny = { decision: "deny", reason: "Only IncarnaMind check tools are allowed during a Check." };
let ok = false;
try {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  const call = payload && typeof payload === "object" ? payload.toolCall : null;
  const name = call && typeof call.name === "string" ? call.name : "";
  const args = call && call.args && typeof call.args === "object" ? call.args : {};
  if (name.startsWith(PREFIX) && ALLOWED.has(name.slice(PREFIX.length))) {
    ok = true;
  } else if (name === "call_mcp_tool" && args.ServerName === SERVER && typeof args.ToolName === "string" && ALLOWED.has(args.ToolName)) {
    ok = true;
  }
} catch {}
process.stdout.write(JSON.stringify(ok ? { decision: "allow" } : deny) + "\\n");
`;
  await writeFile(scriptPath, script, { encoding: "utf8", mode: 0o600 });
  await chmod(scriptPath, 0o600);
  const hooks = {
    "incarnamind-sealed-check": {
      PreToolUse: [
        {
          matcher: "*",
          hooks: [
            {
              type: "command",
              command: antigravityHookCommand(execPath),
              timeout: 10,
            },
          ],
        },
      ],
    },
  };
  const hooksPath = join(agentsDir, "hooks.json");
  await writeFile(hooksPath, `${JSON.stringify(hooks, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await chmod(hooksPath, 0o600);
}

/**
 * Writes a Gemini CLI `--policy` TOML file in `scratchDir` (beside an empty `work/` cwd) that
 * replaces user policies, denies all built-in and foreign tools, and allows only `serverName`.
 */
export async function writeGeminiCheckPolicy(
  scratchDir: string,
  serverName: string,
): Promise<{ cwd: string; policyPath: string }> {
  const cwd = join(scratchDir, "work");
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const policyPath = join(scratchDir, "sealed-check.toml");
  const content = [
    "[[rule]]",
    'toolName = "*"',
    'decision = "deny"',
    "priority = 900",
    "",
    "[[rule]]",
    `mcpName = ${JSON.stringify(serverName)}`,
    'toolName = "*"',
    'decision = "allow"',
    "priority = 999",
    "",
  ].join("\n");
  await writeFile(policyPath, content, { encoding: "utf8", mode: 0o600 });
  await chmod(policyPath, 0o600);
  return { cwd, policyPath };
}

/**
 * Atomically writes `<cwd>/.kimi-code/local.toml` denying all documented Kimi Code built-in tools
 * for a trusted Check scratch workspace.
 */
export function writeKimiCheckLocalRules(cwd: string) {
  const blocks = KIMI_BUILTIN_TOOLS.map((tool) =>
    [
      "[[permission.rules]]",
      'decision = "deny"',
      'scope = "project"',
      `pattern = ${JSON.stringify(tool)}`,
      'reason = "Only IncarnaMind check tools are allowed during a Check."',
    ].join("\n"),
  );
  return replaceWorkspaceSettingsFile(cwd, ".kimi-code", "local.toml", `${blocks.join("\n\n")}\n`);
}

/**
 * Removes every enabled Goose session extension except IncarnaMind's own Check MCP server before
 * `session/prompt` so built-in extensions (e.g. `developer`) cannot run even if `always_allow`
 * exists in `~/.config/goose/permission.yaml`.
 */
export async function stripGooseSessionExtensions(
  sessionId: string,
  serverName: string,
  request: AcpSealedRpcRequest,
): Promise<OwnAiFailure | null> {
  const listed = await request("_goose/unstable/session/extensions/list", { sessionId });
  if (!listed || listed.error !== undefined) return "isolation";
  const entries = object(listed.result).extensions;
  if (!Array.isArray(entries)) return "isolation";
  for (const raw of entries) {
    const entry = object(raw);
    const key = text(entry.extensionKey);
    const ext = object(entry.extension);
    const isOurs =
      key === serverName || (ext.type === "mcp" && text(object(ext.server).name) === serverName);
    if (isOurs) continue;
    if (key === "") return "isolation";
    const removed = await request("_goose/unstable/session/extensions/remove", {
      sessionId,
      extensionKey: key,
    });
    if (!removed || removed.error !== undefined) return "isolation";
  }
  return null;
}

/**
 * Runs post-`session/new`, pre-`session/prompt` sealing steps (mode downgrade and optional
 * program-specific session hardening), failing closed as `"isolation"` on refusal.
 */
export async function sealCheckSession(
  prepared: { desiredMode?: string; sealSession?: AcpSealedSessionHook },
  sessionId: string,
  openedResult: Record<string, unknown>,
  rpc: ReturnType<typeof acpWriter<OwnAiEnd>> | null,
  signal: AbortSignal,
): Promise<OwnAiFailure | null> {
  if (!rpc || (prepared.desiredMode === undefined && prepared.sealSession === undefined)) {
    return null;
  }
  const sendRequest: AcpSealedRpcRequest = (method, params) =>
    new Promise((resolve) => {
      if (signal.aborted) return void resolve(null);
      let settled = false;
      const done = (value: Record<string, unknown> | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      };
      const onAbort = () => done(null);
      signal.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => done(null), SEAL_RPC_TIMEOUT_MS);
      timer.unref?.();
      rpc.request(method, params, (reply) => {
        done(reply);
        return undefined;
      });
    });

  if (prepared.desiredMode !== undefined) {
    const cfg = acpConfigOf(openedResult, "");
    if (cfg.activeMode !== "" && cfg.activeMode !== prepared.desiredMode) {
      const writeReq = acpModeWriteRequest(
        sessionId,
        parseAcpModeSelector(openedResult),
        prepared.desiredMode,
      );
      if (!writeReq) return "isolation";
      const reply = await sendRequest(writeReq.method, writeReq.params);
      if (!reply || reply.error !== undefined) return "isolation";
    }
  }
  if (prepared.sealSession) {
    return prepared.sealSession(sessionId, sendRequest);
  }
  return null;
}
