/**
 * One turn of the User's own Claude Code command line, started by IncarnaMind (ADR-0032): for
 * Meetings' requests, with no tools at all, and for a check the User pressed, with IncarnaMind's
 * server and the Tools it may call. The `claude` the login shell finds runs in a folder of its own,
 * with none of its built-in tools, hooks, connectors, slash commands, CLAUDE.md files or memory;
 * anything not allowed is denied, never asked. A turn of a Note's conversation keeps Claude Code's
 * own abilities instead, on the User's own settings, and asks its host what they say to ask (#3653).
 */
import type { ChildProcess } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { type OwnAiPrompt, resolveOwnAiPrompt } from "../core/adapters";
import { MAX_LINE_BYTES, object, processes, readJsonLines, wholeTree } from "./agentCommand";
import { STEERING_HOOK, STEERING_HOOKS, steeringAnswer } from "./claudeCodeAsks";
import { entryBytes, type KeptBytes } from "./keptBytes";
import type { Places } from "./ownPlaces";

export interface ClaudeCodeTurn {
  /** The command: `claude`, unless a test build gives another. */
  command?: string;
  /** The folder the turn runs in. */
  cwd: string;
  /** A private folder of the turn's own, which its caller removes: the system prompt is written there. */
  scratch: string;
  systemPrompt: string;
  prompt: string;
  deliverPrompt?: () => string;
  signal: AbortSignal;
  /** What IncarnaMind keeps of the turn (`keptOfClaudeCode`, and the pieces counted where kept); past its most, it is stopped. */
  kept: KeptBytes;
  /**
   * IncarnaMind's server, as a file of MCP settings only the User's account can read, and the
   * Tools of it the turn may call (all of them: "all"); none: no tools at all.
   */
  server?: { configFile: string; name: string; tools: readonly string[] | "all" };
  /**
   * The conversation Claude Code keeps, started with this id or continued; none: it keeps nothing,
   * as a check and Meetings' requests do.
   */
  session?: { id: string; resume: boolean };
  /**
   * Claude Code keeps its own tools, servers, skills, hooks, CLAUDE.md files and memory, on the
   * User's own settings, with IncarnaMind's server beside them and IncarnaMind's instructions
   * added to its own (#3653). Each permission question it asks comes to `asked`, with `reply` to
   * answer it while the turn goes; `withdrawn` hears one it took back. Its `initialize` answer
   * comes to `onModels`. Absent: the sealed turn above.
   */
  own?: {
    asked(
      id: string,
      request: Record<string, unknown>,
      reply: (answer: Record<string, unknown>) => void,
    ): void;
    withdrawn(id: string): void;
    /** The conversation's folder and the User's homes, which IncarnaMind's own hook reads by. */
    places(): Places;
    /** Where what the turn starts is noted while it runs, for the next start to end after a crash. */
    processes?: string;
    /** How long Claude Code may take to answer `initialize`, before which nothing is sent. */
    initializeMs: number;
    /**
     * How long, with nothing left in the background, a turn waits for Claude Code to take up a
     * finished task's result it hasn't answered, before it ends with the last result (#3897).
     */
    settleMs: number;
    /**
     * The permission mode chosen by IncarnaMind's input for the conversation (#3765): the turn
     * starts in `start`, by `--permission-mode`, and each mode given to `hear`'s listener once the
     * prompt has gone is asked of Claude Code at once; one it refuses goes to `refused`, with its
     * own code for why. Nothing is written to the User's settings.
     */
    modes?: {
      start?: string;
      hear(listener: (mode: string) => void): () => void;
      refused(mode: string, reason: string): void;
    };
    /**
     * Hands the turn how to send Claude Code, after the prompt, each request the User sends while
     * it goes (#3765). `taken` hears each, by its id, as Claude Code echoes it back on taking it;
     * `answered`, each result that ends a request before the last.
     */
    meanwhile?(send: (id: string, prompt: OwnAiPrompt) => void): void;
    taken?(id: string): void;
    answered?(result: Record<string, unknown>, nextId?: string): void;
    /**
     * A result the turn reads on past while work it put in the background still runs (#3903):
     * the words of the request so far, as it would end with them now.
     */
    readOn?(result: Record<string, unknown>): void;
  };
  /** A model alias or name Claude Code offers; absent: its own default. */
  model?: string;
  /** Each message before the result, from the first; one that throws stops the turn. */
  onMessage?(message: Record<string, unknown>): void;
  /**
   * Asks Claude Code, before the prompt goes, which models it offers (its `initialize` answer, no
   * model call), and hears that answer once the isolation check has passed.
   */
  onModels?(answer: Record<string, unknown>): void;
  /** The stream carries the words and each Tool call as they come (`stream_event` messages). */
  partial?: boolean;
  /**
   * How long Claude Code may send nothing before the turn is stopped as stalled. A turn that
   * still works never stays quiet that long: it sends a tick while it thinks, and with `partial`
   * its words as it writes them.
   */
  stallMs?: number;
  /** Whether a message shows the turn getting somewhere, as `stallMs` counts; absent: every one. */
  progressed?(message: Record<string, unknown>): boolean;
  /**
   * Whether it waits, without a word meanwhile, on a Tool of IncarnaMind's own, on the User, or on
   * a tool of its own at work: that time doesn't count towards `stallMs`.
   */
  busy?(): boolean;
}

export const SYSTEM_PROMPT_FILE = "system-prompt.txt";

export function buildClaudeCodeArgs(turn: ClaudeCodeTurn): string[] {
  const { server } = turn;
  const kept = [
    ...(turn.model ? ["--model", turn.model] : []),
    ...(turn.session
      ? [turn.session.resume ? "--resume" : "--session-id", turn.session.id]
      : ["--no-session-persistence"]),
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    ...(turn.partial ? ["--include-partial-messages"] : []),
  ];
  if (turn.own && server) {
    // No settings or setting sources of IncarnaMind's: the User's own apply, and their own
    // permission mode unless they chose one by the input for this conversation (#3765).
    const mode = turn.own.modes?.start;
    return [
      "-p",
      "--mcp-config",
      server.configFile,
      "--allowedTools",
      `mcp__${server.name}`,
      // Its card is choices to pick, which the question card here can't show (#3947): without
      // it the AI asks in its reply.
      "--disallowedTools",
      "AskUserQuestion",
      "--permission-prompt-tool",
      "stdio",
      ...(mode ? ["--permission-mode", mode] : []),
      // Claude Code then echoes each message as it takes it: the one sign that a request sent
      // meanwhile was taken.
      "--replay-user-messages",
      ...kept,
      // Added to Claude Code's own system prompt, which its tools need, and from a file, as below.
      "--append-system-prompt-file",
      join(turn.scratch, SYSTEM_PROMPT_FILE),
    ];
  }
  return [
    "-p",
    // Safe mode drops every MCP server, the one given on the command line too.
    ...(server ? [] : ["--safe-mode"]),
    "--restricted",
    "--tools",
    "",
    "--strict-mcp-config",
    "--mcp-config",
    server?.configFile ?? '{"mcpServers":{}}',
    ...(server
      ? [
          "--allowedTools",
          server.tools === "all"
            ? `mcp__${server.name}`
            : server.tools.map((tool) => `mcp__${server.name}__${tool}`).join(","),
        ]
      : []),
    "--disable-slash-commands",
    "--permission-mode",
    "dontAsk",
    ...kept,
    "--settings",
    '{"disableAllHooks":true,"disableClaudeAiConnectors":true}',
    // On Windows an npm-installed `claude.cmd` runs through cmd.exe, where a line break in an
    // argument ends the command: the prompt goes on stdin and the system prompt in a file.
    "--system-prompt-file",
    join(turn.scratch, SYSTEM_PROMPT_FILE),
  ];
}

export function claudeCodeEnvOf(
  turn: Pick<ClaudeCodeTurn, "own" | "partial">,
): Record<string, string> {
  return {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ...(!turn.own && {
      ENABLE_CLAUDEAI_MCP_SERVERS: "false",
      // The User's CLAUDE.md files and Claude Code's memory are not IncarnaMind's to give the turn.
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    }),
    // A Tool input streams as it is written, so a run writing a long one isn't quiet meanwhile.
    ...(turn.partial && { CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING: "1" }),
  };
}

/** Starts the turn and resolves with its result message, a successful one or not. */
export async function runClaudeCodeTurn(turn: ClaudeCodeTurn): Promise<Record<string, unknown>> {
  await writeFile(join(turn.scratch, SYSTEM_PROMPT_FILE), turn.systemPrompt, { mode: 0o600 });
  const child = await processes.spawn(turn.command ?? "claude", buildClaudeCodeArgs(turn), {
    cwd: turn.cwd,
    env: claudeCodeEnvOf(turn),
    processGroup: true,
  });
  return turn.own ? readOwnTurn(child, turn, turn.own) : readTurn(child, turn);
}

/**
 * Whether IncarnaMind keeps a message of Claude Code's whole (#3955): its words and calls, a
 * result, and a question for the User, which waits to be answered. Of the rest, what it keeps
 * counts where it is kept: the words as they come, as the steps they make; a call's input as it
 * streams, until its whole message comes; and the id of each task it puts in the background. The
 * rest is read and let go: the thinking as it comes (a few thousand characters of it stay, for the
 * line that shows it), its thinking alone, the thinking ticks, what it says as it starts (only a
 * few facts of it stay), its status, a Tool's result and the pictures in it, the hook and cancel
 * messages it answers or reads, and the echo of what was sent.
 */
export const keptOfClaudeCode = (message: Record<string, unknown>): boolean => {
  if (message.type === "result") return true;
  if (message.type === "control_request") return object(message.request).subtype === "can_use_tool";
  if (message.type !== "assistant") return false;
  const content = object(message.message).content;
  return (
    !Array.isArray(content) ||
    content.some((part) => {
      const type = object(part).type;
      return type !== "thinking" && type !== "redacted_thinking";
    })
  );
};

function readTurn(child: ChildProcess, turn: ClaudeCodeTurn) {
  const { signal } = turn;
  let sent = false;
  let models: Record<string, unknown> | null = null;
  const hearModels = () => {
    if (!sent || !models) return;
    turn.onModels?.(models);
    models = null;
  };
  return readJsonLines(child, {
    agent: "Claude Code",
    signal,
    kept: turn.kept,
    lineMaxBytes: turn.partial ? MAX_LINE_BYTES : turn.kept.max,
    counted: keptOfClaudeCode,
    ...(turn.stallMs !== undefined && { stallMs: turn.stallMs }),
    ...(turn.progressed && { progressed: turn.progressed }),
    ...(turn.busy && { busy: turn.busy }),
    begin(stdin) {
      stdin.write(
        `${JSON.stringify({ type: "control_request", request_id: "settings", request: { subtype: "get_settings" } })}\n`,
      );
      if (turn.onModels) {
        stdin.write(
          `${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`,
        );
      }
    },
    onMessage(msg, stdin) {
      if (msg.type === "control_response" && object(msg.response).request_id === "models") {
        models = object(object(msg.response).response);
        hearModels();
        return undefined;
      }
      if (msg.type === "control_response" && !sent) {
        const control = object(msg.response);
        const settings = object(control.response);
        const effective = object(settings.effective);
        // Managed hooks and managed plugins can override the flags and receive what is sent.
        if (
          control.subtype !== "success" ||
          control.request_id !== "settings" ||
          effective.disableAllHooks !== true ||
          !Array.isArray(settings.sources) ||
          [effective, ...settings.sources.map((source) => object(object(source).settings))].some(
            (value) =>
              Object.keys(object(value.hooks)).length > 0 ||
              Object.values(object(value.enabledPlugins)).some(Boolean),
          )
        )
          throw new ClaudeCodeIsolationError();
        signal.throwIfAborted();
        sent = true;
        stdin.end(
          `${JSON.stringify({ type: "user", message: { role: "user", content: turn.prompt } })}\n`,
        );
        hearModels();
        return undefined;
      }
      // A result ends this turn even when the CLI keeps its stream open. Before the prompt went,
      // Claude Code ended at its start (a conversation it doesn't have, say): nothing of the
      // request was sent, and its result says why.
      if (msg.type === "result") return msg;
      turn.onMessage?.(msg);
      return undefined;
    },
  });
}

const write = (stdin: Writable, message: Record<string, unknown>) => {
  if (stdin.writable) stdin.write(`${JSON.stringify(message)}\n`);
};

/** Claude Code didn't take the `initialize` that registers IncarnaMind's hook: nothing was sent. */
export class ClaudeCodeHookError extends Error {
  constructor() {
    super("Claude Code didn't take IncarnaMind's hook, so the request wasn't sent.");
    this.name = "ClaudeCodeHookError";
  }
}

/**
 * A turn that read on past a result ended otherwise than with a later one (#3897): `result` holds
 * the words read so far, and `running` says whether work in the background was still running.
 */
export class ClaudeCodeReadOnError extends Error {
  constructor(
    readonly result: Record<string, unknown>,
    readonly running: boolean,
    options: { cause: unknown },
  ) {
    super("Claude Code's turn ended after a result it read on past.", options);
    this.name = "ClaudeCodeReadOnError";
  }
}

export const claudeUserMessage = (content: string) => ({
  type: "user",
  message: { role: "user", content },
  parent_tool_use_id: null,
  session_id: "",
});

/**
 * What Claude Code 2.1.332 says of the work it puts in the background (#3897): `task_started` with
 * `is_backgrounded` for a helper agent or a command it started so, `background_tasks_changed` with
 * every task running now, and `task_notification` once one has ended. It answers an ended task's
 * result in a turn of its own in the same process, begun by `system/init`, or in the turn going,
 * where it comes in as a replayed message; either way with that task's run as the `origin`. A task
 * it stopped itself is never answered. Two tasks that end together are both told before it takes
 * either up: it answers the first with an empty result, then both in one turn, named for the second.
 */
export function backgroundWork(kept: KeptBytes) {
  const running = new Set<string>();
  const started = new Set<string>();
  // Each ended task's run not yet answered, and those brought into the turn going.
  const unanswered = new Set<string>();
  let replayed = new Set<string>();
  // Kept from messages that don't count whole: each id counts as it is kept (#3955).
  const keep = (into: Set<string>, id: string) => {
    if (into.has(id)) return;
    into.add(id);
    kept.add(id);
  };
  const runOf = (origin: Record<string, unknown>) =>
    origin.kind === "task-notification" && typeof origin.runId === "string" ? origin.runId : null;
  return {
    hear(msg: Record<string, unknown>) {
      if (msg.type !== "system") return;
      if (msg.subtype === "background_tasks_changed" && Array.isArray(msg.tasks)) {
        running.clear();
        let bytes = 0;
        for (const task of msg.tasks.map(object)) {
          if (typeof task.task_id !== "string" || running.has(task.task_id)) continue;
          running.add(task.task_id);
          bytes += entryBytes(task.task_id);
        }
        kept.hold("background tasks", bytes);
      } else if (
        msg.subtype === "task_started" &&
        msg.is_backgrounded === true &&
        msg.owned_by_subagent !== true &&
        typeof msg.task_id === "string"
      ) {
        keep(started, msg.task_id);
      } else if (
        msg.subtype === "task_notification" &&
        typeof msg.task_id === "string" &&
        started.has(msg.task_id) &&
        typeof msg.run_id === "string" &&
        msg.status !== "stopped"
      ) {
        keep(unanswered, msg.run_id);
      } else if (msg.subtype === "init") {
        replayed = new Set();
      }
    },
    /** A replayed message that brings an ended task's result into the turn going. */
    taken(origin: Record<string, unknown>) {
      const run = runOf(origin);
      if (run !== null) keep(replayed, run);
    },
    /** A result answers the run it names, and those brought into its turn. */
    answered(origin: Record<string, unknown>) {
      const run = runOf(origin);
      if (run !== null) unanswered.delete(run);
      for (const each of replayed) unanswered.delete(each);
      replayed = new Set();
    },
    running: () => running.size > 0,
    /** Whether a result is still to come for what it started: one runs, or one ended unanswered. */
    goesOn: () => running.size > 0 || unanswered.size > 0,
  };
}

/**
 * A turn with Claude Code's own abilities (#3653): its `initialize`, which registers IncarnaMind's
 * hook, goes first, and the prompt only once Claude Code has taken it; the input stays open until
 * the result, since each permission question is answered there. A question of another kind than a
 * tool's gets an error, so it never waits on a host that can't answer it. A request sent meanwhile
 * goes in after the prompt, and a result while one is still to be taken doesn't end the turn:
 * Claude Code runs it next in the same process (#3765). Nor does a result while work it put in the
 * background is still to be answered: the turn ends at the result after the last of it, its reply
 * the words of each result since (#3897). It ends with everything it started.
 */
function readOwnTurn(
  child: ChildProcess,
  turn: ClaudeCodeTurn,
  own: NonNullable<ClaudeCodeTurn["own"]>,
) {
  const closed = new Promise((resolve) => child.once("close", resolve));
  const tree = wholeTree(child, closed, own.processes);
  let prompted = false;
  let input: Writable | null = null;
  // Sent before the prompt could go, then sent and not yet echoed, oldest first; the first echo
  // is the prompt's own.
  const held: { id: string; prompt: OwnAiPrompt }[] = [];
  const untaken: string[] = [];
  let promptTaken = false;
  const send = (id: string, prompt: OwnAiPrompt) => {
    if (!prompted || !input) {
      held.push({ id, prompt });
      return;
    }
    write(input, claudeUserMessage(resolveOwnAiPrompt(prompt)));
    untaken.push(id);
  };
  // Nothing goes before Claude Code takes the hook, so a wait on it ends well before the stall.
  const unanswered = new AbortController();
  const waiting = setTimeout(() => unanswered.abort(), own.initializeMs);
  // Each mode asked of Claude Code while the turn runs, by its request's id (#3765).
  const modesAsked = new Map<string, string>();
  let stopHearing = () => {};
  const background = backgroundWork(turn.kept);
  // The words of each result the turn read on past, and the last such result, which the turn
  // ends with if Claude Code never takes up an ended task's result.
  let replied: string[] = [];
  let last: Record<string, unknown> | null = null;
  // That last result kept through a turn of Claude Code's own, until a request is answered with it.
  let kept: Record<string, unknown> | null = null;
  let waitedBackground = false;
  let repliedAfterBackground = false;
  const settled = new AbortController();
  let settling: ReturnType<typeof setTimeout> | undefined;
  // Read on past a result with nothing running in the background, the turn ends with that result
  // unless Claude Code begins a turn of its own a little later: one it answers more than one
  // ended task in names only one of them.
  const settleLater = () => {
    if (last === null || settling !== undefined || background.running()) return;
    settling = setTimeout(() => {
      settling = undefined;
      if (!background.running()) settled.abort();
    }, own.settleMs);
  };
  // Each user-sent message gets at most one byte-cap reset and one ahead-of-echo answer transition (#3815).
  const bytesReset = new Set<string>();
  const answeredAhead = new Set<string>();
  const claimBytesReset = (id: string | undefined): boolean => {
    if (id === undefined || bytesReset.has(id)) return false;
    bytesReset.add(id);
    return true;
  };
  return readJsonLines(child, {
    agent: "Claude Code",
    signal: AbortSignal.any([turn.signal, unanswered.signal, settled.signal]),
    end: tree.end,
    kept: turn.kept,
    lineMaxBytes: turn.partial ? MAX_LINE_BYTES : turn.kept.max,
    counted: keptOfClaudeCode,
    startsRequest: (msg) =>
      msg.type === "user" &&
      msg.isReplay === true &&
      object(msg.origin).kind !== "task-notification" &&
      promptTaken &&
      claimBytesReset(untaken[0]),
    ...(turn.stallMs !== undefined && { stallMs: turn.stallMs }),
    ...(turn.progressed && { progressed: turn.progressed }),
    // A command in the background can run for minutes without a word.
    busy: () => background.running() || (turn.busy?.() ?? false),
    begin(stdin) {
      input = stdin;
      write(stdin, {
        type: "control_request",
        request_id: "models",
        request: { subtype: "initialize", hooks: STEERING_HOOKS },
      });
      own.meanwhile?.(send);
    },
    onMessage(msg, stdin) {
      if (msg.type === "control_response") {
        const control = object(msg.response);
        if (control.request_id === "models" && !prompted) {
          const answer = object(control.response);
          // Without its hook a steering file would be written unasked: the prompt never goes. Claude
          // Code says it registered the hook, and that a failed answer blocks; one too old to know
          // either answers without saying so, as its own SDK reads it.
          if (
            control.subtype !== "success" ||
            answer.hooks_applied !== true ||
            answer.hook_on_failure_supported !== true
          )
            throw new ClaudeCodeHookError();
          turn.onModels?.(answer);
          turn.signal.throwIfAborted();
          write(stdin, {
            type: "control_request",
            request_id: "own-settings",
            request: { subtype: "get_settings" },
          });
          return undefined;
        }
        if (control.request_id === "own-settings" && !prompted) {
          clearTimeout(waiting);
          turn.signal.throwIfAborted();
          // Its thinking in words, summarized, for the line above the Note's input (#3677), unless
          // the User's own showThinkingSummaries says no: in a run like this one Claude Code takes
          // the request over the setting, and one that can't say leaves it unasked.
          const effective = object(object(control.response).effective);
          if (control.subtype === "success" && effective.showThinkingSummaries !== false) {
            write(stdin, {
              type: "control_request",
              request_id: "thinking",
              request: { subtype: "set_max_thinking_tokens", thinking_display: "summarized" },
            });
          }
          prompted = true;
          write(stdin, claudeUserMessage(turn.deliverPrompt ? turn.deliverPrompt() : turn.prompt));
          for (const each of held.splice(0)) send(each.id, each.prompt);
          if (own.modes) {
            stopHearing = own.modes.hear((mode) => {
              const id = `mode-${modesAsked.size + 1}`;
              modesAsked.set(id, mode);
              write(stdin, {
                type: "control_request",
                request_id: id,
                request: { subtype: "set_permission_mode", mode },
              });
            });
          }
          return undefined;
        }
        const asked = typeof control.request_id === "string" && modesAsked.get(control.request_id);
        if (asked && control.subtype === "error") {
          // Its error names why, by one of its own codes: auto mode off in the User's settings, say.
          const said = typeof control.error === "string" ? control.error : "";
          own.modes?.refused(asked, MODE_REFUSALS.find((code) => said.includes(code)) ?? "other");
        }
        return undefined;
      }
      if (msg.type === "user" && msg.isReplay === true) {
        if (object(msg.origin).kind === "task-notification") {
          background.taken(object(msg.origin));
          return undefined;
        }
        if (!promptTaken) promptTaken = true;
        else {
          const id = untaken.shift();
          if (id === undefined) return undefined;
          // A result read on past before this message was sent is the answer to the request before it.
          if (kept !== null) {
            own.answered?.(kept, id);
            kept = null;
            replied = [];
            last = null;
            waitedBackground = false;
            repliedAfterBackground = false;
            clearTimeout(settling);
            settling = undefined;
          }
          own.taken?.(id);
        }
        return undefined;
      }
      if (msg.type === "control_request") {
        const id = typeof msg.request_id === "string" ? msg.request_id : "";
        const request = object(msg.request);
        if (request.subtype === "hook_callback" && request.callback_id === STEERING_HOOK) {
          write(stdin, {
            type: "control_response",
            response: {
              subtype: "success",
              request_id: id,
              response: steeringAnswer(object(request.input), own.places()),
            },
          });
        } else if (request.subtype === "can_use_tool" && id !== "") {
          own.asked(id, request, (answer) =>
            write(stdin, {
              type: "control_response",
              response: { subtype: "success", request_id: id, response: answer },
            }),
          );
        } else {
          write(stdin, {
            type: "control_response",
            response: {
              subtype: "error",
              request_id: id,
              error: "IncarnaMind doesn't answer this.",
            },
          });
        }
        return undefined;
      }
      if (msg.type === "control_cancel_request") {
        if (typeof msg.request_id === "string") own.withdrawn(msg.request_id);
        return undefined;
      }
      background.hear(msg);
      if (msg.type === "system" && msg.subtype === "init") {
        // A turn of Claude Code's own begins: its result is the one to end with.
        last = null;
        clearTimeout(settling);
        settling = undefined;
      } else if (msg.type === "system") settleLater();
      else if (msg.type !== "result") {
        // Words or a tool's result, of a turn begun without an init line or of a helper's: the
        // wait starts again at the next system line.
        clearTimeout(settling);
        settling = undefined;
      }
      if (msg.type === "result") {
        const origin = object(msg.origin);
        // Before the prompt was taken, a resumed conversation answers what an earlier turn left
        // ended in the background, with no words: not this request's answer.
        if (!promptTaken && origin.kind === "task-notification") return undefined;
        // One before the prompt was taken otherwise (a conversation it doesn't have) ends it all.
        if (!promptTaken) return msg;
        background.answered(origin);
        // An error's words ("API Error: …") are no reply; after one read on past, the turn ends
        // with the words read so far, marked as having failed after them (#3955).
        const failed = msg.subtype !== "success" || msg.is_error === true;
        const words = !failed && typeof msg.result === "string" ? msg.result.trim() : "";
        if (waitedBackground && !background.running() && words !== "") {
          repliedAfterBackground = true;
        }
        const replies = [...replied, words].filter(Boolean);
        const whole =
          failed && kept !== null
            ? { ...kept, failedAfter: true }
            : { ...msg, result: replies.join("\n\n"), replies };
        // With a request still to be taken, a non-notification result ends the one before once so
        // Claude Code runs it next; a task-notification result or a later result after a missed echo
        // never re-answers or resets limits (#3815).
        if (untaken.length > 0) {
          const nextId = untaken[0];
          if (origin.kind !== "task-notification") {
            if (nextId !== undefined && !answeredAhead.has(nextId)) {
              answeredAhead.add(nextId);
              replied = [];
              kept = null;
              waitedBackground = false;
              repliedAfterBackground = false;
              own.answered?.(whole, nextId);
              if (claimBytesReset(nextId)) turn.kept.reset();
            }
            return undefined;
          }
          if (kept !== null) {
            if (words !== "") replied.push(words);
            last = whole;
            kept = whole;
          }
          return undefined;
        }
        if (!background.goesOn()) {
          return waitedBackground && !repliedAfterBackground
            ? { ...whole, backgroundNoReply: true }
            : whole;
        }
        waitedBackground = true;
        if (words !== "") replied.push(words);
        last = whole;
        kept = whole;
        clearTimeout(settling);
        settling = undefined;
        settleLater();
        if (background.running()) own.readOn?.(whole);
        return undefined;
      }
      turn.onMessage?.(msg);
      return undefined;
    },
  })
    .catch((error: unknown) => {
      // The settle's own end, not one that fired while the turn wound down after another error.
      if (settled.signal.aborted && error === settled.signal.reason && last && !turn.signal.aborted)
        return waitedBackground && !repliedAfterBackground
          ? { ...last, backgroundNoReply: true }
          : last;
      if (unanswered.signal.aborted && !turn.signal.aborted) throw new ClaudeCodeHookError();
      if (kept !== null)
        throw new ClaudeCodeReadOnError(
          !background.running() && waitedBackground && !repliedAfterBackground
            ? { ...kept, backgroundNoReply: true }
            : kept,
          background.running(),
          { cause: error },
        );
      throw error;
    })
    .finally(() => {
      clearTimeout(waiting);
      clearTimeout(settling);
      stopHearing();
    });
}

/**
 * Claude Code's own codes for a mode it refuses (2.1.331's `set_permission_mode` errors), as its
 * error names them: why auto mode, or bypassing every question, can't be had here.
 */
export const MODE_REFUSALS = [
  "auto_mode_settings",
  "auto_mode_circuit_breaker",
  "auto_mode_fast_mode",
  "auto_mode_model",
  "auto_mode_unavailable",
  "bypass_restricted",
  "bypass_disabled",
  "bypass_not_launched",
  "invalid_mode",
] as const;

/** Claude Code's effective settings hold a hook or an enabled plugin, which nothing here can turn off. */
export class ClaudeCodeIsolationError extends Error {
  constructor() {
    super("Claude Code could not isolate this request from external hooks.");
    this.name = "ClaudeCodeIsolationError";
  }
}
