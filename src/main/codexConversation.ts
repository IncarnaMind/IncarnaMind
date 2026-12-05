/**
 * A request of a Note's conversation on the User's own Codex, with its own abilities (#3653): its
 * app-server (ADR-0026) in the conversation's own folder, signed in and set up as the User set it
 * up, IncarnaMind's server added beside the User's own. Each approval Codex asks for goes to the
 * User's card and back as they answer; each item it starts is a step; Stop ends it and everything
 * it started. Codex keeps the conversation as a thread of its own, by the id `kept` is told.
 */
import { realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Writable } from "node:stream";
import {
  type OwnAiAsk,
  type OwnAiEnd,
  type OwnAiFailure,
  type OwnAiLimit,
  type OwnAiModel,
  type OwnAiProgress,
  type OwnAiPrompt,
  resolveOwnAiPrompt,
} from "../core/adapters";
import { SERVER_KEY } from "../core/agents/clients";
import type { AgentLaunch, NoteAction, NoteAnswer } from "../core/api";
import {
  MAX_LINE_BYTES,
  object,
  type PersistentJsonProcess,
  processes,
  readJsonLines,
  wholeTree,
} from "./agentCommand";
import { TOOL_OUTPUT_TOKENS } from "./codex";
import { APP_SERVER_ARGS, appServerWriter, initializeParams } from "./codexAppServer";
import {
  type Asking,
  CODEX_CONVERSATION_ONLY_ITEM_TYPES,
  itemActionOf,
  questionOf,
  refusalOf,
} from "./codexAsks";
import { createCodexDeliveryTracker } from "./codexDelivery";
import { keptBytes, told } from "./keptBytes";
import { extractOwnAiLimit, mergeOwnAiLimit } from "./ownAiLimit";
import {
  agentSteering,
  codexHomeOf,
  kimiHomeOf,
  opencodeConfigFileOf,
  opencodeConfigOf,
  opencodeDataOf,
  opencodeDbOf,
  type Places,
  shortenPlaces,
} from "./ownPlaces";
import { createStreamedThinking } from "./streamedThinking";
import { toolOutput, withShortenedToolPaths } from "./toolOutput";

/**
 * IncarnaMind's server for the run, by a name no connection writes: Codex merges what the run
 * gives with the User's own table of that name, whose token, if IncarnaMind's connection wrote one,
 * would stand in for the run's grant. The connection's own is turned off for the run.
 */
const SERVER = "incarnamind_note";
/** As long as a Tool of IncarnaMind's may take; Codex's own default is a minute. */
const TOOL_TIMEOUT_SEC = 120;
/**
 * Codex 0.170.0 calls IncarnaMind's Tools from its `exec` scripts and keeps 10,000 tokens of all one
 * script prints unless the script's first line asks for more: ten Documents read at once reached
 * its model as a seventh (#3948). Called directly, the Tools would go one call at a time, as this
 * Codex asks its model for no parallel calls.
 */
const SCRIPT_OUTPUT = `Codex gives you at most 10,000 tokens of what one \`exec\` script prints and cuts the middle out of the rest, and a Tool result a script stores or picks lines from without printing never reaches you. When a script prints IncarnaMind's skill or what its Tools return, such as Documents read with \`read_passages\`, start it with \`// @exec: {"max_output_tokens": ${TOOL_OUTPUT_TOKENS}}\` and print every result whole: every part of every Document you read, before you write. If a script yields and you call \`wait\`, pass \`max_tokens: ${TOOL_OUTPUT_TOKENS}\` as well.`;
/**
 * How long one of Codex's own steps, or a compaction, keeps the run from counting as stalled when
 * its end never comes: as long as a run's compaction may take (src/main/ownAi.ts).
 */
const STEP_MS = 10 * 60_000;
const HEARD_EVERY_MS = 1_000;
/** Items whose start IncarnaMind keeps nothing of: a request's echo, its thinking, a compaction. */
const STARTS_KEPT_NOT = new Set(["userMessage", "reasoning", "contextCompaction"]);

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Why Codex says a request failed, as IncarnaMind words it; null for a reason it doesn't. */
function failureOf(error: unknown): OwnAiFailure | null {
  const info = object(error).codexErrorInfo;
  if (info === "unauthorized") return "signed-out";
  if (info === "usageLimitExceeded" || info === "sessionBudgetExceeded") return "plan-limit";
  if (info === "contextWindowExceeded") return "too-long";
  return null;
}

/**
 * Codex's approval policy as a mode: its name, "granular" for one set rule by rule; on its own
 * request, with no sandbox, "dangerFullAccess", since then nothing it does needs asking for.
 */
function modeOf(result: Record<string, unknown>): string | null {
  const policy = result.approvalPolicy;
  if (
    object(result.sandbox).type === "dangerFullAccess" &&
    (policy === "on-request" || policy === "on-failure")
  ) {
    return "dangerFullAccess";
  }
  // A reviewer of Codex's own decides in the User's place: nothing reaches them.
  if (
    policy !== "never" &&
    text(result.approvalsReviewer) !== "" &&
    result.approvalsReviewer !== "user"
  ) {
    return text(result.approvalsReviewer);
  }
  if (typeof policy === "string") return policy;
  return policy !== null && typeof policy === "object" ? (Object.keys(policy)[0] ?? null) : null;
}

/** The models Codex offers, as `model/list` gives them; its hidden ones aren't. */
function modelsOf(result: Record<string, unknown>): OwnAiModel[] {
  const data = Array.isArray(result.data) ? result.data.map(object) : [];
  return data.flatMap((each) => {
    const model = text(each.model);
    if (model === "" || each.hidden === true) return [];
    return [
      {
        value: model,
        resolvedModel: model,
        displayName: text(each.displayName) || model,
        description: text(each.description),
      },
    ];
  });
}

export interface CodexConversation {
  /** Where Codex is, as `findCodex` found it. */
  path: string;
  /** The conversation's own folder, made already. */
  cwd: string;
  /** Where the conversation's folder was kept before (#3959): a thread begun there is its own. */
  movedFrom?: readonly string[];
  server: AgentLaunch;
  tools: readonly string[] | "all";
  instructions: string;
  prompt: string;
  deliverPrompt?: () => string;
  /** The thread Codex keeps the conversation as, to continue; null for a new one. */
  thread: string | null;
  /** Told the thread's id once Codex opened it, before the prompt goes. */
  kept(threadId: string): Promise<void>;
  own: {
    ask(asked: OwnAiAsk, signal: AbortSignal): Promise<NoteAnswer>;
    meanwhile?(send: (id: string, prompt: OwnAiPrompt) => void): void;
  };
  model?: string;
  listModels?: boolean;
  progress?(step: OwnAiProgress): void;
  /** Reports whether the active Codex call path is verified to carry a larger part whole (#3948). */
  onPartDelivery?(verified: boolean): void;
  /** Called once all open Codex tool calls and yielded cells settle cleanly without truncation (#3948). */
  onDeliverySettled?(): void;
  /** Called if Codex truncates an `exec`, `wait`, or direct Tool output (#3948). */
  onOutputTruncated?(keptFraction?: number): void;
  /** Resets the per-request working-time budget at most once per user-sent message id (#3815). */
  resetTime?(id: string): void;
  started?(): void;
  signal: AbortSignal;
  /** User-initiated Stop signal, distinct from the run's working-time timeout signal. */
  stopSignal?: AbortSignal;
  /** Bounded grace window for protocol-native `turn/interrupt` before forcing tree termination. */
  stopGraceMs?: number;
  maxBytes: number;
  stallMs: number;
  /** Where what it starts is noted while it runs, for the next start to end after a crash. */
  processes?: string;
}

export interface CodexOpenThreadState {
  cwd: string;
  model: string;
  mode: string | null;
  sandboxed: boolean;
}

export interface CodexWarmServerHandle {
  readonly proc: PersistentJsonProcess;
  readonly rpc: ReturnType<typeof appServerWriter<OwnAiEnd>>;
  initialized: boolean;
  cachedModels: readonly OwnAiModel[] | null;
  readonly openThreads: Map<string, CodexOpenThreadState>;
  /** Set when the most recent turn settled cleanly via `turn/interrupt` within grace. */
  lastTurnGracefulStop?: boolean;
  close(): Promise<void>;
}

const DEFAULT_CODEX_STOP_GRACE_MS = 3_000;

/**
 * Runs the request until Codex's turn for it, and each one sent meanwhile, ends; aborting
 * `signal` ends it, and every process it started, at once. A thread to continue that Codex no
 * longer has ends "lost-conversation". When `warm` is provided, reuses the pooled `codex
 * app-server` and any already-open thread rather than spawning a fresh process.
 */
export async function runCodexConversation(
  run: CodexConversation,
  warm?: CodexWarmServerHandle,
): Promise<OwnAiEnd> {
  const { own } = run;
  const kept = keptBytes(run.maxBytes);
  const delivery = createCodexDeliveryTracker({
    server: SERVER,
    onVerified: (verified) => run.onPartDelivery?.(verified),
    onSettled: () => run.onDeliverySettled?.(),
    onTruncated: (keptFraction) => {
      console.warn(
        "Codex truncated an exec, wait, or Tool output; dropping this conversation to 32,000-byte parts.",
      );
      run.onOutputTruncated?.(keptFraction);
    },
  });
  const environment = await processes.environment();
  const places: Places = {
    folders: [run.cwd, await realpath(run.cwd).catch(() => run.cwd)],
    home: environment.HOME || "",
    codexHome: codexHomeOf(environment),
    opencodeConfig: opencodeConfigOf(environment),
    opencodeData: opencodeDataOf(environment),
    opencodeConfigFile: opencodeConfigFileOf(environment),
    opencodeDb: opencodeDbOf(environment),
    kimiHome: kimiHomeOf(environment),
  };
  const progress =
    run.progress &&
    told(kept, withShortenedToolPaths(run.progress, shortenPlaces(places), kept.max));
  const asking: Asking = {
    places,
    steering: agentSteering(places),
    files: (item) => fileItems.get(item),
    sandboxed: true,
  };
  let child: Awaited<ReturnType<typeof processes.spawn>> | null = null;
  let tree: ReturnType<typeof wholeTree> | null = null;
  if (!warm) {
    child = await processes.spawn(
      run.path,
      [...APP_SERVER_ARGS, "-c", "check_for_update_on_startup=false"],
      { cwd: run.cwd, env: { ...run.server.env }, processGroup: true },
    );
    const closed = new Promise((resolve) => child?.once("close", resolve));
    tree = wholeTree(child, closed, run.processes);
  }

  if (warm) warm.lastTurnGracefulStop = false;
  let rpc: ReturnType<typeof appServerWriter<OwnAiEnd>> | null = warm?.rpc ?? null;
  let threadId: string | null = null;
  let turnId: string | null = null;
  let turning = false;
  let first = true;
  // Requests sent meanwhile (#3765): steered into the turn going, or waiting for the next.
  const queued: { id: string; prompt: OwnAiPrompt }[] = [];
  const steered = new Map<string, OwnAiPrompt>();
  // Each user-sent message gets at most one byte-cap reset (#3815).
  const knownSent = new Set<string>();
  const bytesReset = new Set<string>();
  const claimBytesReset = (id: string): boolean => {
    if (!knownSent.has(id) || bytesReset.has(id)) return false;
    bytesReset.add(id);
    return true;
  };
  // Codex's own steps going, by their item's id, and its file changes, which its question names.
  const ownSteps = new Map<string, NoteAction>();
  const startedItems = new Set<string>();
  const fileItems = new Map<string, Record<string, unknown>>();
  // When each began: one whose end never comes stops keeping the run from stalling (STEP_MS).
  const going = new Map<string, number>();
  const openSubagents = new Set<string>();
  const openCommands = new Set<string>();
  const terminalSubagentKinds = new Set([
    "completed",
    "failed",
    "interrupted",
    "cancelled",
    "errored",
  ]);
  const questions = new Map<unknown, AbortController>();
  let compacting: number | null = null;
  // The User said no where Codex offers only "cancel", which ends its turn: the request is over.
  let cancelled = false;
  let failure: OwnAiFailure | null = null;
  let limitInfo: OwnAiLimit | undefined;
  let reply = "";
  // The words of each message as they come, by its item's id, until the message comes whole.
  const written = new Map<string, string>();
  const ourTools = new Map<string, string>();
  const wordsOf = (id: string) => `words ${id}`;
  let toldHeard = Number.NEGATIVE_INFINITY;
  const thinking = createStreamedThinking(progress);
  const rawThought = createStreamedThinking(progress);
  const rawReasoning = new Set<string>();
  const commandOutputs = new Map<string, string>();

  const config = {
    mcp_servers: {
      // Given a command, as a table of Codex's needs one, though it never starts.
      [SERVER_KEY]: { command: run.server.command, enabled: false },
      [SERVER]: {
        command: run.server.command,
        args: run.server.args,
        // The grant reaches the server from Codex's environment, by name.
        env_vars: Object.keys(run.server.env),
        ...(run.tools !== "all" && { enabled_tools: run.tools }),
        default_tools_approval_mode: "approve",
        tool_timeout_sec: TOOL_TIMEOUT_SEC,
      },
    },
    // A project AGENTS.md, as one written in the conversation's folder, steers none of its later
    // requests; Codex's own in its home still does (#3653).
    project_doc_max_bytes: 0,
    // The User's prompt history would keep the Note's words after the conversation is deleted.
    history: { persistence: "none" },
    // Memories Codex makes of a thread outlive the thread; the thread itself is kept out of them
    // too, for a Codex of the User's that has them on (`thread/memoryMode/set`).
    features: { memories: false },
    tool_output_token_limit: TOOL_OUTPUT_TOKENS,
  };

  const startTurn = (prompt: OwnAiPrompt, id: string | null) => {
    if (!rpc || threadId === null) return;
    if (first) run.started?.();
    first = false;
    turning = true;
    reply = "";
    openSubagents.clear();
    openCommands.clear();
    ourTools.clear();
    rpc.request(
      "turn/start",
      {
        threadId,
        input: [{ type: "text", text: resolveOwnAiPrompt(prompt) }],
        ...(id !== null && { clientUserMessageId: id }),
      },
      (message) => {
        const started = object(object(message.result).turn);
        if (message.error !== undefined || typeof started.id !== "string") {
          throw new Error("Codex didn't start its turn.");
        }
        turnId = started.id;
        flush();
        return undefined;
      },
    );
  };

  const steer = (id: string, prompt: OwnAiPrompt) => {
    if (!rpc || threadId === null || turnId === null) return;
    steered.set(id, prompt);
    rpc.request(
      "turn/steer",
      {
        threadId,
        input: [{ type: "text", text: resolveOwnAiPrompt(prompt) }],
        expectedTurnId: turnId,
        clientUserMessageId: id,
      },
      (message) => {
        // The turn ended as it was sent, or takes nothing more: it goes as the next one.
        if (message.error !== undefined && steered.delete(id)) queued.push({ id, prompt });
        return undefined;
      },
    );
  };
  /** Steers what waits into the turn going, oldest first, once there is one to steer into. */
  const flush = () => {
    if (!rpc || threadId === null || turnId === null || !turning || run.signal.aborted) return;
    for (const { id, prompt } of queued.splice(0)) steer(id, prompt);
  };
  // One line for every request sent meanwhile: a later one never goes ahead of one still waiting.
  const send = (id: string, prompt: OwnAiPrompt) => {
    if (run.signal.aborted) return;
    knownSent.add(id);
    queued.push({ id, prompt });
    flush();
  };

  /** A thread Codex couldn't resume or read: lost where Codex no longer has it. */
  const unopened = (error: unknown): OwnAiEnd => {
    if (missingThread(error, run.thread)) return { kind: "failed", reason: "lost-conversation" };
    console.warn("Codex couldn't open a conversation's thread:", text(object(error).message));
    return { kind: "failed", reason: "service" };
  };

  const opened = (message: Record<string, unknown>): OwnAiEnd | undefined => {
    const result = object(message.result);
    const id = object(result.thread).id;
    if (message.error !== undefined || typeof id !== "string" || id === "") {
      if (run.thread !== null) return unopened(message.error);
      throw new Error("Codex didn't start a thread.");
    }
    threadId = id;
    const sandbox = object(result.sandbox).type;
    asking.sandboxed = sandbox === "readOnly" || sandbox === "workspaceWrite";
    const mode = modeOf(result);
    if (mode) progress?.({ kind: "mode", mode });
    const model = text(result.model);
    if (model !== "") progress?.({ kind: "model", model });
    rpc?.request("thread/memoryMode/set", { threadId: id, mode: "disabled" }, (set) => {
      if (set.error !== undefined)
        throw new Error("Codex didn't keep the thread out of its memories.");
      warm?.openThreads.set(id, {
        cwd: run.cwd,
        model: model || (run.model ?? ""),
        mode,
        sandboxed: asking.sandboxed,
      });
      void run.kept(id).then(
        () => startTurn(run.deliverPrompt ?? run.prompt, null),
        (error: unknown) => {
          console.warn("Could not keep the id of Codex's thread:", error);
          if (warm) void warm.close();
          else tree?.end();
        },
      );
      return undefined;
    });
    return undefined;
  };

  const openThread = () => {
    if (!rpc) return;
    const writer = rpc;
    const params = {
      cwd: run.cwd,
      developerInstructions: `${run.instructions}\n\n${SCRIPT_OUTPUT}`,
      config,
      ...(run.model && { model: run.model }),
    };
    const thread = run.thread;
    if (thread === null) {
      writer.request("thread/start", { ...params, experimentalRawEvents: true }, opened);
      return;
    }
    const alreadyOpen = warm?.openThreads.get(thread);
    if (
      alreadyOpen &&
      alreadyOpen.cwd === run.cwd &&
      (!run.model || run.model === alreadyOpen.model)
    ) {
      threadId = thread;
      asking.sandboxed = alreadyOpen.sandboxed;
      if (alreadyOpen.mode) progress?.({ kind: "mode", mode: alreadyOpen.mode });
      if (alreadyOpen.model !== "") progress?.({ kind: "model", model: alreadyOpen.model });
      startTurn(run.prompt, null);
      return;
    }
    // The id comes from a file of IncarnaMind's: a thread of another folder is never resumed here.
    writer.request("thread/read", { threadId: thread }, (read) => {
      if (read.error !== undefined) return unopened(read.error);
      const cwd = text(object(object(read.result).thread).cwd);
      if (!ownFolder(cwd, [...places.folders, ...(run.movedFrom ?? [])])) {
        console.warn(
          "A conversation's thread in Codex was of another folder, so it wasn't resumed.",
        );
        return { kind: "failed", reason: "lost-conversation" };
      }
      writer.request("thread/resume", { threadId: thread, ...params }, opened);
      return undefined;
    });
  };

  const ask = (id: unknown, method: string, params: Record<string, unknown>) => {
    if (!rpc) return;
    const writer = rpc;
    if (gracefullyStopping) {
      const refusal = refusalOf(method, params);
      if (refusal) writer.respond(id, refusal);
      else writer.unsupported(id, method);
      return;
    }
    const meta = object(params._meta);
    if (
      method === "mcpServer/elicitation/request" &&
      params.serverName === SERVER &&
      meta.codex_approval_kind === "mcp_tool_call"
    ) {
      // IncarnaMind's own Tool: its grant decides what it may do.
      writer.respond(id, { action: "accept", content: {}, _meta: null });
      return;
    }
    const question = questionOf(method, params, asking);
    if (!question) {
      const refusal = refusalOf(method, params);
      if (refusal?.decision === "cancel") cancelled = true;
      if (refusal) writer.respond(id, refusal);
      else writer.unsupported(id, method);
      if (refusal) {
        const step = text(params.itemId) || String(id);
        const refusedOurTool = ourTools.get(step);
        if (refusedOurTool !== undefined) {
          ourTools.delete(step);
          progress?.({ kind: "tool", name: refusedOurTool, id: step, done: true, failed: true });
        } else {
          progress?.({
            kind: "own",
            id: step,
            action: ownSteps.get(step) ?? {
              kind: "other",
              value: text(meta.tool_name) || text(params.reason) || method,
            },
            state: "refused",
          });
        }
      }
      return;
    }
    const waiting = new AbortController();
    questions.set(id, waiting);
    const { answer, ...asked } = question;
    const finishRefusedOurTool = () => {
      const step = text(params.itemId);
      if (step === "") return;
      const toolName = ourTools.get(step);
      if (toolName === undefined) return;
      ourTools.delete(step);
      progress?.({ kind: "tool", name: toolName, id: step, done: true, failed: true });
    };
    own
      .ask(asked, waiting.signal)
      .then(
        (given) => {
          if (questions.get(id) === waiting && !waiting.signal.aborted) {
            if (given === "deny") finishRefusedOurTool();
            const answered = answer(given);
            if (answered.decision === "cancel") cancelled = true;
            writer.respond(id, answered);
          }
        },
        (error: unknown) => {
          // Withdrawn, or the run ended: Codex waits on nothing.
          if (questions.get(id) !== waiting || waiting.signal.aborted) return;
          console.warn(
            "A question of Codex's couldn't wait on the User, so it was refused:",
            error instanceof Error ? error.message : String(error),
          );
          finishRefusedOurTool();
          const refused = answer("deny");
          if (refused.decision === "cancel") cancelled = true;
          writer.respond(id, refused);
        },
      )
      .finally(() => {
        if (questions.get(id) === waiting) questions.delete(id);
      });
  };

  const itemKey = (item: Record<string, unknown>) => {
    const id = text(item.id);
    const type = text(item.type);
    if (id === "") return "";
    return type === "mcpToolCall"
      ? `${type}\u0000${text(item.server)}\u0000${id}`
      : `${type}\u0000${id}`;
  };

  const itemStarted = (item: Record<string, unknown>) => {
    const id = text(item.id);
    const key = itemKey(item);
    if (item.type === "userMessage") {
      const client = text(item.clientId);
      if (client === "") return;
      steered.delete(client);
      ourTools.clear();
      if (knownSent.has(client)) run.resetTime?.(client);
      progress?.({ kind: "taken", id: client });
      return;
    }
    if (item.type === "agentMessage") {
      thinking.finishOpen();
      rawThought.finishOpen();
      written.set(id, "");
      return;
    }
    if (item.type === "reasoning") {
      if (id !== "") thinking.start(id);
      return;
    }
    if (item.type === "contextCompaction") {
      thinking.finishOpen();
      rawThought.finishOpen();
      compacting = performance.now();
      progress?.({ kind: "compacting" });
      return;
    }
    if (item.type === "mcpToolCall" && item.server === SERVER) {
      thinking.finishOpen();
      rawThought.finishOpen();
      if (key !== "") startedItems.add(key);
      going.set(id, performance.now());
      const name = text(item.tool);
      if (id !== "" && name !== "") ourTools.set(id, name);
      progress?.({ kind: "tool", name, ...(id !== "" && { id }), input: object(item.arguments) });
      return;
    }
    if (item.type === "subAgentActivity") {
      if (key !== "") startedItems.add(key);
      progress?.({ kind: "outside" });
      const subId = text(item.agentThreadId) || id;
      if (subId !== "") {
        const kind = text(item.kind);
        if (kind === "started") openSubagents.add(subId);
        else if (terminalSubagentKinds.has(kind)) openSubagents.delete(subId);
      }
      return;
    }
    if (key !== "") startedItems.add(key);
    if (item.type === "commandExecution" && id !== "") {
      openCommands.add(id);
    }
    if (item.type === "fileChange") fileItems.set(id, item);
    const action = itemActionOf(item, places, asking.steering, SERVER);
    if (!action || id === "") {
      if (!CODEX_CONVERSATION_ONLY_ITEM_TYPES.has(text(item.type))) {
        progress?.({ kind: "outside" });
      }
      return;
    }
    thinking.finishOpen();
    rawThought.finishOpen();
    ownSteps.set(id, action);
    going.set(id, performance.now());
    progress?.({ kind: "own", id, action, state: "going" });
  };

  const itemCompleted = (item: Record<string, unknown>) => {
    const id = text(item.id);
    const key = itemKey(item);
    const wasStarted = key !== "" && startedItems.delete(key);
    if (item.type === "userMessage") return;
    if (item.type === "agentMessage") {
      written.delete(id);
      kept.hold(wordsOf(id), 0);
      const said = text(item.text);
      if (said.trim() === "") return;
      reply = said;
      progress?.({ kind: "said", text: said });
      return;
    }
    if (item.type === "reasoning") {
      const summary = Array.isArray(item.summary) ? item.summary.map(text).join("\n") : "";
      const content = Array.isArray(item.content) ? item.content.map(text).join("\n") : "";
      if (rawReasoning.delete(id)) rawThought.finish(id, content || summary);
      else thinking.finish(id, content || summary);
      return;
    }
    if (item.type === "contextCompaction") {
      compacting = null;
      progress?.({ kind: "compacted" });
      return;
    }
    if (item.type === "mcpToolCall" && item.server === SERVER) {
      going.delete(id);
      const recorded = id !== "" ? ourTools.get(id) : undefined;
      ourTools.delete(id);
      const name = text(item.tool) || recorded || "";
      if (name !== "" && (id === "" || recorded !== undefined)) {
        progress?.({
          kind: "tool",
          name,
          ...(id !== "" && { id }),
          done: true,
          ...(item.status === "failed" && { failed: true as const }),
        });
      }
      return;
    }
    if (item.type === "subAgentActivity") {
      if (!wasStarted) progress?.({ kind: "outside" });
      const subId = text(item.agentThreadId) || id;
      if (subId !== "") {
        const kind = text(item.kind);
        if (kind === "started") openSubagents.add(subId);
        else if (terminalSubagentKinds.has(kind)) openSubagents.delete(subId);
      }
      return;
    }
    if (item.type === "commandExecution" && id !== "") {
      if (item.status === "inProgress") openCommands.add(id);
      else openCommands.delete(id);
    }
    going.delete(id);
    fileItems.delete(id);
    const failed =
      item.status === "failed" ||
      item.status === "declined" ||
      (item.type === "commandExecution" &&
        typeof item.exitCode === "number" &&
        item.exitCode !== 0);
    const output = toolOutput(
      item.aggregatedOutput ??
        object(item.error).message ??
        object(item.result).content ??
        item.contentItems ??
        commandOutputs.get(id) ??
        (Array.isArray(item.changes)
          ? item.changes.map((change) => ({ text: object(change).diff }))
          : undefined),
    );
    commandOutputs.delete(id);
    const existing = ownSteps.get(id);
    if (existing) {
      ownSteps.delete(id);
      progress?.({
        kind: "own",
        id,
        action: existing,
        state: failed ? "failed" : "done",
        ...(output && { output }),
      });
      return;
    }
    if (wasStarted) return;
    const action = itemActionOf(item, places, asking.steering, SERVER);
    if (action && id !== "") {
      progress?.({
        kind: "own",
        id,
        action,
        state: failed ? "failed" : "done",
        ...(output && { output }),
      });
    } else if (!CODEX_CONVERSATION_ONLY_ITEM_TYPES.has(text(item.type))) {
      progress?.({ kind: "outside" });
    }
  };

  const hardStop = new AbortController();
  let gracefullyStopping = false;
  let gracefullyStopped = false;
  let stopGraceTimer: ReturnType<typeof setTimeout> | undefined;
  const clearStopGrace = () => {
    if (stopGraceTimer !== undefined) {
      clearTimeout(stopGraceTimer);
      stopGraceTimer = undefined;
    }
  };
  const abortReason = () =>
    run.signal.reason ?? new DOMException("The request was stopped.", "AbortError");
  const onRunAbort = () => {
    const isUserStop = run.stopSignal ? run.stopSignal.aborted : true;
    if (
      !warm ||
      !isUserStop ||
      !rpc ||
      threadId === null ||
      turnId === null ||
      !turning ||
      openSubagents.size > 0 ||
      openCommands.size > 0 ||
      !warm.proc.alive() ||
      gracefullyStopping
    ) {
      hardStop.abort(abortReason());
      return;
    }
    gracefullyStopping = true;
    queued.length = 0;
    steered.clear();
    for (const [qId, waiting] of questions) {
      waiting.abort();
      rpc.respond(qId, { decision: "cancel" });
    }
    questions.clear();
    const targetThread = threadId;
    const targetTurn = turnId;
    rpc.request("turn/interrupt", { threadId: targetThread, turnId: targetTurn }, (res) => {
      if (res.error !== undefined) {
        clearStopGrace();
        hardStop.abort(abortReason());
      }
      return undefined;
    });
    stopGraceTimer = setTimeout(() => {
      stopGraceTimer = undefined;
      hardStop.abort(abortReason());
    }, run.stopGraceMs ?? DEFAULT_CODEX_STOP_GRACE_MS);
  };
  if (warm) {
    if (run.signal.aborted) {
      hardStop.abort(abortReason());
    } else {
      run.signal.addEventListener("abort", onRunAbort, { once: true });
    }
  }

  const turnEnded = (turn: Record<string, unknown>): OwnAiEnd | undefined => {
    if (turnId !== null && turn.id !== turnId) return undefined;
    thinking.finishOpen();
    rawThought.finishOpen();
    rawReasoning.clear();
    commandOutputs.clear();
    delivery.onTurnReset();
    turning = false;
    turnId = null;
    const hadBackground = openSubagents.size > 0 || openCommands.size > 0;
    openSubagents.clear();
    openCommands.clear();
    ourTools.clear();
    if (gracefullyStopping) {
      clearStopGrace();
      gracefullyStopped = true;
      const cleanStatus = turn.status === "interrupted" || turn.status === "completed";
      if (warm && !hadBackground && cleanStatus) warm.lastTurnGracefulStop = true;
      return { kind: "failed", reason: "other" };
    }
    const failedReason =
      failureOf(turn.error) ?? failure ?? (turn.status === "failed" ? "service" : "other");
    const failedLimit =
      failedReason === "plan-limit"
        ? mergeOwnAiLimit(limitInfo, extractOwnAiLimit([turn.error]))
        : undefined;
    const end: OwnAiEnd =
      turn.status === "completed"
        ? {
            kind: "finished",
            reply,
            ...(hadBackground && { backgroundStopped: true }),
          }
        : turn.status === "interrupted" && cancelled
          ? { kind: "finished", reply, endedAtAsk: true }
          : {
              kind: "failed",
              reason: failedReason,
              ...(failedLimit && { limit: failedLimit }),
            };
    failure = null;
    limitInfo = undefined;
    cancelled = false;
    // Steered in as the turn ended, and never taken: it goes as the next turn.
    for (const [id, prompt] of steered) queued.push({ id, prompt });
    steered.clear();
    const next = queued.shift();
    if (!next) return end;
    run.resetTime?.(next.id);
    progress?.({ kind: "answered", end });
    if (claimBytesReset(next.id)) kept.reset();
    startTurn(next.prompt, next.id);
    return undefined;
  };

  const turnHandlers = {
    signal: warm ? hardStop.signal : run.signal,
    kept,
    lineMaxBytes: MAX_LINE_BYTES,
    // What IncarnaMind keeps whole of Codex's messages (#3955): a question of Codex's while it
    // waits, a step, a call or a file's change as it starts, and a whole message's words. The
    // words as they come count where they are kept, until their message comes whole. The rest is
    // read and let go: the thinking and output as they come, what a step or call returned, its
    // thinking whole, the turn's and the thread's notices, what answers IncarnaMind's own
    // requests, and another thread's items.
    counted: (message: Record<string, unknown>) => {
      const method = text(message.method);
      if (method !== "" && "id" in message) return true;
      const params = object(message.params);
      if (typeof params.threadId === "string" && params.threadId !== threadId) return false;
      const item = object(params.item);
      if (method === "item/started") return !STARTS_KEPT_NOT.has(text(item.type));
      return method === "item/completed" && item.type === "agentMessage";
    },
    startsRequest: (message: Record<string, unknown>) => {
      if (text(message.method) !== "item/started") return false;
      const params = object(message.params);
      if (threadId === null || params.threadId !== threadId) return false;
      const item = object(params.item);
      return item.type === "userMessage" && claimBytesReset(text(item.clientId));
    },
    stallMs: run.stallMs,
    // A question waits on the User for as long as they take; a command of its own, as a long
    // build, runs as long as Codex's own limit for it lets it.
    busy: () => {
      if (questions.size > 0) return true;
      const since = performance.now() - STEP_MS;
      return (
        (compacting !== null && compacting > since) || [...going.values()].some((at) => at > since)
      );
    },
    begin(stdin: Writable) {
      rpc = warm ? warm.rpc : appServerWriter<OwnAiEnd>(stdin);
      const writer = rpc;
      const afterInit = () => {
        if (!run.listModels) {
          openThread();
          return;
        }
        if (warm?.cachedModels && warm.cachedModels.length > 0) {
          progress?.({ kind: "models", models: [...warm.cachedModels] });
          openThread();
          return;
        }
        writer.request("model/list", { includeHidden: false }, (models) => {
          const listed = modelsOf(object(models.result));
          if (warm && listed.length > 0) warm.cachedModels = listed;
          if (listed.length > 0) progress?.({ kind: "models", models: listed });
          openThread();
          return undefined;
        });
      };
      if (warm?.initialized) {
        afterInit();
      } else {
        writer.request("initialize", initializeParams("incarnamind"), (message) => {
          if (message.error !== undefined) throw new Error("Codex didn't take the handshake.");
          writer.notify("initialized");
          if (warm) warm.initialized = true;
          afterInit();
          return undefined;
        });
      }
      own.meanwhile?.(send);
    },
    onMessage(message: Record<string, unknown>): OwnAiEnd | undefined {
      if (performance.now() - toldHeard >= HEARD_EVERY_MS) {
        toldHeard = performance.now();
        progress?.({ kind: "heard" });
      }
      const method = text(message.method);
      if (method !== "" && "id" in message) {
        ask(message.id, method, object(message.params));
        return undefined;
      }
      if (method === "") return rpc?.answered(message)?.value;
      const params = object(message.params);
      // A subagent's thread tells its turns and items on this connection too: they aren't the
      // request's, whose turn they would otherwise end or be steered into.
      const from = params.threadId;
      if (
        (method.startsWith("turn/") ||
          method.startsWith("item/") ||
          method === "rawResponseItem/completed") &&
        typeof from === "string" &&
        from !== threadId
      ) {
        return undefined;
      }
      if (method === "turn/started") {
        delivery.onTurnReset();
        const turn = object(params.turn);
        if (typeof turn.id === "string") turnId = turn.id;
        turning = true;
        flush();
        return undefined;
      }
      if (method === "turn/completed") return turnEnded(object(params.turn));
      if (method === "rawResponseItem/completed") {
        delivery.onRawResponseItem(object(params.item));
        return undefined;
      }
      if (method === "item/started") itemStarted(object(params.item));
      else if (method === "item/completed") itemCompleted(object(params.item));
      else if (method === "item/agentMessage/delta") {
        const id = text(params.itemId);
        const said = `${written.get(id) ?? ""}${text(params.delta)}`;
        written.set(id, said);
        kept.hold(wordsOf(id), Buffer.byteLength(said));
        if (said.trim() !== "") progress?.({ kind: "said", text: said });
      } else if (
        method === "item/reasoning/textDelta" ||
        method === "item/reasoning/summaryTextDelta"
      ) {
        const id = text(params.itemId);
        if (id === "") return undefined;
        if (method === "item/reasoning/textDelta") {
          if (!rawReasoning.has(id)) {
            rawReasoning.add(id);
            thinking.forget(id);
          }
          rawThought.append(id, text(params.delta));
        } else if (!rawReasoning.has(id)) {
          thinking.append(id, text(params.delta));
        }
      } else if (
        method === "item/commandExecution/outputDelta" ||
        method === "item/fileChange/outputDelta"
      ) {
        const id = text(params.itemId);
        if (id !== "") {
          commandOutputs.set(id, toolOutput((commandOutputs.get(id) ?? "") + text(params.delta)));
        }
      } else if (method === "serverRequest/resolved") {
        // Withdrawn: the turn it belonged to ended, as a Stop of Codex's own does.
        const id = params.requestId;
        questions.get(id)?.abort();
        questions.delete(id);
      } else if (method === "error") {
        const nextFailure = failureOf(params.error);
        failure = nextFailure ?? failure;
        if (nextFailure === "plan-limit" || failure === "plan-limit") {
          limitInfo = mergeOwnAiLimit(limitInfo, extractOwnAiLimit([params.error, params]));
        }
      }
      return undefined;
    },
  };

  try {
    if (warm) {
      const end = await warm.proc.runTurn<OwnAiEnd>(turnHandlers);
      if (gracefullyStopped) throw abortReason();
      return end;
    }
    if (!child || !tree) throw new Error("Codex process was not started.");
    return await readJsonLines<OwnAiEnd>(child, {
      agent: "Codex",
      end: tree.end,
      ...turnHandlers,
    });
  } finally {
    clearStopGrace();
    if (warm) run.signal.removeEventListener("abort", onRunAbort);
    for (const waiting of questions.values()) waiting.abort();
    questions.clear();
    thinking.finishOpen();
    rawThought.finishOpen();
  }
}

/**
 * Whether Codex answered that it has no thread `id`, as Codex 0.170 words it: "no rollout found"
 * to `thread/resume` and `thread/delete`, "thread not loaded" to `thread/read`. Any other error,
 * an unknown method's (-32601) among them, says nothing of the thread.
 */
export function missingThread(error: unknown, id: string | null): boolean {
  const { code, message } = object(error);
  return (
    id !== null &&
    code === -32600 &&
    (message === `no rollout found for thread id ${id}` || message === `thread not loaded: ${id}`)
  );
}

/** Whether a thread's folder, as Codex keeps it, is the conversation's own. */
const ownFolder = (cwd: string, folders: readonly string[]) =>
  cwd !== "" && folders.some((folder) => resolve(folder) === resolve(cwd));

/**
 * Deletes the threads Codex keeps a conversation as, by their ids, through its app-server: true
 * when Codex deleted each, or had none of them. A thread Codex keeps of another folder than the
 * conversation's `folders` is never deleted: it isn't the conversation's.
 */
export async function deleteCodexThreads(
  path: string,
  threads: readonly string[],
  folders: readonly string[],
  signal: AbortSignal,
): Promise<boolean> {
  if (threads.length === 0) return true;
  const child = await processes.spawn(
    path,
    [...APP_SERVER_ARGS, "-c", "check_for_update_on_startup=false"],
    { cwd: dirname(folders[0] ?? ""), processGroup: true },
  );
  let rpc: ReturnType<typeof appServerWriter<boolean>> | null = null;
  let left = threads.length;
  let all = true;
  const settled = (deleted: boolean) => {
    if (!deleted) all = false;
    left--;
    return left === 0 ? all : undefined;
  };
  return readJsonLines<boolean>(child, {
    agent: "Codex",
    signal,
    kept: keptBytes(1024 * 1024),
    lineMaxBytes: 8 * 1024 * 1024,
    begin(stdin) {
      rpc = appServerWriter<boolean>(stdin);
      const writer = rpc;
      writer.request("initialize", initializeParams("incarnamind"), (message) => {
        if (message.error !== undefined) throw new Error("Codex didn't take the handshake.");
        writer.notify("initialized");
        for (const threadId of threads) {
          writer.request("thread/read", { threadId }, (read) => {
            if (read.error !== undefined) return settled(missingThread(read.error, threadId));
            const cwd = text(object(object(read.result).thread).cwd);
            if (!ownFolder(cwd, folders)) {
              console.warn(
                "A conversation's thread in Codex was of another folder, so it was kept.",
              );
              return settled(true);
            }
            writer.request("thread/delete", { threadId }, (deleted) =>
              settled(deleted.error === undefined || missingThread(deleted.error, threadId)),
            );
            return undefined;
          });
        }
        return undefined;
      });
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
