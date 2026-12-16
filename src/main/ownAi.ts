/**
 * The User's own command-line AI, run once for a job they pressed (ADR-0032): Claude Code, the
 * `claude` the login shell finds, or Codex (./codex), signed in as the User set them up.
 * IncarnaMind reads only the version `--version` prints and the exit code of their sign-in status
 * (and of Codex, the model catalog and the tool list it prints for a folder of the run's own), never
 * the agent's settings or sign-in, and only once the User's consent is given. A run gets
 * IncarnaMind's server with a grant, given only to that run, inside a folder of its own that goes
 * when the run ends; nothing of the run is kept.
 */
import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type {
  OwnAiClient,
  OwnAiEnd,
  OwnAiFailure,
  OwnAiLimit,
  OwnAiPreflightStore,
  OwnAiRunner,
  OwnAiStatus,
} from "../core/adapters";
import {
  createOwnAiPreflightCache,
  shouldRecheckOwnAiPreflight,
} from "../core/agents/ownAiPreflight";
import { traceError } from "../core/agents/requestTrace";
import { NOTE_MODES, type OwnAiDraftChangeDelta } from "../core/api";
import { AGENT_TOKEN_ENV } from "../shared/agentSocket";
import { antigravityConversationRunner, isPooledOwnAiClient } from "./acpPoolPrograms";
import { createAcpSharedServerPool } from "./acpSharedServerPool";
import {
  endLeftRuns,
  OutputTooLargeError,
  object,
  processes,
  StalledError,
  short,
} from "./agentCommand";
import { antigravityStatus, antigravityVersion, findAntigravity } from "./antigravity";
import { ANTIGRAVITY_ACP_PROGRAM } from "./antigravityAcp";
import { createClaudeStreamedThinking } from "./claude-streamed-thinking";
import { resolveCommandInFolders, resolveCommandOnPath } from "./claudeBinary";
import {
  ClaudeCodeHookError,
  ClaudeCodeIsolationError,
  ClaudeCodeReadOnError,
  runClaudeCodeTurn,
} from "./claudeCode";
import {
  actionOf,
  allowed,
  CLAUDE_CODE_CONVERSATION_ONLY_TOOLS,
  CLAUDE_CODE_SEARCH_TOOLS,
  oursIn,
  type Places,
  questionOf,
  REFUSED,
} from "./claudeCodeAsks";
import { writeClaudeMcpConfig } from "./claudeMcpConfig";
import { codexAuthState, codexStatus, findCodex, runCodex, sweepCodexRuns } from "./codex";
import { runCodexConversation } from "./codexConversation";
import { createCodexSharedServerPool } from "./codexSharedServerPool";
import { deleteCodexThreads } from "./codexThreads";
import {
  ANTIGRAVITY_SESSIONS,
  CODEX_THREADS,
  CONVERSATION_KEY,
  CUSTOM_ACP_SESSIONS,
  createMover,
  GEMINI_SESSIONS,
  GOOSE_SESSIONS,
  isOwnFolder,
  KIMI_SESSIONS,
  OPENCODE_SESSIONS,
  type OwnAiPlaces,
  QWEN_SESSIONS,
  RECORD,
  RUNNING,
  realFolder,
  removeEmpty,
  SESSION_RECORD_DIRS,
} from "./conversationsFolder";
import { findGemini, geminiStatus, geminiVersion } from "./gemini";
import { GEMINI_ACP_PROGRAM, runGeminiConversation } from "./geminiAcp";
import { findGoose, gooseStatus, gooseVersion } from "./goose";
import { GOOSE_ACP_PROGRAM, runGooseConversation } from "./gooseAcp";
import { keptBytes, told } from "./keptBytes";
import { findKimi, kimiStatus, kimiVersion } from "./kimi";
import { KIMI_ACP_PROGRAM, runKimiConversation } from "./kimiAcp";
import {
  findOpenCode,
  mergeOpenCodeConfig,
  type OpenCodePermissionState,
  opencodeStatus,
  opencodeVersion,
  readAllOpenCodePermissionStates,
} from "./opencode";
import {
  deleteOpenCodeSessions,
  OPENCODE_ACP_PROGRAM,
  runOpenCodeConversation,
  runOpenCodeSealedCheck,
  sweepOpenCodeRuns,
} from "./opencodeAcp";
import { claudeCodeStatus, createKeptPassRegistry } from "./ownAiKeptInit";
import { extractOwnAiLimit, mergeOwnAiLimit } from "./ownAiLimit";
import { modelsIn } from "./ownAiModels";
import {
  computeLaunchEnvKey,
  createDeduplicatedOpenCodeVersion,
  LOWEST_CLAUDE_CODE,
  prewarmOpenCodeStatus,
  readValidPersistedCheck,
  writePersistedCheck,
} from "./ownAiPersistedPreflight";
import {
  createCustomAcpController,
  executeNoteOnlyAcp,
  executeSimpleAcpCheck,
} from "./ownAiSimpleAcp";
import { waitOf, workingTime } from "./ownAiWorkingTime";
import {
  codexHomeOf,
  expandHome,
  kimiHomeOf,
  opencodeConfigFileOf,
  opencodeConfigOf,
  opencodeDataOf,
  opencodeDbOf,
} from "./ownPlaces";
import { findQwen, inspectQwenManagedSettings, qwenStatus, qwenVersion } from "./qwen";
import {
  clearRecordedQwenProjectRules,
  QWEN_ACP_PROGRAM,
  QWEN_SERVER,
  runQwenConversation,
  runQwenSealedCheck,
  sweepQwenRuns,
} from "./qwenAcp";
import { claudeStrayCalls, StrayRunError } from "./sealedRunCalls";
import { quotingNow, StreamedWriteParser, writingNow } from "./streamedInput";
import { createStreamedPart } from "./streamedPartText";
import { createStreamedThinking } from "./streamedThinking";
import { shortenPlaces, toolOutput, withShortenedToolPaths } from "./toolOutput";
import { createWarmClaudePool } from "./warmClaudeSession";

export { LOWEST_CLAUDE_CODE };

/**
 * As long as each request may work before it is stopped (ADR-0032, ADR-0034 2026-11-29); the time
 * a question of the AI's waits on the User doesn't count (#3677, #3815).
 */
const RUN_MS = 15 * 60_000;
/**
 * The most of one request IncarnaMind keeps of what the AI prints, counted where it is kept
 * (`keptBytes`): its words, its calls, its questions and its result (#3955). What only says it is
 * working, and what is read and let go, as a Tool's result and the pictures in it, doesn't count:
 * the run's time bounds those.
 */
const MAX_RUN_BYTES = 8 * 1024 * 1024;

/** A result's words, joining multiple results when background work produced more than one (#3897). */
const replyOf = (result: Record<string, unknown>) => {
  const replies = Array.isArray(result.replies)
    ? result.replies.map(String)
    : [String(result.result ?? "")];
  return replies.join("\n\n");
};
/** Of a reply that joins the words of several results, the last's, which the line shows (#3947). */
const newestOf = (result: Record<string, unknown>) =>
  Array.isArray(result.replies) && result.replies.length > 1
    ? { newest: String(result.replies.at(-1)) }
    : {};
/**
 * How long a run may send nothing that shows it getting anywhere before it is stopped as stalled
 * (#3677). While it works it sends a tick about every second as it thinks, and its words and Tool
 * inputs as it writes them; time it waits on a Tool of IncarnaMind's own, on the User, or on a
 * command of its own within that command's time doesn't count, nor a compaction (`COMPACT_MS`
 * bounds that). Its heartbeats, retries and status lines don't count as getting anywhere. The
 * longest honest silence measured on Claude Code 2.1.332 was 30 s, its own wait for tool servers
 * before its first line, else 6.3 s; it gives Anthropic's API 3 minutes for a first byte itself.
 */
const STALL_MS = 3 * 60_000;
/** A check on Codex keeps ADR-0035's six minutes: its silences weren't measured (#3677). */
const CODEX_STALL_MS = 6 * 60_000;

/**
 * Whether a line of Claude Code's stream shows the run getting somewhere: not its liveness
 * heartbeat (`keep_alive`), a tool's heartbeat or a subagent's retry (`tool_progress`), a retry of
 * its own or a status line, which it sends on while nothing moves (#3677).
 */
const progressed = (message: Record<string, unknown>): boolean =>
  message.type !== "keep_alive" &&
  message.type !== "tool_progress" &&
  !(message.type === "system" && (message.subtype === "api_retry" || message.subtype === "status"));

/**
 * How long Claude Code may spend compacting a conversation, saying nothing meanwhile, before the
 * run is stopped: generous, as only one compaction was measured, 153,589 tokens to a summary of
 * 1,360 in 11 s (#3677). A longer summary takes longer, more than a larger input does.
 */
const COMPACT_MS = 10 * 60_000;

/**
 * How long Claude Code may take to answer the `initialize` of a Note's conversation, before which
 * nothing is sent: it answered in 0.2 s, new and resumed, and without waiting for the User's own
 * servers (0.4 s with one that took 20 s to start; Claude Code 2.1.331, #3653).
 */
const INITIALIZE_MS = 60_000;

/**
 * How long a Note's conversation waits, with nothing left in the background, for Claude Code to
 * take up the result of a task of its own that ended (#3897): it did within 60 ms each time on
 * 2.1.332, and never for one it stopped itself.
 */
const SETTLE_MS = 10_000;

/**
 * How long a request waits for what the data folder kept of its conversation to move out (#3959):
 * a move that takes longer goes on, and the request is refused, so no move holds a Note for ever.
 */
const MOVE_MS = 30_000;

/** How often the core hears that the run is alive, whatever it sent. */
const HEARD_EVERY_MS = 1_000;

/**
 * How often the line above a Note's input may take the next words of what the AI thinks or
 * writes at most (#3677): a quote takes a fifth of a second to write, too fast to read.
 */
const SAY_EVERY_MS = 1_000;
/** Cadence for pushing incremental `propose_changes` draft chunks into the Note (#4046). */
const DRAFT_FLUSH_MS = 50;

/** An executable as it is on disk (its real path, size and time), or null when it can't be read. */
async function identityOf(executable: string): Promise<string | null> {
  try {
    const real = await realpath(executable);
    const { size, mtimeMs } = await stat(real);
    return `${real}\u0000${size}\u0000${mtimeMs}`;
  } catch {
    return null;
  }
}

/** A call's input once it is written whole, or null for one that isn't an object. */
function parsedInput(json: string): Record<string, unknown> | null {
  try {
    const input: unknown = JSON.parse(json === "" ? "{}" : json);
    return typeof input === "object" && input !== null && !Array.isArray(input)
      ? object(input)
      : null;
  } catch {
    return null;
  }
}

/** Whether a path is gone: only the system's own word for it counts, so an error it can't be told by (EIO, ELOOP) is null. */
const gone = (path: string): Promise<boolean | null> =>
  stat(path).then(
    () => false,
    (error: unknown) => {
      const code = errorCode(error);
      return code === "ENOENT" || code === "ENOTDIR" ? true : null;
    },
  );

const errorCode = (error: unknown) =>
  error instanceof Error && "code" in error ? String(error.code) : "unknown";

/** What `claude purge` 2.1.330 prints, exiting 1, for a folder it holds nothing of. */
const NOTHING_TO_PURGE = /No Claude Code project data found/;
/** How long deleting a conversation's threads may take Codex. */
const PURGE_MS = 30_000;
const SERVER = "incarnamind";

/**
 * The CLI's own categories of a failed request, for words IncarnaMind says; others say nothing.
 * A request it retries gives one in `system/api_retry`, one it doesn't on its assistant message's
 * `error`, as a signed-out `claude -p` shows.
 */
const FAILURE_OF: Record<string, OwnAiFailure> = {
  authentication_failed: "signed-out",
  rate_limit: "plan-limit",
  billing_error: "billing",
};

const failureOf = (category: unknown): OwnAiFailure | null =>
  typeof category === "string" ? (FAILURE_OF[category] ?? null) : null;

const endedOf = (result: Record<string, unknown>): OwnAiFailure | null =>
  result.terminal_reason === "prompt_too_long" ? "too-long" : null;

/** Resolves `command` on the login shell's PATH first, falling back to `~/.local/bin/claude`. */
function resolveCommand(command: string): Promise<string | null> {
  const home = process.env.HOME || process.env.USERPROFILE || homedir();
  return resolveCommandOnPath(command, {
    environment: () => processes.environment(),
    home,
  });
}

/** `moved`, or false once `ms` have passed without it. */
function within(ms: number, moved: Promise<boolean>): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(false);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
    timer.unref?.();
  });
  return Promise.race([moved, late]).finally(() => clearTimeout(timer));
}

/**
 * The runner of `options`, its conversations kept where `places` says (#3959). `places` is asked
 * as the runner is made, and again each time a conversation needs it until it answers: while it
 * throws, a conversation fails as "folder" and everything else runs without the folder.
 */
export function createOwnAiWhenPlaced(
  places: () => OwnAiPlaces,
  options: Omit<NonNullable<Parameters<typeof createOwnAi>[0]>, keyof OwnAiPlaces> = {},
): OwnAiRunner {
  let placed: OwnAiRunner | null = null;
  let unplaced: OwnAiRunner | null = null;
  let customCommand: string | null = options.customAcpCommand ?? null;
  let preflightStore: OwnAiPreflightStore | undefined = options.preflightStore;
  let appVersion: string | undefined = options.appVersion;
  const baseOptions = () => ({
    ...options,
    customAcpCommand: customCommand,
    ...(preflightStore !== undefined && { preflightStore }),
    ...(appVersion !== undefined && { appVersion }),
  });
  const withFolder = (): OwnAiRunner | null => {
    if (placed) return placed;
    try {
      placed = createOwnAi({ ...baseOptions(), ...places() });
    } catch (error) {
      console.warn("The folder of the Notes' conversations couldn't be found:", {
        code: errorCode(error),
        message: error instanceof Error ? error.message : "unknown",
      });
    }
    return placed;
  };
  const any = (): OwnAiRunner => {
    const runner = withFolder();
    if (runner) return runner;
    unplaced ??= createOwnAi(baseOptions());
    return unplaced;
  };
  // At once, where it can: what a crash left running is ended at start, as before.
  withFolder();
  return {
    choosesModes: (client) => any().choosesModes(client),
    offeredModes: (client) => any().offeredModes?.(client) ?? NOTE_MODES,
    installed: (client) => any().installed(client),
    status: (client, warm, options) => any().status(client, warm, options),
    preflightFresh: (client) => any().preflightFresh?.(client) ?? Promise.resolve(true),
    invalidatePreflight: (client) => {
      placed?.invalidatePreflight?.(client);
      unplaced?.invalidatePreflight?.(client);
    },
    setPreflightStore: (store, version) => {
      preflightStore = store;
      if (version !== undefined && appVersion === undefined) appVersion = version;
      placed?.setPreflightStore?.(store, version);
      unplaced?.setPreflightStore?.(store, version);
    },
    closeWarm: async (client, conversationKey) => {
      await Promise.all([
        placed?.closeWarm?.(client, conversationKey),
        unplaced?.closeWarm?.(client, conversationKey),
      ]);
    },
    hasWarm: (client, conversationKey, leaseKey) =>
      Boolean(
        placed?.hasWarm?.(client, conversationKey, leaseKey) ||
          unplaced?.hasWarm?.(client, conversationKey, leaseKey),
      ),
    sealedCheckBlocked: (client) => any().sealedCheckBlocked?.(client) ?? Promise.resolve(null),
    setCustomAcpCommand: (nextCommand) => {
      customCommand = nextCommand;
      placed?.setCustomAcpCommand?.(nextCommand);
      unplaced?.setCustomAcpCommand?.(nextCommand);
    },
    probeCustomAcp: (nextCommand, signal) =>
      any().probeCustomAcp?.(nextCommand, signal) ?? Promise.resolve({ kind: "failed" }),
    async run(request) {
      if (!request.conversation) return any().run(request);
      const runner = withFolder();
      return runner ? runner.run(request) : { kind: "failed", reason: "folder" };
    },
    purge: async (key) => (await withFolder()?.purge(key)) ?? false,
    folder: async (key) => (await withFolder()?.folder?.(key)) ?? null,
  };
}

/**
 * `command`, `codexCommand`, `opencodeCommand`: Claude Code's, Codex's and OpenCode's commands, or
 * null where this copy runs none (a test build with a stand-in for only one). `conversations`: the
 * folder of IncarnaMind's own that holds each kept conversation's working folder, one per
 * conversation, so Claude Code files its transcript under that folder's name and `claude purge`
 * deletes it alone (ADR-0034; ./conversationsFolder). `formerConversations`: where they were kept
 * before #3959, inside the data folder, moved from at the start and before each request.
 */
export function createOwnAi({
  command = "claude",
  codexCommand = "codex",
  opencodeCommand = "opencode",
  qwenCommand = "qwen",
  kimiCommand = "kimi",
  antigravityCommand = "agy",
  geminiCommand = "gemini",
  gooseCommand = "goose",
  customAcpCommand = null,
  conversations,
  formerConversations,
  runMs = RUN_MS,
  maxRunBytes = MAX_RUN_BYTES,
  stallMs = STALL_MS,
  codexStallMs = CODEX_STALL_MS,
  compactMs = COMPACT_MS,
  initializeMs = INITIALIZE_MS,
  settleMs = SETTLE_MS,
  moveMs = MOVE_MS,
  acpToolsReadyMs,
  acpToolsSettleMs,
  acpStepMs,
  acpScratchRoot,
  extraSearchFolders,
  warmIdleMs,
  stopGraceMs,
  preflightStore,
  appVersion = "",
}: {
  command?: string | null;
  codexCommand?: string | null;
  opencodeCommand?: string | null;
  qwenCommand?: string | null;
  kimiCommand?: string | null;
  antigravityCommand?: string | null;
  geminiCommand?: string | null;
  gooseCommand?: string | null;
  customAcpCommand?: string | null;
  conversations?: string;
  formerConversations?: string;
  /** How long each request may take before it is stopped. */
  runMs?: number;
  /** The most of each request IncarnaMind may keep before it is stopped. */
  maxRunBytes?: number;
  /** How long a run may send nothing before it is stopped as stalled. */
  stallMs?: number;
  /** The same for a check on Codex. */
  codexStallMs?: number;
  /** How long a compaction may last before the run is stopped. */
  compactMs?: number;
  /** How long a Note's conversation waits for Claude Code to take its hook before it stops. */
  initializeMs?: number;
  /** How long it waits for Claude Code to take up an ended background task's result. */
  settleMs?: number;
  /** How long a request waits for its conversation to move out of the data folder. */
  moveMs?: number;
  /** How long an ACP run waits for its MCP server's initial `tools/list` (#3966, #4049). */
  acpToolsReadyMs?: number;
  /** Short settle tick after an ACP run's MCP server finishes `tools/list` (#3966, #4049). */
  acpToolsSettleMs?: number;
  /** How long an open ACP tool call holds off `stallMs`. */
  acpStepMs?: number;
  /** Parent directory for ACP per-run scratch folders (tests override to isolate from tmpdir). */
  acpScratchRoot?: string;
  /** Additional folders (matching Settings detection) checked when a CLI is not on login-shell PATH. */
  extraSearchFolders?: () => Promise<readonly string[]>;
  /** Idle duration before warm conversation processes and pooled servers close; defaults to 60 s. */
  warmIdleMs?: number;
  /** Bounded grace window for protocol-native Stop before forcing process-tree termination. */
  stopGraceMs?: number;
  /** Optional per-device store for verified binary checks across app restarts (#4213). */
  preflightStore?: OwnAiPreflightStore;
  /** IncarnaMind version used to key persisted binary checks (#4213). */
  appVersion?: string;
} = {}): OwnAiRunner {
  const poolOptions = {
    ...(warmIdleMs !== undefined && { idleMs: warmIdleMs }),
    ...(stopGraceMs !== undefined && { stopGraceMs }),
  };
  const warmClaude = createWarmClaudePool(poolOptions);
  const codexPool = createCodexSharedServerPool(poolOptions);
  const acpPool = createAcpSharedServerPool(poolOptions);
  const closeWarmPools = async (
    client?: OwnAiClient,
    conversationKey?: string,
    closeOptions?: { idleOnly?: boolean },
  ): Promise<void> => {
    const tasks: Promise<void>[] = [];
    if (client === undefined || client === "claude-code") {
      tasks.push(warmClaude.close(conversationKey, closeOptions));
    }
    if (client === undefined || client === "codex") {
      tasks.push(codexPool.close(conversationKey, closeOptions));
    }
    if (client === undefined) {
      tasks.push(acpPool.close(undefined, conversationKey, closeOptions));
    } else if (isPooledOwnAiClient(client)) {
      tasks.push(acpPool.close(client, conversationKey, closeOptions));
    }
    await Promise.all(tasks);
  };
  const keptIn = conversations ?? formerConversations;
  const folderOf = (key: string) => {
    if (!keptIn || !CONVERSATION_KEY.test(key)) {
      throw new Error("A conversation needs a folder of IncarnaMind's own.");
    }
    return join(keptIn, key);
  };
  /** What the data folder kept, only as the folder the app made there, and only to move out. */
  const former: Promise<string | null> =
    formerConversations && conversations
      ? isOwnFolder(formerConversations).then((own) => (own ? formerConversations : null))
      : Promise.resolve(null);
  /** The conversations deleted since the app started: no move puts their files in place. */
  const deleted = new Set<string>();
  const mover = conversations ? createMover(conversations, (key) => deleted.has(key)) : null;
  const moving = new Map<string, Promise<boolean>>();
  /** Moves what the data folder keeps under `name`, a conversation's key or a folder of records: one move each at a time. */
  const moveOf = (name: string): Promise<boolean> => {
    const going = moving.get(name);
    if (going) return going;
    const move = (async () => {
      const from = await former;
      if (!from || !mover || !conversations) return true;
      const moved = await mover.moveEntry(from, conversations, name);
      if (moved) await removeEmpty(from);
      return moved;
    })();
    moving.set(name, move);
    void move.finally(() => {
      if (moving.get(name) === move) moving.delete(name);
    });
    return move;
  };
  /** IncarnaMind's records the data folder kept, moved out first: each request needs its own. */
  const recordsMoved = (async () => {
    for (const records of [RUNNING, ...SESSION_RECORD_DIRS]) await within(moveMs, moveOf(records));
  })();
  void recordsMoved
    .then(async () => {
      const from = await former;
      if (from && mover) await mover.moveAll(from, (name) => within(moveMs, moveOf(name)));
    })
    .catch((error: unknown) =>
      console.warn("Could not move the conversations kept in the data folder:", errorCode(error)),
    );
  type Ready = { kind: "ready"; folder: string } | { kind: "failed"; reason: "folder" | "unmoved" };
  /** Whether the data folder keeps nothing of a conversation, after moving out what it kept. */
  const movedOut = async (key: string): Promise<boolean> => {
    // A persisted key such as "../x" would move a folder that isn't a conversation (#4392 review).
    if (!CONVERSATION_KEY.test(key)) return false;
    const from = await former;
    if (!from) return true;
    const deadline = Date.now() + moveMs;
    const left = () => Math.max(0, deadline - Date.now());
    let moved =
      (await within(
        left(),
        recordsMoved.then(() => true),
      )) && (await within(left(), moveOf(key)));
    if (moved) {
      for (const store of SESSION_RECORD_DIRS) {
        if ((await gone(join(from, store, `${key}.json`))) !== true) {
          moved = await within(
            left(),
            moveOf(store).then(() => true),
          );
          if (!moved) break;
        }
      }
    }
    const places = [
      join(from, key),
      ...SESSION_RECORD_DIRS.map((store) => join(from, store, `${key}.json`)),
    ];
    // Working with some of its files left behind would leave them out of the conversation.
    if (!moved || !(await Promise.all(places.map(gone))).every((each) => each === true)) {
      console.warn("A conversation's files are still in the data folder, so it doesn't run.");
      return false;
    }
    return true;
  };
  /** A conversation's folder, made, with what the data folder still kept of it moved out first. */
  const prepared = async (key: string): Promise<Ready> => {
    const folder = folderOf(key);
    if (!(await movedOut(key))) return { kind: "failed", reason: "unmoved" };
    if (!keptIn) return { kind: "failed", reason: "folder" };
    await mkdir(keptIn, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(keptIn, 0o700);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    return { kind: "ready", folder };
  };
  /** The conversation's folder, ready, or why it can't be: the request fails before it starts. */
  const folderReady = (key: string): Promise<Ready> =>
    prepared(key).catch((error: unknown) => {
      console.warn("A conversation's folder couldn't be made:", {
        code: errorCode(error),
        message: error instanceof Error ? error.message : "unknown",
      });
      return { kind: "failed", reason: "folder" } as const;
    });
  /** Whether a conversation's folder is gone from where it is kept and from the data folder. */
  const folderGone = async (key: string): Promise<boolean | null> => {
    const from = await former;
    const here = await gone(folderOf(key));
    const before = from ? await gone(join(from, key)) : true;
    if (here === false || before === false) return false;
    return here === null || before === null ? null : true;
  };
  /** The paths a conversation's folder had in the data folder, as Codex may have kept its thread. */
  const formerFolders = async (key: string): Promise<string[]> => {
    if (!formerConversations) return [];
    const dataDir = dirname(formerConversations);
    const real = await realpath(dataDir).catch((error: unknown) => {
      console.warn("Could not find the data folder's real place for Codex's threads:", {
        code: errorCode(error),
      });
      return dataDir;
    });
    return [
      ...new Set([join(formerConversations, key), join(real, basename(formerConversations), key)]),
    ];
  };
  /**
   * The files that keep a conversation's ids in the records folder `records`: its own, and any a
   * move kept beside it, where conversations are kept and where the data folder still keeps them.
   */
  const recordFiles = async (records: string, key: string): Promise<string[]> => {
    const from = await former;
    const folders = [keptIn, ...(from && from !== keptIn ? [from] : [])].flatMap((each) =>
      each ? [join(each, records)] : [],
    );
    const files: string[] = [];
    for (const folder of folders) {
      let names: string[];
      try {
        names = await readdir(folder);
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        throw error;
      }
      const own = `${key}.json`;
      for (const name of [own, ...names.filter((each) => each !== own).sort()]) {
        if (names.includes(name) && RECORD.exec(name)?.[1] === key) files.push(join(folder, name));
      }
    }
    return files;
  };
  /** The ids kept in `files`, in order, each once: one that can't be read throws, so nothing writes over it. */
  const idsIn = async (files: readonly string[], what: string): Promise<string[]> => {
    const ids: string[] = [];
    for (const file of files) {
      let kept: unknown;
      try {
        kept = JSON.parse(await readFile(file, "utf8"));
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        throw new Error(
          `The ids of a conversation's ${what} couldn't be read (${errorCode(error)}).`,
        );
      }
      if (!Array.isArray(kept) || !kept.every((id) => typeof id === "string")) {
        throw new Error(`The ids of a conversation's ${what} weren't a list of ids.`);
      }
      for (const id of kept) if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  };
  const removeRecords = async (records: string, key: string) => {
    for (const file of await recordFiles(records, key)) await rm(file, { force: true });
  };
  /** The keys of the conversations a records folder keeps ids for. */
  const keysIn = (names: readonly string[]) => [
    ...new Set(names.flatMap((name) => RECORD.exec(name)?.[1] ?? [])),
  ];
  /**
   * The threads Codex keeps each conversation as, newest last, by its key: in a file of
   * IncarnaMind's own beside the conversations' folders, out of reach of what Codex writes in one.
   */
  const threadsFolder = () => join(keptIn ?? "", CODEX_THREADS);
  const threadsFile = (key: string) => join(threadsFolder(), `${basename(folderOf(key))}.json`);
  /** None only where no file is kept; one that can't be read throws, so nothing writes over it. */
  const threadsOf = async (key: string): Promise<string[]> =>
    idsIn(await recordFiles(CODEX_THREADS, key), "threads in Codex");
  const keepThread = async (key: string, id: string) => {
    const threads = await threadsOf(key);
    if (threads.includes(id)) return;
    await mkdir(threadsFolder(), { recursive: true, mode: 0o700 });
    // Written aside and moved over it: a write cut short never leaves the ids kept before lost.
    const aside = join(threadsFolder(), `.${randomUUID()}.tmp`);
    try {
      await writeFile(aside, JSON.stringify([...threads, id]), { mode: 0o600 });
      await rename(aside, threadsFile(key));
    } finally {
      await rm(aside, { force: true });
    }
  };
  /**
   * Deletes a conversation's threads in Codex, by the ids kept of them, and then the file of
   * them: false, the file kept, when Codex couldn't be asked or didn't delete each.
   */
  const deleteThreads = async (key: string, threads: readonly string[]): Promise<boolean> => {
    const path = await codex();
    const folder = folderOf(key);
    const folders = [folder, join(realFolder(keptIn ?? ""), key), ...(await formerFolders(key))];
    const deleted =
      path !== null &&
      (await deleteCodexThreads(path, threads, folders, AbortSignal.timeout(PURGE_MS)).catch(
        (error: unknown) => {
          console.warn(
            "Codex couldn't delete a conversation's threads:",
            error instanceof Error ? error.message : "unknown",
          );
          return false;
        },
      ));
    if (deleted) await removeRecords(CODEX_THREADS, key);
    return deleted;
  };
  let sweeping: Promise<void> | null = null;
  /**
   * Deletes, in Codex, the threads of each conversation that is gone, its folder deleted, whose
   * threads Codex didn't delete with it (#3653): at start-up and after each request, as the Check's
   * folders left behind are.
   */
  const sweepThreads = () => {
    sweeping ??= (async () => {
      const names = await readdir(threadsFolder()).catch((error: unknown) => {
        if (errorCode(error) !== "ENOENT") {
          console.warn("Could not look for Codex threads left behind:", errorCode(error));
        }
        return [];
      });
      for (const key of keysIn(names)) {
        const isGone = await folderGone(key);
        if (isGone === null) {
          console.warn(
            "Could not tell whether a conversation's folder is gone; its Codex threads stay.",
          );
        }
        if (isGone !== true) continue;
        const threads = await threadsOf(key).catch((error: unknown) => {
          console.warn("Could not read a gone conversation's Codex threads:", error);
          return null;
        });
        if (threads === null) continue;
        if (threads.length === 0) await removeRecords(CODEX_THREADS, key);
        else if (!(await deleteThreads(key, threads))) {
          console.warn(
            "Codex didn't delete a gone conversation's threads; they're tried again later.",
          );
        }
      }
    })()
      .catch((error: unknown) => console.warn("Could not delete Codex threads left behind:", error))
      .finally(() => {
        sweeping = null;
      });
    return sweeping;
  };

  /** A request of a Note's conversation on Codex, with its own abilities (#3653). */
  async function runCodexOwn(
    request: Parameters<OwnAiRunner["run"]>[0],
    path: string,
    conversation: NonNullable<Parameters<OwnAiRunner["run"]>[0]["conversation"]>,
    own: NonNullable<Parameters<OwnAiRunner["run"]>[0]["own"]>,
  ): ReturnType<OwnAiRunner["run"]> {
    const ready = await folderReady(conversation.key);
    if (ready.kind === "failed") return ready;
    const cwd = ready.folder;
    let thread: string | null = null;
    try {
      thread = conversation.resume ? ((await threadsOf(conversation.key)).at(-1) ?? null) : null;
    } catch (error) {
      console.warn("A request of a Note's conversation on Codex couldn't continue:", error);
      return { kind: "failed", reason: "other" };
    }
    if (conversation.resume && thread === null)
      return { kind: "failed", reason: "lost-conversation" };
    // The time a question waits on the User isn't the run's, as on Claude Code.
    let waiting = 0;
    const worked = workingTime(runMs, () => waiting > 0);
    // At most one working-time reset per user-sent message id (#3815).
    const timeReset = new Set<string>();
    const resetTimeFor = (id: string) => {
      if (timeReset.has(id)) return;
      timeReset.add(id);
      worked.reset();
    };
    const signal = AbortSignal.any([request.signal, worked.signal]);
    const asking: typeof own = {
      ...own,
      ask: (question, until) => {
        waiting++;
        return own.ask(question, until).finally(() => {
          waiting--;
        });
      },
    };
    try {
      const codexArgs = {
        path,
        cwd,
        movedFrom: await formerFolders(conversation.key),
        server: request.server,
        tools: request.tools,
        instructions: request.instructions,
        prompt: request.prompt,
        ...(request.trace && { trace: request.trace }),
        ...(request.deliverPrompt && { deliverPrompt: request.deliverPrompt }),
        thread,
        kept: (id: string) => keepThread(conversation.key, id),
        own: asking,
        ...(request.model && { model: request.model }),
        ...(request.listModels && { listModels: true }),
        ...(request.conversationFiles && { filesMode: true }),
        ...(request.progress && { progress: request.progress }),
        ...(request.onPartDelivery && { onPartDelivery: request.onPartDelivery }),
        ...(request.onDeliverySettled && { onDeliverySettled: request.onDeliverySettled }),
        ...(request.onOutputTruncated && { onOutputTruncated: request.onOutputTruncated }),
        resetTime: resetTimeFor,
        ...(request.started && { started: request.started }),
        ...keptPasses.buildInitArgs("codex", request),
        signal,
        stopSignal: request.signal,
        maxBytes: maxRunBytes,
        stallMs,
        ...(noted && { processes: noted }),
      };
      if (request.leaseKey !== undefined && codexPool.hasWarm(path, request.leaseKey)) {
        const auth = await codexAuthState(path, (key) => {
          codexWatchedEnvKeys.add(key);
        });
        if (auth === "signed-out") {
          await closeWarmPools("codex");
          invalidateClient("codex");
          return { kind: "failed", reason: "signed-out" };
        }
        if (auth === "custom-provider") {
          // Account login ended while a custom provider is configured: never reuse an
          // account-launched warm server; close pooled servers and run fresh with the current key.
          await closeWarmPools("codex");
          invalidateClient("codex");
          return await runCodexConversation(codexArgs);
        }
        if (auth === "inconclusive") {
          // A probe timeout must not kill another Note's busy Codex server.
          await closeWarmPools("codex", conversation.key);
          await closeWarmPools("codex", undefined, { idleOnly: true });
          invalidateClient("codex");
          return { kind: "failed", reason: "signed-out" };
        }
      }
      const useWarmCodex =
        request.leaseKey !== undefined && !codexCustomProvider && codexWatchedEnvKeys.size === 0;
      return useWarmCodex && request.leaseKey !== undefined
        ? await codexPool.run({
            ...codexArgs,
            leaseKey: request.leaseKey,
            conversationKey: conversation.key,
          })
        : await runCodexConversation(codexArgs);
    } catch (error) {
      if (request.signal.aborted) throw error;
      if (error instanceof StalledError) return { kind: "failed", reason: "stalled" };
      if (signal.aborted) return { kind: "failed", reason: "timeout" };
      if (error instanceof OutputTooLargeError) return { kind: "failed", reason: "too-much" };
      request.trace?.current()?.record("error", traceError(error));
      console.warn(
        "A request of a Note's conversation on Codex failed:",
        error instanceof Error ? error.name : "unknown",
      );
      return { kind: "failed", reason: "other" };
    } finally {
      worked.end();
      void sweepThreads();
    }
  }

  /** A check on Codex (./codex), or a request of a Note's conversation on it. */
  async function runOnCodex(
    request: Parameters<OwnAiRunner["run"]>[0],
  ): ReturnType<OwnAiRunner["run"]> {
    const path = await codex();
    if (request.conversation && request.own) {
      if (path === null) return { kind: "failed", reason: "missing" };
      return runCodexOwn(request, path, request.conversation, request.own);
    }
    if (path === null || request.conversation || request.tools === "all") {
      return { kind: "failed", reason: "unsupported" };
    }
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(runMs)]);
    try {
      const end = await runCodex({
        path,
        server: request.server,
        tools: request.tools,
        instructions: request.instructions,
        prompt: request.prompt,
        ...(request.trace && { trace: request.trace }),
        signal,
        maxBytes: maxRunBytes,
        stallMs: codexStallMs,
        ...(request.progress && { progress: request.progress }),
        ...(request.started && { started: request.started }),
      });
      if (end.kind === "finished") {
        return { kind: "finished", reply: end.reply };
      }
      if (end.cause) request.trace?.current()?.record("error", end.cause);
      return { kind: "failed", reason: end.reason };
    } catch (error) {
      if (request.signal.aborted) throw error;
      if (error instanceof StalledError) return { kind: "failed", reason: "stalled" };
      if (signal.aborted) return { kind: "failed", reason: "timeout" };
      if (error instanceof OutputTooLargeError) return { kind: "failed", reason: "too-much" };
      request.trace?.current()?.record("error", traceError(error));
      console.warn(
        "A run of the User's own Codex failed:",
        error instanceof Error ? error.name : "unknown",
      );
      return { kind: "failed", reason: "other" };
    }
  }

  const opencodeSessionsFolder = () => join(keptIn ?? "", OPENCODE_SESSIONS);
  const opencodeSessionsFile = (key: string) =>
    join(opencodeSessionsFolder(), `${basename(folderOf(key))}.json`);
  const opencodeSessionsOf = async (key: string): Promise<string[]> =>
    idsIn(await recordFiles(OPENCODE_SESSIONS, key), "sessions in OpenCode");
  const keepOpenCodeSession = async (key: string, id: string) => {
    const sessions = await opencodeSessionsOf(key);
    if (sessions.includes(id)) return;
    await mkdir(opencodeSessionsFolder(), { recursive: true, mode: 0o700 });
    const aside = join(opencodeSessionsFolder(), `.${randomUUID()}.tmp`);
    try {
      await writeFile(aside, JSON.stringify([...sessions, id]), { mode: 0o600 });
      await rename(aside, opencodeSessionsFile(key));
    } finally {
      await rm(aside, { force: true });
    }
  };
  const deleteOpenCodeSessionIds = async (
    key: string,
    sessions: readonly string[],
  ): Promise<boolean> => {
    const path = await opencode();
    const deleted =
      path !== null &&
      (await deleteOpenCodeSessions(
        path,
        sessions,
        keptIn ?? tmpdir(),
        AbortSignal.timeout(PURGE_MS),
        noted,
      ).catch((error: unknown) => {
        console.warn(
          "OpenCode couldn't delete a conversation's sessions:",
          error instanceof Error ? error.message : "unknown",
        );
        return false;
      }));
    if (deleted) await removeRecords(OPENCODE_SESSIONS, key);
    return deleted;
  };
  let sweepingOpenCode: Promise<void> | null = null;
  const sweepOpenCodeSessions = () => {
    sweepingOpenCode ??= (async () => {
      const names = await readdir(opencodeSessionsFolder()).catch((error: unknown) => {
        if (errorCode(error) !== "ENOENT") {
          console.warn("Could not look for OpenCode sessions left behind:", errorCode(error));
        }
        return [];
      });
      for (const key of keysIn(names)) {
        const isGone = await folderGone(key);
        if (isGone === null) {
          console.warn(
            "Could not tell whether a conversation's folder is gone; its OpenCode sessions stay.",
          );
        }
        if (isGone !== true) continue;
        const sessions = await opencodeSessionsOf(key).catch((error: unknown) => {
          console.warn("Could not read a gone conversation's OpenCode sessions:", error);
          return null;
        });
        if (sessions === null) continue;
        if (sessions.length === 0) await removeRecords(OPENCODE_SESSIONS, key);
        else if (!(await deleteOpenCodeSessionIds(key, sessions))) {
          console.warn(
            "OpenCode didn't delete a gone conversation's sessions; they're tried again later.",
          );
        }
      }
    })()
      .catch((error: unknown) =>
        console.warn("Could not delete OpenCode sessions left behind:", error),
      )
      .finally(() => {
        sweepingOpenCode = null;
      });
    return sweepingOpenCode;
  };

  /** A request of a Note's conversation on OpenCode over ACP, with its own abilities (#3653). */
  async function runOpenCodeOwn(
    request: Parameters<OwnAiRunner["run"]>[0],
    path: string,
    conversation: NonNullable<Parameters<OwnAiRunner["run"]>[0]["conversation"]>,
    own: NonNullable<Parameters<OwnAiRunner["run"]>[0]["own"]>,
  ): ReturnType<OwnAiRunner["run"]> {
    // Always verify `>= 2.4.2` before ever invoking `opencode acp`, so an older binary can never
    // contact port 49374 even when `run` is called directly without `status` or the file changes.
    const keptInit = keptPasses.buildInitArgs("opencode", request);
    const currentId = await binaryStatId(path);
    let version =
      currentId !== null && currentId === opencodeVersionId
        ? (preflight.versionOf("opencode") ?? "")
        : (keptInit.expectedVersion ?? "");
    if (version === "") {
      const checked = await opencodeVersion(path, request.signal);
      if (checked.kind !== "ok") return { kind: "failed", reason: "unsupported" };
      version = checked.version;
      opencodeVersionId = currentId;
      preflight.rememberVersion("opencode", version);
    }
    const ready = await folderReady(conversation.key);
    if (ready.kind === "failed") return ready;
    const cwd = ready.folder;
    let session: string | null = null;
    try {
      session = conversation.resume
        ? ((await opencodeSessionsOf(conversation.key)).at(-1) ?? null)
        : null;
    } catch (error) {
      console.warn("A request of a Note's conversation on OpenCode couldn't continue:", error);
      return { kind: "failed", reason: "other" };
    }
    if (conversation.resume && session === null) {
      return { kind: "failed", reason: "lost-conversation" };
    }
    let waiting = 0;
    const worked = workingTime(runMs, () => waiting > 0);
    const signal = AbortSignal.any([request.signal, worked.signal]);
    const asking: typeof own = {
      ...own,
      ask: (question, until) => {
        waiting++;
        return own.ask(question, until).finally(() => {
          waiting--;
        });
      },
    };
    const opencodePermissionPrefix = async (
      binaryPath: string,
      inheritedConfigContent: string,
    ): Promise<string> => {
      const env = await processes.environment();
      const home = env.HOME || env.USERPROFILE || homedir();
      const dir = expandHome(opencodeConfigOf(env), home);
      const custom = opencodeConfigFileOf(env);
      const watched = [
        ...(custom ? [expandHome(custom, home)] : []),
        ...(dir ? [join(dir, "opencode.json"), join(dir, "opencode.jsonc")] : []),
      ];
      const [stamps, identity] = await Promise.all([
        Promise.all(
          watched.map((file) =>
            stat(file)
              .then((info) => `${file}:${info.mtimeMs}:${info.size}`)
              .catch(() => `${file}:-`),
          ),
        ),
        identityOf(binaryPath),
      ]);
      return [inheritedConfigContent, identity ?? binaryPath, stamps.join("|")].join("\u0000");
    };
    try {
      const openCodeArgs = {
        path,
        version,
        cwd,
        server: request.server,
        ...(request.waitForToolsListed && { waitForToolsListed: request.waitForToolsListed }),
        ...(acpToolsReadyMs !== undefined && { toolsReadyMs: acpToolsReadyMs }),
        ...(acpToolsSettleMs !== undefined && { toolsSettleMs: acpToolsSettleMs }),
        ...(acpScratchRoot !== undefined && { scratchRoot: acpScratchRoot }),
        instructions: request.instructions,
        prompt: request.prompt,
        ...(request.trace && { trace: request.trace }),
        ...(request.deliverPrompt && { deliverPrompt: request.deliverPrompt }),
        ...(request.buildPrompt && { buildPrompt: request.buildPrompt }),
        ...(request.onProgramVersion && { onProgramVersion: request.onProgramVersion }),
        ...(request.onOutputTruncated && { onOutputTruncated: request.onOutputTruncated }),
        session,
        kept: (id: string) => keepOpenCodeSession(conversation.key, id),
        own: asking,
        inspectPermissions: async (
          activeAgent: string,
          mergedConfigContent: string,
          inheritedConfigContent: string,
          reportedVersion: string,
          inspectSignal: AbortSignal,
        ) => {
          const filesMode = request.conversationFiles === true;
          const modeTag = filesMode ? "1" : "0";
          const prefix = await opencodePermissionPrefix(path, inheritedConfigContent);
          const target = activeAgent || "build";
          const cacheKey = `${prefix}\u0000${modeTag}\u0000${target}`;
          const cached = opencodeModeCache.get(cacheKey);
          if (cached !== undefined) return cached;
          const pending = filesMode
            ? undefined
            : opencodePermissionsInFlight.get(`${path}\u0000${reportedVersion}`);
          if (pending) {
            await new Promise<void>((resolve) => {
              if (inspectSignal.aborted) {
                resolve();
                return;
              }
              const done = () => {
                inspectSignal.removeEventListener("abort", done);
                resolve();
              };
              inspectSignal.addEventListener("abort", done, { once: true });
              void pending.finally(done);
            });
            if (inspectSignal.aborted) return undefined;
            const afterPrewarm = opencodeModeCache.get(cacheKey);
            if (afterPrewarm !== undefined) return afterPrewarm;
          }
          const all = await readAllOpenCodePermissionStates(
            path,
            cwd,
            reportedVersion,
            inspectSignal,
            undefined,
            mergedConfigContent,
          );
          if (!all) return undefined;
          if (!inspectSignal.aborted) {
            for (const [agentId, state] of all) {
              opencodeModeCache.set(`${prefix}\u0000${modeTag}\u0000${agentId}`, state);
            }
          }
          return all.get(target);
        },
        ...(request.model && { model: request.model }),
        ...(request.modes && { modes: request.modes }),
        ...(request.listModels && { listModels: true }),
        ...(request.conversationFiles && { filesMode: true }),
        ...(request.progress && { progress: request.progress }),
        ...(request.started && { started: request.started }),
        ...keptInit,
        signal,
        stopSignal: request.signal,
        maxBytes: maxRunBytes,
        stallMs,
        ...(acpStepMs !== undefined && { stepMs: acpStepMs }),
        settleMs,
        ...(noted && { processes: noted }),
      };
      return request.leaseKey !== undefined
        ? await acpPool.run("opencode", OPENCODE_ACP_PROGRAM, {
            ...openCodeArgs,
            leaseKey: request.leaseKey,
            conversationKey: conversation.key,
          })
        : await runOpenCodeConversation(openCodeArgs);
    } catch (error) {
      if (request.signal.aborted) throw error;
      if (error instanceof StalledError) return { kind: "failed", reason: "stalled" };
      if (signal.aborted) return { kind: "failed", reason: "timeout" };
      if (error instanceof OutputTooLargeError) return { kind: "failed", reason: "too-much" };
      request.trace?.current()?.record("error", traceError(error));
      console.warn(
        "A request of a Note's conversation on OpenCode failed:",
        error instanceof Error ? error.name : "unknown",
      );
      return { kind: "failed", reason: "other" };
    } finally {
      worked.end();
      void sweepOpenCodeSessions();
    }
  }

  async function runOnOpenCode(
    request: Parameters<OwnAiRunner["run"]>[0],
  ): ReturnType<OwnAiRunner["run"]> {
    const path = await opencode();
    if (path === null) return { kind: "failed", reason: "missing" };
    if (request.conversation && request.own) {
      return runOpenCodeOwn(request, path, request.conversation, request.own);
    }
    if (request.conversation) return { kind: "failed", reason: "unsupported" };
    return runSimpleAcpCheck("OpenCode", runOpenCodeSealedCheck, request, path);
  }

  const keepAcpSession = async (records: string, what: string, key: string, id: string) => {
    const sessions = await idsIn(await recordFiles(records, key), what);
    if (sessions.includes(id)) return;
    const folder = join(keptIn ?? "", records);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const aside = join(folder, `.${randomUUID()}.tmp`);
    try {
      await writeFile(aside, JSON.stringify([...sessions, id]), { mode: 0o600 });
      await rename(aside, join(folder, `${basename(folderOf(key))}.json`));
    } finally {
      await rm(aside, { force: true });
    }
  };

  const simpleAcpRuntime = () => ({
    runMs,
    maxRunBytes,
    stallMs,
    settleMs,
    ...(acpToolsReadyMs !== undefined && { acpToolsReadyMs }),
    ...(acpToolsSettleMs !== undefined && { acpToolsSettleMs }),
    ...(acpStepMs !== undefined && { acpStepMs }),
    ...(acpScratchRoot !== undefined && { acpScratchRoot }),
    ...(noted !== undefined && { noted }),
    ...(keptIn !== undefined && { keptIn }),
    folderReady,
    readSessions: (records: string, what: string, key: string) =>
      recordFiles(records, key).then((files) => idsIn(files, what)),
    keepSession: keepAcpSession,
    keepOpenCodeSession,
  });

  const runNoteOnlyAcp = (
    client: OwnAiClient,
    agent: string,
    records: string,
    findPath: () => Promise<string | null>,
    checkVersion: (
      path: string,
      signal: AbortSignal,
    ) => Promise<{ kind: string; version?: string }>,
    runConversation: typeof runKimiConversation,
    request: Parameters<OwnAiRunner["run"]>[0],
  ): ReturnType<OwnAiRunner["run"]> =>
    executeNoteOnlyAcp(
      simpleAcpRuntime(),
      {
        client,
        agent,
        records,
        findPath,
        checkVersion,
        versionOf: (c) => preflight.versionOf(c),
        rememberVersion: (c, v) => preflight.rememberVersion(c, v),
        runConversation,
        initGuard: keptPasses.buildInitArgs(client, request),
      },
      request,
    );

  const runSimpleAcpCheck = (
    agent: "Qwen Code" | "OpenCode",
    runnerFn: typeof runQwenSealedCheck | typeof runOpenCodeSealedCheck,
    request: Parameters<OwnAiRunner["run"]>[0],
    path: string,
  ): ReturnType<OwnAiRunner["run"]> =>
    executeSimpleAcpCheck(simpleAcpRuntime(), agent, runnerFn, request, path);

  async function runOnQwen(
    request: Parameters<OwnAiRunner["run"]>[0],
  ): ReturnType<OwnAiRunner["run"]> {
    if (request.conversation && request.own) {
      return runNoteOnlyAcp(
        "qwen-code",
        "Qwen Code",
        QWEN_SESSIONS,
        qwen,
        qwenVersion,
        runQwenConversation,
        request,
      );
    }
    if (request.conversation) return { kind: "failed", reason: "unsupported" };
    const path = await qwen();
    if (path === null) return { kind: "failed", reason: "unsupported" };
    return runSimpleAcpCheck("Qwen Code", runQwenSealedCheck, request, path);
  }

  // A run's folder that outlived its app holds what Codex logged of a Note or an ACP run's scratch files.
  sweepCodexRuns().catch((error: unknown) =>
    console.warn("Could not look for Codex runs' folders left behind:", error),
  );
  sweepOpenCodeRuns(acpScratchRoot).catch((error: unknown) =>
    console.warn("Could not look for OpenCode runs' folders left behind:", error),
  );
  sweepQwenRuns(acpScratchRoot).catch((error: unknown) =>
    console.warn("Could not look for Qwen Code runs' folders left behind:", error),
  );
  // What a conversation's run started, noted while it ran, still running after a crash (#3653).
  const noted = keptIn ? join(keptIn, RUNNING) : undefined;
  const customAcp = createCustomAcpController(customAcpCommand, {
    extraSearchFolders,
    noted,
    acpScratchRoot,
    onInvalidate: () => invalidateClient("custom-acp"),
  });
  void recordsMoved.then(async () => {
    // One noted before its conversations moved stays where they were if it couldn't move.
    const from = await former;
    const left = new Set([noted, from && join(from, RUNNING)]);
    for (const folder of left) {
      if (!folder) continue;
      await endLeftRuns(folder).catch((error: unknown) =>
        console.warn("Could not end what a run left running:", error),
      );
    }
  });
  const preflight = createOwnAiPreflightCache<OwnAiClient>();
  let persistedStore: OwnAiPreflightStore | null = preflightStore ?? null;
  let currentAppVersion = appVersion;
  const openCodeVersionCheck = createDeduplicatedOpenCodeVersion();
  const keptPasses = createKeptPassRegistry({
    persistedStore: () => persistedStore,
    onVerified: (client, pending, verifiedVersion) => {
      if (client === "opencode" && pending.binaryStatId !== undefined) {
        opencodeVersionId = pending.binaryStatId;
      }
      preflight.markReady(client, verifiedVersion, pending.fingerprint);
    },
    onCodexCustomProvider: () => {
      codexCustomProvider = true;
    },
  });
  const everFoundOnDisk = new Set<OwnAiClient>();
  let opencodeVersionId: string | null = null;
  const binaryStatId = async (filePath: string): Promise<string | null> => {
    try {
      const real = await realpath(filePath);
      const info = await stat(real);
      if (!info.isFile()) return null;
      return `${real}:${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    } catch {
      return null;
    }
  };
  /** Custom-provider env key names Codex readiness depended on; tracked by presence only (never values). */
  const codexWatchedEnvKeys = new Set<string>();
  let codexCustomProvider = false;
  const launchEnvKey = async (client: OwnAiClient): Promise<string> =>
    computeLaunchEnvKey({
      client,
      env: await processes.environment(),
      extraSearchFolders: extraSearchFolders ? await extraSearchFolders() : [],
      codexWatchedEnvKeys,
    });
  const inAppBundle = (filePath: string) =>
    filePath
      .split(/[\\/]/)
      .some((part) => /\.app$/i.test(part) || part.toLowerCase() === "windowsapps");
  const fallbackResolve = async (cmd: string, forbidAppBundle = false): Promise<string | null> => {
    if (!extraSearchFolders) return null;
    const found = await resolveCommandInFolders(cmd, await extraSearchFolders());
    if (!found) return null;
    if (forbidAppBundle) {
      const real = await realpath(found).catch(() => found);
      if (inAppBundle(real)) return null;
    }
    return found;
  };
  const findRawPath = async (client: OwnAiClient): Promise<string | null> => {
    switch (client) {
      case "claude-code":
        return command === null
          ? null
          : ((await resolveCommand(command)) ?? (await fallbackResolve(command)));
      case "codex":
        return codexCommand === null
          ? null
          : ((await findCodex(codexCommand)) ?? (await fallbackResolve(codexCommand, true)));
      case "opencode":
        return opencodeCommand === null
          ? null
          : ((await findOpenCode(opencodeCommand)) ?? (await fallbackResolve(opencodeCommand)));
      case "qwen-code":
        return qwenCommand === null
          ? null
          : ((await findQwen(qwenCommand)) ?? (await fallbackResolve(qwenCommand)));
      case "kimi-code":
        return kimiCommand === null
          ? null
          : ((await findKimi(kimiCommand)) ?? (await fallbackResolve(kimiCommand)));
      case "antigravity":
        return antigravityCommand === null
          ? null
          : ((await findAntigravity(antigravityCommand)) ??
              (await fallbackResolve(antigravityCommand)));
      case "gemini-cli":
        return geminiCommand === null
          ? null
          : ((await findGemini(geminiCommand)) ?? (await fallbackResolve(geminiCommand)));
      case "goose":
        return gooseCommand === null
          ? null
          : ((await findGoose(gooseCommand)) ?? (await fallbackResolve(gooseCommand)));
      case "custom-acp":
        return customAcp.findPath();
    }
  };
  const opencodeModeCache = new Map<string, OpenCodePermissionState>();
  const opencodePermissionsInFlight = new Map<string, Promise<void>>();
  const prewarmOpenCodePermissions = async (
    binaryPath: string,
    cwd: string,
    version: string,
  ): Promise<void> => {
    const env = await processes.environment();
    const inheritedConfigContent = env.OPENCODE_CONFIG_CONTENT ?? "";
    const precheck = mergeOpenCodeConfig(env.OPENCODE_CONFIG_CONTENT, "incarnamind_note");
    if (precheck.kind !== "ok") return;
    const home = env.HOME || env.USERPROFILE || homedir();
    const dir = expandHome(opencodeConfigOf(env), home);
    const custom = opencodeConfigFileOf(env);
    const watched = [
      ...(custom ? [expandHome(custom, home)] : []),
      ...(dir ? [join(dir, "opencode.json"), join(dir, "opencode.jsonc")] : []),
    ];
    const [stamps, identity, all] = await Promise.all([
      Promise.all(
        watched.map((file) =>
          stat(file)
            .then((info) => `${file}:${info.mtimeMs}:${info.size}`)
            .catch(() => `${file}:-`),
        ),
      ),
      identityOf(binaryPath),
      readAllOpenCodePermissionStates(
        binaryPath,
        cwd,
        version,
        undefined,
        undefined,
        precheck.content,
      ),
    ]);
    if (!all) return;
    const prefix = [inheritedConfigContent, identity ?? binaryPath, stamps.join("|")].join(
      "\u0000",
    );
    for (const [agentId, state] of all) {
      opencodeModeCache.set(`${prefix}\u00000\u0000${agentId}`, state);
    }
  };
  const startPrewarmOpenCodePermissions = (
    binaryPath: string,
    cwd: string,
    version: string,
  ): void => {
    const key = `${binaryPath}\u0000${version}`;
    if (opencodePermissionsInFlight.has(key)) return;
    const pending = prewarmOpenCodePermissions(binaryPath, cwd, version)
      .catch(() => undefined)
      .finally(() => {
        if (opencodePermissionsInFlight.get(key) === pending) {
          opencodePermissionsInFlight.delete(key);
        }
      });
    opencodePermissionsInFlight.set(key, pending);
  };
  const invalidateClient = (client?: OwnAiClient) => {
    preflight.invalidate(client);
    if (client === undefined) persistedStore?.clear();
    else persistedStore?.delete(client);
    keptPasses.invalidate(client);
    if (client === undefined || client === "codex") {
      codexWatchedEnvKeys.clear();
      codexCustomProvider = false;
    }
    if (client === undefined || client === "opencode") {
      opencodeModeCache.clear();
      opencodePermissionsInFlight.clear();
      openCodeVersionCheck.clear();
      opencodeVersionId = null;
    }
    void closeWarmPools(client, undefined, { idleOnly: true });
  };
  type ClientSnapshot =
    | { kind: "found"; path: string; fingerprint: string; fresh: boolean; customGen: number }
    | { kind: "missing"; wasKnown: boolean };
  const syncClientSnapshot = async (client: OwnAiClient): Promise<ClientSnapshot> => {
    const startCustomGen = customAcp.gen();
    const stale = () => client === "custom-acp" && customAcp.gen() !== startCustomGen;
    const hadPersisted = persistedStore !== null && persistedStore.read(client) !== null;
    const wasKnown =
      preflight.fingerprintOf(client) !== null || everFoundOnDisk.has(client) || hadPersisted;
    const [envKey, path] = await Promise.all([launchEnvKey(client), findRawPath(client)]);
    const statId = stale() || path === null ? null : await binaryStatId(path);
    if (stale()) return { kind: "missing", wasKnown: false };
    if (path === null || statId === null) {
      if (wasKnown || preflight.versionOf(client) !== null) invalidateClient(client);
      else preflight.syncFingerprint(client, null);
      return { kind: "missing", wasKnown };
    }
    everFoundOnDisk.add(client);
    const fingerprint = `${envKey}\u0000${path}\u0000${statId}`;
    const prev = preflight.fingerprintOf(client);
    if (prev !== null && prev !== fingerprint) invalidateClient(client);
    const fresh = preflight.syncFingerprint(client, fingerprint);
    return { kind: "found", path, fingerprint, fresh, customGen: startCustomGen };
  };
  const resolveClientPath = async (client: OwnAiClient): Promise<string | null> => {
    const snap = await syncClientSnapshot(client);
    if (snap.kind === "missing" || (client === "custom-acp" && customAcp.gen() !== snap.customGen))
      return null;
    preflight.rememberFingerprint(client, snap.fingerprint);
    return preflight.resolvePath(client, async () => snap.path);
  };
  const claude = () => resolveClientPath("claude-code");
  const codex = () => resolveClientPath("codex");
  const opencode = () => resolveClientPath("opencode");
  const qwen = () => resolveClientPath("qwen-code");
  const kimi = () => resolveClientPath("kimi-code");
  const antigravity = () => resolveClientPath("antigravity");
  const gemini = () => resolveClientPath("gemini-cli");
  const goose = () => resolveClientPath("goose");
  if (keptIn && codexCommand !== null) void recordsMoved.then(() => sweepThreads());
  if (keptIn && opencodeCommand !== null) void recordsMoved.then(() => sweepOpenCodeSessions());

  const acpModes: Partial<Record<OwnAiClient, typeof OPENCODE_ACP_PROGRAM.permissionModes>> = {
    opencode: OPENCODE_ACP_PROGRAM.permissionModes,
    "qwen-code": QWEN_ACP_PROGRAM.permissionModes,
    "kimi-code": KIMI_ACP_PROGRAM.permissionModes,
    antigravity: ANTIGRAVITY_ACP_PROGRAM.permissionModes,
    "gemini-cli": GEMINI_ACP_PROGRAM.permissionModes,
    goose: GOOSE_ACP_PROGRAM.permissionModes,
  };

  const runner: OwnAiRunner = {
    choosesModes: (client) =>
      client === "claude-code" || client === "custom-acp" || acpModes[client] !== undefined,
    offeredModes: () => NOTE_MODES,

    invalidatePreflight: invalidateClient,

    setPreflightStore: (store, version) => {
      persistedStore = store;
      if (version !== undefined && currentAppVersion === "") currentAppVersion = version;
    },

    setCustomAcpCommand: customAcp.setCommand,

    probeCustomAcp: customAcp.probe,

    closeWarm: closeWarmPools,

    hasWarm: (client, conversationKey, leaseKey) => {
      if (client === "claude-code") return warmClaude.hasWarm(conversationKey, leaseKey);
      if (client === "codex") return codexPool.hasWarmLease(leaseKey);
      if (isPooledOwnAiClient(client)) return acpPool.hasWarmLease(client, leaseKey);
      return false;
    },

    async preflightFresh(client) {
      const snap = await syncClientSnapshot(client);
      if (snap.kind !== "found" || !snap.fresh) return false;
      if (client === "codex" && codexPool.size() > 0) {
        const auth = await codexAuthState(snap.path, (key) => {
          codexWatchedEnvKeys.add(key);
        });
        if (auth === "signed-out" || auth === "custom-provider") {
          await closeWarmPools("codex");
          invalidateClient("codex");
          return false;
        }
        if (auth === "inconclusive") {
          await closeWarmPools("codex", undefined, { idleOnly: true });
          invalidateClient("codex");
          return false;
        }
      }
      return true;
    },

    async installed(client) {
      return (await resolveClientPath(client)) !== null;
    },

    async folder(key) {
      if (!keptIn) return null;
      const folder = folderOf(key);
      // Nothing is put in it before the data folder's copy has moved out, as a run's own folder
      // step requires: files put there first turn that move into a merge, file by file (#4392).
      if (!(await movedOut(key))) return null;
      // The folder itself is made as its first run starts.
      return join(realFolder(keptIn), basename(folder));
    },

    async purge(key) {
      const folder = folderOf(key);
      // A move already putting its files in place ends first; none puts any after (#3985).
      deleted.add(key);
      clearRecordedQwenProjectRules(folder);
      await closeWarmPools(undefined, key);
      await mover?.settled();
      let ok = true;
      let handled = false;
      const purgeLocalRecords = async (records: string, label: string): Promise<void> => {
        let files: string[];
        try {
          files = await recordFiles(records, key);
        } catch (error: unknown) {
          console.warn(`Could not read a conversation's ${label} sessions to delete them:`, error);
          ok = false;
          handled = true;
          return;
        }
        if (files.length === 0) return;
        handled = true;
        for (const file of files) {
          try {
            await rm(file, { force: true });
          } catch (error: unknown) {
            console.warn(`Could not delete a conversation's ${label} session record:`, error);
            ok = false;
          }
        }
      };
      await purgeLocalRecords(QWEN_SESSIONS, "Qwen Code");
      await purgeLocalRecords(KIMI_SESSIONS, "Kimi Code");
      await purgeLocalRecords(ANTIGRAVITY_SESSIONS, "Antigravity");
      await purgeLocalRecords(GEMINI_SESSIONS, "Gemini CLI");
      await purgeLocalRecords(GOOSE_SESSIONS, "Goose");
      await purgeLocalRecords(CUSTOM_ACP_SESSIONS, "Custom ACP");
      const opencodeSessions = await opencodeSessionsOf(key).catch((error: unknown) => {
        console.warn("Could not read a conversation's OpenCode sessions to delete them:", error);
        return null;
      });
      if (opencodeSessions === null) {
        ok = false;
        handled = true;
      } else if (opencodeSessions.length > 0) {
        if (!(await deleteOpenCodeSessionIds(key, opencodeSessions))) ok = false;
        handled = true;
      }
      const threads = await threadsOf(key).catch((error: unknown) => {
        console.warn("Could not read a conversation's Codex threads to delete them:", error);
        return null;
      });
      // With its folder gone, the sweep tries its threads again.
      if (threads === null) {
        ok = false;
        handled = true;
      } else if (threads.length > 0) {
        if (!(await deleteThreads(key, threads))) ok = false;
        handled = true;
      }
      if (command !== null) {
        const resolved = await claude();
        if (resolved !== null || !handled) {
          const executable = resolved ?? command;
          // A conversation of a data folder other than the default one began under another name
          // in Claude Code before it moved (./conversationsFolder): both go.
          const named = new Map<string, string>();
          for (const each of [folder, ...(await formerFolders(key))]) {
            const name = each.replace(/[^A-Za-z0-9]/g, "-");
            if (!named.has(name)) named.set(name, each);
          }
          for (const each of named.values()) {
            const purged = await short(executable, ["purge", each, "--yes"]);
            // Claude Code not on this computer holds nothing of the conversation, and no transcript
            // for the folder is an error to `claude purge`: there is nothing to delete either way.
            const claudeOk =
              purged.kind === "absent" ||
              (purged.kind === "exited" &&
                (purged.code === 0 || (purged.code === 1 && NOTHING_TO_PURGE.test(purged.out))));
            if (!claudeOk) {
              ok = false;
              console.warn("Claude Code didn't purge a deleted conversation:", {
                conversationId: key,
                code: purged.kind === "exited" ? `exit ${purged.code}` : purged.kind,
              });
            }
          }
          handled = true;
        }
      }
      const from = await former;
      for (const each of [folder, ...(from ? [join(from, key)] : [])]) {
        await rm(each, { recursive: true, force: true, maxRetries: 3 });
      }
      return handled && ok;
    },

    async sealedCheckBlocked(client) {
      if (client === "qwen-code") {
        const environment = await processes.environment();
        const checked = await inspectQwenManagedSettings(environment, QWEN_SERVER);
        return checked.kind === "blocked" ? "managed-settings" : null;
      }
      return null;
    },

    async status(client, warm, options): Promise<OwnAiStatus> {
      let snap = await syncClientSnapshot(client);
      if (snap.kind === "missing") {
        if (client !== "claude-code" || command === null || snap.wasKnown) {
          return { kind: "missing" };
        }
      }
      const keptCheck =
        options?.allowKeptPreflight === true && snap.kind === "found" && !snap.fresh
          ? readValidPersistedCheck(persistedStore, client, snap.fingerprint, currentAppVersion)
          : null;
      const ensurePrewarmCwd = async (): Promise<string> => {
        if (!keptIn) return tmpdir();
        await mkdir(keptIn, { recursive: true });
        return keptIn;
      };
      // Keep per-Note abortable OpenCode prewarm outside the shared `preflight.checkStatus` slot
      // so stopping one Note cannot return `unsupported` to another Note joining the same probe.
      if (client === "opencode" && warm !== undefined && !(snap.kind === "found" && snap.fresh)) {
        const path = snap.kind === "found" ? snap.path : await opencode();
        if (path === null) return { kind: "missing" };
        const prewarmedStatus = await prewarmOpenCodeStatus({
          path,
          warm,
          keptCheck,
          fingerprint: snap.kind === "found" ? snap.fingerprint : null,
          appVersion: currentAppVersion,
          persistedStore,
          preflight,
          acpPool,
          openCodeVersionCheck,
          ensurePrewarmCwd,
          binaryStatId,
          setOpenCodeVersionId: (id) => {
            opencodeVersionId = id;
          },
          startPrewarmOpenCodePermissions,
          refreshOnReplaced: async () => {
            invalidateClient("opencode");
            snap = await syncClientSnapshot("opencode");
            return snap;
          },
          ...(acpScratchRoot !== undefined && { acpScratchRoot }),
          ...(noted !== undefined && { noted }),
        });
        if (prewarmedStatus !== null) return prewarmedStatus;
      } else if (keptCheck !== null && snap.kind === "found") {
        // Never publish ready into `preflight` until one `initialize` verifies the live version in
        // this app session (#4213).
        const { path, fingerprint } = snap;
        const statId = client === "opencode" ? await binaryStatId(path) : undefined;
        keptPasses.set(client, {
          version: keptCheck.version,
          fingerprint,
          path,
          ...(statId !== undefined && { binaryStatId: statId }),
        });
        await preflight.resolvePath(client, async () => path);
        return { kind: "ready", fromKeptPreflight: true };
      }
      const resolvedPath = snap.kind === "found" ? snap.path : null;
      let watchedKeyAdded = false;
      const result = await preflight.checkStatus(client, async () => {
        if (client === "codex") {
          const path = resolvedPath ?? (await codex());
          if (path === null) return { status: { kind: "missing" } };
          return codexStatus(
            path,
            (key) => {
              if (!codexWatchedEnvKeys.has(key)) {
                codexWatchedEnvKeys.add(key);
                watchedKeyAdded = true;
              }
            },
            (mode) => {
              codexCustomProvider = mode === "custom-provider";
            },
          );
        }
        if (client === "opencode") {
          const path = resolvedPath ?? (await opencode());
          if (path === null) return { status: { kind: "missing" } };
          const checked = await opencodeStatus(path, undefined, noted, acpScratchRoot);
          if (checked.status.kind === "ready" && checked.version) {
            opencodeVersionId = await binaryStatId(path);
          }
          return checked;
        }
        const simpleStatus = async (
          find: () => Promise<string | null>,
          check: typeof qwenStatus,
        ) => {
          const path = resolvedPath ?? (await find());
          return path === null
            ? { status: { kind: "missing" } as const }
            : check(path, undefined, noted, acpScratchRoot);
        };
        if (client === "qwen-code") return simpleStatus(qwen, qwenStatus);
        if (client === "kimi-code") return simpleStatus(kimi, kimiStatus);
        if (client === "antigravity") return simpleStatus(antigravity, antigravityStatus);
        if (client === "gemini-cli") return simpleStatus(gemini, geminiStatus);
        if (client === "goose") return simpleStatus(goose, gooseStatus);
        if (client === "custom-acp") return customAcp.status();
        if (client !== "claude-code") {
          const unhandled: never = client;
          return { status: unhandled };
        }
        if (command === null) return { status: { kind: "missing" } };
        return claudeCodeStatus(resolvedPath ?? command);
      });
      if (
        snap.kind === "found" &&
        result.kind === "ready" &&
        (client !== "custom-acp" || customAcp.gen() === snap.customGen)
      ) {
        const snapPath = snap.path;
        let fingerprint = snap.fingerprint;
        if (watchedKeyAdded) {
          const [envKey, statId] = await Promise.all([
            launchEnvKey(client),
            binaryStatId(snapPath),
          ]);
          if (statId !== null) fingerprint = `${envKey}\u0000${snapPath}\u0000${statId}`;
        }
        preflight.rememberFingerprint(client, fingerprint);
        await preflight.resolvePath(client, async () => snapPath);
        if (client !== "codex" || !codexCustomProvider) {
          writePersistedCheck(
            persistedStore,
            client,
            fingerprint,
            currentAppVersion,
            preflight.versionOf(client) ?? "",
          );
        }
      }
      return result;
    },

    async run(request) {
      const token = request.server.env[AGENT_TOKEN_ENV];
      if (token) request.trace?.protect(token);
      if (request.client === "codex") return runOnCodex(request);
      if (request.client === "opencode") return runOnOpenCode(request);
      if (request.client === "qwen-code") return runOnQwen(request);
      const noteOnly = {
        "kimi-code": ["Kimi Code", KIMI_SESSIONS, kimi, kimiVersion, runKimiConversation],
        antigravity: [
          "Antigravity",
          ANTIGRAVITY_SESSIONS,
          antigravity,
          antigravityVersion,
          antigravityConversationRunner(acpPool, request.leaseKey, request.conversation?.key),
        ],
        "gemini-cli": ["Gemini CLI", GEMINI_SESSIONS, gemini, geminiVersion, runGeminiConversation],
        goose: ["Goose", GOOSE_SESSIONS, goose, gooseVersion, runGooseConversation],
      } as const;
      if (
        request.client === "kimi-code" ||
        request.client === "antigravity" ||
        request.client === "gemini-cli" ||
        request.client === "goose"
      ) {
        const [agent, records, find, ver, runFn] = noteOnly[request.client];
        return runNoteOnlyAcp(request.client, agent, records, find, ver, runFn, request);
      }
      if (request.client === "custom-acp")
        return customAcp.run(simpleAcpRuntime(), preflight.versionOf("custom-acp") ?? "", request);
      if (request.client !== "claude-code") {
        const unhandled: never = request.client;
        return unhandled;
      }
      if (command === null) return { kind: "failed", reason: "other" };
      const { conversation } = request;
      const ready = conversation ? await folderReady(conversation.key) : undefined;
      if (ready?.kind === "failed") return ready;
      request.started?.();
      const compactionOver = new AbortController();
      // The questions it asked that wait on the User, each stopped by the run's end or its
      // withdrawal: the time they wait isn't the run's.
      const asking = new Map<string, AbortController>();
      const worked = workingTime(runMs, () => asking.size > 0);
      const signal = AbortSignal.any([request.signal, worked.signal, compactionOver.signal]);
      const kept = keptBytes(maxRunBytes);
      let shorten = (text: string) => text;
      const progress =
        request.progress &&
        told(
          kept,
          withShortenedToolPaths(request.progress, (text) => shorten(text), kept.max),
        );
      const useWarmClaude =
        request.leaseKey !== undefined && conversation !== undefined && request.own !== undefined;
      const scratch = useWarmClaude ? null : await mkdtemp(join(tmpdir(), "incarnamind-check-"));
      const cwd = ready?.folder ?? scratch ?? tmpdir();
      let places: Places = { folders: [cwd], home: process.env.HOME || homedir() };
      const ours = (tool: unknown) =>
        typeof tool === "string" && tool.startsWith(`mcp__${SERVER}__`);
      const { own } = request;
      // A call to one of IncarnaMind's other Tools is denied by Claude Code and refused by the
      // server, and one by the bare name of the run's own Tools refused by Claude Code (#4348); any
      // other call, of a tool of its own or one its servers run, stops a sealed run.
      const strays = claudeStrayCalls(SERVER, request.tools, request.trace);
      // A run with its own abilities (#3653): its own calls as they go, by their ids, and until when
      // each command of them may run silently, as Claude Code's own time for it.
      const ownCalls = new Map<string, NonNullable<ReturnType<typeof actionOf>>>();
      const ourTools = new Map<string, string>();
      const conversationOnlyCalls = new Set<string>();
      const searchCalls = new Set<string>();
      const commands = new Map<string, { wait: number; until: number }>();
      const mode = (value: unknown) => {
        if (own && typeof value === "string" && value !== "") {
          progress?.({ kind: "mode", mode: value });
        }
      };
      const ask = (
        id: string,
        asked: Record<string, unknown>,
        reply: (answer: Record<string, unknown>) => void,
      ) => {
        if (!own) return;
        if (oursIn(SERVER)(asked.tool_name)) {
          reply(allowed(asked));
          return;
        }
        const question = questionOf(asked, places);
        if (!question) {
          reply(REFUSED);
          const step = typeof asked.tool_use_id === "string" ? asked.tool_use_id : id;
          const search =
            searchCalls.has(step) || CLAUDE_CODE_SEARCH_TOOLS.has(String(asked.tool_name ?? ""));
          progress?.({
            kind: "own",
            id: step,
            action: ownCalls.get(step) ?? {
              kind: "other",
              value: typeof asked.tool_name === "string" ? asked.tool_name : "",
            },
            state: "refused",
            ...(search && { search: true as const }),
          });
          return;
        }
        const waiting = new AbortController();
        asking.set(id, waiting);
        own
          .ask(
            { step: question.step, action: question.action, suggested: question.suggested },
            waiting.signal,
          )
          .then(
            (answer) => {
              if (asking.get(id) !== waiting || waiting.signal.aborted) return;
              reply(question.answer(answer));
              // A command's own time starts when it may run, not while it waited on the User.
              const command = commands.get(String(asked.tool_use_id));
              if (command) command.until = performance.now() + command.wait;
            },
            (error: unknown) => {
              // Taken back, or the run ended: Claude Code waits on nothing.
              if (asking.get(id) !== waiting || waiting.signal.aborted) return;
              console.warn(
                "A question of Claude Code's couldn't wait on the User, so it was refused:",
                error instanceof Error ? error.name : "unknown",
              );
              reply(REFUSED);
            },
          )
          .finally(() => {
            if (asking.get(id) === waiting) asking.delete(id);
          });
      };
      // The category of the request that failed last, if Claude Code named one IncarnaMind words.
      let failure: OwnAiFailure | null = null;
      let limitInfo: OwnAiLimit | undefined;
      let begun = false;
      const written = createStreamedPart(request.conversationFiles);
      const failedEnd = (reason: OwnAiFailure, extra?: unknown): OwnAiEnd => {
        const limit =
          reason === "plan-limit"
            ? mergeOwnAiLimit(limitInfo, extractOwnAiLimit([extra]))
            : undefined;
        return { kind: "failed", reason, ...(limit && { limit }) };
      };
      /** The limit that ended the run with `error`, or null for an error that is no limit. */
      const limitOf = (error: unknown): OwnAiFailure | null =>
        // Stuck retrying a limit Claude Code named, the User reads that limit.
        error instanceof StalledError
          ? (failure ?? "stalled")
          : compactionStuck
            ? (failure ?? "compaction")
            : signal.aborted
              ? "timeout"
              : error instanceof OutputTooLargeError
                ? "too-much"
                : null;
      const endOf = (result: Record<string, unknown>): OwnAiEnd =>
        result.subtype === "success" && result.is_error === false
          ? {
              kind: "finished",
              reply: replyOf(result),
              ...newestOf(result),
              ...(result.backgroundNoReply === true && { backgroundNoReply: true }),
            }
          : failedEnd(endedOf(result) ?? failure ?? "other", result);
      // Ended early after its words (#3955): no reply came after them, and they aren't its answer.
      const early = (end: Extract<OwnAiEnd, { kind: "finished" }>, endedBy: OwnAiFailure) => {
        const { backgroundNoReply: _, ...rest } = end;
        return {
          ...rest,
          endedBy,
          ...(endedBy === "plan-limit" && limitInfo && { endedLimit: limitInfo }),
        };
      };
      let toldHeard = 0;
      // The calls of IncarnaMind's Tools sent and not yet answered: the run waits on them silently.
      const running = new Set<string>();
      // A compaction, which Claude Code works through silently: between its own status lines that
      // start and end it, in the session its start names, and no longer than `compactMs`.
      let session: string | null = null;
      let compacting: ReturnType<typeof setTimeout> | null = null;
      let compactionStuck = false;
      const compactionEnds = () => {
        if (compacting === null) return;
        clearTimeout(compacting);
        compacting = null;
        progress?.({ kind: "compacted" });
      };
      const compactionStarts = () => {
        if (compacting !== null) return;
        compacting = setTimeout(() => {
          compactionStuck = true;
          compactionOver.abort();
        }, compactMs);
        progress?.({ kind: "compacting" });
      };
      // Each call of IncarnaMind's server whose input is streaming, by its block in the message,
      // held until its whole message comes, which counts it in its place (#3955). `input` is the
      // input its block's end told.
      const writing = new Map<
        number,
        {
          id: string;
          name: string;
          json: string;
          bytes: number;
          told: string;
          at: number;
          input?: Record<string, unknown>;
          parser?: StreamedWriteParser;
          draftCallId?: string;
          draftPending?: Map<number, OwnAiDraftChangeDelta>;
          draftMindId?: string;
          draftVersion?: string;
          draftAt?: number;
          draftTimer?: ReturnType<typeof setTimeout> | null;
          draftEmitted?: boolean;
        }
      >();
      const emittedDraftCalls = new Set<string>();
      let nextDraftSeq = 0;
      const flushDraft = (call: {
        id: string;
        draftCallId?: string;
        draftPending?: Map<number, OwnAiDraftChangeDelta>;
        draftMindId?: string;
        draftVersion?: string;
        draftAt?: number;
        draftTimer?: ReturnType<typeof setTimeout> | null;
        draftEmitted?: boolean;
      }) => {
        if (call.draftTimer) {
          clearTimeout(call.draftTimer);
          call.draftTimer = null;
        }
        if (
          !call.draftMindId ||
          !call.draftPending ||
          (call.draftPending.size === 0 && call.draftVersion === undefined)
        ) {
          return;
        }
        const changes = [...call.draftPending.values()].sort((a, b) => a.index - b.index);
        call.draftPending.clear();
        const version = call.draftVersion;
        call.draftVersion = undefined;
        call.draftAt = performance.now();
        call.draftEmitted = true;
        const callId = call.draftCallId ?? call.id;
        emittedDraftCalls.add(callId);
        progress?.({
          kind: "draft",
          callId,
          mindId: call.draftMindId,
          ...(version !== undefined ? { version } : {}),
          changes,
        });
      };
      const inputOf = (index: number) => `input ${index}`;
      const letGo = (index: number, endDraft = false) => {
        const call = writing.get(index);
        if (call?.draftTimer) {
          clearTimeout(call.draftTimer);
          call.draftTimer = null;
        }
        writing.delete(index);
        kept.hold(inputOf(index), 0);
        const draftCallId = call?.draftCallId ?? call?.id ?? "";
        if (endDraft && call?.draftEmitted) {
          progress?.({ kind: "draftEnd", callId: draftCallId });
        } else if (call?.draftEmitted) {
          kept.hold(`draft ${draftCallId}`, 0);
        }
      };
      /** A call's whole input, from its whole message: what streamed of it is let go. */
      const whole = (part: Record<string, unknown>) => {
        for (const [index, call] of writing) {
          if (call.id === "" || call.id !== part.id) continue;
          letGo(index);
          if (!call.input)
            progress?.({
              kind: "tool",
              name: call.name,
              ...(call.id !== "" && { id: call.id }),
              input: object(part.input),
            });
        }
      };
      const thinking = createClaudeStreamedThinking(createStreamedThinking(progress));
      const heardPart = (event: Record<string, unknown>) => {
        const block = object(event.content_block);
        const delta = object(event.delta);
        const index = typeof event.index === "number" ? event.index : -1;
        if (event.type === "message_start") {
          // A call told at its block's end whose whole message never came is kept as its step.
          for (const [each, call] of [...writing]) {
            letGo(each, !call.input);
            if (call.input) kept.called(call.input);
          }
        }
        if (event.type === "content_block_start" && block.type === "tool_use" && ours(block.name)) {
          const existing = writing.get(index);
          if (existing) letGo(index, !existing.input);
          const name = String(block.name).slice(`mcp__${SERVER}__`.length);
          const id = typeof block.id === "string" ? block.id.trim() : "";
          if (id !== "") ourTools.set(id, name);
          writing.set(index, {
            id,
            name,
            json: "",
            bytes: 0,
            told: "",
            at: Number.NEGATIVE_INFINITY,
            ...(name === "propose_changes"
              ? {
                  parser: new StreamedWriteParser(),
                  draftCallId: id || `call-${++nextDraftSeq}-${index}`,
                  draftPending: new Map(),
                  draftAt: Number.NEGATIVE_INFINITY,
                  draftTimer: null,
                  draftEmitted: false,
                }
              : {}),
          });
          progress?.({ kind: "tool", name, ...(id !== "" && { id }) });
        } else if (event.type === "content_block_start" && block.type === "text") {
          written.reset();
        } else if (event.type === "content_block_stop") {
          const call = writing.get(index);
          if (call?.parser) flushDraft(call);
          const input = call
            ? call.parser
              ? call.parser.summaryInput()
              : parsedInput(call.json)
            : null;
          if (!call || !input) letGo(index, true);
          else {
            // Told now, its input still held: its whole message counts it, once (#3955).
            call.input = input;
            kept.called();
            request.progress?.({
              kind: "tool",
              name: call.name,
              ...(call.id !== "" && { id: call.id }),
              input,
            });
          }
        } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
          const call = writing.get(index);
          if (!call) return;
          if (call.parser && call.draftPending) {
            const parsed = call.parser.feed(delta.partial_json);
            if (parsed) {
              call.draftMindId = parsed.mindId;
              if (parsed.version !== undefined) call.draftVersion = parsed.version;
              for (const ch of parsed.changes) {
                const prev = call.draftPending.get(ch.index);
                if (!prev) {
                  call.draftPending.set(ch.index, { ...ch });
                } else {
                  if (ch.paragraph !== undefined) prev.paragraph = ch.paragraph;
                  if (ch.remove !== undefined) prev.remove = ch.remove;
                  if (ch.textDelta !== undefined) {
                    prev.textDelta = (prev.textDelta ?? "") + ch.textDelta;
                  }
                }
              }
              const wait =
                (call.draftAt ?? Number.NEGATIVE_INFINITY) + DRAFT_FLUSH_MS - performance.now();
              if (wait <= 0) flushDraft(call);
              else if (!call.draftTimer) {
                call.draftTimer = setTimeout(() => flushDraft(call), wait);
              }
            }
            if (performance.now() - call.at >= SAY_EVERY_MS) {
              const line = call.parser.writingLine();
              if (line !== null && line !== "" && line !== call.told) {
                call.told = line;
                call.at = performance.now();
                progress?.({ kind: "writing", tool: call.name, text: line });
              }
            }
            return;
          }
          call.json += delta.partial_json;
          call.bytes += Buffer.byteLength(delta.partial_json);
          kept.hold(inputOf(index), call.bytes);
          if (performance.now() - call.at < SAY_EVERY_MS) return;
          const text = writingNow(call.name, call.json);
          const passageId = text === null ? quotingNow(call.name, call.json) : null;
          const told = text ?? passageId ?? "";
          if (told === "" || told === call.told) return;
          call.told = told;
          call.at = performance.now();
          progress?.(
            text !== null
              ? { kind: "writing", tool: call.name, text }
              : { kind: "quoting", passageId: told },
          );
        } else if (delta.type === "text_delta" && typeof delta.text === "string") {
          const step = progress ? written.append(delta.text) : null;
          if (step) progress?.(step);
        }
      };
      try {
        const [environment, realCwd, claudeSnap] = await Promise.all([
          own ? processes.environment() : Promise.resolve(null),
          own ? realpath(cwd).catch(() => cwd) : Promise.resolve(cwd),
          syncClientSnapshot("claude-code"),
        ]);
        if (own && environment !== null) {
          places = {
            ...places,
            folders: [cwd, realCwd],
            codexHome: codexHomeOf(environment),
            opencodeConfig: opencodeConfigOf(environment),
            opencodeData: opencodeDataOf(environment),
            opencodeConfigFile: opencodeConfigFileOf(environment),
            opencodeDb: opencodeDbOf(environment),
            kimiHome: kimiHomeOf(environment),
          };
          shorten = shortenPlaces(places);
        }
        if (claudeSnap.kind === "missing" && claudeSnap.wasKnown) {
          return { kind: "failed", reason: "missing" };
        }
        const executable = claudeSnap.kind === "found" ? claudeSnap.path : command;
        // At most one working-time reset per user-sent message id (#3815).
        const timeReset = new Set<string>();
        const resetTimeFor = (id: string | undefined) => {
          if (id === undefined || timeReset.has(id)) return;
          timeReset.add(id);
          worked.reset();
        };
        const ownCallbacks = own
          ? {
              asked: ask,
              places: () => places,
              withdrawn: (id: string) => {
                asking.get(id)?.abort();
                asking.delete(id);
              },
              initializeMs,
              settleMs,
              ...(noted && { processes: noted }),
              ...(request.modes && {
                modes: {
                  ...(request.modes.start && { start: request.modes.start }),
                  hear: request.modes.hear,
                  refused: (mode: string, reason: string) =>
                    progress?.({ kind: "modeRefused", mode, reason }),
                },
              }),
              ...(own.meanwhile && { meanwhile: own.meanwhile }),
              taken: (id: string) => {
                resetTimeFor(id);
                progress?.({ kind: "taken", id });
              },
              answered: (result: Record<string, unknown>, nextId?: string) => {
                resetTimeFor(nextId);
                const end = endOf(result);
                if (shouldRecheckOwnAiPreflight(end)) invalidateClient("claude-code");
                failure = null;
                limitInfo = undefined;
                written.reset();
                ourTools.clear();
                progress?.({ kind: "answered", end });
              },
              readOn: (result: Record<string, unknown>) =>
                progress?.({ kind: "background", reply: replyOf(result) }),
            }
          : undefined;
        let configFile = "";
        if (!useWarmClaude && scratch !== null) {
          configFile = join(scratch, "mcp.json");
          // A Note's conversation has its Tools in its first turn: deferred, they cost each request a
          // tool search with no content first (#3753). Only this run pays for their definitions in
          // each call; a sealed check has no tool search, and the agents the User runs keep their own.
          await writeClaudeMcpConfig(configFile, SERVER, request.server, own !== undefined);
        }
        const sharedTurn = {
          command: executable,
          cwd,
          systemPrompt: request.instructions,
          prompt: request.prompt,
          ...(request.trace && { trace: request.trace }),
          ...(request.deliverPrompt && { deliverPrompt: request.deliverPrompt }),
          signal,
          kept,
          ...(conversation && {
            session: { id: conversation.sessionId, resume: conversation.resume },
          }),
          ...(request.model && { model: request.model }),
          ...((request.listModels || own) && {
            onModels: (answer: Record<string, unknown>) => {
              if (request.listModels) {
                progress?.({ kind: "models", models: modelsIn(answer) });
              }
              mode(answer.current_permission_mode);
            },
          }),
          partial: true,
          stallMs,
          progressed,
          // A question waits on the User for as long as they take; a command of its own, as a
          // long build, as long as Claude Code's own time for it lets it, and no longer.
          busy: () =>
            running.size > 0 ||
            compacting !== null ||
            asking.size > 0 ||
            [...commands.values()].some(({ until }) => until > performance.now()),
          onMessage(message: Record<string, unknown>) {
            // A heartbeat or a retry's notice says the AI isn't getting anywhere, rather than that it is.
            if (progressed(message) && performance.now() - toldHeard >= HEARD_EVERY_MS) {
              toldHeard = performance.now();
              progress?.({ kind: "heard" });
            }
            if (message.type === "user") {
              const content = object(message.message).content;
              for (const part of Array.isArray(content) ? content.map(object) : []) {
                if (part.type !== "tool_result") continue;
                if (!own) strays.answered(part);
                const id = String(part.tool_use_id);
                running.delete(id);
                commands.delete(id);
                if (emittedDraftCalls.delete(id)) {
                  progress?.({ kind: "draftEnd", callId: id });
                }
                const ourTool = ourTools.get(id);
                if (ourTool !== undefined) {
                  ourTools.delete(id);
                  progress?.({
                    kind: "tool",
                    name: ourTool,
                    id,
                    done: true,
                    ...(part.is_error === true && { failed: true as const }),
                  });
                }
                const action = ownCalls.get(id);
                if (action) {
                  ownCalls.delete(id);
                  const conversationOnly = conversationOnlyCalls.delete(id);
                  const search = searchCalls.delete(id);
                  const output = ourTool === undefined ? toolOutput(part.content) : "";
                  progress?.({
                    kind: "own",
                    id,
                    action,
                    state: part.is_error === true ? "failed" : "done",
                    ...(output && { output }),
                    ...(conversationOnly && { conversationOnly: true as const }),
                    ...(search && { search: true as const }),
                  });
                }
              }
              return;
            }
            if (message.type === "stream_event") {
              const event = object(message.event);
              // Claude Code asks the model again only once each call it sent is answered or dropped,
              // and once a compaction is over.
              if (event.type === "message_start") {
                running.clear();
                compactionEnds();
              }
              // A call stops the run as it starts, not once it has been written whole.
              if (event.type === "content_block_start") {
                if (!begun) throw new StrayRunError("a reply before its start");
                if (!own) strays.call(object(event.content_block));
              }
              if (begun) {
                thinking.observe(message);
                if (own && event.type === "content_block_start") {
                  const block = object(event.content_block);
                  if (
                    block.type === "tool_use" &&
                    !ours(block.name) &&
                    typeof block.id === "string"
                  ) {
                    const name = String(block.name ?? "");
                    progress?.({
                      kind: "own",
                      id: block.id,
                      action: { kind: "other", value: name },
                      state: "going",
                      preview: true,
                    });
                  }
                }
                heardPart(event);
              }
              return;
            }
            if (
              message.type === "system" &&
              (message.subtype === "status" || message.subtype === "compact_boundary")
            ) {
              // As Claude Code 2.1.330 says it: "compacting", then the next status (with how it went)
              // and the boundary. A line of another session, or before the start, counts for nothing.
              if (session === null || message.session_id !== session) return;
              mode(message.permissionMode);
              if (message.subtype === "status" && message.status === "compacting")
                compactionStarts();
              else compactionEnds();
              return;
            }
            if (message.type === "system" && message.subtype === "thinking_tokens") {
              compactionEnds();
              progress?.({ kind: "thinking" });
              return;
            }
            if (message.type === "system" && message.subtype === "init") {
              if (!own) strays.start(message);
              mode(message.permissionMode);
              session = typeof message.session_id === "string" ? message.session_id : null;
              begun = true;
              if (typeof message.model === "string" && message.model !== "")
                progress?.({ kind: "model", model: message.model });
              return;
            }
            if (message.type === "rate_limit_event") {
              limitInfo = mergeOwnAiLimit(limitInfo, extractOwnAiLimit([message]));
              if (object(message.rate_limit_info).status === "rejected") failure = "plan-limit";
              return;
            }
            if (message.type === "system" && message.subtype === "api_retry") {
              failure = failureOf(message.error);
              if (failure === "plan-limit") {
                limitInfo = mergeOwnAiLimit(limitInfo, extractOwnAiLimit([message]));
              }
              return;
            }
            if (message.type !== "assistant") return;
            if (!begun) throw new StrayRunError("a reply before its start");
            compactionEnds();
            thinking.finalize(message);
            // A reply that came back ends whatever an earlier retry was about.
            failure = failureOf(message.error);
            limitInfo =
              failure === "plan-limit"
                ? mergeOwnAiLimit(limitInfo, extractOwnAiLimit([message]))
                : undefined;
            written.reset();
            const content = object(message.message).content;
            for (const part of Array.isArray(content) ? content.map(object) : []) {
              if (
                part.type === "text" &&
                typeof part.text === "string" &&
                part.text.trim() !== ""
              ) {
                progress?.({ kind: "said", text: part.text });
              }
              if (!own) strays.call(part);
              const isToolUse = typeof part.type === "string" && part.type.endsWith("tool_use");
              if (!isToolUse) continue;
              if (part.type === "tool_use") whole(part);
              if (part.type === "tool_use" && ours(part.name)) {
                running.add(String(part.id));
                if (typeof part.id === "string" && part.id !== "") {
                  const name = String(part.name).slice(`mcp__${SERVER}__`.length);
                  if (!ourTools.has(part.id)) {
                    progress?.({ kind: "tool", name, id: part.id, input: object(part.input) });
                  }
                  ourTools.set(part.id, name);
                }
                continue;
              }
              if (!own) continue;
              const toolName = String(part.name ?? "");
              const wait = waitOf(toolName, part.input);
              if (wait > 0)
                commands.set(String(part.id), { wait, until: performance.now() + wait });
              const action = actionOf(toolName, part.input, places);
              if (action) {
                const callId = String(part.id);
                const conversationOnly = CLAUDE_CODE_CONVERSATION_ONLY_TOOLS.has(toolName);
                const search = CLAUDE_CODE_SEARCH_TOOLS.has(toolName);
                ownCalls.set(callId, action);
                if (conversationOnly) conversationOnlyCalls.add(callId);
                if (search) searchCalls.add(callId);
                progress?.({
                  kind: "own",
                  id: callId,
                  action,
                  state: "going",
                  ...(conversationOnly && { conversationOnly: true as const }),
                  ...(search && { search: true as const }),
                });
              } else {
                progress?.({ kind: "outside" });
              }
            }
          },
        };
        const result =
          useWarmClaude &&
          ownCallbacks !== undefined &&
          request.leaseKey !== undefined &&
          conversation !== undefined
            ? await warmClaude.run({
                ...sharedTurn,
                stopSignal: request.signal,
                conversationKey: conversation.key,
                leaseKey: request.leaseKey,
                serverLaunch: request.server,
                serverName: SERVER,
                serverTools: request.tools,
                own: ownCallbacks,
              })
            : await runClaudeCodeTurn({
                ...sharedTurn,
                scratch: scratch ?? tmpdir(),
                server: { configFile, name: SERVER, tools: request.tools },
                ...(ownCallbacks !== undefined && { own: ownCallbacks }),
              });
        if (!begun) {
          // A resume that finds no conversation ends before the session starts, with this subtype.
          const lost = conversation?.resume && result.subtype === "error_during_execution";
          return { kind: "failed", reason: lost ? "lost-conversation" : "other" };
        }
        // A later turn of its own that failed ends the request early: the words read on past
        // before it aren't its answer (#3955).
        if (result.failedAfter === true) {
          const end = endOf(result);
          return end.kind === "finished" ? early(end, failure ?? "other") : end;
        }
        return endOf(result);
      } catch (error) {
        // A limit that ends the run once its background work is over is the request's end, and
        // one that ends it while that work runs is named; any other error after the words read on
        // past ends the request early. Those words aren't its answer (#3955).
        if (error instanceof ClaudeCodeReadOnError && !request.signal.aborted) {
          const limited = limitOf(error.cause);
          if (limited !== null && !error.running) return failedEnd(limited);
          const end = endOf(error.result);
          if (end.kind === "finished" && !error.running) return early(end, failure ?? "other");
          if (end.kind === "finished" && limited !== null && limited !== "timeout")
            return { ...early(end, limited), backgroundStopped: true };
        }
        // Stopped once it had answered, the request keeps its words as the time bound does: what
        // the User stopped is the work after them (#3903).
        if (error instanceof ClaudeCodeReadOnError) {
          const end = endOf(error.result);
          if (end.kind === "finished" && (error.running || request.signal.aborted)) {
            const { backgroundNoReply: _, ...rest } = end;
            return { ...rest, backgroundStopped: true };
          }
          return end;
        }
        if (request.signal.aborted) throw error;
        if (error instanceof ClaudeCodeIsolationError)
          return { kind: "failed", reason: "isolation" };
        if (error instanceof ClaudeCodeHookError) return { kind: "failed", reason: "update" };
        const limited = limitOf(error);
        if (limited !== null) return failedEnd(limited);
        if (errorCode(error) === "ENOENT") return { kind: "failed", reason: "missing" };
        request.trace?.current()?.record("error", traceError(error));
        console.warn(
          "A run of the User's own AI failed:",
          error instanceof Error ? error.name : "unknown",
        );
        return failedEnd(failure ?? "other");
      } finally {
        worked.end();
        for (const waiting of asking.values()) waiting.abort();
        asking.clear();
        if (compacting !== null) clearTimeout(compacting);
        thinking.finishOpen();
        for (const call of writing.values()) {
          if (call.draftTimer) clearTimeout(call.draftTimer);
        }
        writing.clear();
        if (scratch !== null) {
          await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() =>
            console.warn("Could not remove the temporary folder of a run of the User's own AI."),
          );
        }
      }
    },
  };

  return {
    ...runner,
    async run(request) {
      let end: OwnAiEnd;
      try {
        end = await runner.run(request);
      } catch (error) {
        if (!request.signal.aborted) {
          processes.invalidateEnvironment?.();
          invalidateClient(request.client);
        }
        throw error;
      }
      if (!request.signal.aborted && shouldRecheckOwnAiPreflight(end)) {
        processes.invalidateEnvironment?.();
        invalidateClient(request.client);
      }
      return end;
    },
  };
}
