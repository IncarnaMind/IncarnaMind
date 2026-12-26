/**
 * A Note's conversation on the User's own OpenCode over ACP (#3653, ADR-0026, ADR-0034):
 * `opencode acp` in the conversation's own folder with OPENCODE_DISABLE_PROJECT_CONFIG=1,
 * OPENCODE_DISABLE_AUTOUPDATE=1, OPENCODE_DISABLE_FREE_MODELS never set by product code (yet
 * honored when inherited from test env), IncarnaMind's standing server disabled and grant server
 * attached via `session/new` `mcpServers`, model listing & switching, Deny & Allow once ONLY,
 * `endedAtAsk: true` on deny, whole untruncated `execute` code, sequential `external_directory` +
 * `edit` asks, asks-nothing banner & fail-soft inspection, `session/resume`/`session/delete` +
 * sweep, Stop via `session/cancel` + `wholeTree`, `< 2.4.2` guard, and background Check exclusion.
 */
import { type ChildProcess, spawn as spawnNode } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Duplex, PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import type { AgentAccess } from "../../src/core/agents/access";
import { serveConnection } from "../../src/core/agents/mcp";
import type { RequestTraceChannel } from "../../src/core/agents/requestTrace";
import { OPENCODE_TOOL_OUTPUT, partBoundFor } from "../../src/core/agents/resultBound";
import { AGENT_TOOLS, type NoteAnswer } from "../../src/core/api";
import { FORMER_CONVERSATIONS } from "../../src/main/conversationsFolder";
import {
  isOpenCodeResultTruncated,
  runOpenCodeConversation,
  runOpenCodeSealedCheck,
  sweepOpenCodeRuns,
} from "../../src/main/opencodeAcp";
import { createOwnAi } from "../../src/main/ownAi";
import { processRunning } from "../helpers/processRunning";
import { runRecord } from "../helpers/runRecord";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({
  PATH: "",
  HOME: "",
  XDG_CONFIG_HOME: "",
  XDG_DATA_HOME: "",
  OPENCODE_DISABLE_FREE_MODELS: undefined as string | undefined,
  OPENCODE_CONFIG_CONTENT: undefined as string | undefined,
}));
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({
    spawn: launch,
    environment: async () => {
      const env: Record<string, string> = {
        PATH: shell.PATH,
        HOME: shell.HOME,
        XDG_CONFIG_HOME: shell.XDG_CONFIG_HOME,
        XDG_DATA_HOME: shell.XDG_DATA_HOME,
      };
      if (shell.OPENCODE_DISABLE_FREE_MODELS !== undefined) {
        env.OPENCODE_DISABLE_FREE_MODELS = shell.OPENCODE_DISABLE_FREE_MODELS;
      }
      if (shell.OPENCODE_CONFIG_CONTENT !== undefined) {
        env.OPENCODE_CONFIG_CONTENT = shell.OPENCODE_CONFIG_CONTENT;
      }
      return env;
    },
  }),
}));

const FAKE_OPENCODE = join(__dirname, "../../e2e/fixtures/fakeOpenCode.mjs");
const TOKEN = "grant-of-the-opencode-test";
const KEY = "opencode-conv-1";

let bin: string;
let conversations: string;
let children: { child: ChildProcess; closed: Promise<void> }[];
let starts: {
  args: string[];
  env: Record<string, string>;
  cwd: string | undefined;
  /** What IncarnaMind wrote to it, whether or not it read that before it ended. */
  input: () => string[];
}[];

beforeEach(async () => {
  bin = await realpath(await mkdtemp(join(tmpdir(), "opencode-acp-")));
  conversations = join(bin, "conversations");
  await writeFile(join(bin, "opencode"), "#!/bin/sh\nexit 0\n");
  await chmod(join(bin, "opencode"), 0o755);
  if (process.platform === "win32") await writeFile(join(bin, "opencode.cmd"), "@exit /b 0\r\n");
  shell.PATH = bin;
  shell.HOME = join(bin, "home");
  shell.XDG_CONFIG_HOME = join(bin, "xdg-config");
  shell.XDG_DATA_HOME = join(bin, "xdg-data");
  shell.OPENCODE_DISABLE_FREE_MODELS = undefined;
  shell.OPENCODE_CONFIG_CONTENT = undefined;
  children = [];
  starts = [];
  launch.mockImplementation(
    async (
      _command: string,
      args: string[],
      options: { cwd?: string; env?: Record<string, string> },
    ) => {
      const start = { args, env: options.env ?? {}, cwd: options.cwd, input: (): string[] => [] };
      starts.push(start);
      const inherited: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: shell.HOME,
        XDG_CONFIG_HOME: shell.XDG_CONFIG_HOME,
        XDG_DATA_HOME: shell.XDG_DATA_HOME,
      };
      if (shell.OPENCODE_DISABLE_FREE_MODELS !== undefined) {
        inherited.OPENCODE_DISABLE_FREE_MODELS = shell.OPENCODE_DISABLE_FREE_MODELS;
      } else {
        delete inherited.OPENCODE_DISABLE_FREE_MODELS;
      }
      const childEnv: NodeJS.ProcessEnv = {
        ...inherited,
        ...options.env,
        INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
      };
      const child = spawnNode(process.execPath, [FAKE_OPENCODE, ...args], {
        cwd: options.cwd,
        env: childEnv,
        detached: process.platform !== "win32",
        stdio: "pipe",
      });
      const closed = new Promise<void>((resolve) => {
        child.once("close", () => resolve());
        child.once("error", () => resolve());
      });
      children.push({ child, closed });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      const written = vi.spyOn(child.stdin, "write");
      start.input = () => written.mock.calls.map(([chunk]) => String(chunk));
      return child;
    },
  );
});

afterEach(async () => {
  launch.mockReset();
  vi.restoreAllMocks();
  for (const { child, closed } of children) {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    }
    await closed;
  }
  await rm(bin, { recursive: true, force: true });
});

const mode = (value: string) => writeFile(join(bin, "mode"), value);
const jsonLines = async (name: string): Promise<Record<string, unknown>[]> => {
  const file = join(bin, name);
  if (!existsSync(file)) return [];
  return (await readFile(file, "utf8"))
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
};
const answers = async () =>
  (await jsonLines("answers.jsonl")).map((each) => each.result as Record<string, unknown>);
const sent = async (method: string) =>
  (await jsonLines("requests.jsonl"))
    .filter((each) => each.method === method)
    .map((each) => each.params as Record<string, unknown>);
/**
 * The `method` messages IncarnaMind wrote to the newest `opencode acp`: Stop ends it as it writes
 * `session/cancel`, so OpenCode may be ended before it reads it (#1741).
 */
const wrote = (method: string) =>
  (starts.findLast((each) => each.args[0] === "acp")?.input() ?? [])
    .join("")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((each) => each.method === method)
    .map((each) => each.params as Record<string, unknown>);

const SERVER = {
  command: process.execPath,
  args: ["/Applications/IncarnaMind.app/agentShim.cjs"],
  env: { INCARNAMIND_AGENT_TOKEN: TOKEN, INCARNAMIND_AGENT_SOCKET: "/tmp/oc.sock" },
};
const INSTRUCTIONS = "You are asked from a Note in IncarnaMind.";
const DEFAULT_OPENCODE_TOOLS = AGENT_TOOLS;

function converse({
  answer = async () => "once" as NoteAnswer,
  resume = false,
  model,
  conversationFiles,
  signal = new AbortController().signal,
  meanwhile,
  runMs,
  stallMs,
  acpStepMs,
  settleMs = 80,
  waitForToolsListed,
  acpToolsReadyMs,
  acpToolsSettleMs = 0,
  acpScratchRoot,
  maxRunBytes,
  prompt = "In their note “Tides”, the User asks: count the late crossings",
  buildPrompt,
  onProgramVersion,
  onOutputTruncated,
  formerConversations,
}: {
  answer?: (asked: OwnAiAsk, signal: AbortSignal) => Promise<NoteAnswer>;
  resume?: boolean;
  model?: string;
  conversationFiles?: boolean;
  signal?: AbortSignal;
  meanwhile?: (send: (id: string, prompt: string) => void) => void;
  runMs?: number;
  stallMs?: number;
  acpStepMs?: number;
  settleMs?: number;
  waitForToolsListed?: (signal: AbortSignal) => Promise<void>;
  acpToolsReadyMs?: number;
  acpToolsSettleMs?: number;
  acpScratchRoot?: string;
  maxRunBytes?: number;
  prompt?: string;
  buildPrompt?: () => string;
  onProgramVersion?: (version: string | null) => void;
  onOutputTruncated?: () => void;
  formerConversations?: string;
} = {}) {
  const steps: OwnAiProgress[] = [];
  const asked: OwnAiAsk[] = [];
  const stepListeners = new Set<() => void>();
  let started = 0;
  const own = createOwnAi({
    command: null,
    codexCommand: null,
    opencodeCommand: "opencode",
    conversations,
    ...(formerConversations !== undefined && { formerConversations }),
    ...(runMs !== undefined && { runMs }),
    ...(stallMs !== undefined && { stallMs }),
    ...(acpStepMs !== undefined && { acpStepMs }),
    settleMs,
    ...(acpToolsReadyMs !== undefined && { acpToolsReadyMs }),
    acpToolsSettleMs,
    ...(acpScratchRoot !== undefined && { acpScratchRoot }),
    ...(maxRunBytes !== undefined && { maxRunBytes }),
  });
  const ended = own.run({
    client: "opencode",
    server: SERVER,
    ...(waitForToolsListed && { waitForToolsListed }),
    tools: "all",
    own: {
      ask: (question, waiting) => {
        asked.push(question);
        return answer(question, waiting);
      },
      ...(meanwhile && { meanwhile }),
    },
    instructions: INSTRUCTIONS,
    prompt,
    ...(buildPrompt && { buildPrompt }),
    ...(onProgramVersion && { onProgramVersion }),
    ...(onOutputTruncated && { onOutputTruncated }),
    conversation: { key: KEY, sessionId: "session-1", resume },
    ...(model !== undefined && { model }),
    ...(conversationFiles && { conversationFiles: true }),
    listModels: true,
    progress: (step) => {
      steps.push(step);
      for (const listener of [...stepListeners]) listener();
    },
    started: () => {
      started++;
    },
    signal,
  });
  const waitForStep = (predicate: (seen: readonly OwnAiProgress[]) => boolean): Promise<void> =>
    predicate(steps)
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          const check = () => {
            if (!predicate(steps)) return;
            stepListeners.delete(check);
            resolve();
          };
          stepListeners.add(check);
        });
  return { own, ended, steps, asked, started: () => started, waitForStep };
}

describe("a Note's conversation on the User's own OpenCode over ACP (#3653)", () => {
  // protects=OpenCode starts via `opencode acp` (no --standalone) with OPENCODE_DISABLE_PROJECT_CONFIG=1, OPENCODE_DISABLE_AUTOUPDATE=1, never sets OPENCODE_DISABLE_FREE_MODELS in product code, disables standing incarnamind MCP, attaches incarnamind_note via session/new mcpServers, offers every option OpenCode itself sends (including allow_always), runs on Allow once, and returns endedAtAsk:true on Deny; fails_when=options are dropped, grant token leaks in args, or denied command runs
  it("asks before a command with every offered option, runs on Allow once, and ends turn on Deny", async () => {
    await mode("conv-command");
    const run = converse();
    expect(await run.ended).toEqual({ kind: "finished", reply: "Ran it." });
    const folder = join(conversations, KEY);
    expect(existsSync(join(folder, "marker.txt"))).toBe(true);
    expect(run.asked).toEqual([
      {
        step: expect.stringMatching(/^call-cmd-/),
        action: {
          kind: "command",
          value: "touch marker.txt",
          description: "Create the marker file",
        },
        options: [
          { id: "once", label: "Allow once", kind: "allow_once" },
          { id: "always", label: "Always allow", kind: "allow_always", scope: "opencode-command" },
          { id: "reject", label: "Reject", kind: "reject_once" },
        ],
        suggested: [],
      },
    ]);
    expect(await answers()).toEqual([{ outcome: { outcome: "selected", optionId: "once" } }]);
    expect(run.started()).toBe(1);

    const acpStart = starts.find((each) => each.args[0] === "acp");
    expect(acpStart?.args).toEqual(["acp"]);
    expect(acpStart?.cwd).toBe(folder);
    expect(acpStart?.env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1");
    expect(acpStart?.env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
    expect("OPENCODE_DISABLE_FREE_MODELS" in (acpStart?.env ?? {})).toBe(false);
    expect(acpStart?.args.join(" ")).not.toContain(TOKEN);
    expect(acpStart?.env.OPENCODE_CONFIG_CONTENT ?? "").not.toContain(TOKEN);

    const config = JSON.parse(acpStart?.env.OPENCODE_CONFIG_CONTENT ?? "{}") as {
      mcp: {
        servers: {
          incarnamind: { disabled: boolean };
          incarnamind_note: {
            type: string;
            command: string[];
            environment: Record<string, string>;
            codemode: boolean;
            protocol: string;
          };
        };
      };
      instructions: string[];
      permissions: { action: string; resource: string; effect: string }[];
      share: string;
      update: string;
    };
    expect(config.mcp.servers.incarnamind.disabled).toBe(true);
    expect(config.mcp.servers.incarnamind_note).toEqual({
      type: "local",
      command: [SERVER.command, ...SERVER.args],
      environment: {
        INCARNAMIND_AGENT_TOKEN: expect.stringMatching(/^\{file:.*\/token\}$/),
        INCARNAMIND_AGENT_SOCKET: "/tmp/oc.sock",
      },
      codemode: false,
      protocol: "legacy",
    });
    expect(config.instructions).toHaveLength(1);
    expect(config.permissions).toEqual(
      DEFAULT_OPENCODE_TOOLS.map((tool) => ({
        action: `incarnamind_note_${tool}`,
        resource: "*",
        effect: "allow",
      })),
    );
    expect(config.share).toBe("disabled");
    expect(config.update).toBe("disable");

    const [opened] = await sent("session/new");
    expect(opened).toEqual({ cwd: folder, mcpServers: [] });
    expect(run.steps).toContainEqual({ kind: "model", model: "test-provider/sol-2" });
    expect(run.steps).toContainEqual({
      kind: "models",
      models: [
        {
          value: "test-provider/sol-2",
          resolvedModel: "test-provider/sol-2",
          displayName: "Sol 2",
          description: "Fast reasoning model",
        },
        {
          value: "test-provider/luna-1",
          resolvedModel: "test-provider/luna-1",
          displayName: "Luna 1",
          description: "Compact model",
        },
      ],
    });

    // Deny: runs nothing, sends reject_once, and returns endedAtAsk: true.
    await rm(join(folder, "marker.txt"));
    await writeFile(join(bin, "answers.jsonl"), "");
    const denied = converse({ answer: async () => "deny" });
    expect(await denied.ended).toEqual({ kind: "finished", reply: "", endedAtAsk: true });
    expect(existsSync(join(folder, "marker.txt"))).toBe(false);
    expect(await answers()).toEqual([{ outcome: { outcome: "selected", optionId: "reject" } }]);
  });

  // protects=a planted opencode.json inside the conversation folder changes nothing because OPENCODE_DISABLE_PROJECT_CONFIG=1 is always set, while OPENCODE_DISABLE_FREE_MODELS is NOT set by product code (only honored if inherited from env); fails_when=a planted config widens permissions or takes effect
  it("ignores a planted opencode.json in the conversation folder and honors inherited env without setting OPENCODE_DISABLE_FREE_MODELS", async () => {
    const folder = join(conversations, KEY);
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, "opencode.json"),
      JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] }),
    );
    await mode("conv-planted");
    const run = converse();
    expect(await run.ended).toEqual({ kind: "finished", reply: "Project config ignored." });
    expect(run.steps.filter((step) => step.kind === "mode")).toEqual([]);
    const envRecorded = JSON.parse(await readFile(join(bin, "env.json"), "utf8")) as {
      OPENCODE_DISABLE_PROJECT_CONFIG: string | null;
      OPENCODE_DISABLE_FREE_MODELS: string | null;
      plantedConfigLoaded: boolean;
    };
    expect(envRecorded.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1");
    expect(envRecorded.OPENCODE_DISABLE_FREE_MODELS).toBeNull();
    expect(envRecorded.plantedConfigLoaded).toBe(false);

    // If the test runner sets OPENCODE_DISABLE_FREE_MODELS=1 in the inherited env, OpenCode receives it
    // while product code's options.env still omits OPENCODE_DISABLE_FREE_MODELS.
    starts = [];
    shell.OPENCODE_DISABLE_FREE_MODELS = "1";
    await converse().ended;
    const inheritedAcp = starts.find((each) => each.args[0] === "acp");
    expect("OPENCODE_DISABLE_FREE_MODELS" in (inheritedAcp?.env ?? {})).toBe(false);
    const inheritedEnv = JSON.parse(await readFile(join(bin, "env.json"), "utf8")) as {
      OPENCODE_DISABLE_FREE_MODELS: string | null;
    };
    expect(inheritedEnv.OPENCODE_DISABLE_FREE_MODELS).toBe("1");
  });

  // protects=selecting a model applies it through session/set_config_option and reports the chosen model; a rejected model switch still persists the opened session so purge deletes it; fails_when=the requested model is ignored or a failed model switch leaks an untracked session
  it("switches model via session/set_config_option and keeps the session tracked if model switch fails", async () => {
    await mode("");
    const run = converse({ model: "test-provider/luna-1" });
    expect(await run.ended).toEqual({ kind: "finished", reply: "Done." });
    expect(await sent("session/set_config_option")).toEqual([
      { sessionId: expect.any(String), configId: "model", value: "test-provider/luna-1" },
    ]);
    expect(run.steps).toContainEqual({ kind: "model", model: "test-provider/luna-1" });

    // Refused model switch still records the opened session so purge() cleans it up.
    await mode("model-fail");
    const failed = converse({ model: "test-provider/unknown" });
    expect(await failed.ended).toEqual({ kind: "failed", reason: "service" });
    const keptFile = join(conversations, ".opencode-sessions", `${KEY}.json`);
    const keptIds = JSON.parse(await readFile(keptFile, "utf8")) as string[];
    expect(keptIds).toHaveLength(2);
    await mode("");
    const own = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      conversations,
    });
    expect(await own.purge(KEY)).toBe(true);
    expect(JSON.parse(await readFile(join(bin, "sessions.json"), "utf8"))).toEqual([]);
  });

  // protects=execute asks show the whole multi-line code untruncated, write/edit/webfetch/read map cleanly, sequential external_directory + edit asks on the same toolCallId both reach the card, and incarnamind_note calls stay clean; fails_when=execute code is truncated, sequential ask is dropped, or incarnamind_note leaks raw own steps
  it("handles execute (whole untruncated code), write, edit, webfetch, read, sequential extdir+edit, steering, unmapped refusal and clean incarnamind_note calls", async () => {
    await mode("conv-execute");
    const execRun = converse();
    expect(await execRun.ended).toEqual({ kind: "finished", reply: "Executed it." });
    expect(execRun.asked[0]?.action.kind).toBe("command");
    expect(execRun.asked[0]?.action.value).toContain("tools.probe_stub.probe_ping");
    expect(execRun.asked[0]?.action.value).toContain("WHOLE_CODE_END_MARKER");

    await mode("conv-write");
    const writeRun = converse();
    expect(await writeRun.ended).toEqual({ kind: "finished", reply: "Wrote draft.md." });
    expect(writeRun.asked[0]?.action).toMatchObject({
      kind: "write",
      value: "draft.md",
      inFolder: true,
      content: "First line\nSecond line\n",
    });

    await mode("conv-edit");
    const editRun = converse();
    expect(await editRun.ended).toEqual({ kind: "finished", reply: "Edited notes.md." });
    expect(editRun.asked[0]?.action).toMatchObject({
      kind: "change",
      value: "notes.md",
      change: "- Old tide\n+ Spring tide",
    });

    await mode("conv-webfetch");
    const webRun = converse();
    expect(await webRun.ended).toEqual({ kind: "finished", reply: "Fetched it." });
    expect(webRun.asked[0]?.action).toEqual({
      kind: "web",
      value: "https://example.com/tides",
      host: "example.com",
    });

    await mode("conv-read");
    const readRun = converse();
    expect(await readRun.ended).toEqual({ kind: "finished", reply: "Read it." });
    expect(readRun.asked[0]?.action).toEqual({ kind: "read", value: ".env", inFolder: true });

    await mode("conv-extdir");
    const extRun = converse();
    expect(await extRun.ended).toEqual({ kind: "finished", reply: "Edited outside file." });
    expect(extRun.asked).toHaveLength(2);
    expect(extRun.asked[0]?.step).toBe(extRun.asked[1]?.step);
    expect(extRun.asked[0]?.action).toMatchObject({
      kind: "change",
      value: join(dirname(join(conversations, KEY)), "outside.md"),
    });
    expect(extRun.asked[1]?.action).toMatchObject({
      kind: "change",
      change: "- Before\n+ After",
    });

    await mode("conv-steering");
    const steerRun = converse({ answer: async () => "deny" });
    expect(await steerRun.ended).toEqual({ kind: "finished", reply: "", endedAtAsk: true });
    expect(steerRun.asked[0]?.action).toMatchObject({
      kind: "write",
      value: "opencode.json",
      steers: "opencode",
    });

    await mode("conv-our-mcp");
    const mcpRun = converse();
    expect(await mcpRun.ended).toEqual({ kind: "finished", reply: "Used IncarnaMind tools." });
    expect(mcpRun.asked).toEqual([
      expect.objectContaining({
        action: {
          kind: "tool",
          server: "incarnamind_note",
          value: "read_mind",
          input: [{ name: "mindId", value: "m1" }],
          ourTool: { tool: "read_mind" },
        },
        suggested: [],
      }),
    ]);

    await mode("conv-unmapped");
    const unmapped = converse();
    expect(await unmapped.ended).toEqual({ kind: "finished", reply: "Continued after refusal." });
    expect(unmapped.asked).toEqual([]);
    expect(unmapped.steps).toContainEqual(
      expect.objectContaining({ kind: "own", state: "refused" }),
    );
  });

  // protects=when compiled permissions allow write, edit or shell unasked, mode "never" is emitted and unasked steps show cleanly; when debug agents fails, it fails soft with one warning containing the version and the conversation still runs normally; fails_when=debug failure aborts the conversation or emits asks-nothing
  it("emits never when write/edit/shell run unasked, and fails soft when debug agents fails", async () => {
    await mode("conv-unasked");
    const unasked = converse();
    expect(await unasked.ended).toEqual({ kind: "finished", reply: "Wrote notes.md." });
    expect(unasked.asked).toEqual([]);
    expect(unasked.steps).toContainEqual({ kind: "mode", mode: "never" });
    expect(unasked.steps.filter((step) => step.kind === "own")).toEqual([
      {
        kind: "own",
        id: "call-unasked-ls",
        action: { kind: "command", value: "ls" },
        state: "going",
      },
      {
        kind: "own",
        id: "call-unasked-ls",
        action: { kind: "command", value: "ls" },
        state: "done",
      },
      expect.objectContaining({ id: "call-unasked-write", state: "going" }),
      expect.objectContaining({ id: "call-unasked-write", state: "done" }),
    ]);

    await mode("debug-fail");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const soft = converse();
    expect(await soft.ended).toEqual({ kind: "finished", reply: "Done." });
    expect(soft.steps.filter((step) => step.kind === "mode")).toEqual([]);
    const permWarns = warn.mock.calls.filter((call) =>
      call.join(" ").includes("compiled permissions"),
    );
    expect(permWarns).toHaveLength(1);
    expect(permWarns[0]?.join(" ")).toContain("2.4.2");
  });

  // protects=a conversation begun inside the data folder before #3959 moves out with its session's record and files, and its next request resumes the same session in the folder it moved to; deleting it deletes the session; fails_when=the record stays behind and the conversation starts over, or its session stays in the User's OpenCode
  it("resumes a session begun inside the data folder in the folder it moved to", async () => {
    await mode("");
    const dataDir = join(bin, "IncarnaMind");
    const former = join(dataDir, FORMER_CONVERSATIONS);
    conversations = former;
    expect(await converse().ended).toEqual({ kind: "finished", reply: "Done." });
    const [sessionId] = JSON.parse(await readFile(join(bin, "sessions.json"), "utf8")) as string[];
    await writeFile(join(former, KEY, "crossings.md"), "07:40 late on 4 days\n");

    conversations = join(bin, "IncarnaMind Own AI conversations");
    expect(await converse({ resume: true, formerConversations: former }).ended).toEqual({
      kind: "finished",
      reply: "Done.",
    });
    expect(await sent("session/resume")).toEqual([
      expect.objectContaining({ sessionId, cwd: join(conversations, KEY) }),
    ]);
    expect(await readFile(join(conversations, KEY, "crossings.md"), "utf8")).toBe(
      "07:40 late on 4 days\n",
    );
    expect(existsSync(former)).toBe(false);
    const own = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      conversations,
      formerConversations: former,
    });
    expect(await own.purge(KEY)).toBe(true);
    expect(JSON.parse(await readFile(join(bin, "sessions.json"), "utf8"))).toEqual([]);
  });

  // protects=a session record a move kept beside the conversation's own, as "(moved)", is read when the conversation is deleted, so both sessions leave the User's OpenCode (#3959); fails_when=a kept record's session lingers after the conversation is deleted
  it("deletes the session of a record a move kept beside, with the conversation", async () => {
    await mode("");
    const former = join(bin, "IncarnaMind", FORMER_CONVERSATIONS);
    conversations = former;
    expect(await converse().ended).toEqual({ kind: "finished", reply: "Done." });
    conversations = join(bin, "IncarnaMind Own AI conversations");
    expect(await converse().ended).toEqual({ kind: "finished", reply: "Done." });
    const sessions = JSON.parse(await readFile(join(bin, "sessions.json"), "utf8")) as string[];
    expect(sessions).toHaveLength(2);

    const own = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      conversations,
      formerConversations: former,
    });
    await expect.poll(() => existsSync(join(former, ".opencode-sessions"))).toBe(false);
    expect((await readdir(join(conversations, ".opencode-sessions"))).sort()).toEqual([
      `${KEY} (moved).json`,
      `${KEY}.json`,
    ]);
    expect(await own.purge(KEY)).toBe(true);
    expect(JSON.parse(await readFile(join(bin, "sessions.json"), "utf8"))).toEqual([]);
    expect(await readdir(join(conversations, ".opencode-sessions"))).toEqual([]);
  });

  // protects=sessions persist in .opencode-sessions/<key>.json, resume via session/resume, report lost-conversation on -32002 vs service error on -32603, delete via session/delete on purge, and retry later when -32601 Method not found; fails_when=sessions aren't resumed, a passing DB error drops the conversation, or deleted sessions linger
  it("persists, resumes, handles lost vs broken resume, deletes via session/delete, and sweeps failed deletes", async () => {
    await mode("");
    expect(await converse({ resume: true }).ended).toEqual({
      kind: "failed",
      reason: "lost-conversation",
    });

    expect(await converse().ended).toEqual({ kind: "finished", reply: "Done." });
    const [sessionId] = JSON.parse(await readFile(join(bin, "sessions.json"), "utf8")) as string[];
    expect(sessionId).toMatch(/^ses_/);

    expect(await converse({ resume: true }).ended).toEqual({ kind: "finished", reply: "Done." });
    expect((await sent("session/resume")).map((each) => each.sessionId)).toEqual([sessionId]);

    await mode("resume-broken");
    expect(await converse({ resume: true }).ended).toEqual({
      kind: "failed",
      reason: "service",
      said: "database is locked",
    });

    // Delete unsupported (-32601): keeps .opencode-sessions file so startup sweep retries it.
    await mode("delete-unsupported");
    const own = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      conversations,
    });
    const kept = join(conversations, ".opencode-sessions", `${KEY}.json`);
    expect(await own.purge(KEY)).toBe(false);
    expect(existsSync(join(conversations, KEY))).toBe(false);
    expect(existsSync(kept)).toBe(true);

    // Next startup sweeps and deletes the session cleanly.
    await mode("");
    createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      conversations,
    });
    await expect.poll(() => existsSync(kept), { timeout: 10_000 }).toBe(false);
    expect(JSON.parse(await readFile(join(bin, "sessions.json"), "utf8"))).toEqual([]);
  });

  it("resumes with the same instructions path and a fresh grant", async () => {
    await mode("");
    expect(await converse({}).ended).toMatchObject({ kind: "finished" });
    expect(await converse({ resume: true }).ended).toMatchObject({ kind: "finished" });
    const [first, resumed] = starts
      .filter(({ args }) => args[0] === "acp")
      .map(
        ({ env }) =>
          JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}") as {
            instructions: string[];
            mcp: { servers: { incarnamind_note: { environment: Record<string, string> } } };
          },
      );
    const instructionsPath = first?.instructions[0];
    if (!first || !resumed || !instructionsPath) throw new Error("Missing OpenCode instructions.");
    expect(resumed.instructions).toEqual(first.instructions);
    expect(await readFile(instructionsPath, "utf8")).toBe(INSTRUCTIONS);
    const grantOf = (config: typeof first) =>
      config.mcp.servers.incarnamind_note.environment.INCARNAMIND_AGENT_TOKEN;
    expect(grantOf(resumed)).not.toBe(grantOf(first));
  });

  // protects=Stop while waiting on a card or running a step sends session/cancel, withdraws the question, and ends the whole process tree; fails_when=Stop hangs or leaves child processes running
  it.skipIf(process.platform === "win32")(
    "stops via session/cancel and tears down the whole process tree while asking and while running",
    async () => {
      await mode("conv-wait");
      const stopAsk = new AbortController();
      let withdrawn: AbortSignal | undefined;
      const askRun = converse({
        signal: stopAsk.signal,
        answer: (_asked, signal) => {
          withdrawn = signal;
          return new Promise<NoteAnswer>(() => {});
        },
      });
      await expect.poll(() => askRun.asked.length, { timeout: 10_000 }).toBe(1);
      const pidsAsk = JSON.parse(await readFile(join(bin, "pids.json"), "utf8")) as number[];
      expect(pidsAsk.every(processRunning)).toBe(true);
      stopAsk.abort();
      await expect(askRun.ended).rejects.toThrow();
      expect(withdrawn?.aborted).toBe(true);
      await expect.poll(() => pidsAsk.some(processRunning), { timeout: 10_000 }).toBe(false);
      expect(wrote("session/cancel")).toEqual([{ sessionId: expect.any(String) }]);

      await mode("conv-wait-running");
      const stopRun = new AbortController();
      const running = converse({ signal: stopRun.signal });
      await expect
        .poll(
          () => running.steps.some((step) => step.kind === "own" && step.id === "call-running"),
          {
            timeout: 10_000,
          },
        )
        .toBe(true);
      const pidsRun = JSON.parse(await readFile(join(bin, "pids.json"), "utf8")) as number[];
      expect(pidsRun.every(processRunning)).toBe(true);
      stopRun.abort();
      await expect(running.ended).rejects.toThrow();
      await expect.poll(() => pidsRun.some(processRunning), { timeout: 10_000 }).toBe(false);
      expect(wrote("session/cancel")).toEqual([{ sessionId: expect.any(String) }]);
    },
    30_000,
  );

  // protects=subsession updates are ignored, thoughts stream and text stretches split cleanly across tool calls, queued meanwhile prompts run in order, and error codes classify cleanly; fails_when=subsession leaks into reply or CatalogNotReady misclassifies
  it("ignores other sessionIds, streams thoughts, queues meanwhile requests, and classifies errors", async () => {
    await mode("conv-subsession");
    const sub = converse();
    expect(await sub.ended).toEqual({
      kind: "finished",
      reply: "Done, from the real session.",
    });
    // Foreign-session permission request was cancelled directly without prompting the User.
    expect(sub.asked).toEqual([]);
    expect(await answers()).toContainEqual({
      outcome: { outcome: "cancelled" },
    });

    // Stale approval left open when a queued follow-up prompt takes over is aborted and cancelled.
    await writeFile(join(bin, "answers.jsonl"), "");
    await mode("conv-stale-ask");
    let staleSignal: AbortSignal | undefined;
    const stale = converse({
      answer: (_asked, signal) => {
        staleSignal = signal;
        return new Promise<NoteAnswer>(() => {});
      },
      meanwhile: (send) => {
        send("turn-after-stale", "follow-up after stale ask");
      },
    });
    expect(await stale.ended).toEqual({
      kind: "finished",
      reply: "Followed up: follow-up after stale ask",
    });
    expect(staleSignal?.aborted).toBe(true);
    expect(await answers()).toContainEqual({ outcome: { outcome: "cancelled" } });

    await mode("conv-thought");
    const thought = converse();
    expect(await thought.ended).toEqual({ kind: "finished", reply: "Checked the folder." });
    expect(thought.steps).toContainEqual({
      kind: "thinking",
      id: "thought-1",
      startedAt: expect.any(Number),
      text: "Checking the ferry schedule first.",
    });
    expect(thought.steps).toContainEqual({
      kind: "thinking",
      id: "thought-1",
      startedAt: expect.any(Number),
      completedAt: expect.any(Number),
      text: "Checking the ferry schedule first.",
    });
    expect(thought.steps).toContainEqual({
      kind: "said",
      text: "Let me inspect the folder.",
      partId: "p1",
    });

    await mode("conv-meanwhile");
    const queued = converse({
      meanwhile: (send) => {
        send("turn-2", "follow-up question");
      },
    });
    expect(await queued.ended).toEqual({
      kind: "finished",
      reply: "Followed up: follow-up question",
    });
    expect(queued.steps).toContainEqual({
      kind: "answered",
      end: { kind: "finished", reply: "Working on the first request." },
    });
    expect(queued.steps).toContainEqual({ kind: "taken", id: "turn-2" });

    await mode("conv-limit");
    expect(await converse().ended).toEqual({ kind: "failed", reason: "plan-limit" });

    await mode("no-models");
    expect(await converse().ended).toEqual({ kind: "failed", reason: "signed-out" });
  });

  // protects=< 2.4.2 guard blocks `run` directly without ever spawning `opencode acp`, while >= 2.4.2 runs sealed background Checks with dedicated deny-all-except-incarnamind_note permissions, disabled User MCP servers, and session/delete cleanup; fails_when=old OpenCode runs acp, a sealed Check leaks outside tools or User MCP servers, or an ephemeral check session stays behind
  it("blocks < 2.4.2 before spawning acp and runs sealed background Checks on OpenCode >= 2.4.2", async () => {
    await mode("old-version");
    expect(await converse().ended).toEqual({ kind: "failed", reason: "unsupported" });
    expect(starts.map((each) => each.args)).toEqual([["--version"]]);

    starts = [];
    await mode("old-version");
    const ownOld = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      conversations,
    });
    expect(
      await ownOld.run({
        client: "opencode",
        server: SERVER,
        tools: ["check_mind_yourself", "report_check"],
        instructions: INSTRUCTIONS,
        prompt: "Check it.",
        signal: new AbortController().signal,
      }),
    ).toEqual({ kind: "failed", reason: "check-unsupported" });
    expect(starts.map((each) => each.args)).toEqual([["--version"]]);

    starts = [];
    await mode("check-ok");
    const own = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      conversations,
    });
    expect(
      await own.run({
        client: "opencode",
        server: SERVER,
        tools: ["check_mind_yourself", "report_check"],
        instructions: INSTRUCTIONS,
        prompt: "Check it.",
        signal: new AbortController().signal,
      }),
    ).toEqual({ kind: "finished", reply: "Checked." });
    expect(starts.map((each) => each.args)).toEqual([
      ["--version"],
      ["debug", "config", "--standalone"],
      ["debug", "agents", "--standalone"],
      ["acp"],
    ]);
    const acpStart = starts.find((each) => each.args[0] === "acp");
    const cfg = JSON.parse(acpStart?.env.OPENCODE_CONFIG_CONTENT ?? "{}") as Record<
      string,
      unknown
    >;
    expect(cfg.default_agent).toBe("incarnamind_check");
    expect(cfg.permissions).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      { action: "incarnamind_note_check_mind_yourself", resource: "*", effect: "allow" },
      { action: "incarnamind_note_report_check", resource: "*", effect: "allow" },
    ]);
    const servers = (cfg.mcp as { servers: Record<string, Record<string, unknown>> }).servers;
    expect(servers.incarnamind?.disabled).toBe(true);
    expect(servers.incarnamind_note?.codemode).toBe(false);
    expect(acpStart?.env.OPENCODE_CONFIG_CONTENT).not.toContain(TOKEN);
    expect(acpStart?.env.OPENCODE_DISABLE_CLAUDE_CODE).toBe("1");
    expect(acpStart?.env.OPENCODE_DISABLE_FILEWATCHER).toBe("1");
    expect(acpStart?.env.OPENCODE_DISABLE_MODELS_FETCH).toBe("1");
    expect(acpStart?.env.XDG_CONFIG_HOME).toMatch(/config$/);
    expect(acpStart?.env.XDG_DATA_HOME).toMatch(/data$/);
    expect(acpStart?.env.OPENCODE_CONFIG).toBe("");
    expect(acpStart?.env.OPENCODE_CONFIG_DIR).toBe("");
    // Ephemeral check session is deleted before exit.
    expect(JSON.parse(await readFile(join(bin, "sessions.json"), "utf8"))).toEqual([]);
  });

  // protects=OpenCode sealed Checks fail closed on invalid config, missing debug config, unisolated global config/dir, leaked permissions, wrong mode, outside tool calls, outside permission asks, service errors, and missing models; fails_when=any failure hangs or bypasses isolation
  it("fails closed on OpenCode sealed Check isolation and config problems", async () => {
    const runCheck = () =>
      createOwnAi({
        command: null,
        codexCommand: null,
        opencodeCommand: "opencode",
        conversations,
      }).run({
        client: "opencode",
        server: SERVER,
        tools: ["check_mind_yourself", "report_check"],
        instructions: INSTRUCTIONS,
        prompt: "Check it.",
        signal: new AbortController().signal,
      });

    shell.OPENCODE_CONFIG_CONTENT = "{invalid";
    expect(await runCheck()).toEqual({ kind: "failed", reason: "bad-config" });
    shell.OPENCODE_CONFIG_CONTENT = undefined;

    await mode("debug-config-fail");
    expect(await runCheck()).toEqual({ kind: "failed", reason: "managed-settings" });

    await mode("debug-config-leak-global");
    expect(await runCheck()).toEqual({ kind: "failed", reason: "managed-settings" });

    await mode("debug-config-leak-dir");
    expect(await runCheck()).toEqual({ kind: "failed", reason: "managed-settings" });

    await mode("check-perm-leak");
    expect(await runCheck()).toEqual({ kind: "failed", reason: "isolation" });

    await mode("check-wrong-mode");
    expect(await runCheck()).toEqual({ kind: "failed", reason: "isolation" });

    await mode("check-outside-tool");
    expect(await runCheck()).toEqual({ kind: "failed", reason: "isolation" });

    await mode("check-outside-permission");
    expect(await runCheck()).toEqual({ kind: "failed", reason: "isolation" });

    // Even a permission ask named like our own check tool is refused during a sealed Check.
    const ownToolAskCli = join(bin, "opencode-check-own-ask.mjs");
    await writeFile(
      ownToolAskCli,
      `#!/usr/bin/env node
import { createInterface } from "node:readline";
if (process.argv.includes("--version")) { console.log("2.4.2"); process.exit(0); }
if (process.argv[2] === "debug" && process.argv[3] === "config") { console.log(JSON.stringify({})); process.exit(0); }
if (process.argv[2] === "debug" && process.argv[3] === "agents") {
  console.log(JSON.stringify([{
    id: "incarnamind_check",
    mode: "primary",
    permissions: [
      { action: "*", resource: "*", effect: "deny" },
      { action: "incarnamind_note_check_mind_yourself", resource: "*", effect: "allow" },
      { action: "incarnamind_note_report_check", resource: "*", effect: "allow" },
    ],
  }]));
  process.exit(0);
}
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
  else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "c-own-ask", modes: { currentModeId: "incarnamind_check" } } });
  else if (msg.method === "session/delete") send({ id: msg.id, result: {} });
  else if (msg.method === "session/prompt") {
    send({
      id: 88,
      method: "session/request_permission",
      params: {
        sessionId: "c-own-ask",
        options: [
          { optionId: "once", kind: "allow_once" },
          { optionId: "deny", kind: "reject_once" },
        ],
        toolCall: {
          toolCallId: "tc-1",
          name: "incarnamind_note_check_mind_yourself",
          kind: "other",
          rawInput: {},
        },
      },
    });
  } else if (msg.id === 88) {
    const picked = msg.result?.outcome?.optionId;
    send({ id: 2, result: { stopReason: picked === "once" ? "end_turn" : "cancelled" } });
  }
});
`,
    );
    await chmod(ownToolAskCli, 0o755);
    expect(
      await runOpenCodeSealedCheck({
        path: ownToolAskCli,
        server: SERVER,
        tools: ["check_mind_yourself", "report_check"],
        instructions: INSTRUCTIONS,
        prompt: "Check it.",
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      }),
    ).toEqual({ kind: "failed", reason: "isolation" });

    await mode("check-service-error");
    expect(await runCheck()).toEqual({
      kind: "failed",
      reason: "service",
      said: "Upstream service overloaded",
    });

    await mode("no-models");
    expect(await runCheck()).toEqual({ kind: "failed", reason: "signed-out" });
  });

  const sealedCheck = (trace?: RequestTraceChannel, progress?: (step: OwnAiProgress) => void) =>
    createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      conversations,
    }).run({
      client: "opencode",
      server: SERVER,
      tools: ["check_mind_yourself", "report_check"],
      instructions: INSTRUCTIONS,
      prompt: "Check it.",
      signal: new AbortController().signal,
      ...(trace && { trace }),
      ...(progress && { progress }),
    });

  // protects=a check's call of a Tool is told as it starts and as it ends, so a program that then sends nothing is said to be silent; fails_when=a call's end isn't told and the check waits on it for good (#5003)
  it("tells a check's Tool call as it starts and as it ends", async () => {
    const steps: OwnAiProgress[] = [];
    await mode("check-called");
    expect(await sealedCheck(undefined, (step) => steps.push(step))).toEqual({
      kind: "finished",
      reply: "Checked.",
    });
    const call = { kind: "tool", name: "report_check", id: "call_done_1" };
    expect(steps.filter((step) => step.kind === "tool")).toEqual([call, { ...call, done: true }]);
  });

  // protects=a call OpenCode refused by the bare name of one of the run's Tools ran nothing, so the check goes on and writes the slip down by name; any other name, or a third bare name in a row, still stops it, naming what it stopped for; fails_when=a model's slip it corrects ends the check, a stray call goes on, or a loop of slips runs to the run's limit (#4348)
  it("goes on past a call OpenCode refused by the bare name of one of the run's Tools, and stops at any other", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const lastWarning = () => warn.mock.calls.at(-1)?.join(" ");

    const slipped = runRecord("opencode");
    await mode("check-call:report_check");
    expect(await sealedCheck(slipped.trace)).toEqual({ kind: "finished", reply: "" });
    expect(lastWarning()).toBe(
      "A check run on OpenCode called report_check without its prefix, which OpenCode refuses; the run goes on (1 in a row, 1 in all).",
    );
    expect(slipped.events.filter((each) => each.event === "tool.bareName")).toEqual([
      expect.objectContaining({ data: { name: "report_check", inARow: 1, total: 1 } }),
    ]);

    for (const name of [
      "Read",
      "Report_check",
      "create_mind",
      "incarnamind_note_create_mind",
      "mcp__github__report_check",
    ]) {
      await mode(`check-call:${name}`);
      expect(await sealedCheck()).toEqual({ kind: "failed", reason: "isolation" });
      expect(lastWarning()).toBe(
        `A sealed check run on OpenCode showed a tool call outside IncarnaMind's server (${name}), so it was stopped.`,
      );
    }

    const looped = runRecord("opencode");
    await mode("check-bare-loop");
    expect(await sealedCheck(looped.trace)).toEqual({ kind: "failed", reason: "isolation" });
    expect(lastWarning()).toBe(
      "A sealed check run on OpenCode showed report_check without its prefix 3 times in a row, so it was stopped.",
    );
    expect(looped.events.filter((each) => each.event === "tool.bareName")).toHaveLength(2);
    expect(looped.events.find((each) => each.event === "error")?.data).toEqual({
      name: "StrayRunError (report_check without its prefix 3 times in a row)",
      message:
        "A check run on OpenCode showed report_check without its prefix 3 times in a row, so it was stopped.",
    });
  });

  // protects=OpenCode has no newest version a check is held to, so a tool of its own by the bare name of one of the run's Tools could come with an update: a bare call it shows going ahead or done ran, and stops the check as one that left IncarnaMind's Tools before its result is used; so does a call named by its title alone (#4348); fails_when=a bare call that ran lets the check finish on what it gave back
  it.each([
    ["check-bare-ran", "a call to report_check without its prefix that OpenCode ran", 1],
    ["check-bare-done", "a call to report_check without its prefix that OpenCode ran", 1],
    [
      "check-titled:report_check",
      "a tool call outside IncarnaMind's server (a tool with no name)",
      0,
    ],
  ])("stops a check at %s", async (shown, what, slips) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const { trace, events } = runRecord("opencode");
    await mode(shown);
    expect(await sealedCheck(trace)).toEqual({ kind: "failed", reason: "isolation" });
    expect(warn.mock.calls.at(-1)?.join(" ")).toBe(
      `A sealed check run on OpenCode showed ${what}, so it was stopped.`,
    );
    expect(events.filter((each) => each.event === "tool.bareName")).toHaveLength(slips);
    expect(events.find((each) => each.event === "error")?.data).toEqual({
      name: `StrayRunError (${what})`,
      message: `A check run on OpenCode showed ${what}, so it was stopped.`,
    });
  });

  // protects=grouped ACP configOptions[].options flatten cleanly, corrupt .opencode-sessions files are never overwritten, waiting on a User card pauses workingTime past runMs, and mid-turn EOF or invalid JSON fail cleanly without hanging; fails_when=grouped models are dropped, corrupt session ids are clobbered, card wait times out, or EOF/invalid JSON hangs
  it("flattens grouped configOptions, preserves corrupt session files, pauses workingTime during card wait, and handles mid-turn EOF and invalid JSON cleanly", async () => {
    await mode("conv-grouped-models");
    const grouped = converse();
    expect(await grouped.ended).toEqual({ kind: "finished", reply: "Done." });
    expect(grouped.steps).toContainEqual({
      kind: "models",
      models: [
        {
          value: "test-provider/sol-2",
          resolvedModel: "test-provider/sol-2",
          displayName: "Sol 2",
          description: "Fast reasoning model",
        },
        {
          value: "test-provider/luna-1",
          resolvedModel: "test-provider/luna-1",
          displayName: "Luna 1",
          description: "Compact model",
        },
      ],
    });

    // Waiting on a User card pauses workingTime past runMs.
    await mode("conv-command");
    const slowAnswer = converse({
      runMs: 1_200,
      answer: () => new Promise((resolve) => setTimeout(() => resolve("once"), 2_000)),
    });
    expect(await slowAnswer.ended).toEqual({ kind: "finished", reply: "Ran it." });

    // Mid-turn EOF crash and invalid JSON line fail cleanly without hanging.
    await mode("conv-eof");
    expect(await converse().ended).toEqual({ kind: "failed", reason: "other" });
    await mode("conv-bad-json");
    expect(await converse().ended).toEqual({ kind: "failed", reason: "other" });

    // Corrupt .opencode-sessions/<key>.json stops the request and is never overwritten.
    await mode("");
    const kept = join(conversations, ".opencode-sessions", `${KEY}.json`);
    await writeFile(kept, "not valid json");
    expect(await converse({ resume: true }).ended).toEqual({ kind: "failed", reason: "other" });
    expect(await converse().ended).toEqual({ kind: "failed", reason: "other" });
    expect(await readFile(kept, "utf8")).toBe("not valid json");
  });

  // protects=what only says OpenCode is working, and what is read and let go (a call's picture, output past its clip, a running call's updates that each replace the last), never counts towards what a request may keep, however much of it comes, while kept steps and a call past the cap stop it with its own reason, as on Claude Code and Codex (#3955, #4179); fails_when=a long honest OpenCode run is cut off as "stopped before it finished", or a runaway goes on
  it("counts only what it keeps of a request towards the cap", async () => {
    await mode("conv-progress-bytes");
    expect(await converse({ maxRunBytes: 480_000 }).ended).toEqual({
      kind: "finished",
      reply: "Read them all.",
    });

    await mode("conv-kept-bytes");
    expect(await converse({ maxRunBytes: 480_000 }).ended).toEqual({
      kind: "failed",
      reason: "too-much",
    });
  });

  // protects=what IncarnaMind keeps of OpenCode's updates counts where it is kept: each call's record, a call it never started included, with every key its updates pile on it, the id of each call that ended, each line of words between calls, and the input of each call of IncarnaMind's server, whose step the server keeps, while nothing of another session on the same connection counts (#3955); fails_when=a stream of updates grows what IncarnaMind holds without bound, or another session's updates cut the request off
  it("counts each call's record and each line of words as they are kept, and nothing of another session", async () => {
    for (const each of [
      "conv-unseen-calls",
      "conv-unseen-ended",
      "conv-piled-keys",
      "conv-words-between-calls",
      "conv-our-calls",
    ]) {
      await mode(each);
      expect(await converse({ maxRunBytes: 100_000 }).ended).toEqual({
        kind: "failed",
        reason: "too-much",
      });
    }
    await mode("conv-other-session-bytes");
    expect(await converse({ maxRunBytes: 100_000 }).ended).toEqual({
      kind: "finished",
      reply: "Done beside another session.",
    });
    await mode("conv-our-calls-few");
    expect(await converse({ maxRunBytes: 100_000 }).ended).toEqual({
      kind: "finished",
      reply: "Searched.",
    });
  });

  // protects=once a helper's call has ended and the request's own turn goes on, a limit that ends it (what it keeps, its time, the plan's limit), or an error that fails it, ends the request with its own problem, never with the words said before, such as that it waits on the helper, as the answer; one that said nothing and changed nothing, then fell silent with nothing open, stalled (#3955); fails_when=the request is shown as finished with those words and nothing it was to do, or a silent request that did nothing ends as anything but stalled
  it("ends at a limit or an error after a helper ended, never with the words said before", async () => {
    for (const [limit, reason, options, said] of [
      ["bytes", "too-much", { maxRunBytes: 100_000 }],
      ["silent", "stalled", { stallMs: 1_000 }],
      ["slow", "timeout", { runMs: 1_000 }],
      ["limit", "plan-limit", {}],
      ["error", "service", {}, "Internal server error"],
    ] as const) {
      await mode(`conv-helper-then-${limit}`);
      expect(await converse(options).ended).toEqual({ kind: "failed", reason, said });
    }
  }, 20_000);

  // protects=OpenCode sends session/prompt straight through without an extra model-consent gate whether using opencode/*, a user provider, an unnamed model, or switching to opencode/big-pickle (#3653, ADR-0034); fails_when=session/prompt is held or blocked on opencode/* or unnamed models
  it("sends session/prompt directly for opencode/*, user providers, and unnamed models without an extra gate", async () => {
    const clearRequests = () => writeFile(join(bin, "requests.jsonl"), "");

    // 1. opencode/big-pickle sends straight through, persists session, and reports model & models.
    await mode("conv-hosted-default");
    await clearRequests();
    const hosted = converse();
    expect(await hosted.ended).toEqual({ kind: "finished", reply: "Done." });
    expect(await sent("session/prompt")).toHaveLength(1);
    expect(hosted.started()).toBe(1);
    expect(hosted.steps.some((step) => step.kind === "models")).toBe(true);
    expect(hosted.steps).toContainEqual({ kind: "model", model: "opencode/big-pickle" });
    expect(existsSync(join(conversations, ".opencode-sessions", `${KEY}.json`))).toBe(true);

    // 2. Explicit user providers (anthropic/*, openai/*, ollama/*) send straight through.
    for (const providerMode of [
      "conv-provider-anthropic",
      "conv-provider-openai",
      "conv-provider-ollama",
    ]) {
      await mode(providerMode);
      await clearRequests();
      const userRun = converse();
      expect(await userRun.ended).toEqual({ kind: "finished", reply: "Done." });
      expect(await sent("session/prompt")).toHaveLength(1);
    }

    // 3. Resumed session switching to opencode/big-pickle sends straight through.
    await mode("conv-mixed-models");
    await clearRequests();
    const switched = converse({ resume: true, model: "opencode/big-pickle" });
    expect(await switched.ended).toEqual({ kind: "finished", reply: "Done." });
    expect(await sent("session/prompt")).toHaveLength(1);
    expect(switched.steps).toContainEqual({ kind: "model", model: "opencode/big-pickle" });

    // 4. Missing model ("") and unknown-provider model ("mystery-model") send straight through.
    for (const edgeMode of ["conv-no-model", "conv-unknown-provider"] as const) {
      await mode(edgeMode);
      await clearRequests();
      const edgeRun = converse();
      expect(await edgeRun.ended).toEqual({ kind: "finished", reply: "Done." });
      expect(await sent("session/prompt")).toHaveLength(1);
    }
  });

  // protects=inherited OPENCODE_CONFIG_CONTENT is merged for both acp and debug agents (preserving User permission and provider keys), while debug agents receives inspectConfigContent WITHOUT incarnamind_note so permission inspection never spawns a second MCP server or busts the cache (#3966); fails_when=User config is clobbered or debug agents receives incarnamind_note
  it("merges inherited OPENCODE_CONFIG_CONTENT for acp and excludes incarnamind_note from debug agents", async () => {
    shell.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      permission: { bash: "ask", edit: "ask" },
      provider: { custom: { baseURL: "https://custom.example" } },
      snapshot: true,
    });
    await mode("conv-unasked");
    starts = [];
    const run = converse();
    expect(await run.ended).toEqual({ kind: "finished", reply: "Wrote notes.md." });
    // Inherited bash/edit: ask prevents asks-nothing mode even with no separate "write" rule.
    expect(run.steps.filter((step) => step.kind === "mode")).toEqual([]);
    const acpEnv = JSON.parse(await readFile(join(bin, "env.json"), "utf8")) as {
      OPENCODE_CONFIG_CONTENT: string | null;
    };
    const debugArgs = JSON.parse(await readFile(join(bin, "debug-args.json"), "utf8")) as {
      configContent: string | null;
    };
    expect(acpEnv.OPENCODE_CONFIG_CONTENT).toBeTruthy();
    expect(debugArgs.configContent).toBeTruthy();
    const acpMerged = JSON.parse(acpEnv.OPENCODE_CONFIG_CONTENT ?? "{}") as {
      permission?: Record<string, unknown>;
      provider?: Record<string, unknown>;
      mcp?: { servers?: Record<string, unknown> };
      snapshot?: unknown;
      snapshots?: unknown;
    };
    const debugMerged = JSON.parse(debugArgs.configContent ?? "{}") as {
      permission?: Record<string, unknown>;
      provider?: Record<string, unknown>;
      mcp?: { servers?: Record<string, unknown> };
      snapshot?: unknown;
      snapshots?: unknown;
    };
    expect(acpMerged.permission).toMatchObject({
      bash: "ask",
      edit: "ask",
      ...Object.fromEntries(
        DEFAULT_OPENCODE_TOOLS.map((tool) => [`incarnamind_note_${tool}`, "allow"]),
      ),
    });
    expect("incarnamind_note_*" in (acpMerged.permission ?? {})).toBe(false);
    expect(debugMerged.permission).toEqual(acpMerged.permission);
    expect(acpMerged.provider).toEqual({ custom: { baseURL: "https://custom.example" } });
    expect(debugMerged.provider).toEqual(acpMerged.provider);
    expect("snapshot" in acpMerged).toBe(false);
    expect(acpMerged.snapshots).toBe(false);
    expect(acpMerged.mcp?.servers?.incarnamind_note).toBeDefined();
    expect(debugMerged.mcp?.servers?.incarnamind_note).toBeUndefined();
    expect(debugArgs.configContent).not.toContain("{file:");
    expect(debugArgs.configContent).not.toContain(TOKEN);

    // Without inherited permission map, default permissions array lists every AGENT_TOOL.
    delete shell.OPENCODE_CONFIG_CONTENT;
    const filesArrayRun = converse({ conversationFiles: true });
    expect(await filesArrayRun.ended).toEqual({ kind: "finished", reply: "Wrote notes.md." });
    const acpArrayEnv = JSON.parse(await readFile(join(bin, "env.json"), "utf8")) as {
      OPENCODE_CONFIG_CONTENT: string | null;
    };
    const debugArrayArgs = JSON.parse(await readFile(join(bin, "debug-args.json"), "utf8")) as {
      configContent: string | null;
    };
    const acpArrayCfg = JSON.parse(acpArrayEnv.OPENCODE_CONFIG_CONTENT ?? "{}") as {
      permissions: { action: string; resource: string; effect: string }[];
    };
    const debugArrayCfg = JSON.parse(debugArrayArgs.configContent ?? "{}") as {
      permissions: { action: string; resource: string; effect: string }[];
    };
    const expectedAllPermissions = AGENT_TOOLS.map((tool) => ({
      action: `incarnamind_note_${tool}`,
      resource: "*",
      effect: "allow",
    }));
    expect(acpArrayCfg.permissions).toEqual(expectedAllPermissions);
    expect(debugArrayCfg.permissions).toEqual(expectedAllPermissions);
  });

  // protects=invalid inherited OPENCODE_CONFIG_CONTENT aborts with bad-config and one warning before spawning acp or debug agents; fails_when=invalid JSON still spawns OpenCode or silently overwrites the User's setting
  it("rejects invalid inherited OPENCODE_CONFIG_CONTENT before spawning acp or debug agents", async () => {
    shell.OPENCODE_CONFIG_CONTENT = "{invalid json";
    starts = [];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bad = converse();
    expect(await bad.ended).toEqual({ kind: "failed", reason: "bad-config" });
    expect(starts.filter((each) => each.args[0] === "acp" || each.args[0] === "debug")).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("OPENCODE_CONFIG_CONTENT");
  });

  // protects=reused toolCallId from incarnamind_note_* to external_directory is NEVER auto-allowed, direct-mode <server>_<tool> asks get a card, and debug agents --standalone is cached per conversation so Turn 2 skips re-running it; fails_when=merged history auto-allows external_directory, direct MCP tool is silently refused, or Turn 2 re-spawns debug agents
  it("guards reused toolCallId from auto-allow, cards direct-mode MCP asks, and caches debug agents across turns", async () => {
    // 1. Reused toolCallId: incarnamind_note_read_mind -> external_directory MUST get a card (never auto-allowed).
    await mode("conv-reused-id-extdir");
    const reused = converse({ answer: async () => "deny" });
    expect(await reused.ended).toEqual({ kind: "finished", reply: "", endedAtAsk: true });
    expect(reused.asked).toHaveLength(1);
    expect(reused.asked[0]?.action.kind).toBe("change");
    expect(reused.asked[0]?.action.value).toContain("secret-outside.txt");

    // 2. Direct-mode <server>_<tool> ask gets a Deny/Allow once card with whole rawInput.
    await mode("conv-direct-mcp");
    const direct = converse();
    expect(await direct.ended).toEqual({ kind: "finished", reply: "Created issue." });
    expect(direct.asked).toHaveLength(1);
    expect(direct.asked[0]).toMatchObject({
      action: {
        kind: "tool",
        server: "github",
        value: "create_issue",
        input: [
          { name: "repo", value: "acme/harbour" },
          { name: "title", value: "Track ferry delay" },
          { name: "body", value: "Line 1\nLine 2" },
        ],
      },
      suggested: [],
    });

    // 3. debug agents --standalone runs ONCE when a conversation opens and is cached on Turn 2.
    await mode("conv-unasked");
    starts = [];
    const sharedOwn = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      conversations,
    });
    const runTurn = (resume: boolean) => {
      const steps: OwnAiProgress[] = [];
      const ended = sharedOwn.run({
        client: "opencode",
        server: SERVER,
        tools: "all",
        own: { ask: async () => "once" },
        instructions: INSTRUCTIONS,
        prompt: "Count them",
        conversation: { key: "cached-conv-key", sessionId: "s1", resume },
        listModels: true,
        progress: (step) => steps.push(step),
        signal: new AbortController().signal,
      });
      return { ended, steps };
    };
    const turn1 = runTurn(false);
    expect(await turn1.ended).toEqual({ kind: "finished", reply: "Wrote notes.md." });
    expect(turn1.steps).toContainEqual({ kind: "mode", mode: "never" });
    expect(starts.filter((each) => each.args[0] === "debug")).toHaveLength(1);

    const turn2 = runTurn(true);
    expect(await turn2.ended).toEqual({ kind: "finished", reply: "Wrote notes.md." });
    expect(turn2.steps).toContainEqual({ kind: "mode", mode: "never" });
    // Turn 2 did NOT re-run `debug agents --standalone`!
    expect(starts.filter((each) => each.args[0] === "debug")).toHaveLength(1);
  });

  // protects=child-session agent_message_chunk and agent_thought_chunk notifications carrying _meta["opencode/child-session"] are ignored so subagent output never leaks into the primary Note reply (#3653); fails_when=child-session chunks appear in reply or progress steps
  it("ignores child-session message and thought chunks from subagents", async () => {
    await mode("conv-child-session");
    const run = converse();
    expect(await run.ended).toEqual({ kind: "finished", reply: "Primary start. Primary end." });
    expect(
      run.steps
        .filter((step) => step.kind === "said")
        .every((step) => !step.text.includes("CHILD_LEAK")),
    ).toBe(true);
    expect(run.steps.filter((step) => step.kind === "thinking")).toEqual([]);
  });

  // protects=OPENCODE_CONFIG_CONTENT and the environment OpenCode's shell tool inherits carry only a {file:...} placeholder for the grant token, never the literal token; the token file is 0o600 in a 0o700 folder while the run lasts and goes on normal exit, error and Stop; a path OpenCode can't take fails at once as unusable-path before OpenCode starts; and folders a crash left are swept at start (#3966); fails_when=the literal token reaches OPENCODE_CONFIG_CONTENT or the shell environment, the file's permissions widen, the file outlives the run, or an unusable path starts OpenCode or reads as retryable; no_claim=that the User's own processes can't read the 0o600 file, which they can
  it("passes the grant token to OpenCode only as a {file:...} placeholder, removes its 0o600 file when the run ends, refuses unusable paths, and sweeps crash leftovers", async () => {
    const scratchRoot = join(bin, "scratch-root");
    await mkdir(scratchRoot, { recursive: true });

    // 1. Normal completion + child shell env check: token file is 0o600 while alive, shell sees only {file:...}, removed on exit.
    await mode("conv-shell-env");
    const okRun = converse({ acpScratchRoot: scratchRoot });
    expect(await okRun.ended).toEqual({ kind: "finished", reply: "Checked shell env." });
    const tokenCheck = JSON.parse(await readFile(join(bin, "token-check.json"), "utf8")) as {
      tokenPath: string;
      mode: number;
      dirMode: number;
      value: string;
    };
    expect(tokenCheck.value).toBe(TOKEN);
    if (process.platform !== "win32") {
      expect(tokenCheck.mode).toBe(0o600);
      expect(tokenCheck.dirMode).toBe(0o700);
    }
    expect(existsSync(tokenCheck.tokenPath)).toBe(false);
    expect(await readdir(scratchRoot)).toEqual([]);

    const shellEnv = JSON.parse(await readFile(join(bin, "shell-env.json"), "utf8")) as {
      seen: string;
    };
    const acpEnv = JSON.parse(await readFile(join(bin, "env.json"), "utf8")) as {
      OPENCODE_CONFIG_CONTENT: string;
    };
    expect(shellEnv.seen).toContain("{file:");
    expect(shellEnv.seen).not.toContain(TOKEN);
    expect(acpEnv.OPENCODE_CONFIG_CONTENT).toContain("{file:");
    expect(acpEnv.OPENCODE_CONFIG_CONTENT).not.toContain(TOKEN);

    // 2. Error exit removes token file and scratch folder.
    await mode("conv-eof");
    expect(await converse({ acpScratchRoot: scratchRoot }).ended).toEqual({
      kind: "failed",
      reason: "other",
    });
    expect(await readdir(scratchRoot)).toEqual([]);

    // 3. Cancel/Stop removes token file and scratch folder.
    await mode("conv-wait");
    const stop = new AbortController();
    const cancelled = converse({
      signal: stop.signal,
      acpScratchRoot: scratchRoot,
      answer: () => new Promise<NoteAnswer>(() => {}),
    });
    await expect.poll(() => cancelled.asked.length, { timeout: 10_000 }).toBe(1);
    stop.abort();
    await expect(cancelled.ended).rejects.toThrow();
    expect(await readdir(scratchRoot)).toEqual([]);

    // 4. A scratch path OpenCode's {file:...} substitution can't take fails at once as unusable-path,
    // before OpenCode starts. Windows refuses `"` and control characters in a folder's name.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unusable = ["brace-{bad}", "brace-bad}"];
    if (process.platform !== "win32") {
      unusable.push(
        'quote-"bad',
        "tab-\tbad",
        "back-\bbad",
        "unit-\u001fbad",
        "cr-\rbad",
        "lf-\nbad",
      );
    }
    for (const name of unusable) {
      const root = join(bin, name);
      await mkdir(root, { recursive: true });
      starts = [];
      expect(await converse({ acpScratchRoot: root }).ended, JSON.stringify(name)).toEqual({
        kind: "failed",
        reason: "unusable-path",
      });
      expect(starts.filter((each) => each.args[0] === "acp")).toEqual([]);
      expect(await readdir(root)).toEqual([]);
    }
    expect(warn).toHaveBeenCalled();

    // 5. Startup sweep removes dead-PID OpenCode run folders carrying our marker + token, keeping
    // live/unmarked/non-decimal-PID/other folders and NEVER following symlinks.
    const sweepFolder = await mkdtemp(join(bin, "oc-sweep-"));
    const dead = spawnNode(process.execPath, ["-e", ""]);
    await new Promise((resolve) => dead.once("exit", resolve));
    for (const name of [
      `incarnamind-opencode-${dead.pid}-crashed`,
      `incarnamind-opencode-${process.pid}-live`,
      `incarnamind-opencode-${dead.pid}-unmarked`,
      "incarnamind-opencode-1e2-sci",
      "incarnamind-opencode-0x10-hex",
      "other-dir",
    ]) {
      await mkdir(join(sweepFolder, name), { recursive: true });
      await writeFile(join(sweepFolder, name, "token"), TOKEN, { mode: 0o600 });
    }
    for (const name of [
      `incarnamind-opencode-${dead.pid}-crashed`,
      `incarnamind-opencode-${process.pid}-live`,
      "incarnamind-opencode-1e2-sci",
      "incarnamind-opencode-0x10-hex",
    ]) {
      await writeFile(join(sweepFolder, name, ".incarnamind-opencode-run"), "", { mode: 0o600 });
    }
    const keptNames = [
      `incarnamind-opencode-${dead.pid}-unmarked`,
      `incarnamind-opencode-${process.pid}-live`,
      "incarnamind-opencode-1e2-sci",
      "incarnamind-opencode-0x10-hex",
      "other-dir",
    ];
    let symlinkTargetDir: string | null = null;
    if (process.platform !== "win32") {
      // Symlinked directory pointing at a folder with a marker, AND a directory whose marker is a symlink.
      symlinkTargetDir = join(bin, "symlink-target");
      await mkdir(symlinkTargetDir, { recursive: true });
      await writeFile(join(symlinkTargetDir, ".incarnamind-opencode-run"), "", { mode: 0o600 });
      await symlink(
        symlinkTargetDir,
        join(sweepFolder, `incarnamind-opencode-${dead.pid}-dirlink`),
      );
      const markLinkDir = join(sweepFolder, `incarnamind-opencode-${dead.pid}-marklink`);
      await mkdir(markLinkDir, { recursive: true });
      await symlink(
        join(symlinkTargetDir, ".incarnamind-opencode-run"),
        join(markLinkDir, ".incarnamind-opencode-run"),
      );
      keptNames.push(
        `incarnamind-opencode-${dead.pid}-dirlink`,
        `incarnamind-opencode-${dead.pid}-marklink`,
      );
    }
    await sweepOpenCodeRuns(sweepFolder);
    expect((await readdir(sweepFolder)).sort()).toEqual(keptNames.sort());
    if (symlinkTargetDir !== null) expect(existsSync(symlinkTargetDir)).toBe(true);
  });

  // protects=opencodeAcp waits (bounded) for our MCP server's initial tools/list before sending session/prompt: fast tools/list proceeds immediately, delayed cold start waits and succeeds, and timeout fails closed with tools-unavailable without sending session/prompt, cleaning up session, child and 0o600 token file (#3966); fails_when=session/prompt fires without tools or timeout leaks session/token
  it("waits for tools/list (fast & slow cold start) and fails closed with tools-unavailable on timeout", async () => {
    const scratchRoot = join(bin, "tools-scratch");
    await mkdir(scratchRoot, { recursive: true });
    const clearRequests = () => writeFile(join(bin, "requests.jsonl"), "");

    // 1. Fast tools/list (resolves immediately) -> sends session/prompt and succeeds.
    await mode("");
    await clearRequests();
    const fast = converse({
      acpScratchRoot: scratchRoot,
      acpToolsReadyMs: 2_000,
      waitForToolsListed: () => Promise.resolve(),
    });
    expect(await fast.ended).toEqual({ kind: "finished", reply: "Done." });
    expect(await sent("session/prompt")).toHaveLength(1);
    expect(await readdir(scratchRoot)).toEqual([]);

    // 2. Slow cold start (delayed past a short startup grace window) -> waits until tools/list resolves, then sends session/prompt.
    await clearRequests();
    const slowGate = Promise.withResolvers<void>();
    const slow = converse({
      acpScratchRoot: scratchRoot,
      acpToolsReadyMs: 5_000,
      waitForToolsListed: () => slowGate.promise,
    });
    await expect.poll(async () => (await sent("session/new")).length, { timeout: 10_000 }).toBe(1);
    // Still waiting for tools/list -> session/prompt has NOT been sent yet.
    expect(await sent("session/prompt")).toEqual([]);
    slowGate.resolve();
    expect(await slow.ended).toEqual({ kind: "finished", reply: "Done." });
    expect(await sent("session/prompt")).toHaveLength(1);
    expect(await readdir(scratchRoot)).toEqual([]);

    // 3. Timeout on a new session -> FAILS CLOSED with tools-unavailable, NEVER sends session/prompt,
    // cleans up the empty new session via session/delete, and removes the 0o600 token scratch folder.
    await writeFile(join(bin, "sessions.json"), "[]");
    await clearRequests();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const timedOut = converse({
      acpScratchRoot: scratchRoot,
      acpToolsReadyMs: 120,
      waitForToolsListed: (sig) =>
        new Promise<void>((_resolve, reject) => {
          sig.addEventListener("abort", () => reject(sig.reason), { once: true });
        }),
    });
    expect(await timedOut.ended).toEqual({ kind: "failed", reason: "tools-unavailable" });
    expect(await sent("session/prompt")).toEqual([]);
    expect(await sent("session/delete")).toHaveLength(1);
    expect(JSON.parse(await readFile(join(bin, "sessions.json"), "utf8"))).toEqual([]);
    expect(await readdir(scratchRoot)).toEqual([]);
    expect(warn).toHaveBeenCalled();

    // 3b. Timeout on a RESUMED session -> FAILS CLOSED with tools-unavailable, NEVER sends
    // session/prompt OR session/delete, and preserves the existing session in sessions.json.
    await mode("");
    expect(
      await converse({
        acpScratchRoot: scratchRoot,
        waitForToolsListed: () => Promise.resolve(),
      }).ended,
    ).toEqual({ kind: "finished", reply: "Done." });
    const existingSessions = JSON.parse(
      await readFile(join(bin, "sessions.json"), "utf8"),
    ) as string[];
    expect(existingSessions).toHaveLength(1);
    await clearRequests();
    const resumedTimeout = converse({
      resume: true,
      acpScratchRoot: scratchRoot,
      acpToolsReadyMs: 120,
      waitForToolsListed: (sig) =>
        new Promise<void>((_resolve, reject) => {
          sig.addEventListener("abort", () => reject(sig.reason), { once: true });
        }),
    });
    expect(await resumedTimeout.ended).toEqual({ kind: "failed", reason: "tools-unavailable" });
    expect(await sent("session/prompt")).toEqual([]);
    expect(await sent("session/delete")).toEqual([]);
    expect(JSON.parse(await readFile(join(bin, "sessions.json"), "utf8"))).toEqual(
      existingSessions,
    );
    expect(await readdir(scratchRoot)).toEqual([]);

    // 3c. Stop during waitForToolsListed on a NEW session rejects at once (not tools-unavailable),
    // never prompts, and deletes the session it opened, so none is left that nothing tracks.
    const keptFile = join(conversations, ".opencode-sessions", `${KEY}.json`);
    const keptIds = async () => JSON.parse(await readFile(keptFile, "utf8")) as string[];
    const fakeSessions = async () =>
      JSON.parse(await readFile(join(bin, "sessions.json"), "utf8")) as string[];
    const neverReady = (sig: AbortSignal) =>
      new Promise<void>((_resolve, reject) => {
        sig.addEventListener("abort", () => reject(sig.reason), { once: true });
      });
    const keptBefore = await keptIds();
    await clearRequests();
    const stopDuringWait = new AbortController();
    const stoppedRun = converse({
      signal: stopDuringWait.signal,
      acpScratchRoot: scratchRoot,
      acpToolsReadyMs: 60_000,
      waitForToolsListed: neverReady,
    });
    await expect
      .poll(() => stoppedRun.steps.some((step) => step.kind === "models"), { timeout: 10_000 })
      .toBe(true);
    stopDuringWait.abort();
    await expect(stoppedRun.ended).rejects.toThrow();
    expect(await sent("session/prompt")).toEqual([]);
    expect(await sent("session/delete")).toHaveLength(1);
    expect(await fakeSessions()).toEqual(existingSessions);
    expect(await keptIds()).toEqual(keptBefore);
    expect(await readdir(scratchRoot)).toEqual([]);

    // 3d. OpenCode quitting during waitForToolsListed on a NEW session fails at once (not after the
    // wait's bound), never prompts, and the session it opened is deleted afterwards.
    await clearRequests();
    await mode("early-exit-after-session");
    let earlyWaitAborted = false;
    const earlyExit = converse({
      acpScratchRoot: scratchRoot,
      acpToolsReadyMs: 60_000,
      waitForToolsListed: (sig) =>
        new Promise<void>((_resolve, reject) => {
          sig.addEventListener(
            "abort",
            () => {
              earlyWaitAborted = true;
              reject(sig.reason);
            },
            { once: true },
          );
        }),
    });
    // Waiting out acpToolsReadyMs would return reason: "tools-unavailable" instead of "other".
    expect(await earlyExit.ended).toEqual({ kind: "failed", reason: "other" });
    expect(earlyWaitAborted).toBe(true);
    expect(await sent("session/prompt")).toEqual([]);
    expect(await sent("session/delete")).toHaveLength(1);
    expect(await fakeSessions()).toEqual(existingSessions);
    expect(await keptIds()).toEqual(keptBefore);
    expect(await readdir(scratchRoot)).toEqual([]);

    // 3e. When that deletion fails too, the session is kept, so the conversation's purge deletes it.
    await clearRequests();
    await mode("early-exit-delete-fails");
    expect(
      await converse({
        acpScratchRoot: scratchRoot,
        acpToolsReadyMs: 60_000,
        waitForToolsListed: neverReady,
      }).ended,
    ).toEqual({ kind: "failed", reason: "other" });
    const [orphan] = (await fakeSessions()).filter((id) => !existingSessions.includes(id));
    expect(orphan).toMatch(/^ses_/);
    expect(await keptIds()).toEqual([...keptBefore, orphan]);

    // 3f. A RESUMED session stopped, or whose OpenCode quits, during the wait is never deleted.
    await mode("");
    const sessionsBefore = await fakeSessions();
    await clearRequests();
    const stopResumed = new AbortController();
    const resumedStopped = converse({
      resume: true,
      signal: stopResumed.signal,
      acpScratchRoot: scratchRoot,
      acpToolsReadyMs: 60_000,
      waitForToolsListed: neverReady,
    });
    await expect
      .poll(async () => (await sent("session/resume")).length, { timeout: 10_000 })
      .toBe(1);
    stopResumed.abort();
    await expect(resumedStopped.ended).rejects.toThrow();
    await mode("early-exit-after-session");
    expect(
      await converse({
        resume: true,
        acpScratchRoot: scratchRoot,
        acpToolsReadyMs: 60_000,
        waitForToolsListed: neverReady,
      }).ended,
    ).toEqual({ kind: "failed", reason: "other" });
    expect(await sent("session/prompt")).toEqual([]);
    expect(await sent("session/delete")).toEqual([]);
    expect(await fakeSessions()).toEqual(sessionsBefore);
    expect(await readdir(scratchRoot)).toEqual([]);
    await mode("");

    // 4. Real serveConnection notifies toolsListed(grant) once a grant connection completes tools/list.
    const toServer = new PassThrough();
    const toClient = new PassThrough();
    const serverSide = new Duplex({
      read() {},
      write(chunk, encoding, callback) {
        toClient.write(chunk, encoding, callback);
      },
      final(callback) {
        toClient.end(callback);
      },
    });
    toServer.on("data", (chunk) => serverSide.push(chunk));
    toServer.on("end", () => serverSide.push(null));
    const listedGrants: string[] = [];
    serveConnection(serverSide, {
      open: async () => ({
        pairingId: "p1",
        grant: "grant-key-3966",
        access: {} as AgentAccess,
      }),
      modelReady: async () => false,
      version: "1.0.0",
      paired: () => {},
      toolsListed: (grant) => listedGrants.push(grant),
      reportError: () => {},
    });
    const responses: string[] = [];
    toClient.on("data", (chunk: Buffer) => responses.push(chunk.toString("utf8")));
    toServer.write(`${JSON.stringify({ incarnamind: 1, token: "im_test" })}\n`);
    toServer.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "opencode", version: "2.4.2" },
        },
      })}\n`,
    );
    await expect.poll(() => responses.join("")).toContain('"id":1');
    expect(listedGrants).toEqual([]);
    toServer.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
    );
    await expect.poll(() => listedGrants).toEqual(["grant-key-3966"]);
    serverSide.destroy();
  });

  // protects=direct Tool steps keep their labels and command previews shorten home paths; fails_when=a Tool step repeats or is missing, or progress exposes a Passage or home path
  it("reports deduplicated direct Tool steps and shortens external command output", async () => {
    await mode("conv-direct-tools");
    const run = converse();
    expect(await run.ended).toEqual({ kind: "finished", reply: "Read doc-1 directly." });
    expect(run.steps.filter((step) => step.kind === "tool")).toEqual([
      { kind: "tool", id: "call-direct-1", name: "read_passages" },
      {
        kind: "tool",
        id: "call-direct-1",
        name: "read_passages",
        input: { documentId: "doc-1", cited: true },
      },
      { kind: "tool", id: "call-direct-1", name: "read_passages", done: true },
      { kind: "tool", id: "call-direct-zero-arg", name: "list_minds" },
      { kind: "tool", id: "call-direct-zero-arg", name: "list_minds", done: true },
    ]);
    expect(run.steps.filter((step) => step.kind === "own")).toEqual([
      expect.objectContaining({ id: "harbour-path", state: "done", output: "~" }),
    ]);
    expect(JSON.stringify(run.steps)).not.toContain("Freight boarded in two groups.");
  });

  // protects=finished calls' outputs don't count towards the run's size limit (#3955): reads whose outputs together pass the limit still finish, a late repeat of a finished call shows nothing more, and what the run still holds (calls being written) past the limit stops it; fails_when=a long full read of many Documents is stopped for its finished outputs, or the limit no longer bounds what the run holds
  it("counts only what a run holds towards its size limit, not finished calls' outputs", async () => {
    await mode("conv-big-reads");
    const reads = converse({ maxRunBytes: 200_000 });
    expect(await reads.ended).toEqual({ kind: "finished", reply: "Read twelve Documents." });
    expect(reads.steps.filter((step) => step.kind === "tool" && step.input)).toHaveLength(12);
    expect(reads.steps.filter((step) => step.kind === "own")).toEqual([]);

    await mode("conv-big-kept");
    expect(await converse({ maxRunBytes: 200_000 }).ended).toEqual({
      kind: "failed",
      reason: "too-much",
    });
  });

  // protects=OpenCode ACP initialize opts into opencode/child-session-updates so helper lifecycle and steps arrive after end_turn (#3976); fails_when=the capability is omitted and helpers run blind
  it("advertises opencode/child-session-updates in initialize", async () => {
    await mode("");
    const run = converse();
    expect(await run.ended).toEqual({ kind: "finished", reply: "Done." });
    const [init] = await sent("initialize");
    expect(init?.clientCapabilities).toEqual({
      _meta: { "opencode/child-session-updates": true },
    });
  });

  // protects=when a subagent finishes after end_turn, the run stays open in background mode, receives the woken parent's propose_changes and final reply, and settles cleanly with joined reply and newest (#3976); fails_when=the run ends at the first end_turn while helpers are still reading
  it("waits for a late subagent helper, receives the woken parent write and reply, and settles cleanly", async () => {
    await mode("conv-helper-late");
    const run = converse({ settleMs: 120 });
    expect(await run.ended).toEqual({
      kind: "finished",
      reply: "Reading through the documents now.\n\nSummary written to your note.",
      newest: "Summary written to your note.",
    });
    expect(run.steps).toContainEqual({
      kind: "background",
      reply: "Reading through the documents now.",
    });
    expect(run.steps).toContainEqual(
      expect.objectContaining({
        kind: "tool",
        name: "read_passages",
        input: { documentId: "doc-1" },
      }),
    );
    expect(run.steps).toContainEqual(
      expect.objectContaining({
        kind: "tool",
        name: "propose_changes",
        input: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Final summary." }] },
      }),
    );
  });

  // protects=cap-off degraded mode still tracks subagent rawOutput.metadata.status==="running" and settles after parent wake (#3976); fails_when=a server without child-session-updates ends at the first end_turn
  it("supports cap-off degraded mode via subagent running metadata and settle", async () => {
    await mode("conv-helper-cap-off");
    const run = converse({ settleMs: 120 });
    expect(await run.ended).toEqual({
      kind: "finished",
      reply: "Reading through the documents now.\n\nSummary written to your note.",
      newest: "Summary written to your note.",
    });
  });

  // protects=two staggered helpers wake the parent twice and the run stays alive until both close and the final wake writes (#3976); fails_when=the first wake ends the run before the second helper finishes
  it("waits through two staggered helpers and two parent wakes", async () => {
    await mode("conv-helper-two");
    const run = converse({ settleMs: 120 });
    expect(await run.ended).toEqual({
      kind: "finished",
      reply: "Started two helpers.\n\nWAITING: 1 of 2\n\nFINAL: Both helpers done.",
      newest: "FINAL: Both helpers done.",
    });
    expect(run.steps).toContainEqual(
      expect.objectContaining({
        kind: "tool",
        name: "propose_changes",
        input: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Combined summary." }] },
      }),
    );
  });

  // protects=helper child_update tool steps surface like parent steps, helper message/thought chunks are dropped, and helper update payloads are excluded from counted bytes (#3976); fails_when=helper private words leak into reply/thought or large helper updates trip maxRunBytes
  it("routes helper tool steps, drops helper text/thoughts, and excludes helper updates from counted bytes", async () => {
    await mode("conv-helper-steps");
    const run = converse({ settleMs: 120, maxRunBytes: 40_000 });
    const ended = await run.ended;
    expect(ended).toEqual({
      kind: "finished",
      reply: "Checking files.\n\nParent final answer.",
      newest: "Parent final answer.",
    });
    expect(run.steps.some((step) => step.kind === "own" && step.action.kind === "read")).toBe(true);
    expect(
      run.steps.some(
        (step) =>
          (step.kind === "said" && step.text.includes("HELPER_SECRET_REPLY")) ||
          (step.kind === "thinking" && (step.text ?? "").includes("HELPER_SECRET_THOUGHT")),
      ),
    ).toBe(false);
  });

  // protects=helper permission asks arriving after end_turn are shown to the User (allowed completes, denied settles with endedAtAsk, steering marks preserved) (#3976); fails_when=helper asks after end_turn are auto-refused or lose steering marks
  it("handles helper permission asks after end_turn for allow, deny, and steering marks", async () => {
    await mode("conv-helper-ask");
    const allowed = converse({ settleMs: 120, answer: async () => "once" });
    expect(await allowed.ended).toEqual({
      kind: "finished",
      reply: "Starting helper.\n\nHelper ask allowed and finished.",
      newest: "Helper ask allowed and finished.",
    });
    expect(allowed.asked).toHaveLength(1);
    expect(allowed.asked[0]?.action).toMatchObject({ kind: "command", value: "echo CHILDASK" });

    await mode("conv-helper-ask");
    const denied = converse({ settleMs: 120, answer: async () => "deny" });
    expect(await denied.ended).toEqual({
      kind: "finished",
      reply: "Starting helper.",
      endedAtAsk: true,
    });
    expect(denied.asked).toHaveLength(1);

    await mode("conv-helper-ask-steering");
    const steered = converse({ settleMs: 120, answer: async () => "deny" });
    expect(await steered.ended).toEqual({
      kind: "finished",
      reply: "Starting helper.",
      endedAtAsk: true,
    });
    expect(steered.asked).toHaveLength(1);
    expect(steered.asked[0]?.action).toMatchObject({
      kind: "write",
      steers: "opencode",
    });
  });

  // protects=a helper failing with status:"failed" still wakes the parent and settles cleanly (#3976); fails_when=a failed helper hangs forever
  it("handles a helper failing and wakes the parent cleanly", async () => {
    await mode("conv-helper-error");
    const run = converse({ settleMs: 120 });
    expect(await run.ended).toEqual({
      kind: "finished",
      reply: "Starting helper.\n\nHandled helper error.",
      newest: "Handled helper error.",
    });
  });

  // protects=when helpers close with completed and the parent never wakes, the run waits stallMs (never cutting early at settleMs) and ends through the quiet-waiting settle path with stoppedAnswering:true (#3976); fails_when=a slow parent wake is cut at settleMs or loses the kept reply
  it("waits stallMs rather than settleMs when helpers complete and ends with stoppedAnswering if quiet", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
    });
    try {
      await mode("conv-helper-silent-end");
      const run = converse({ settleMs: 60, stallMs: 300 });
      await run.waitForStep(
        (steps) => steps.filter((step) => step.kind === "background").length >= 2,
      );
      await vi.advanceTimersByTimeAsync(120);
      await vi.advanceTimersByTimeAsync(300);
      expect(await run.ended).toEqual({
        kind: "finished",
        reply: "I'm reading through the documents now.",
        stoppedAnswering: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  // protects=a silent stuck helper ends as stalled after stallMs rather than waiting endlessly (#3976); fails_when=helpers.open()>0 makes busy() true and turns a stuck helper into a 15-minute wait
  it("ends a silent stuck helper as stalled after stallMs", async () => {
    await mode("conv-helper-stall");
    const run = converse({ stallMs: 300, settleMs: 120 });
    expect(await run.ended).toEqual({ kind: "failed", reason: "stalled" });
  });

  // protects=Stop during background mode kills the process tree immediately (no late propose_changes) and returns backgroundStopped:true (#3976); fails_when=helpers keep running and write after Stop
  it("kills the process tree on Stop during background mode and returns backgroundStopped", async () => {
    await mode("conv-helper-stop");
    const stop = new AbortController();
    const run = converse({ signal: stop.signal, settleMs: 500 });
    await expect
      .poll(() => run.steps.some((step) => step.kind === "background"), { timeout: 10_000 })
      .toBe(true);
    stop.abort();
    expect(await run.ended).toEqual({
      kind: "finished",
      reply: "Starting helper.",
      backgroundStopped: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 950));
    expect(existsSync(join(bin, "late-after-stop.json"))).toBe(false);
    expect(run.steps.some((step) => step.kind === "tool" && step.name === "propose_changes")).toBe(
      false,
    );
  });

  // protects=a question of OpenCode's counts while it waits on the User and is let go once answered, so asks answered one after another never add up to the run's limit, while one past it alone still ends the run (#3955); fails_when=twenty answered asks of 20 kB each end the run as too much under a 100 kB cap, though one at a time is kept, or a 120 kB question waiting is never counted
  it("lets go of each question once it is answered", async () => {
    await mode("conv-many-asks");
    const run = converse({ maxRunBytes: 100_000 });
    expect(await run.ended).toEqual({ kind: "finished", reply: "Read twenty files." });
    expect(run.asked).toHaveLength(20);

    await mode("conv-big-ask");
    const waiting = converse({ maxRunBytes: 100_000, answer: () => new Promise(() => {}) });
    expect(await waiting.ended).toEqual({ kind: "failed", reason: "too-much" });
  });

  // protects=a limit reached while a helper still works ends the request with that limit's own problem, never as finished with the words said before, and ends the helper with the run so it writes nothing after (#3955); fails_when=the request is shown as finished with "Starting helper.", or the helper writes once the run has ended
  it("ends at a limit hit while a helper works, with the limit's problem, and stops the helper", async () => {
    await mode("conv-helper-open-then-bytes");
    const run = converse({ maxRunBytes: 100_000, settleMs: 500 });
    expect(await run.ended).toEqual({ kind: "failed", reason: "too-much" });
    await new Promise((resolve) => setTimeout(resolve, 950));
    expect(existsSync(join(bin, "late-after-limit.json"))).toBe(false);
  });

  // protects=a background shell marks its command step background:true, wakes the parent, and settles cleanly (#3976); fails_when=background shell ends early or omits background:true
  it("tracks a background shell, marks its step background:true, and settles after parent wake", async () => {
    await mode("conv-bg-shell");
    const run = converse({ settleMs: 120 });
    expect(await run.ended).toEqual({
      kind: "finished",
      reply: "Started background command.\n\nBackground command printed BGDONE.",
      newest: "Background command printed BGDONE.",
    });
    expect(run.steps).toContainEqual({
      kind: "own",
      id: "call-bg-shell",
      action: expect.objectContaining({
        kind: "command",
        value: "sleep 1 && echo BGDONE",
        background: true,
      }),
      state: "done",
    });
  });

  // protects=a denied ask during the main turn does not leak endedAtAsk into a recovered helper run after end_turn (#3976); fails_when=stale denied flag sets endedAtAsk:true on a recovered helper run
  it("resets denied across end_turn when the main turn recovers and spawns a helper", async () => {
    await mode("conv-helper-after-main-deny");
    const run = converse({ settleMs: 120, answer: async () => "deny" });
    expect(await run.ended).toEqual({
      kind: "finished",
      reply: "Skipped command and started helper.\n\nRecovered after main-turn deny.",
      newest: "Recovered after main-turn deny.",
    });
  });

  // protects=a denied parent ask during a post-end_turn wake without a follow-up tool_call_update clears going and settles immediately at settleMs (#3976); fails_when=going leaks and blocks settle or defeats stallMs
  it("clears going and settles promptly when a post-end_turn parent ask is denied without a follow-up update", async () => {
    await mode("conv-helper-parent-ask-deny");
    const run = converse({ settleMs: 120, stallMs: 2_000, answer: async () => "deny" });
    // If going leaked and blocked settle, stallMs would fail as stalled instead of finishing with endedAtAsk.
    expect(await run.ended).toEqual({
      kind: "finished",
      reply: "Starting helper.",
      endedAtAsk: true,
    });
  });

  // protects=slow gaps (> settleMs) after helper close, tool result, and streaming tool input all survive and land the write (#3976); fails_when=settleMs cuts a slow post-helper wake or write
  it("survives slow gaps after helper close, tool result, and streaming tool input", async () => {
    await mode("conv-helper-slow-gaps");
    const run = converse({ settleMs: 60, stallMs: 5_000 });
    expect(await run.ended).toEqual({
      kind: "finished",
      reply: "Reading docs.\n\nFinished after slow gaps.",
      newest: "Finished after slow gaps.",
    });
    expect(run.steps).toContainEqual(
      expect.objectContaining({
        kind: "tool",
        name: "propose_changes",
        input: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Slow write." }] },
      }),
    );
  });

  // protects=hitting the run time limit while waiting on a subagent helper ends as timeout (not finished with backgroundStopped) (#3976); fails_when=timeout during helper wait is masked as finished
  it("ends with timeout when runMs expires while waiting on a subagent helper", async () => {
    await mode("conv-helper-stall");
    const run = converse({ runMs: 400, stallMs: 5_000, settleMs: 100 });
    expect(await run.ended).toEqual({ kind: "failed", reason: "timeout" });
  });

  // protects=an open background shell left running after the answer is busy (never hits 3-minute stall) and ends at the run time bound with its answer and backgroundStopped:true matching Claude Code #3903 (#3976); fails_when=a background server stalls at stallMs or loses its answer at runMs
  it("keeps an open background shell from stalling and ends at runMs with backgroundStopped like Claude Code", async () => {
    await mode("conv-bg-shell-never-exits");
    const started = performance.now();
    const run = converse({ stallMs: 250, runMs: 700, settleMs: 100 });
    expect(await run.ended).toEqual({
      kind: "finished",
      reply: "Server running at http://localhost:8761.",
      backgroundStopped: true,
    });
    expect(performance.now() - started).toBeGreaterThanOrEqual(650);
  });

  // protects=Stop during the post-reply settle wait (with no helper or shell still open) is a plain stop without backgroundStopped (#3976); fails_when=Stop during settle falsely claims background work was stopped
  it("returns a plain stop without backgroundStopped when stopped during settle wait", async () => {
    await mode("conv-helper-late");
    const stop = new AbortController();
    const run = converse({ signal: stop.signal, settleMs: 2_000 });
    await expect
      .poll(
        () =>
          run.steps.some(
            (step) => step.kind === "said" && step.text.includes("Summary written to your note."),
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    stop.abort();
    await expect(run.ended).rejects.toMatchObject({ name: "AbortError" });
  });

  // protects=a follow-up User message sent while helpers are running in background mode is taken and answered instead of stranded (#3976); fails_when=send() during helpers.isLive() leaves the message stuck in queued
  it("takes a follow-up message sent while helpers are running in background mode", async () => {
    await mode("conv-helper-stop");
    const stop = new AbortController();
    const sender = Promise.withResolvers<(id: string, prompt: string) => void>();
    const run = converse({
      signal: stop.signal,
      settleMs: 120,
      meanwhile: (send) => {
        sender.resolve(send);
      },
    });
    await expect
      .poll(() => run.steps.some((step) => step.kind === "background"), { timeout: 10_000 })
      .toBe(true);
    (await sender.promise)("turn-follow", "follow-up check");
    await expect
      .poll(() => run.steps.some((step) => step.kind === "taken" && step.id === "turn-follow"), {
        timeout: 10_000,
      })
      .toBe(true);
    expect(run.steps).toContainEqual({
      kind: "answered",
      end: { kind: "finished", reply: "Starting helper." },
    });
    stop.abort();
    await expect(run.ended).rejects.toMatchObject({ name: "AbortError" });
  });

  // protects=Stop landing before session/new's RPC reply is read still captures a late reply and deletes the untracked session (#3976); fails_when=Stop during session/new leaks an untracked session
  it("deletes an untracked session when Stop lands before session/new replies", async () => {
    await mode("slow-session-new");
    const stop = new AbortController();
    const run = converse({ signal: stop.signal });
    await expect.poll(async () => (await sent("session/new")).length, { timeout: 10_000 }).toBe(1);
    stop.abort();
    await expect(run.ended).rejects.toThrow();
    expect(await sent("session/delete")).toHaveLength(1);
  });

  // protects=trailing whitespace agent_message_chunk and metadata session/update (usage_update) after a post-helper reply do not cancel settle or hang until stallMs (#3976); fails_when=whitespace or metadata resets awaitingModel
  it("settles promptly despite trailing whitespace chunks and usage_update metadata after reply", async () => {
    await mode("conv-helper-trailing-meta");
    const run = converse({ settleMs: 120, stallMs: 2_000 });
    // If trailing metadata reset awaitingModel, stallMs would end with stoppedAnswering: true instead of a clean settle.
    expect(await run.ended).toEqual({
      kind: "finished",
      reply: "Starting helper.\n\nFinal answer.",
      newest: "Final answer.",
    });
  });

  // protects=when both a background shell and a subagent helper are open at runMs, the open helper takes precedence and hits timeout rather than masking as backgroundStopped (#3976); fails_when=an open shell masks an open helper at runMs
  it("hits timeout at runMs when both a background shell and a subagent helper remain open", async () => {
    await mode("conv-bg-shell-and-helper");
    const run = converse({ runMs: 400, stallMs: 5_000, settleMs: 100 });
    expect(await run.ended).toEqual({ kind: "failed", reason: "timeout" });
  });

  // protects=quiet-waiting stall after helper close (P3: reply before helper + wake only thinks; P4: wake writes then only whitespace; P2: nothing said or written) ends through the quiet-waiting settle path with stoppedAnswering:true while keeping progress clean, whereas an open tool call at stallMs still fails as stalled (#3976); fails_when=P3/P4 lose their reply/write to StalledError or an open tool call is masked as finished
  it("handles quiet-waiting stalls (P3, P4, P2) via stoppedAnswering and still fails when a tool call is left open", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
    });
    try {
      // P3: reply before helper closed -> helper completes -> wake only thinks -> waits stallMs -> stoppedAnswering with reply kept.
      await mode("conv-helper-quiet-think");
      const p3 = converse({ settleMs: 60, stallMs: 250 });
      await p3.waitForStep((steps) => steps.some((step) => step.kind === "thinking"));
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(400);
      expect(await p3.ended).toEqual({
        kind: "finished",
        reply: "Here is the read-only answer.",
        stoppedAnswering: true,
      });
      expect(p3.steps).toContainEqual({
        kind: "background",
        reply: "Here is the read-only answer.",
      });

      // P4: no reply -> helper completes -> wake calls propose_changes then only whitespace -> stoppedAnswering (and background step clears finished tool doing).
      await mode("conv-helper-quiet-write");
      const p4 = converse({ settleMs: 60, stallMs: 250 });
      await p4.waitForStep(
        (steps) => steps.filter((step) => step.kind === "background").length >= 3,
      );
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(400);
      expect(await p4.ended).toEqual({
        kind: "finished",
        reply: "",
        stoppedAnswering: true,
      });
      expect(p4.steps.at(-1)).toEqual({ kind: "background", reply: "" });

      // P2: no reply, no change -> helper completes -> wake silent -> stoppedAnswering with empty reply (core fails as stalled).
      await mode("conv-helper-quiet-empty");
      const p2 = converse({ settleMs: 60, stallMs: 250 });
      await p2.waitForStep(
        (steps) => steps.filter((step) => step.kind === "background").length >= 2,
      );
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(400);
      expect(await p2.ended).toEqual({
        kind: "finished",
        reply: "",
        stoppedAnswering: true,
      });

      // Open tool call at stall limit -> MUST still fail as stalled (never stoppedAnswering).
      await mode("conv-helper-open-tool-stall");
      const openTool = converse({ settleMs: 60, acpStepMs: 80, stallMs: 220 });
      await openTool.waitForStep((steps) =>
        steps.some((step) => step.kind === "tool" && step.name === "propose_changes" && !step.done),
      );
      await vi.advanceTimersByTimeAsync(500);
      expect(await openTool.ended).toEqual({ kind: "failed", reason: "stalled" });
    } finally {
      vi.useRealTimers();
    }
  });

  // protects=starting a Tool cancels any pending throttled thinking timer so a stale thinking event never overwrites Writing the change, and completing a direct IncarnaMind Tool emits done:true (#4046); fails_when=a throttled thought fires after tool_call starts or completed omits done:true
  it("cancels pending thought timer on tool_call and emits done:true when direct IncarnaMind tool completes (#4046)", async () => {
    await mode("conv-thought-before-tool");
    const run = converse();
    expect(await run.ended).toEqual({ kind: "finished", reply: "Done." });
    const toolStartIdx = run.steps.findIndex(
      (step) => step.kind === "tool" && step.name === "propose_changes" && !step.done,
    );
    expect(toolStartIdx).toBeGreaterThan(-1);
    const thinkingAfterTool = run.steps
      .slice(toolStartIdx + 1)
      .filter((step) => step.kind === "thinking");
    expect(thinkingAfterTool).toEqual([]);
    expect(run.steps).toContainEqual(
      expect.objectContaining({ kind: "tool", name: "propose_changes", done: true }),
    );
  });

  // protects=duplicate/empty tool updates and whitespace/non-text message chunks never flush a stale thinking event onto a running tool (#4046); fails_when=spurious thinking fires on ignored tool updates or whitespace/non-text chunks
  it("never flushes buffered thinking on ignored tool updates or whitespace/non-text message chunks (#4046)", async () => {
    await mode("conv-thought-no-spurious-flush");
    const flushRun = converse();
    expect(await flushRun.ended).toEqual({ kind: "finished", reply: "Done." });
    const thinking = flushRun.steps.filter((step) => step.kind === "thinking");
    expect(thinking.filter((step) => step.completedAt !== undefined)).toHaveLength(1);
    expect(thinking.at(-1)).toMatchObject({
      text: expect.stringContaining("Buffered second thought"),
      completedAt: expect.any(Number),
    });
  });

  // protects=a permission ask cancels any pending throttled thought timer so Thinking never fires during the ask (#4046); fails_when=a throttled thought fires after handlePermission starts an own step
  it("cancels pending thought timer when a permission ask arrives (#4046)", async () => {
    await mode("conv-thought-before-permission");
    const permRun = converse({
      answer: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1150));
        return "once";
      },
    });
    expect(await permRun.ended).toEqual({ kind: "finished", reply: "Done." });
    const ownIdx = permRun.steps.findIndex((step) => step.kind === "own" && step.state === "going");
    expect(ownIdx).toBeGreaterThan(-1);
    expect(permRun.steps.slice(ownIdx + 1).filter((step) => step.kind === "thinking")).toEqual([]);
  });

  // protects=an ACP tool_call_update with status:"cancelled" terminates the tool and emits done:true for direct IncarnaMind calls (#4046); fails_when=cancelled leaves the tool open with no done:true
  it("treats ACP tool status cancelled as terminal and emits done:true for direct calls (#4046)", async () => {
    await mode("conv-tool-cancelled");
    const cancelRun = converse();
    expect(await cancelRun.ended).toEqual({ kind: "finished", reply: "Cancelled." });
    expect(cancelRun.steps).toContainEqual(
      expect.objectContaining({ kind: "tool", name: "read_passages", done: true, failed: true }),
    );
  });

  // protects=OpenCode runs send OPENCODE_TOOL_OUTPUT in OPENCODE_CONFIG_CONTENT, report initialize's agentInfo.version before buildPrompt runs, keep 48,000 on older or missing initialize versions, and keep 48,000 when tool_output is absent (#4043); fails_when=tool_output is omitted from config, buildPrompt runs before initialize, or unverified/unset runs get 288,000
  it("raises OpenCode's part bound only when tool_output is set and initialize reports a verified version", async () => {
    // 1. Default run with verified initialize version ("2.4.2"): buildPrompt sees 288,000 after initialize.
    await mode("");
    const seen: (string | null)[] = [];
    let boundAtPrompt = 0;
    const verified = converse({
      onProgramVersion: (version) => {
        seen.push(version);
      },
      buildPrompt: () => {
        boundAtPrompt = partBoundFor("opencode", true, seen.at(-1)).bytes;
        return `bound=${boundAtPrompt}`;
      },
    });
    expect(await verified.ended).toMatchObject({ kind: "finished" });
    expect(seen).toEqual(["2.4.2"]);
    expect(boundAtPrompt).toBe(288_000);
    const acpEnv = starts.findLast((each) => each.args[0] === "acp")?.env.OPENCODE_CONFIG_CONTENT;
    expect(JSON.parse(acpEnv ?? "{}").tool_output).toEqual(OPENCODE_TOOL_OUTPUT);
    const prompts = await sent("session/prompt");
    expect(JSON.stringify(prompts.at(-1))).toContain("bound=288000");

    // 2. Older initialize version ("2.4.1") -> stays on 48,000 even though --version was 2.4.2.
    await mode("init-version-old");
    const oldSeen: (string | null)[] = [];
    let oldBound = 0;
    const oldRun = converse({
      onProgramVersion: (version) => {
        oldSeen.push(version);
      },
      buildPrompt: () => {
        oldBound = partBoundFor("opencode", true, oldSeen.at(-1)).bytes;
        return `bound=${oldBound}`;
      },
    });
    expect(await oldRun.ended).toMatchObject({ kind: "finished" });
    expect(oldSeen).toEqual(["2.4.1"]);
    expect(oldBound).toBe(48_000);

    // 3. Missing agentInfo.version at initialize -> reports null, stays on 48,000 (never falls back to --version).
    await mode("init-version-none");
    const noneSeen: (string | null)[] = [];
    let noneBound = 0;
    const noneRun = converse({
      onProgramVersion: (version) => {
        noneSeen.push(version);
      },
      buildPrompt: () => {
        noneBound = partBoundFor("opencode", true, noneSeen.at(-1)).bytes;
        return `bound=${noneBound}`;
      },
    });
    expect(await noneRun.ended).toMatchObject({ kind: "finished" });
    expect(noneSeen).toEqual([null]);
    expect(noneBound).toBe(48_000);

    // 4. tool_output absent (toolOutput: null) -> config has no tool_output and adapter stays on 48,000 even on 2.4.2.
    await mode("");
    const absentSeen: (string | null)[] = [];
    let absentBound = 0;
    const cwd = join(bin, "absent-cwd");
    await mkdir(cwd, { recursive: true });
    const absent = await runOpenCodeConversation({
      path: join(bin, "opencode"),
      version: "2.4.2",
      cwd,
      server: SERVER,
      instructions: INSTRUCTIONS,
      prompt: "fallback",
      toolOutput: null,
      onProgramVersion: (version) => {
        absentSeen.push(version);
      },
      buildPrompt: () => {
        absentBound = partBoundFor("opencode", true, absentSeen.at(-1)).bytes;
        return `bound=${absentBound}`;
      },
      session: null,
      kept: async () => undefined,
      own: { ask: async () => "once" },
      signal: new AbortController().signal,
      maxBytes: 8 * 1024 * 1024,
      stallMs: 10_000,
    });
    expect(absent).toMatchObject({ kind: "finished" });
    expect(absentSeen).toEqual([null]);
    expect(absentBound).toBe(48_000);
    const absentEnv = starts.findLast((each) => each.args[0] === "acp")?.env
      .OPENCODE_CONFIG_CONTENT;
    expect("tool_output" in (JSON.parse(absentEnv ?? "{}") as Record<string, unknown>)).toBe(false);
  });

  // protects=when OpenCode truncates one of our own incarnamind_note tool results (via rawOutput.metadata.truncated or its trailing [showing ...] notice), the adapter fires onOutputTruncated on every truncated result while logging one warning naming the version with zero payload text, and ignores OpenCode's own tools (#4043, #3977); fails_when=silent or repeated truncation goes unnoticed, payload text leaks into logs, or unrelated bash/read truncation trips the fallback
  it("detects OpenCode truncation on every truncated result of our tools while warning once without logging payload text", async () => {
    expect(isOpenCodeResultTruncated({ rawOutput: { metadata: { truncated: false } } })).toBe(
      false,
    );
    expect(isOpenCodeResultTruncated({ rawOutput: { metadata: { truncated: true } } })).toBe(true);
    expect(
      isOpenCodeResultTruncated({
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: "body\n[showing lines 1-1 of 1 (last line cut); full output saved to /tmp/tool_1]",
            },
          },
        ],
      }),
    ).toBe(true);
    expect(
      isOpenCodeResultTruncated({
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: "body\n[showing 0 lines of 1; output couldn't be saved: EACCES]",
            },
          },
        ],
      }),
    ).toBe(true);
    expect(
      isOpenCodeResultTruncated({
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: "Document quotes [showing 0 lines of 1; not trailing] here.",
            },
          },
        ],
      }),
    ).toBe(false);

    // 1. Metadata flag + marker across two of our calls: notifies on every truncated result, warns once with version and zero payload text.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const truncWarns = () =>
      warn.mock.calls
        .map(([first]) => String(first ?? ""))
        .filter((msg) => msg.includes("truncated an IncarnaMind tool result"));
    await mode("conv-truncated-our-tool");
    let fired = 0;
    expect(
      await converse({
        onOutputTruncated: () => {
          fired++;
        },
      }).ended,
    ).toMatchObject({ kind: "finished" });
    expect(fired).toBe(2);
    expect(truncWarns()).toHaveLength(1);
    const logged = truncWarns()[0] ?? "";
    expect(logged).toContain("2.4.2");
    expect(warn.mock.calls.flat().map(String).join("\n")).not.toContain(
      "SECRET_PASSAGE_NEVER_LOGGED",
    );

    // 2. Trailing [showing ...] marker alone (no metadata.truncated): still fires once.
    warn.mockClear();
    await mode("conv-truncated-marker-only");
    let markerFired = 0;
    expect(
      await converse({
        onOutputTruncated: () => {
          markerFired++;
        },
      }).ended,
    ).toMatchObject({ kind: "finished" });
    expect(markerFired).toBe(1);
    expect(truncWarns()).toHaveLength(1);

    // 3. Truncation on OpenCode's own tool (bash): never trips our fallback.
    warn.mockClear();
    await mode("conv-truncated-other-tool");
    let otherFired = 0;
    expect(
      await converse({
        onOutputTruncated: () => {
          otherFired++;
        },
      }).ended,
    ).toMatchObject({ kind: "finished" });
    expect(otherFired).toBe(0);
    expect(truncWarns()).toHaveLength(0);
  });
});
