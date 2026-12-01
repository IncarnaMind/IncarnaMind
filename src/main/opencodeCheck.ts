/**
 * A sealed background Check on the User's own OpenCode over ACP (#3967, ADR-0032): runs
 * `opencode acp --log-level none` in an empty `0o700` scratch folder using OpenCode's default
 * model, verified by offline `mcp list` + `debug agents` preflight, held to the 6 Check tools via
 * `incarnamind_check` agent permissions and a fail-closed runtime ACP guard, with isolated
 * `XDG_DATA_HOME` / `OPENCODE_DB` / `XDG_STATE_HOME` inside scratch (given the User's keys by
 * OpenCode's own `auth export` and `auth import`, OAuth sign-ins left out), `{file:...}` `0o600`
 * token indirection, and startup crash sweep.
 */
import { rmSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import type { OwnAiEnd, OwnAiFailure, OwnAiProgress } from "../core/adapters";
import type { AgentLaunch } from "../core/api";
import { AGENT_TOKEN_ENV } from "../shared/agentSocket";
import { MAX_LINE_BYTES, object, processes, readJsonLines, wholeTree } from "./agentCommand";
import { keptBytes, told } from "./keptBytes";
import {
  mergeOpenCodeCheckConfig,
  OPENCODE_CHECK_SEAL_ENV,
  OPENCODE_CHECK_SERVER,
  OPENCODE_CHECK_SHORT_ENV,
  openCodeMcpServerFor,
  preflightOpenCodeCheck,
} from "./opencode";
import { mergeOpenCodeToolCall, refusalOfOpenCode } from "./opencodeAsks";
import { handOverOpenCodeSignIn, openCodeDatabaseOf, signInLeftOutFor } from "./opencodeSignIn";
import { opencodeDataOf } from "./ownPlaces";

const CHECK_RUN_FOLDER_PREFIX = "incarnamind-opencode-check-";
const CHECK_RUN_MARK = ".incarnamind-opencode-check-run";
const TOOLS_READY_MS = 10_000;
const TOOLS_SETTLE_MS = 50;
const STEP_MS = 10 * 60_000;
const HEARD_EVERY_MS = 1_000;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const errorCode = (error: unknown) =>
  error instanceof Error && "code" in error ? String(error.code) : "unknown";

const alive = (pid: number) => {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
};

const lstatOrNull = (path: string) =>
  lstat(path).catch((error: unknown) => {
    if (errorCode(error) !== "ENOENT") {
      console.warn(`Could not look at ${path} left by an OpenCode check run:`, errorCode(error));
    }
    return null;
  });

const liveRuns = new Set<string>();
let exitWatched = false;

/**
 * Removes the folders of the check runs still going, at once. Their stores hold a copy of the
 * User's OpenCode keys, and a run's own removal can't finish once the app is exiting (#3967).
 */
export function removeLiveOpenCodeCheckRuns(): void {
  for (const folder of liveRuns) {
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
      liveRuns.delete(folder);
    } catch (error) {
      console.warn(
        "Could not remove an OpenCode check run's folder as the app exits:",
        errorCode(error),
      );
    }
  }
}

/** Removes OpenCode check scratch folders whose app is gone, refusing symlinks (#3967). */
export async function sweepOpenCodeCheckRuns(folder = tmpdir()): Promise<void> {
  const names = await readdir(folder).catch((error: unknown) => {
    if (errorCode(error) !== "ENOENT") {
      console.warn(`Could not look for OpenCode check runs left in ${folder}:`, errorCode(error));
    }
    return [];
  });
  await Promise.all(
    names.map(async (name) => {
      if (!name.startsWith(CHECK_RUN_FOLDER_PREFIX)) return;
      const pidPart = name.slice(CHECK_RUN_FOLDER_PREFIX.length).split("-")[0] ?? "";
      if (!/^\d+$/.test(pidPart)) return;
      const pid = Number(pidPart);
      if (!Number.isSafeInteger(pid) || pid <= 0 || alive(pid)) return;
      const entryPath = join(folder, name);
      const dirStat = await lstatOrNull(entryPath);
      if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;
      const markStat = await lstatOrNull(join(entryPath, CHECK_RUN_MARK));
      if (!markStat || markStat.isSymbolicLink() || !markStat.isFile()) return;
      await rm(entryPath, { recursive: true, force: true, maxRetries: 3 }).catch((error: unknown) =>
        console.warn(
          `Could not remove ${entryPath} left by an OpenCode check run:`,
          errorCode(error),
        ),
      );
    }),
  );
}

function toolNameOf(toolCall: Record<string, unknown>): string {
  const direct = text(toolCall.name);
  if (direct !== "") return direct;
  const meta = object(toolCall._meta);
  return text(meta.toolName) || text(meta.tool);
}

/** Strict allowlist of ACP `tool_call` `kind` values emitted for IncarnaMind's 6 read-only MCP Check tools. */
const ALLOWED_TOOL_KINDS: ReadonlySet<string> = new Set(["", "other", "read", "search", "think"]);

/** Known benign ACP `session/update` kinds emitted by OpenCode v2.4.2; any unknown kind fails closed. */
const SAFE_BENIGN_UPDATES: ReadonlySet<string> = new Set([
  "available_commands_update",
  "compaction_summary_chunk",
  "compaction_update",
  "config_option_update",
  "current_mode_update",
  "plan",
  "session_info_update",
  "usage_update",
  "user_message_chunk",
]);

/**
 * Returns the allowed Check tool name when `toolCall` directly invokes one of `allowedTools` on
 * `incarnamind_check` with an allowlisted `kind`, else `null` (zero escape hatches).
 */
export function allowedOpenCodeCheckTool(
  toolCall: Record<string, unknown>,
  allowedTools: ReadonlySet<string>,
): string | null {
  const kind = text(toolCall.kind).toLowerCase();
  if (!ALLOWED_TOOL_KINDS.has(kind)) return null;
  const name = toolNameOf(toolCall);
  if (name === "") return null;
  for (const prefix of [
    `${OPENCODE_CHECK_SERVER}_`,
    `${OPENCODE_CHECK_SERVER}.`,
    `${OPENCODE_CHECK_SERVER}:`,
    `mcp__${OPENCODE_CHECK_SERVER}__`,
  ]) {
    if (name.startsWith(prefix)) {
      const tool = name.slice(prefix.length);
      return allowedTools.has(tool) ? tool : null;
    }
  }
  return null;
}

function modelOfSession(result: Record<string, unknown>): string {
  const options = Array.isArray(result.configOptions) ? result.configOptions.map(object) : [];
  for (const option of options) {
    if (text(option.id) === "model" || text(option.category) === "model") {
      const current = text(option.currentValue);
      if (current !== "") return current;
    }
  }
  return text(object(result.models).currentModelId);
}

function failureOf(error: unknown): OwnAiFailure {
  const message = text(object(error).message);
  if (
    /catalognotready|no models are available|unauthorized|authentication|not signed in|invalid.*key/i.test(
      message,
    )
  ) {
    return "signed-out";
  }
  if (/rate.?limit|quota|usage.?limit|too many requests|429/i.test(message)) return "plan-limit";
  if (/billing|insufficient.*credit|payment/i.test(message)) return "billing";
  return "service";
}

function waitBounded(
  ready: Promise<boolean>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
    void ready.then(finish, () => finish(false));
  });
}

function waitSettle(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref?.();
    signal.addEventListener("abort", finish, { once: true });
  });
}

function acpWriter<T>(stdin: Writable) {
  let last = 0;
  const waiting = new Map<number, (message: Record<string, unknown>) => T | undefined>();
  const write = (message: Record<string, unknown>) => {
    if (stdin.writable) stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  return {
    request(
      method: string,
      params: Record<string, unknown>,
      then: (message: Record<string, unknown>) => T | undefined,
    ): void {
      const id = ++last;
      waiting.set(id, then);
      write({ id, method, params });
    },
    notify(method: string, params?: Record<string, unknown>): void {
      write({ method, ...(params && { params }) });
    },
    respond(id: unknown, result: Record<string, unknown>): void {
      write({ id, result });
    },
    unsupported(id: unknown, method: string): void {
      write({ id, error: { code: -32601, message: `IncarnaMind doesn't take ${method}.` } });
    },
    answered(message: Record<string, unknown>): { value: T | undefined } | null {
      if ("method" in message || typeof message.id !== "number") return null;
      const then = waiting.get(message.id);
      if (!then) return null;
      waiting.delete(message.id);
      return { value: then(message) };
    },
  };
}

export interface OpenCodeCheckRun {
  /** Resolved `opencode` executable path (`>= 2.4.2`). */
  path: string;
  server: AgentLaunch;
  /** Exact allowed Check tools (`CHECK_RUN_TOOLS`). */
  tools: readonly string[];
  instructions: string;
  prompt: string;
  waitForToolsListed?(signal: AbortSignal): Promise<void>;
  toolsReadyMs?: number;
  toolsSettleMs?: number;
  scratchRoot?: string;
  /** Optional cached preflight runner (`mcp list` + `debug agents`). */
  preflight?(
    cwd: string,
    preflightConfigContent: string,
    inheritedConfigContent: string,
    signal: AbortSignal,
    extraEnv: Readonly<Record<string, string>>,
  ): Promise<boolean>;
  progress?(step: OwnAiProgress): void;
  started?(): void;
  signal: AbortSignal;
  maxBytes: number;
  maxReplyChars: number;
  stallMs: number;
  processes?: string;
}

/**
 * Runs a sealed background Check on OpenCode `>= 2.4.2` via `opencode acp --log-level none`
 * (#3967). Fails closed on preflight mismatch (`unsupported`) or any runtime tool / permission
 * request outside `run.tools` (`outside`), and deletes its OpenCode session on clean and killed
 * exits alike.
 */
export async function runOpenCodeCheck(run: OpenCodeCheckRun): Promise<OwnAiEnd> {
  const kept = keptBytes(run.maxBytes);
  const progress = run.progress && told(kept, run.progress);
  const allowedTools = new Set<string>(run.tools);
  const environment = await processes.environment();
  const inheritedConfigContent = environment.OPENCODE_CONFIG_CONTENT ?? "";
  const precheck = mergeOpenCodeCheckConfig(environment.OPENCODE_CONFIG_CONTENT, run.instructions);
  if (precheck.kind === "invalid") {
    console.warn("OpenCode check couldn't start because OPENCODE_CONFIG_CONTENT isn't valid JSON.");
    return { kind: "failed", reason: "bad-config" };
  }

  const scratch = await mkdtemp(
    join(run.scratchRoot ?? tmpdir(), `${CHECK_RUN_FOLDER_PREFIX}${process.pid}-`),
  );
  liveRuns.add(scratch);
  if (!exitWatched) {
    exitWatched = true;
    process.once("exit", removeLiveOpenCodeCheckRuns);
  }
  const workDir = join(scratch, "work");
  const stateDir = join(scratch, "state");
  const dataDir = join(scratch, "data");
  const opencodeDataDir = join(dataDir, "opencode");
  const scratchDb = join(opencodeDataDir, "opencode.db");
  const lifecycle = new AbortController();
  const toolsWait = new AbortController();
  const childGone = new AbortController();
  let sessionId: string | null = null;

  try {
    await chmod(scratch, 0o700).catch(() => undefined);
    await writeFile(join(scratch, CHECK_RUN_MARK), "", { mode: 0o600 });
    await mkdir(workDir, { mode: 0o700 });
    await mkdir(stateDir, { mode: 0o700 });
    await mkdir(dataDir, { mode: 0o700 });
    await mkdir(opencodeDataDir, { mode: 0o700 });

    const home = environment.HOME || environment.USERPROFILE || homedir();
    const rawUserData = opencodeDataOf(environment);
    const userDataDir = rawUserData.startsWith("~/")
      ? join(home, rawUserData.slice(2))
      : rawUserData;
    const userStore = await openCodeDatabaseOf(environment, userDataDir);

    const scratchEnv: Record<string, string> = {
      XDG_DATA_HOME: dataDir,
      OPENCODE_DB: scratchDb,
      XDG_STATE_HOME: stateDir,
    };

    const token = run.server.env[AGENT_TOKEN_ENV];
    const tokenFile = join(scratch, "token");
    if (token !== undefined) {
      await writeFile(tokenFile, token, { mode: 0o600 });
    }
    const mcpServer = openCodeMcpServerFor(run.server, tokenFile);
    if (mcpServer === null) {
      console.warn(
        "OpenCode check stopped: a path of IncarnaMind's tool server can't be passed to it.",
      );
      return { kind: "failed", reason: "unusable-path" };
    }
    const mergedConfig = mergeOpenCodeCheckConfig(
      environment.OPENCODE_CONFIG_CONTENT,
      run.instructions,
      mcpServer,
    );
    if (mergedConfig.kind === "invalid") {
      return { kind: "failed", reason: "bad-config" };
    }
    const runConfigContent = mergedConfig.content;
    if (token !== undefined && token.length >= 8 && runConfigContent.includes(token)) {
      console.warn("OpenCode check stopped: grant token appeared in OPENCODE_CONFIG_CONTENT.");
      return { kind: "failed", reason: "tools-unavailable" };
    }

    run.signal.throwIfAborted();
    const sealed = run.preflight
      ? await run.preflight(
          workDir,
          precheck.content,
          inheritedConfigContent,
          run.signal,
          scratchEnv,
        )
      : await preflightOpenCodeCheck(
          run.path,
          workDir,
          precheck.content,
          run.signal,
          undefined,
          scratchEnv,
        );
    run.signal.throwIfAborted();
    if (!sealed) {
      return { kind: "failed", reason: "unsupported" };
    }

    const handOver = await handOverOpenCodeSignIn({
      path: run.path,
      userStore,
      sealed: { ...OPENCODE_CHECK_SHORT_ENV, OPENCODE_CONFIG_CONTENT: precheck.content },
      scratch: scratchEnv,
      cwd: workDir,
      signal: run.signal,
    });
    run.signal.throwIfAborted();
    if (handOver.kind !== "handed") return { kind: "failed", reason: "sign-in-unshared" };

    let toolsListedAt: number | null = null;
    const toolsSignal = AbortSignal.any([lifecycle.signal, toolsWait.signal]);
    const toolsReady = run.waitForToolsListed
      ? run.waitForToolsListed(toolsSignal).then(
          () => {
            toolsListedAt = performance.now();
            return true;
          },
          (error: unknown) => {
            if (!toolsSignal.aborted) {
              console.warn("IncarnaMind's check tools didn't report ready to OpenCode:", error);
            }
            return false;
          },
        )
      : null;

    const child = await processes.spawn(run.path, ["acp", "--log-level", "none"], {
      cwd: workDir,
      env: {
        ...scratchEnv,
        ...OPENCODE_CHECK_SEAL_ENV,
        OPENCODE_CONFIG_CONTENT: runConfigContent,
      },
      processGroup: true,
    });
    const closed = new Promise((resolve) =>
      child.once("close", (code, sig) => {
        childGone.abort();
        resolve([code, sig]);
      }),
    );
    const tree = wholeTree(child, closed, run.processes);

    let rpc: ReturnType<typeof acpWriter<OwnAiEnd>> | null = null;
    let turning = false;
    let waitingForTools = false;
    let reply = "";
    const keepReply = (next: string) => {
      reply = next;
      kept.hold("reply", Buffer.byteLength(reply));
    };
    let toldHeard = Number.NEGATIVE_INFINITY;
    // Each call as its updates merge it, until it ends, and each ended call's id: counted as they
    // are kept (#3955).
    const toolCalls = new Map<string, Record<string, unknown>>();
    const keepCall = (callId: string, record: Record<string, unknown>) => {
      toolCalls.set(callId, record);
      kept.hold(`call ${callId}`, Buffer.byteLength(JSON.stringify(record)));
    };
    const dropCall = (callId: string) => {
      toolCalls.delete(callId);
      kept.hold(`call ${callId}`, 0);
    };
    const finished = new Set<string>();
    const going = new Map<string, number>();
    let failedAsync: OwnAiEnd | null = null;
    let cancelledSent = false;

    const cancelAndEnd = () => {
      if (!cancelledSent) {
        cancelledSent = true;
        if (sessionId !== null && turning) {
          rpc?.notify("session/cancel", { sessionId });
        }
      }
      tree.end();
    };
    const failAsync = (end: OwnAiEnd) => {
      if (failedAsync !== null) return;
      failedAsync = end;
      cancelAndEnd();
    };

    const sendPrompt = (openedId: string) => {
      if (!rpc || run.signal.aborted) return;
      run.started?.();
      turning = true;
      keepReply("");
      for (const callId of [...toolCalls.keys()]) dropCall(callId);
      finished.clear();
      going.clear();
      rpc.request(
        "session/prompt",
        {
          sessionId: openedId,
          prompt: [{ type: "text", text: run.prompt }],
        },
        (message) => {
          turning = false;
          return message.error !== undefined
            ? { kind: "failed", reason: failureOf(message.error) }
            : text(object(message.result).stopReason) === "cancelled"
              ? { kind: "failed", reason: "other" }
              : { kind: "finished", reply: reply.slice(0, run.maxReplyChars) };
        },
      );
    };

    const signInLeftOut = (provider: string | null): OwnAiEnd | undefined => {
      if (provider === null) return undefined;
      console.warn("OpenCode check stopped: its model needs an OAuth sign-in a check can't use.");
      return { kind: "failed", reason: "sign-in-oauth", provider };
    };

    const onSessionOpened = (message: Record<string, unknown>): OwnAiEnd | undefined => {
      if (message.error !== undefined) {
        console.warn(
          "OpenCode check couldn't open a session:",
          text(object(message.error).message),
        );
        const reason = failureOf(message.error);
        return (
          (reason === "signed-out" ? signInLeftOut(signInLeftOutFor("", handOver)) : undefined) ?? {
            kind: "failed",
            reason,
          }
        );
      }
      const result = object(message.result);
      const id = text(result.sessionId);
      if (id === "") return { kind: "failed", reason: "other" };
      const modelName = modelOfSession(result);
      const refused = signInLeftOut(signInLeftOutFor(modelName, handOver));
      if (refused) return refused;
      sessionId = id;
      const setupSignal = AbortSignal.any([run.signal, lifecycle.signal, childGone.signal]);
      void (async () => {
        if (setupSignal.aborted) return;
        if (toolsReady !== null) {
          waitingForTools = true;
          let ok = false;
          try {
            ok = await waitBounded(toolsReady, run.toolsReadyMs ?? TOOLS_READY_MS, setupSignal);
          } finally {
            waitingForTools = false;
            toolsWait.abort();
          }
          if (setupSignal.aborted) return;
          if (!ok) {
            console.warn(
              "OpenCode didn't load IncarnaMind's check tools in time; stopping without sending the request.",
            );
            failAsync({ kind: "failed", reason: "tools-unavailable" });
            return;
          }
          const settleMs = run.toolsSettleMs ?? TOOLS_SETTLE_MS;
          if (toolsListedAt !== null && settleMs > 0) {
            const left = settleMs - (performance.now() - toolsListedAt);
            if (left > 0) await waitSettle(left, setupSignal);
          }
          if (setupSignal.aborted) return;
        }
        if (modelName !== "") progress?.({ kind: "model", model: modelName });
        sendPrompt(id);
      })();
      return undefined;
    };

    const handleSessionUpdate = (params: Record<string, unknown>): OwnAiEnd | undefined => {
      const update = object(params.update);
      const kind = text(update.sessionUpdate);
      const childSession = Boolean(
        object(update._meta)["opencode/child-session"] ||
          object(params._meta)["opencode/child-session"],
      );
      const eventSessionId = text(params.sessionId);
      const foreignSession =
        sessionId !== null && eventSessionId !== "" && eventSessionId !== sessionId;
      if (kind === "agent_message_chunk") {
        if (childSession || foreignSession) return undefined;
        const content = object(update.content);
        if (content.type !== "text" || typeof content.text !== "string") return undefined;
        keepReply(`${reply}${content.text}`.slice(0, run.maxReplyChars));
        return undefined;
      }
      if (kind === "agent_thought_chunk") {
        if (!childSession && !foreignSession) progress?.({ kind: "thinking" });
        return undefined;
      }
      if (kind !== "tool_call" && kind !== "tool_call_update") {
        if (SAFE_BENIGN_UPDATES.has(kind)) return undefined;
        console.warn(
          `OpenCode check stopped: unrecognized session/update kind "${kind || "empty"}".`,
        );
        return { kind: "failed", reason: "outside" };
      }
      if (childSession || foreignSession) {
        console.warn("OpenCode check stopped: tool call from child or foreign session.");
        return { kind: "failed", reason: "outside" };
      }
      const callId = text(update.toolCallId);
      if (callId === "") {
        console.warn("OpenCode check stopped: unnamed tool_call update.");
        return { kind: "failed", reason: "outside" };
      }
      const updateKind = text(update.kind).toLowerCase();
      if (!ALLOWED_TOOL_KINDS.has(updateKind)) {
        console.warn(`OpenCode check stopped: disallowed tool kind "${updateKind}".`);
        return { kind: "failed", reason: "outside" };
      }
      const rawName = toolNameOf(update);
      if (rawName !== "" && allowedOpenCodeCheckTool(update, allowedTools) === null) {
        console.warn(`OpenCode check stopped: disallowed tool "${rawName}".`);
        return { kind: "failed", reason: "outside" };
      }
      if (finished.has(callId)) {
        console.warn(`OpenCode check stopped: reused finished toolCallId "${callId}".`);
        return { kind: "failed", reason: "outside" };
      }
      const merged = mergeOpenCodeToolCall(toolCalls.get(callId), update);
      keepCall(callId, merged);
      const allowed = allowedOpenCodeCheckTool(merged, allowedTools);
      if (allowed === null) {
        console.warn(
          `OpenCode check stopped: disallowed tool "${toolNameOf(merged) || text(merged.title) || "unknown"}".`,
        );
        return { kind: "failed", reason: "outside" };
      }
      const status = text(merged.status);
      if (status === "completed" || status === "failed") {
        dropCall(callId);
        finished.add(callId);
        kept.add(callId);
        going.delete(callId);
        return undefined;
      }
      const wasGoing = going.has(callId);
      going.set(callId, performance.now());
      if (!wasGoing) progress?.({ kind: "tool", name: allowed });
      return undefined;
    };

    const result = await readJsonLines<OwnAiEnd>(child, {
      agent: "OpenCode",
      signal: run.signal,
      end: cancelAndEnd,
      kept,
      lineMaxBytes: MAX_LINE_BYTES,
      // IncarnaMind keeps none of OpenCode's messages whole (#3955): the reply as far as it may
      // grow, each call's record while it runs and each ended call's id count where they are kept.
      // A permission request is refused and ends the run, so no question is ever held; the rest is
      // read and let go: a call's end and what it returned, the thinking, every other update.
      counted: () => false,
      stallMs: run.stallMs,
      busy: () => {
        if (waitingForTools) return true;
        const since = performance.now() - STEP_MS;
        return [...going.values()].some((at) => at > since);
      },
      begin(stdin: Writable) {
        rpc = acpWriter<OwnAiEnd>(stdin);
        const writer = rpc;
        writer.request(
          "initialize",
          {
            protocolVersion: 1,
            clientCapabilities: {},
            clientInfo: { name: "incarnamind", version: "1" },
          },
          (message) => {
            if (message.error !== undefined || object(message.result).protocolVersion !== 1) {
              throw new Error("OpenCode didn't take the ACP handshake.");
            }
            writer.request("session/new", { cwd: workDir, mcpServers: [] }, onSessionOpened);
            return undefined;
          },
        );
      },
      onMessage(message) {
        if (performance.now() - toldHeard >= HEARD_EVERY_MS) {
          toldHeard = performance.now();
          progress?.({ kind: "heard" });
        }
        const method = text(message.method);
        if (method !== "" && "id" in message) {
          if (method === "session/request_permission") {
            rpc?.respond(message.id, refusalOfOpenCode(object(message.params)));
            console.warn("OpenCode check stopped: requested permission outside sealed check.");
            return { kind: "failed", reason: "outside" };
          }
          rpc?.unsupported(message.id, method);
          console.warn(`OpenCode check stopped: unexpected RPC request "${method}".`);
          return { kind: "failed", reason: "outside" };
        }
        if (method === "") return rpc?.answered(message)?.value;
        if (method === "session/update") return handleSessionUpdate(object(message.params));
        // A sealed check asks for no child session's updates: one is work it can't see (#3967).
        if (method === "opencode/session/child_update") {
          console.warn("OpenCode check stopped: a child session worked outside the sealed check.");
          return { kind: "failed", reason: "outside" };
        }
        return undefined;
      },
    }).catch((error: unknown) => {
      if (!run.signal.aborted && failedAsync !== null) return failedAsync;
      throw error;
    });
    return result;
  } finally {
    toolsWait.abort();
    lifecycle.abort();
    try {
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
      liveRuns.delete(scratch);
    } catch (error) {
      console.warn(
        "Could not remove the temporary folder of an OpenCode check run; the app tries again as it exits:",
        errorCode(error),
      );
    }
  }
}
