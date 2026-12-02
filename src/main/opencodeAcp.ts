/**
 * A request of a Note's conversation on the User's own OpenCode, over ACP (#3653, #3966, ADR-0026,
 * ADR-0034): `opencode acp` in the conversation's own folder, signed in and configured as the User
 * set it up, with project config disabled (`OPENCODE_DISABLE_PROJECT_CONFIG=1`), the User's
 * standing `incarnamind` server turned off, IncarnaMind's grant server configured in
 * `OPENCODE_CONFIG_CONTENT` with `codemode: false` (its token in a `0o600` file via `{file:...}`),
 * empty ACP `mcpServers`, and IncarnaMind's instructions appended.
 */
import { lstat, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import type { OwnAiAsk, OwnAiEnd, OwnAiFailure, OwnAiModel, OwnAiProgress } from "../core/adapters";
import type { AgentLaunch, NoteAction, NoteAnswer } from "../core/api";
import { AGENT_TOKEN_ENV } from "../shared/agentSocket";
import {
  MAX_LINE_BYTES,
  object,
  processes,
  readJsonLines,
  StalledError,
  wholeTree,
} from "./agentCommand";
import { keptBytes, told } from "./keptBytes";
import {
  hasOpenCodeSubstitution,
  inspectOpenCodePermissions,
  mergeOpenCodeConfig,
  type OPENCODE_UNASKED_MODE,
  openCodeMcpServerFor,
  opencodeVersion,
} from "./opencode";
import {
  actionOfOpenCodeTool,
  allowOnceOfOpenCode,
  directOurOpenCodeTool,
  isDirectOurOpenCodeServer,
  isOnlyOurOpenCodeServer,
  mergeOpenCodeToolCall,
  questionOfOpenCode,
  refusalOfOpenCode,
} from "./opencodeAsks";
import { createOpenCodeHelpers } from "./opencodeHelpers";
import {
  agentSteering,
  codexHomeOf,
  opencodeConfigFileOf,
  opencodeConfigOf,
  opencodeDataOf,
  opencodeDbOf,
  type Places,
} from "./ownPlaces";
import { sayingNow } from "./streamedInput";

const SERVER = "incarnamind_note";
const RUN_FOLDER_PREFIX = "incarnamind-opencode-";
const RUN_MARK = ".incarnamind-opencode-run";
const TOOLS_READY_MS = 10_000;
const TOOLS_SETTLE_MS = 50;
const DELETE_ON_FAIL_MS = 1_000;
/** How long deleting a session opened for a run that never prompted may take after the run ends. */
const DELETE_AFTER_MS = 15_000;
const STEP_MS = 10 * 60_000;
const HEARD_EVERY_MS = 1_000;
const SAY_EVERY_MS = 1_000;
const MAX_THOUGHT_CHARS = 4000;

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

/** `lstat`, or null for a path that is gone; any other failure is logged and read as null too. */
const lstatOrNull = (path: string) =>
  lstat(path).catch((error: unknown) => {
    if (errorCode(error) !== "ENOENT") {
      console.warn(`Could not look at ${path} left by an OpenCode run:`, errorCode(error));
    }
    return null;
  });

/** Removes OpenCode run scratch folders (holding per-run `0o600` grant tokens) whose app is gone (#3966). */
export async function sweepOpenCodeRuns(folder = tmpdir()): Promise<void> {
  const names = await readdir(folder).catch((error: unknown) => {
    if (errorCode(error) !== "ENOENT") {
      console.warn(`Could not look for OpenCode runs left in ${folder}:`, errorCode(error));
    }
    return [];
  });
  await Promise.all(
    names.map(async (name) => {
      if (!name.startsWith(RUN_FOLDER_PREFIX)) return;
      const pidPart = name.slice(RUN_FOLDER_PREFIX.length).split("-")[0] ?? "";
      if (!/^\d+$/.test(pidPart)) return;
      const pid = Number(pidPart);
      if (!Number.isSafeInteger(pid) || pid <= 0 || alive(pid)) return;
      const entryPath = join(folder, name);
      const dirStat = await lstatOrNull(entryPath);
      if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;
      const markStat = await lstatOrNull(join(entryPath, RUN_MARK));
      if (!markStat || markStat.isSymbolicLink() || !markStat.isFile()) return;
      await rm(entryPath, { recursive: true, force: true, maxRetries: 3 }).catch((error: unknown) =>
        console.warn(`Could not remove ${entryPath} left by an OpenCode run:`, errorCode(error)),
      );
    }),
  );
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

/** Strict JSON-RPC 2.0 writer for ACP over newline-delimited stdio. */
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
    ): number {
      const id = ++last;
      waiting.set(id, then);
      write({ id, method, params });
      return id;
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

/** Classifies an OpenCode ACP JSON-RPC error into IncarnaMind's failure categories. */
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

/** Whether an ACP JSON-RPC error means the session no longer exists (never `-32601` Method not found). */
export function missingOpenCodeSession(error: unknown): boolean {
  const { code, message } = object(error);
  if (code === -32601) return false;
  if (code === -32002) return true;
  return (
    typeof message === "string" &&
    /(?:session.*not found|not found.*session|no session|unknown session)/i.test(message)
  );
}

interface ParsedConfig {
  models: OwnAiModel[];
  currentModel: string;
  activeAgent: string;
}

function configOf(result: Record<string, unknown>): ParsedConfig {
  const options = Array.isArray(result.configOptions) ? result.configOptions.map(object) : [];
  let currentModel = "";
  const models: OwnAiModel[] = [];
  let activeAgent = "build";
  for (const option of options) {
    const id = text(option.id);
    const category = text(option.category);
    if (id === "model" || category === "model") {
      currentModel = text(option.currentValue);
      const list = Array.isArray(option.options) ? option.options : [];
      const pushModel = (raw: unknown) => {
        if (typeof raw === "string") {
          if (raw !== "") {
            models.push({ value: raw, resolvedModel: raw, displayName: raw, description: "" });
          }
          return;
        }
        const item = object(raw);
        if (Array.isArray(item.options)) {
          for (const nested of item.options) pushModel(nested);
          return;
        }
        const value = text(item.value);
        if (value === "") return;
        models.push({
          value,
          resolvedModel: value,
          displayName: text(item.name) || value,
          description: text(item.description),
        });
      };
      for (const raw of list) pushModel(raw);
    } else if (id === "mode" || category === "mode") {
      const value = text(option.currentValue);
      if (value !== "") activeAgent = value;
    }
  }
  return { models, currentModel, activeAgent };
}

export interface OpenCodeConversation {
  /** Resolved `opencode` executable path (`>= 2.4.2`). */
  path: string;
  /** OpenCode version string (for fail-soft permission warning logs). */
  version?: string;
  /** The conversation's own folder, created already. */
  cwd: string;
  server: AgentLaunch;
  /** Resolves once our grant server finishes answering `tools/list` for this spawn (#3966). */
  waitForToolsListed?(signal: AbortSignal): Promise<void>;
  /** Bounded wait for `waitForToolsListed` before failing closed (`TOOLS_READY_MS` by default). */
  toolsReadyMs?: number;
  /** Short post-`tools/list` settle tick (`TOOLS_SETTLE_MS` by default). */
  toolsSettleMs?: number;
  /** Parent folder for the per-run scratch directory (`tmpdir()` by default). */
  scratchRoot?: string;
  instructions: string;
  prompt: string;
  /** Existing OpenCode session id to resume, or null to start a new session. */
  session: string | null;
  /** Persists the session id once opened, before `session/prompt` is sent. */
  kept(sessionId: string): Promise<void>;
  own: {
    ask(asked: OwnAiAsk, signal: AbortSignal): Promise<NoteAnswer>;
    meanwhile?(send: (id: string, prompt: string) => void): void;
  };
  /**
   * Optional cached permission inspector (so `debug agents --standalone` runs once when a
   * conversation opens or resumes rather than before every turn). Receives the merged
   * `inspectConfigContent` (without `incarnamind_note`) and the raw inherited env string for cache keying.
   */
  inspectPermissions?(
    activeAgent: string,
    inspectConfigContent: string,
    inheritedConfigContent: string,
    version: string,
    signal: AbortSignal,
  ): Promise<typeof OPENCODE_UNASKED_MODE | null>;
  model?: string;
  listModels?: boolean;
  progress?(step: OwnAiProgress): void;
  started?(): void;
  signal: AbortSignal;
  /** User-initiated Stop signal, distinct from the run's working-time timeout signal (#3976). */
  stopSignal?: AbortSignal;
  maxBytes: number;
  maxReplyChars: number;
  stallMs: number;
  /** How long an open tool call holds off `stallMs` (`STEP_MS` by default). */
  stepMs?: number;
  /** How long after all helpers finish to wait for a parent follow-up before ending (#3976). */
  settleMs?: number;
  /** Where started processes are noted while running, for crash cleanup. */
  processes?: string;
}

/**
 * Runs a Note conversation turn (and any requests sent meanwhile) on the User's own OpenCode via
 * `opencode acp`. Never sets `OPENCODE_DISABLE_FREE_MODELS`; always sets
 * `OPENCODE_DISABLE_PROJECT_CONFIG=1` and `OPENCODE_DISABLE_AUTOUPDATE=1`, and merges our run
 * settings onto any inherited `OPENCODE_CONFIG_CONTENT` (failing cleanly with `"bad-config"`
 * before spawning if the inherited value is not valid JSON).
 */
export async function runOpenCodeConversation(run: OpenCodeConversation): Promise<OwnAiEnd> {
  const { own } = run;
  const kept = keptBytes(run.maxBytes);
  const progress = run.progress && told(kept, run.progress);
  const environment = await processes.environment();
  const inheritedConfigContent = environment.OPENCODE_CONFIG_CONTENT ?? "";
  // Validate inherited OPENCODE_CONFIG_CONTENT before touching disk or spawning any OpenCode process.
  const precheck = mergeOpenCodeConfig(environment.OPENCODE_CONFIG_CONTENT, SERVER);
  if (precheck.kind === "invalid") {
    console.warn("OpenCode couldn't start because OPENCODE_CONFIG_CONTENT isn't valid JSON.");
    return { kind: "failed", reason: "bad-config" };
  }
  const inspectConfigContent = precheck.content;
  const places: Places = {
    folders: [run.cwd, await realpath(run.cwd).catch(() => run.cwd)],
    home: environment.HOME || "",
    codexHome: codexHomeOf(environment),
    opencodeConfig: opencodeConfigOf(environment),
    opencodeData: opencodeDataOf(environment),
    opencodeConfigFile: opencodeConfigFileOf(environment),
    opencodeDb: opencodeDbOf(environment),
  };
  const steering = agentSteering(places);

  const scratch = await mkdtemp(
    join(run.scratchRoot ?? tmpdir(), `${RUN_FOLDER_PREFIX}${process.pid}-`),
  );
  const lifecycle = new AbortController();
  const childGone = new AbortController();
  const settled = new AbortController();
  const questions = new Map<unknown, AbortController>();
  let thoughtLater: ReturnType<typeof setTimeout> | null = null;
  let disposeHelpers: (() => void) | null = null;
  // A session `session/new` opened that the conversation hasn't kept yet: deleted if the run ends
  // before keeping it (Stop or OpenCode quitting while it waits for the Tools), so no session is left
  // in OpenCode's history that nothing tracks.
  let pendingNewSession: string | null = null;
  let sessionNewRequestId: number | null = null;
  let stopListeningNewSession: (() => void) | null = null;

  try {
    await writeFile(join(scratch, RUN_MARK), "", { mode: 0o600 });
    const instructionsFile = join(scratch, "instructions.md");
    await writeFile(instructionsFile, run.instructions, { mode: 0o600 });
    if (hasOpenCodeSubstitution(instructionsFile)) {
      console.warn("OpenCode run stopped: its instructions' path holds an OpenCode substitution.");
      return { kind: "failed", reason: "unusable-path" };
    }
    const token = run.server.env[AGENT_TOKEN_ENV];
    const tokenFile = join(scratch, "token");
    if (token !== undefined) {
      await writeFile(tokenFile, token, { mode: 0o600 });
    }
    const mcpServer = openCodeMcpServerFor(run.server, tokenFile);
    if (mcpServer === null) {
      console.warn(
        "OpenCode run stopped: a path of IncarnaMind's tool server can't be passed to it.",
      );
      return { kind: "failed", reason: "unusable-path" };
    }
    const mergedConfig = mergeOpenCodeConfig(
      environment.OPENCODE_CONFIG_CONTENT,
      SERVER,
      instructionsFile,
      mcpServer,
    );
    if (mergedConfig.kind === "invalid") {
      return { kind: "failed", reason: "bad-config" };
    }
    const runConfigContent = mergedConfig.content;
    if (token !== undefined && token.length >= 8 && runConfigContent.includes(token)) {
      console.warn("OpenCode run stopped: grant token appeared in OPENCODE_CONFIG_CONTENT.");
      return { kind: "failed", reason: "tools-unavailable" };
    }

    let toolsListedAt: number | null = null;
    const toolsReady = run.waitForToolsListed
      ? run.waitForToolsListed(lifecycle.signal).then(
          () => {
            toolsListedAt = performance.now();
            return true;
          },
          (error: unknown) => {
            if (!lifecycle.signal.aborted) {
              console.warn("IncarnaMind's tools didn't report ready to OpenCode:", error);
            }
            return false;
          },
        )
      : null;

    const child = await processes.spawn(run.path, ["acp"], {
      cwd: run.cwd,
      env: {
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_AUTOUPDATE: "1",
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
    if (run.session === null && child.stdout) {
      let leftover = "";
      const onData = (chunk: Buffer | string) => {
        if (pendingNewSession !== null || sessionNewRequestId === null) return;
        leftover += typeof chunk === "string" ? chunk : chunk.toString("utf8");
        const lines = leftover.split("\n");
        leftover = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim() === "") continue;
          try {
            const parsed = object(JSON.parse(line));
            if (parsed.id === sessionNewRequestId && parsed.error === undefined) {
              const id = text(object(parsed.result).sessionId);
              if (id !== "") {
                pendingNewSession = id;
                stopListeningNewSession?.();
              }
            }
          } catch {
            // Ignore partial or non-JSON lines; `readJsonLines` handles framing errors.
          }
        }
      };
      child.stdout.on("data", onData);
      stopListeningNewSession = () => {
        child.stdout?.off("data", onData);
        stopListeningNewSession = null;
      };
    }
    const tree = wholeTree(child, closed, run.processes);

    let rpc: ReturnType<typeof acpWriter<OwnAiEnd>> | null = null;
    let sessionId: string | null = null;
    let version = run.version ?? "";
    let turning = false;
    let waitingForTools = false;
    let first = true;
    let denied = false;
    let replies: string[] = [];
    let reply = "";
    let partText = "";
    let resetPart = false;
    const queued: { id: string; prompt: string }[] = [];
    // Each call of the request as its updates merge it, until it ends: counted as it is kept (#3955),
    // for an update brings its input again, its output so far, and keys of OpenCode's own.
    const toolCalls = new Map<string, Record<string, unknown>>();
    const keepCall = (callId: string, record: Record<string, unknown>) => {
      toolCalls.set(callId, record);
      kept.hold(`call ${callId}`, Buffer.byteLength(JSON.stringify(record)));
    };
    const dropCall = (callId: string) => {
      toolCalls.delete(callId);
      kept.hold(`call ${callId}`, 0);
    };
    // A call's record goes once it ends, as nothing reads it after; a late update to it is ignored.
    // Its id stays to the request's end, and counts (#3955).
    const finished = new Set<string>();
    const ownSteps = new Map<string, NoteAction>();
    const going = new Map<string, number>();
    const childCalls = new Map<string, Set<string>>();
    const toldDirectStart = new Set<string>();
    const toldDirectInput = new Set<string>();
    const helpers = createOpenCodeHelpers({
      ...(run.settleMs !== undefined && { settleMs: run.settleMs }),
      canSettle: () => going.size === 0 && questions.size === 0,
      onSettle: () => settled.abort(),
    });
    disposeHelpers = () => helpers.dispose();
    const joinedParts = () => [...replies, reply.trim()].filter(Boolean);
    const joinReply = (parts: readonly string[]) => {
      let from = 0;
      while (from < parts.length - 1 && parts.slice(from).join("\n\n").length > run.maxReplyChars) {
        from++;
      }
      return parts.slice(from).join("\n\n").slice(0, run.maxReplyChars);
    };
    const newestPart = (parts: readonly string[]) => {
      const last = parts.at(-1);
      return parts.length > 1 && last !== undefined
        ? { newest: last.slice(0, run.maxReplyChars) }
        : {};
    };
    let toldHeard = Number.NEGATIVE_INFINITY;
    let thought = "";
    let thoughtTold = "";
    let thoughtAt = Number.NEGATIVE_INFINITY;
    let failedAsync: OwnAiEnd | null = null;
    const failAsync = (end: OwnAiEnd) => {
      if (failedAsync !== null) return;
      failedAsync = end;
      cancelAndEnd();
    };

    const clearThoughtTimer = () => {
      if (thoughtLater !== null) clearTimeout(thoughtLater);
      thoughtLater = null;
    };
    const tellThought = (saying: string | null) => {
      clearThoughtTimer();
      if (saying === null || saying === "" || saying === thoughtTold) return;
      thoughtAt = performance.now();
      thoughtTold = saying;
      progress?.({ kind: "thinking", text: saying });
    };
    const flushThought = () => {
      tellThought(thought.trim() || null);
      thought = "";
      thoughtTold = "";
    };

    // A question of OpenCode's, kept while it waits on the User: it counts until it is let go (#3955).
    const asking = (id: unknown, params?: Record<string, unknown>) =>
      kept.hold(`ask ${String(id)}`, params ? Buffer.byteLength(JSON.stringify(params)) : 0);
    let cancelledSent = false;
    const cancelSession = () => {
      if (cancelledSent) return;
      cancelledSent = true;
      for (const [id, waiting] of questions) {
        waiting.abort();
        asking(id);
        rpc?.respond(id, { outcome: { outcome: "cancelled" } });
      }
      questions.clear();
      if (sessionId !== null && (turning || helpers.isLive())) {
        rpc?.notify("session/cancel", { sessionId });
      }
    };
    const cancelAndEnd = () => {
      cancelSession();
      tree.end();
    };

    const sendPrompt = (prompt: string, takenId: string | null) => {
      if (!rpc || sessionId === null || run.signal.aborted) return;
      for (const [qId, waiting] of questions) {
        waiting.abort();
        asking(qId);
        rpc.respond(qId, { outcome: { outcome: "cancelled" } });
      }
      questions.clear();
      helpers.startRequest();
      if (first) run.started?.();
      first = false;
      turning = true;
      denied = false;
      replies = [];
      reply = "";
      partText = "";
      resetPart = false;
      for (const callId of [...toolCalls.keys()]) dropCall(callId);
      finished.clear();
      kept.reset();
      ownSteps.clear();
      going.clear();
      childCalls.clear();
      toldDirectStart.clear();
      toldDirectInput.clear();
      tellThought(null);
      thought = "";
      thoughtTold = "";
      if (takenId !== null) progress?.({ kind: "taken", id: takenId });
      rpc.request(
        "session/prompt",
        {
          sessionId,
          prompt: [{ type: "text", text: prompt }],
        },
        (message) => {
          turning = false;
          tellThought(thought.trim() || null);
          const stopReason = text(object(message.result).stopReason);
          const next = queued.shift();
          if (message.error !== undefined || stopReason === "cancelled") {
            const end: OwnAiEnd =
              message.error !== undefined
                ? { kind: "failed", reason: failureOf(message.error) }
                : denied
                  ? { kind: "finished", reply: reply.slice(0, run.maxReplyChars), endedAtAsk: true }
                  : { kind: "failed", reason: "other" };
            denied = false;
            if (!next) return end;
            progress?.({ kind: "answered", end });
            sendPrompt(next.prompt, next.id);
            return undefined;
          }
          if (next) {
            const end: OwnAiEnd = { kind: "finished", reply: reply.slice(0, run.maxReplyChars) };
            denied = false;
            progress?.({ kind: "answered", end });
            sendPrompt(next.prompt, next.id);
            return undefined;
          }
          const after = helpers.onEndTurn();
          denied = false;
          if (after === "done") {
            return { kind: "finished", reply: reply.slice(0, run.maxReplyChars) };
          }
          const interim = reply.trim();
          if (interim !== "") replies.push(interim);
          reply = "";
          partText = "";
          resetPart = false;
          if (after === "background") {
            progress?.({ kind: "background", reply: joinReply(replies) });
          }
          return undefined;
        },
      );
    };

    const send = (id: string, prompt: string) => {
      if (!turning && helpers.isLive() && rpc && sessionId !== null && !run.signal.aborted) {
        const parts = joinedParts();
        progress?.({
          kind: "answered",
          end: {
            kind: "finished",
            reply: joinReply(parts),
            ...newestPart(parts),
          },
        });
        sendPrompt(prompt, id);
        return;
      }
      queued.push({ id, prompt });
    };

    const deleteSessionBestEffort = (id: string, signal: AbortSignal): Promise<boolean> => {
      if (!rpc || signal.aborted) return Promise.resolve(false);
      const writer = rpc;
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
        const timer = setTimeout(() => finish(false), DELETE_ON_FAIL_MS);
        timer.unref?.();
        signal.addEventListener("abort", onAbort, { once: true });
        writer.request("session/delete", { sessionId: id }, (deleted) => {
          finish(deleted.error === undefined || missingOpenCodeSession(deleted.error));
          return undefined;
        });
      });
    };

    const finishSetupAndPrompt = (
      openedId: string,
      activeAgent: string,
      currentModel: string,
      hasModelSwitch: boolean,
    ) => {
      const setupSignal = AbortSignal.any([run.signal, lifecycle.signal, childGone.signal]);
      const inspectPromise = (
        run.inspectPermissions
          ? run.inspectPermissions(
              activeAgent,
              inspectConfigContent,
              inheritedConfigContent,
              version,
              setupSignal,
            )
          : inspectOpenCodePermissions(
              run.path,
              run.cwd,
              activeAgent,
              version,
              setupSignal,
              undefined,
              inspectConfigContent,
            )
      ).catch((error: unknown) => {
        console.warn("Could not inspect OpenCode permissions:", error);
        return null;
      });

      const finishPrompt = (
        modelName: string,
        unaskedMode: typeof OPENCODE_UNASKED_MODE | null,
      ) => {
        if (setupSignal.aborted) return;
        if (modelName !== "") progress?.({ kind: "model", model: modelName });
        if (unaskedMode) progress?.({ kind: "mode", mode: unaskedMode });
        sendPrompt(run.prompt, null);
      };

      void (async () => {
        if (toolsReady !== null) {
          waitingForTools = true;
          const ok = await waitBounded(toolsReady, run.toolsReadyMs ?? TOOLS_READY_MS, setupSignal);
          waitingForTools = false;
          if (setupSignal.aborted) return;
          if (!ok) {
            console.warn(
              "OpenCode didn't load IncarnaMind's tools in time; stopping without sending the request.",
            );
            if (run.session === null) {
              if (await deleteSessionBestEffort(openedId, setupSignal)) {
                pendingNewSession = null;
              } else if (!setupSignal.aborted) {
                await run.kept(openedId).then(
                  () => {
                    pendingNewSession = null;
                  },
                  (error: unknown) =>
                    console.warn("Could not keep the id of OpenCode's session:", error),
                );
              }
            }
            if (run.signal.aborted) return;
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

        // Persist the opened session ID before model switching so even a refused model selection
        // leaves the session tracked for cleanup on conversation delete.
        try {
          await run.kept(openedId);
          pendingNewSession = null;
        } catch (error) {
          console.warn("Could not keep the id of OpenCode's session:", error);
          failAsync({ kind: "failed", reason: "other" });
          return;
        }
        if (setupSignal.aborted) return;
        const unaskedMode = await inspectPromise;
        if (setupSignal.aborted) return;
        if (!hasModelSwitch || !run.model || !rpc) {
          finishPrompt(currentModel, unaskedMode);
          return;
        }
        const wanted = run.model;
        rpc.request(
          "session/set_config_option",
          { sessionId: openedId, configId: "model", value: wanted },
          (changed) => {
            if (changed.error !== undefined) {
              console.warn(
                "OpenCode refused model selection:",
                text(object(changed.error).message),
              );
              return { kind: "failed", reason: failureOf(changed.error) };
            }
            const updated = configOf(object(changed.result));
            finishPrompt(updated.currentModel || wanted, unaskedMode);
            return undefined;
          },
        );
      })();
    };

    const onSessionOpened = (message: Record<string, unknown>): OwnAiEnd | undefined => {
      if (message.error !== undefined) {
        if (run.session !== null && missingOpenCodeSession(message.error)) {
          return { kind: "failed", reason: "lost-conversation" };
        }
        console.warn("OpenCode couldn't open a session:", text(object(message.error).message));
        return { kind: "failed", reason: failureOf(message.error) };
      }
      const result = object(message.result);
      const id = text(result.sessionId) || run.session || "";
      if (id === "") return { kind: "failed", reason: "other" };
      sessionId = id;
      stopListeningNewSession?.();
      if (run.session === null) pendingNewSession = id;
      const parsed = configOf(result);
      if (run.listModels && parsed.models.length > 0) {
        progress?.({ kind: "models", models: parsed.models });
      }
      const needsSwitch = Boolean(run.model && run.model !== parsed.currentModel);
      finishSetupAndPrompt(id, parsed.activeAgent, parsed.currentModel, needsSwitch);
      return undefined;
    };

    const handlePermission = (id: unknown, params: Record<string, unknown>) => {
      if (!rpc) return;
      const writer = rpc;
      const from = text(params.sessionId);
      if (
        (!turning && !helpers.isLive()) ||
        (from !== "" && sessionId !== null && from !== sessionId)
      ) {
        writer.respond(id, refusalOfOpenCode(params));
        return;
      }
      const rawTool = object(params.toolCall);
      const callId = text(rawTool.toolCallId);
      const merged =
        callId !== "" ? mergeOpenCodeToolCall(toolCalls.get(callId), rawTool) : rawTool;
      if (callId !== "") keepCall(callId, merged);

      // Decide auto-allow strictly from the incoming ask's own fields, never merged history.
      if (isDirectOurOpenCodeServer(rawTool, SERVER)) {
        const allow = allowOnceOfOpenCode(params);
        if (allow) {
          writer.respond(id, allow);
          return;
        }
      }

      const question = questionOfOpenCode(params, merged, places, steering, SERVER);
      if (!question) {
        denied = true;
        if (callId !== "") going.delete(callId);
        writer.respond(id, refusalOfOpenCode(params));
        const step = callId || String(id);
        progress?.({
          kind: "own",
          id: step,
          action: ownSteps.get(step) ?? {
            kind: "other",
            value: text(merged.name) || text(merged.title) || "tool",
          },
          state: "refused",
        });
        if (helpers.isLive()) helpers.onAskDenied();
        return;
      }

      if (callId !== "") {
        const seen = ownSteps.has(callId);
        ownSteps.set(callId, question.action);
        if (!seen) progress?.({ kind: "own", id: callId, action: question.action, state: "going" });
      }
      const waiting = new AbortController();
      questions.set(id, waiting);
      asking(id, params);
      helpers.cancelSettle();
      const { answer, ...asked } = question;
      own
        .ask(asked, waiting.signal)
        .then(
          (given) => {
            if (questions.get(id) !== waiting || waiting.signal.aborted) return;
            if (given === "deny") {
              denied = true;
              if (callId !== "") going.delete(callId);
              if (helpers.isLive()) helpers.onAskDenied();
            } else if (given === "once" && callId !== "") {
              going.set(callId, performance.now());
              helpers.cancelSettle();
            }
            writer.respond(id, answer(given));
          },
          (error: unknown) => {
            if (questions.get(id) !== waiting || waiting.signal.aborted) return;
            console.warn(
              "A question of OpenCode's couldn't wait on the User, so it was refused:",
              error instanceof Error ? error.message : String(error),
            );
            denied = true;
            if (callId !== "") going.delete(callId);
            if (helpers.isLive()) helpers.onAskDenied();
            writer.respond(id, answer("deny"));
          },
        )
        .finally(() => {
          if (questions.get(id) === waiting) {
            questions.delete(id);
            asking(id);
          }
          if (helpers.isLive()) helpers.armSettle();
        });
    };

    const handleToolUpdate = (update: Record<string, unknown>, isChild: boolean) => {
      if (!isChild) flushThought();
      if (!isChild && partText !== "") resetPart = true;
      const callId = text(update.toolCallId);
      if (callId === "" || finished.has(callId)) return;
      const merged = mergeOpenCodeToolCall(toolCalls.get(callId), update);
      keepCall(callId, merged);
      const status = text(merged.status);

      if (status === "completed" || status === "failed") {
        dropCall(callId);
        finished.add(callId);
        kept.add(callId);
        going.delete(callId);
        const inputTold = toldDirectInput.has(callId);
        toldDirectStart.delete(callId);
        toldDirectInput.delete(callId);
        const bg = !isChild && status === "completed" ? helpers.onToolCompleted(merged) : null;
        const withBg = (action: NoteAction): NoteAction =>
          bg === "shell" && action.kind === "command" ? { ...action, background: true } : action;
        const existing = ownSteps.get(callId);
        if (existing) {
          ownSteps.delete(callId);
          progress?.({
            kind: "own",
            id: callId,
            action: withBg(existing),
            state: status === "failed" ? "failed" : "done",
          });
        } else if (isOnlyOurOpenCodeServer(merged, SERVER)) {
          // Its step is the one the server keeps once it hears it; one whose input wasn't told
          // counts here, as a told one did (#3955).
          if (!inputTold) kept.called(object(merged.rawInput));
          const directTool = !isChild ? directOurOpenCodeTool(merged, SERVER) : null;
          if (directTool !== null) progress?.({ kind: "tool", name: directTool, done: true });
        } else {
          const action = actionOfOpenCodeTool(merged, places, steering, SERVER);
          if (action) {
            progress?.({
              kind: "own",
              id: callId,
              action: withBg(action),
              state: status === "failed" ? "failed" : "done",
            });
          }
        }
        if (!isChild && bg === null) {
          helpers.onParentToolCompleted();
          if (helpers.isLive()) progress?.({ kind: "background", reply: joinReply(joinedParts()) });
        } else if (helpers.isLive()) {
          helpers.armSettle();
        }
        return;
      }

      going.set(callId, performance.now());
      helpers.cancelSettle();
      const directTool = directOurOpenCodeTool(merged, SERVER);
      if (directTool !== null) {
        const rawInput = object(merged.rawInput);
        const hasInput = Object.keys(rawInput).length > 0;
        if (
          (status === "pending" || (status === "in_progress" && !hasInput)) &&
          !toldDirectStart.has(callId)
        ) {
          toldDirectStart.add(callId);
          progress?.({ kind: "tool", name: directTool });
        }
        if (status === "in_progress" && hasInput && !toldDirectInput.has(callId)) {
          toldDirectInput.add(callId);
          progress?.({ kind: "tool", name: directTool, input: rawInput });
        }
        return;
      }
      const hasDetails =
        Object.keys(object(merged.rawInput)).length > 0 ||
        (Array.isArray(merged.locations) && merged.locations.length > 0) ||
        (Array.isArray(merged.content) && merged.content.length > 0);
      if (!hasDetails) return;
      if (isOnlyOurOpenCodeServer(merged, SERVER)) return;
      if (ownSteps.has(callId)) return;
      const action = actionOfOpenCodeTool(merged, places, steering, SERVER);
      if (!action) return;
      ownSteps.set(callId, action);
      progress?.({ kind: "own", id: callId, action, state: "going" });
    };

    const handleSessionUpdate = (params: Record<string, unknown>) => {
      const from = text(params.sessionId);
      if (from !== "" && sessionId !== null && from !== sessionId) return;
      const update = object(params.update);
      const kind = text(update.sessionUpdate);
      const childSession = Boolean(
        object(update._meta)["opencode/child-session"] ||
          object(params._meta)["opencode/child-session"],
      );
      const noteParentWake = () => {
        if (childSession || !helpers.isLive()) return;
        const msgId = text(update.messageId) || text(params.messageId);
        const newWake = helpers.onParentEvent(msgId);
        if (newWake && reply.trim() !== "") {
          replies.push(reply.trim());
          reply = "";
          partText = "";
          resetPart = false;
        }
      };
      if (kind === "agent_message_chunk") {
        if (childSession) return;
        flushThought();
        const content = object(update.content);
        if (content.type !== "text" || typeof content.text !== "string") return;
        const substantive = content.text.trim() !== "";
        if (substantive) noteParentWake();
        if (resetPart) {
          partText = "";
          resetPart = false;
        }
        partText = `${partText}${content.text}`.slice(0, run.maxReplyChars);
        reply = partText;
        if (substantive) helpers.onParentReply();
        if (partText.trim() !== "") progress?.({ kind: "said", text: partText });
        return;
      }
      if (kind === "agent_thought_chunk") {
        if (childSession) return;
        const content = object(update.content);
        if (content.type !== "text" || typeof content.text !== "string" || content.text === "")
          return;
        noteParentWake();
        thought = `${thought}${content.text}`.slice(-MAX_THOUGHT_CHARS);
        const wait = thoughtAt + SAY_EVERY_MS - performance.now();
        if (wait <= 0) tellThought(sayingNow(thought));
        else thoughtLater ??= setTimeout(() => tellThought(sayingNow(thought)), wait);
        return;
      }
      if (kind !== "tool_call" && kind !== "tool_call_update") return;
      noteParentWake();
      handleToolUpdate(update, childSession);
    };

    const handleChildUpdate = (params: Record<string, unknown>) => {
      if (sessionId === null || text(params.rootSessionId) !== sessionId) return;
      const childId = text(params.childSessionId);
      const type = text(params.type);
      if (type === "status") {
        const status = text(params.status);
        const change = helpers.onChildStatus(childId, status);
        // The helper's id is kept while the run lasts; its status messages are read and let go (#3955).
        if (change === "opened") kept.add(childId);
        if (change === "closed" && childId !== "") {
          const prefix = `${childId}:`;
          const tracked = childCalls.get(childId);
          const belongs = (key: string) => key.startsWith(prefix) || Boolean(tracked?.has(key));
          for (const key of [...going.keys()]) {
            if (belongs(key)) going.delete(key);
          }
          for (const key of [...toolCalls.keys()]) {
            if (belongs(key)) dropCall(key);
          }
          for (const [key, action] of [...ownSteps.entries()]) {
            if (!belongs(key)) continue;
            ownSteps.delete(key);
            progress?.({
              kind: "own",
              id: key,
              action,
              state: status === "completed" ? "done" : "failed",
            });
          }
          childCalls.delete(childId);
          if (helpers.isLive()) {
            helpers.armSettle();
            if (helpers.open() === 0) {
              progress?.({ kind: "background", reply: joinReply(joinedParts()) });
            }
          }
        }
        return;
      }
      if (type !== "update") return;
      const update = object(params.update);
      const kind = text(update.sessionUpdate);
      if (kind === "tool_call" || kind === "tool_call_update") {
        const callId = text(update.toolCallId);
        if (childId !== "" && callId !== "") {
          let calls = childCalls.get(childId);
          if (!calls) {
            calls = new Set();
            childCalls.set(childId, calls);
          }
          calls.add(callId);
        }
        handleToolUpdate(update, true);
      }
    };

    return await readJsonLines<OwnAiEnd>(child, {
      agent: "OpenCode",
      signal: AbortSignal.any([run.signal, settled.signal]),
      end: cancelAndEnd,
      kept,
      lineMaxBytes: MAX_LINE_BYTES,
      // IncarnaMind keeps none of OpenCode's messages whole (#3955). A question counts while it
      // waits on the User (`asking`), each call's record while it is kept (`keepCall`), a helper's
      // call too, each call of IncarnaMind's server as its step, each helper's id, and the steps and
      // words of the conversation as they are told; the rest is read and let go: a question once
      // answered, a call's end and what it returned, the thinking as it comes past a few thousand
      // characters, a helper's status, what answers IncarnaMind's own requests, every other
      // update, and another session's.
      counted: () => false,
      stallMs: run.stallMs,
      busy: () => {
        if (waitingForTools || questions.size > 0 || helpers.hasOpenShell()) return true;
        const since = performance.now() - (run.stepMs ?? STEP_MS);
        return [...going.values()].some((at) => at > since);
      },
      begin(stdin: Writable) {
        rpc = acpWriter<OwnAiEnd>(stdin);
        const writer = rpc;
        writer.request(
          "initialize",
          {
            protocolVersion: 1,
            clientCapabilities: {
              _meta: { "opencode/child-session-updates": true },
            },
            clientInfo: { name: "incarnamind", version: "1" },
          },
          (message) => {
            if (message.error !== undefined || object(message.result).protocolVersion !== 1) {
              throw new Error("OpenCode didn't take the ACP handshake.");
            }
            const result = object(message.result);
            if (
              object(object(result.agentCapabilities)._meta)["opencode/child-session-updates"] ===
              true
            ) {
              helpers.markChildUpdatesSupported();
            }
            const reported = text(object(result.agentInfo).version);
            if (reported !== "") version = reported;
            // Empty ACP `mcpServers`: OpenCode's `Mcp.add` overwrites `codemode: false` back to
            // true when a server is passed here, so `incarnamind_note` comes solely from
            // `OPENCODE_CONFIG_CONTENT` (#3966).
            if (run.session === null) {
              sessionNewRequestId = writer.request(
                "session/new",
                { cwd: run.cwd, mcpServers: [] },
                onSessionOpened,
              );
            } else {
              writer.request(
                "session/resume",
                { sessionId: run.session, cwd: run.cwd, mcpServers: [] },
                onSessionOpened,
              );
            }
            return undefined;
          },
        );
        own.meanwhile?.(send);
      },
      onMessage(message) {
        if (performance.now() - toldHeard >= HEARD_EVERY_MS) {
          toldHeard = performance.now();
          progress?.({ kind: "heard" });
        }
        const method = text(message.method);
        if (method !== "" && "id" in message) {
          if (method === "session/request_permission") {
            handlePermission(message.id, object(message.params));
          } else {
            rpc?.unsupported(message.id, method);
          }
          return undefined;
        }
        if (method === "") return rpc?.answered(message)?.value;
        if (method === "session/update") handleSessionUpdate(object(message.params));
        else if (method === "opencode/session/child_update") {
          handleChildUpdate(object(message.params));
        }
        return undefined;
      },
    }).catch((error: unknown) => {
      if (
        error instanceof StalledError &&
        !run.signal.aborted &&
        helpers.isQuietWaiting() &&
        going.size === 0 &&
        questions.size === 0
      ) {
        const parts = joinedParts();
        return {
          kind: "finished",
          reply: joinReply(parts),
          ...newestPart(parts),
          stoppedAnswering: true,
        };
      }
      if (settled.signal.aborted && error === settled.signal.reason && !run.signal.aborted) {
        const parts = joinedParts();
        const endedAtAsk = denied && !helpers.repliedAfterBackground();
        return {
          kind: "finished",
          reply: joinReply(parts),
          ...newestPart(parts),
          ...(endedAtAsk && { endedAtAsk: true }),
          ...(!endedAtAsk &&
            helpers.waitedOnBackground() &&
            !helpers.repliedAfterBackground() && { backgroundNoReply: true }),
        };
      }
      const userStopped = (run.stopSignal ?? run.signal).aborted;
      if (userStopped && helpers.isLive() && helpers.open() > 0) {
        const parts = joinedParts();
        return {
          kind: "finished",
          reply: joinReply(parts),
          ...newestPart(parts),
          backgroundStopped: true,
        };
      }
      if (
        !userStopped &&
        run.signal.aborted &&
        helpers.isLive() &&
        helpers.hasOpenShell() &&
        !helpers.hasOpenHelper()
      ) {
        const parts = joinedParts();
        return {
          kind: "finished",
          reply: joinReply(parts),
          ...newestPart(parts),
          backgroundStopped: true,
        };
      }
      if (!run.signal.aborted && failedAsync !== null) return failedAsync;
      throw error;
    });
  } finally {
    disposeHelpers?.();
    lifecycle.abort();
    for (const waiting of questions.values()) waiting.abort();
    questions.clear();
    if (thoughtLater !== null) clearTimeout(thoughtLater);
    if (
      run.session === null &&
      pendingNewSession === null &&
      sessionNewRequestId !== null &&
      !childGone.signal.aborted
    ) {
      await waitSettle(150, childGone.signal);
    }
    stopListeningNewSession?.();
    if (pendingNewSession !== null) await forgetUnkeptSession(run, pendingNewSession);
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() =>
      console.warn("Could not remove the temporary folder of an OpenCode run."),
    );
  }
}

/**
 * A session opened for a run that ended before its id was kept: deleted through a fresh
 * `opencode acp` (the run's own has ended by now), or else kept so the conversation's purge and
 * sweep delete it later.
 */
async function forgetUnkeptSession(run: OpenCodeConversation, id: string): Promise<void> {
  const deleted = await deleteOpenCodeSessions(
    run.path,
    [id],
    run.cwd,
    AbortSignal.timeout(DELETE_AFTER_MS),
    run.processes,
  ).catch((error: unknown) => {
    console.warn("Could not delete an OpenCode session the run never used:", error);
    return false;
  });
  if (deleted) return;
  console.warn("OpenCode didn't delete a session the run never used; it is kept for later.");
  await run
    .kept(id)
    .catch((error: unknown) => console.warn("Could not keep the id of OpenCode's session:", error));
}

/**
 * Deletes OpenCode sessions by their ids through `opencode acp` (`session/delete`). Verifies
 * `opencode --version >= 2.4.2` before ever invoking `opencode acp`. Returns `true` only when
 * every session was deleted or reported missing (never `-32601` Method not found).
 */
export async function deleteOpenCodeSessions(
  path: string,
  sessions: readonly string[],
  cwd: string,
  signal: AbortSignal,
  notedProcesses?: string,
): Promise<boolean> {
  if (sessions.length === 0) return true;
  const version = await opencodeVersion(path, signal);
  if (version.kind !== "ok") return false;
  const child = await processes.spawn(path, ["acp"], {
    cwd,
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
  const closed = new Promise((resolve) => child.once("close", resolve));
  const tree = wholeTree(child, closed, notedProcesses);
  let rpc: ReturnType<typeof acpWriter<boolean>> | null = null;
  let left = sessions.length;
  let all = true;
  const settled = (deleted: boolean) => {
    if (!deleted) all = false;
    left--;
    return left === 0 ? all : undefined;
  };
  return readJsonLines<boolean>(child, {
    agent: "OpenCode",
    signal,
    end: () => tree.end(),
    kept: keptBytes(1024 * 1024),
    lineMaxBytes: 8 * 1024 * 1024,
    begin(stdin) {
      rpc = acpWriter<boolean>(stdin);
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
          for (const sessionId of sessions) {
            writer.request("session/delete", { sessionId }, (deleted) =>
              settled(deleted.error === undefined || missingOpenCodeSession(deleted.error)),
            );
          }
          return undefined;
        },
      );
    },
    onMessage(message) {
      if ("method" in message && "id" in message) {
        rpc?.unsupported(message.id, text(message.method));
        return undefined;
      }
      return rpc?.answered(message)?.value;
    },
  });
}
