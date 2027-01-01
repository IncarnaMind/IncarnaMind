/**
 * A request of a Note's conversation on the User's own Codex, through its app-server (#3653,
 * ADR-0026): what it starts and with what, each approval Codex asks for as the card's question and
 * each answer back as Codex takes it, the steps it takes unasked, Stop with nothing left running,
 * requests sent meanwhile, and the threads it keeps and deletes. A Node program stands in for
 * `codex app-server` (e2e/fixtures/fakeCodexAppServer.mjs), and another for IncarnaMind's server.
 */
import { spawn as spawnNode } from "node:child_process";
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
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import { conversationFilesPromptOf } from "../../src/core/agents/conversationFilesPrompt";
import type { NoteAnswer } from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { LANGUAGE_NAMES } from "../../src/core/language";
import { CODEX_CONVERSATION_ONLY_ITEM_TYPES } from "../../src/main/codexAsks";
import { runCodexConversation } from "../../src/main/codexConversation";
import { FORMER_CONVERSATIONS } from "../../src/main/conversationsFolder";
import { createOwnAi } from "../../src/main/ownAi";
import { HOSTED_RUN_ENV } from "../../src/shared/agentSocket";
import { processRunning } from "../helpers/processRunning";

const launch = vi.hoisted(() => vi.fn());
/** The login shell's environment, as the launcher reads it: its PATH, and a home of the test's. */
const shell = vi.hoisted(() => ({ PATH: "", HOME: "", CODEX_HOME: "" }));
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({ spawn: launch, environment: async () => shell }),
}));

const FAKE_CODEX = join(__dirname, "../../e2e/fixtures/fakeCodex.mjs");
const TOKEN = "grant-of-the-test";
const KEY = "c0nversation-1";

let bin: string;
let conversations: string;
/** Every start of `codex`: its arguments, the variables given to it and its folder. */
let starts: { args: string[]; env: Record<string, string>; cwd: string | undefined }[];

beforeEach(async () => {
  bin = await realpath(await mkdtemp(join(tmpdir(), "codex-conversation-")));
  conversations = join(bin, "conversations");
  await writeFile(join(bin, "codex"), "#!/bin/sh\nexit 0\n");
  await chmod(join(bin, "codex"), 0o755);
  if (process.platform === "win32") await writeFile(join(bin, "codex.cmd"), "@exit /b 0\r\n");
  shell.PATH = bin;
  shell.HOME = join(bin, "home");
  shell.CODEX_HOME = join(bin, "codex-home");
  starts = [];
  launch.mockImplementation(
    async (
      _command: string,
      args: string[],
      options: { cwd?: string; env?: Record<string, string> },
    ) => {
      starts.push({ args, env: options.env ?? {}, cwd: options.cwd });
      const child = spawnNode(process.execPath, [FAKE_CODEX, ...args], {
        cwd: options.cwd,
        env: {
          ...process.env,
          ...options.env,
          INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
        },
        detached: process.platform !== "win32",
        stdio: "pipe",
      });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      return child;
    },
  );
});

afterEach(async () => {
  launch.mockReset();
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
const decisions = async () =>
  (await jsonLines("answers.jsonl")).map((each) => each.result as Record<string, unknown>);
const sent = async (method: string) =>
  (await jsonLines("requests.jsonl"))
    .filter((each) => each.method === method)
    .map((each) => each.params as Record<string, unknown>);

const SERVER = {
  command: process.execPath,
  args: ["/Applications/IncarnaMind.app/agentShim.cjs"],
  env: { INCARNAMIND_AGENT_TOKEN: TOKEN, INCARNAMIND_AGENT_SOCKET: "/tmp/a.sock" },
};
const INSTRUCTIONS = "You are asked from a Note in IncarnaMind.";

/** A request of the conversation `KEY`, answering each question with `answer`. */
function converse({
  answer = async () => "once" as NoteAnswer,
  resume = false,
  signal = new AbortController().signal,
  meanwhile,
  runMs,
  maxRunBytes,
  stallMs,
  formerConversations,
}: {
  answer?: (asked: OwnAiAsk, signal: AbortSignal) => Promise<NoteAnswer>;
  resume?: boolean;
  signal?: AbortSignal;
  meanwhile?: (send: (id: string, prompt: string) => void) => void;
  runMs?: number;
  maxRunBytes?: number;
  stallMs?: number;
  formerConversations?: string;
} = {}) {
  const steps: OwnAiProgress[] = [];
  const asked: OwnAiAsk[] = [];
  let started = 0;
  const own = createOwnAi({
    command: null,
    codexCommand: "codex",
    conversations,
    ...(formerConversations !== undefined && { formerConversations }),
    ...(runMs !== undefined && { runMs }),
    ...(maxRunBytes !== undefined && { maxRunBytes }),
    ...(stallMs !== undefined && { stallMs }),
  });
  const ended = own.run({
    client: "codex",
    server: SERVER,
    tools: "all",
    own: {
      ask: (question, waiting) => {
        asked.push(question);
        return answer(question, waiting);
      },
      ...(meanwhile && { meanwhile }),
    },
    instructions: INSTRUCTIONS,
    prompt: "In their note “Tides”, the User asks: count the late crossings",
    conversation: { key: KEY, sessionId: "session-1", resume },
    listModels: true,
    progress: (step) => steps.push(step),
    started: () => {
      started++;
    },
    signal,
  });
  return { own, ended, steps, asked, started: () => started };
}

const ownSteps = (steps: OwnAiProgress[]) =>
  steps.flatMap((step) =>
    step.kind === "own" ? [{ id: step.id, kind: step.action.kind, state: step.state }] : [],
  );

describe("a Note's conversation on the User's own Codex (#3653)", () => {
  // protects=the request runs Codex's app-server in the conversation's own folder, with IncarnaMind's server added beside the User's own by the names of its grant's variables, IncarnaMind's instructions added to Codex's, no project AGENTS.md and no prompt history kept; a command Codex asks about is the card's question with exactly what it runs and Codex's own answers, Allow once goes back as Codex's "accept" and the command runs; fails_when=the grant is on the command line, the run is sealed, a project AGENTS.md steers it, or the answer reaches Codex as another
  it("asks before a command, and runs it once allowed", async () => {
    await mode("conv-command");
    const run = converse();
    expect(await run.ended).toEqual({ kind: "finished", reply: "Ran it." });
    const folder = join(conversations, KEY);
    expect(existsSync(join(folder, "marker.txt"))).toBe(true);
    expect(run.asked).toEqual([
      {
        step: expect.stringMatching(/^exec-/),
        action: {
          kind: "command",
          value: "touch marker.txt",
          unsandboxed: true,
          reason: "May I create the marker file?",
        },
        suggested: [
          {
            kind: "rules",
            kept: "everywhere",
            rules: [{ kind: "commands", start: "touch marker.txt" }],
          },
        ],
        forRequest: [],
      },
    ]);
    expect(await decisions()).toEqual([{ decision: "accept" }]);
    expect(ownSteps(run.steps)).toEqual([
      { id: run.asked[0]?.step, kind: "command", state: "going" },
      { id: run.asked[0]?.step, kind: "command", state: "done" },
    ]);
    expect(run.started()).toBe(1);
    const [start] = starts;
    expect(start?.args).toEqual([
      "app-server",
      "--listen",
      "stdio://",
      "-c",
      "check_for_update_on_startup=false",
    ]);
    expect(start?.cwd).toBe(folder);
    expect(start?.env).toEqual({ ...SERVER.env, [HOSTED_RUN_ENV]: "1" });
    expect(start?.args.join(" ")).not.toContain(TOKEN);
    const [opened] = await sent("thread/start");
    expect(opened).toEqual({
      cwd: folder,
      experimentalRawEvents: true,
      developerInstructions: expect.stringMatching(
        /^You are asked from a Note in IncarnaMind\.\n\n/,
      ),
      config: {
        mcp_servers: {
          incarnamind: { command: SERVER.command, enabled: false },
          incarnamind_note: {
            command: SERVER.command,
            args: SERVER.args,
            env_vars: ["INCARNAMIND_AGENT_TOKEN", "INCARNAMIND_AGENT_SOCKET"],
            default_tools_approval_mode: "approve",
            tool_timeout_sec: 120,
          },
        },
        project_doc_max_bytes: 0,
        history: { persistence: "none" },
        features: { memories: false },
        tool_output_token_limit: 200_000,
      },
    });
    // The thread is kept out of Codex's memories before anything of the Note reaches it.
    const order = (await jsonLines("requests.jsonl")).map((each) => each.method);
    expect(order.indexOf("thread/memoryMode/set")).toBeGreaterThan(order.indexOf("thread/start"));
    expect(order.indexOf("thread/memoryMode/set")).toBeLessThan(order.indexOf("turn/start"));
    expect(await sent("thread/memoryMode/set")).toEqual([
      { threadId: expect.any(String), mode: "disabled" },
    ]);
    expect(run.steps).toContainEqual({ kind: "mode", mode: "on-request" });
    expect(run.steps).toContainEqual({ kind: "model", model: "gpt-6.2-sol" });
    expect(run.steps).toContainEqual({
      kind: "models",
      models: [
        {
          value: "gpt-6.2-sol",
          resolvedModel: "gpt-6.2-sol",
          displayName: "GPT-6.2 Sol",
          description: "",
        },
      ],
    });
  });

  // protects=Deny goes back as the no Codex offers: "cancel" where it offers no "decline", as Codex 0.170 does, which ends its turn, so the request ends there, finished, and says it ended at the question; the command never runs and its step says it failed; fails_when=a denied command runs, IncarnaMind answers with what Codex didn't offer, or the turn it ended reads as a failure
  it("runs nothing it was denied", async () => {
    await mode("conv-command");
    const run = converse({ answer: async () => "deny" });
    expect(await run.ended).toEqual({ kind: "finished", reply: "", endedAtAsk: true });
    expect(existsSync(join(conversations, KEY, "marker.txt"))).toBe(false);
    expect(await decisions()).toEqual([{ decision: "cancel" }]);
    expect(ownSteps(run.steps).at(-1)).toMatchObject({ state: "failed" });
  });

  // protects=a command that runs in another folder and reaches a site shows both, with Codex's reason, and its answer for this request is the site, as Codex grants it; one asking for more files than its sandbox allows is refused at once with Codex's own no; fails_when=the card shows the command alone while Allow grants a site, the folder is left out, or a request granting more than the card shows waits on the User
  it("shows where a command runs and the site it reaches, and refuses one asking for more", async () => {
    await mode("conv-network");
    const run = converse({ answer: async () => "request" });
    expect(await run.ended).toEqual({ kind: "finished", reply: "Ran it." });
    expect(run.asked[0]?.action).toEqual({
      kind: "command",
      value: "curl -sI https://example.com",
      host: "example.com",
      folder: conversations,
      reason: "It needs the network.",
    });
    expect(run.asked[0]?.forRequest).toEqual([
      { kind: "rules", kept: "request", rules: [{ kind: "site", host: "example.com" }] },
    ]);
    await mode("conv-permissions");
    const more = converse();
    expect(await more.ended).toEqual({ kind: "finished", reply: "Didn't run it." });
    expect(more.asked).toEqual([]);
    expect(await decisions()).toEqual([{ decision: "acceptForSession" }, { decision: "decline" }]);
    expect(more.steps).toContainEqual(expect.objectContaining({ kind: "own", state: "refused" }));
  });

  // protects=Codex's own lasting answer goes back exactly as Codex gave it, and its "for this session" one where it offers it, kept until the request ends; fails_when=IncarnaMind writes a rule of its own making, or offers an answer Codex didn't
  it("gives back Codex's lasting answer and its answer for this request as Codex gave them", async () => {
    await mode("conv-command");
    expect(await converse({ answer: async () => "suggested" }).ended).toMatchObject({
      kind: "finished",
    });
    await mode("conv-session");
    const session = converse({ answer: async () => "request" });
    expect(await session.ended).toMatchObject({ kind: "finished", reply: "Ran it." });
    expect(session.asked[0]).toMatchObject({
      suggested: [],
      forRequest: [
        { kind: "rules", kept: "request", rules: [{ kind: "command", value: "touch marker.txt" }] },
      ],
    });
    expect(await decisions()).toEqual([
      {
        decision: {
          acceptWithExecpolicyAmendment: { execpolicy_amendment: ["touch", "marker.txt"] },
        },
      },
      { decision: "acceptForSession" },
    ]);
  });

  // protects=what Codex does without asking, as its own settings allow, shows as steps that go and end, each with what it ran or wrote, never as a question; fails_when=an unasked step is hidden, or waits on the User
  it("shows each step it takes unasked", async () => {
    await mode("conv-unasked");
    const run = converse();
    expect(await run.ended).toEqual({ kind: "finished", reply: "Wrote notes.md." });
    expect(run.asked).toEqual([]);
    expect(run.steps.filter((step) => step.kind === "own")).toEqual([
      { kind: "own", id: "exec-ls", action: { kind: "command", value: "ls" }, state: "going" },
      { kind: "own", id: "exec-ls", action: { kind: "command", value: "ls" }, state: "done" },
      {
        kind: "own",
        id: "patch-notes",
        action: {
          kind: "write",
          value: "notes.md",
          inFolder: true,
          size: { kind: "new", count: 1 },
          content: "Tides\n",
        },
        state: "going",
      },
      expect.objectContaining({ id: "patch-notes", state: "done" }),
    ]);
  });

  // protects=a write to a file Codex reads as its own (a skill under .agents) asks with the card saying it changes how Codex behaves from now on, and denied it isn't written; fails_when=a skill that steers every later request is written unasked or with no word of what it does
  it("asks before writing a file that steers Codex, saying so", async () => {
    await mode("conv-steering");
    const run = converse({ answer: async () => "deny" });
    expect(await run.ended).toEqual({ kind: "finished", reply: "Didn't write it." });
    expect(run.asked[0]?.action).toMatchObject({
      kind: "write",
      value: join(".agents", "skills", "tides", "SKILL.md"),
      inFolder: true,
      steers: "codex",
    });
    expect(run.asked[0]?.forRequest).toEqual([
      {
        kind: "rules",
        kept: "request",
        rules: [{ kind: "file", path: join(".agents", "skills", "tides", "SKILL.md") }],
      },
    ]);
    expect(existsSync(join(conversations, KEY, ".agents"))).toBe(false);
    expect(await decisions()).toEqual([{ decision: "decline" }]);
  });

  // protects=IncarnaMind's own server for the run, by its own name, is taken without asking and its calls are Tool steps, never Codex's own; a tool of a server the User set up in Codex asks with its server and the input it is sent, and Codex's own "always" and "for this session" answers go back as Codex reads them; fails_when=another server's tool runs unasked, its input shows Codex's display words for what is sent, or a lasting answer is lost
  it("asks before another server's tool, with Codex's own lasting answers", async () => {
    await mode("conv-tool");
    const run = converse({ answer: async () => "suggested" });
    expect(await run.ended).toEqual({ kind: "finished", reply: "Used it." });
    expect(run.asked).toHaveLength(1);
    expect(run.steps).toContainEqual({
      kind: "tool",
      name: "read_mind",
      id: "call-ours",
      input: {},
    });
    expect(run.steps).toContainEqual({
      kind: "tool",
      name: "read_mind",
      id: "call-ours",
      done: true,
    });
    expect(ownSteps(run.steps)).toEqual([]);
    expect(run.asked[0]).toMatchObject({
      action: {
        kind: "tool",
        value: "high_water",
        server: "tides",
        input: [
          { name: "Port", value: "Dover" },
          { name: "on", value: '{"day":2}' },
        ],
      },
      suggested: [
        {
          kind: "rules",
          kept: "everywhere",
          rules: [{ kind: "tool", tool: "high_water", server: "tides" }],
        },
      ],
      forRequest: [
        {
          kind: "rules",
          kept: "request",
          rules: [{ kind: "tool", tool: "high_water", server: "tides" }],
        },
      ],
    });
    expect(await decisions()).toEqual([
      { action: "accept", content: {}, _meta: null },
      { action: "accept", content: {}, _meta: { persist: "always" } },
    ]);
  });

  // protects=a request the card can't show (Codex asking the User for input in a form of its own) is refused at once and its step says so, so it never waits for an answer that can't come; fails_when=the run hangs on it
  it("refuses at once what the card can't show", async () => {
    await mode("conv-input");
    const run = converse();
    expect(await run.ended).toEqual({ kind: "finished", reply: "Asked nothing." });
    expect(run.asked).toEqual([]);
    expect(await decisions()).toEqual([{ answers: {} }]);
    expect(run.steps).toContainEqual(expect.objectContaining({ kind: "own", state: "refused" }));
  });

  // protects=Stop with a question open ends the run at once, withdraws the question and ends every process Codex started, its own included; fails_when=Stop waits on the question, or something Codex started keeps running
  it.skipIf(process.platform === "win32")(
    "stops with a question open, and leaves nothing running",
    async () => {
      await mode("conv-wait");
      const stop = new AbortController();
      let withdrawn: AbortSignal | undefined;
      const run = converse({
        signal: stop.signal,
        answer: (_asked, signal) => {
          withdrawn = signal;
          return new Promise<NoteAnswer>(() => {});
        },
      });
      await expect.poll(() => run.asked.length, { timeout: 10_000 }).toBe(1);
      const pids = JSON.parse(await readFile(join(bin, "pids.json"), "utf8")) as number[];
      expect(pids.every(processRunning)).toBe(true);
      stop.abort();
      await expect(run.ended).rejects.toThrow();
      expect(withdrawn?.aborted).toBe(true);
      await expect.poll(() => pids.some(processRunning), { timeout: 10_000 }).toBe(false);
      expect(await decisions()).toEqual([]);
    },
    30_000,
  );

  // protects=the next request continues the thread Codex keeps the conversation as; one Codex no longer has, or never kept, ends as a lost conversation so a new one starts; deleting the conversation deletes its threads in Codex and its folder; fails_when=a request starts a new thread each time, resumes another's, or a deleted conversation's thread stays in the User's Codex
  it("continues its thread, says when Codex lost it, and deletes it with the conversation", async () => {
    await mode("");
    expect(await converse({ resume: true }).ended).toEqual({
      kind: "failed",
      reason: "lost-conversation",
    });
    expect(starts).toEqual([]);
    expect(await converse().ended).toEqual({ kind: "finished", reply: "Done." });
    const [thread] = JSON.parse(await readFile(join(bin, "threads.json"), "utf8")) as string[];
    expect(await converse({ resume: true }).ended).toEqual({ kind: "finished", reply: "Done." });
    expect((await sent("thread/resume")).map((each) => each.threadId)).toEqual([thread]);
    const own = createOwnAi({ command: null, codexCommand: "codex", conversations });
    expect(await own.purge(KEY)).toBe(true);
    expect(starts.at(-1)?.args).toContain("check_for_update_on_startup=false");
    expect(starts.at(-1)?.cwd).toBe(conversations);
    expect(JSON.parse(await readFile(join(bin, "threads.json"), "utf8"))).toEqual([]);
    expect(existsSync(join(conversations, KEY))).toBe(false);
    expect(await converse({ resume: true }).ended).toEqual({
      kind: "failed",
      reason: "lost-conversation",
    });
  });

  // protects=a new thread and a continued one alike let what one of Codex's `exec` scripts prints reach its model whole: Codex 0.170.0 keeps 10,000 tokens of it unless the script's first line asks for more, which the model is told after IncarnaMind's own instructions, and 12,000 in what the model is given unless the thread's setting raises it to as much (#3948); fails_when=a continued conversation loses either, or the setting is less than the model is told to ask for
  it("lets what one of Codex's scripts prints reach its model whole, in a new thread and a continued one", async () => {
    await mode("");
    expect(await converse().ended).toEqual({ kind: "finished", reply: "Done." });
    expect(await converse({ resume: true }).ended).toEqual({ kind: "finished", reply: "Done." });
    const opened = [...(await sent("thread/start")), ...(await sent("thread/resume"))];
    expect(opened).toHaveLength(2);
    for (const { developerInstructions, config } of opened) {
      const [own, codex] = String(developerInstructions).split("\n\n");
      expect(own).toBe(INSTRUCTIONS);
      expect(codex).toMatch(
        /^Codex gives you at most 10,000 tokens of what one `exec` script prints/,
      );
      const asked = Number(/`\/\/ @exec: \{"max_output_tokens": (\d+)\}`/.exec(String(codex))?.[1]);
      expect(asked).toBeGreaterThan(100_000);
      expect(config).toMatchObject({ tool_output_token_limit: asked });
    }
  });

  // protects=a conversation begun inside the data folder before #3959 moves out with its thread's record, and its next request continues the same thread there, which goes with the conversation when it is deleted; fails_when=the thread, kept of the folder it began in, reads as another folder's, so the conversation starts over and its thread stays in the User's Codex
  it("continues a thread begun inside the data folder, and deletes it with the conversation", async () => {
    await mode("");
    const dataDir = join(bin, "IncarnaMind");
    const former = join(dataDir, FORMER_CONVERSATIONS);
    conversations = former;
    expect(await converse().ended).toEqual({ kind: "finished", reply: "Done." });
    const [thread] = JSON.parse(await readFile(join(bin, "threads.json"), "utf8")) as string[];
    await writeFile(join(former, KEY, "crossings.md"), "07:40 late on 4 days\n");

    conversations = join(bin, "IncarnaMind Own AI conversations");
    expect(await converse({ resume: true, formerConversations: former }).ended).toEqual({
      kind: "finished",
      reply: "Done.",
    });
    expect(await sent("thread/resume")).toEqual([
      expect.objectContaining({ threadId: thread, cwd: join(conversations, KEY) }),
    ]);
    expect(starts.at(-1)?.cwd).toBe(join(conversations, KEY));
    expect(await readFile(join(conversations, KEY, "crossings.md"), "utf8")).toBe(
      "07:40 late on 4 days\n",
    );
    expect(existsSync(former)).toBe(false);
    const own = createOwnAi({
      command: null,
      codexCommand: "codex",
      conversations,
      formerConversations: former,
    });
    expect(await own.purge(KEY)).toBe(true);
    expect((await sent("thread/delete")).map((each) => each.threadId)).toEqual([thread]);
  });

  // protects=a record of a conversation's threads that a move kept beside the one already there, both places having one, is read with it, so deleting the conversation deletes every thread of both; fails_when=a thread recorded only in the record kept beside stays in the User's Codex
  it("deletes the threads of a record a move kept beside, with the conversation", async () => {
    await mode("");
    const former = join(bin, "IncarnaMind", FORMER_CONVERSATIONS);
    conversations = former;
    expect(await converse().ended).toEqual({ kind: "finished", reply: "Done." });
    conversations = join(bin, "IncarnaMind Own AI conversations");
    expect(await converse().ended).toEqual({ kind: "finished", reply: "Done." });
    const threads = JSON.parse(await readFile(join(bin, "threads.json"), "utf8")) as string[];
    expect(threads).toHaveLength(2);

    const own = createOwnAi({
      command: null,
      codexCommand: "codex",
      conversations,
      formerConversations: former,
    });
    await expect.poll(() => existsSync(join(former, ".codex-threads"))).toBe(false);
    expect((await readdir(join(conversations, ".codex-threads"))).sort()).toEqual([
      `${KEY} (moved).json`,
      `${KEY}.json`,
    ]);
    expect(await own.purge(KEY)).toBe(true);
    expect((await sent("thread/delete")).map((each) => each.threadId).sort()).toEqual(
      [...threads].sort(),
    );
    expect(await readdir(join(conversations, ".codex-threads"))).toEqual([]);
  });

  // protects=a thread kept for the conversation whose folder in Codex is another's is never resumed, as a new conversation starts instead, and never deleted with it; fails_when=an id written into IncarnaMind's file resumes or deletes a thread of the User's own
  it("never resumes or deletes a thread of another folder", async () => {
    await mode("");
    await converse().ended;
    const [thread = ""] = JSON.parse(await readFile(join(bin, "threads.json"), "utf8")) as string[];
    await writeFile(
      join(bin, "folders.json"),
      JSON.stringify({ [thread]: join(bin, "elsewhere") }),
    );
    expect(await converse({ resume: true }).ended).toEqual({
      kind: "failed",
      reason: "lost-conversation",
    });
    expect(await sent("thread/resume")).toEqual([]);
    const own = createOwnAi({ command: null, codexCommand: "codex", conversations });
    expect(await own.purge(KEY)).toBe(true);
    expect(await sent("thread/delete")).toEqual([]);
    expect(JSON.parse(await readFile(join(bin, "threads.json"), "utf8"))).toEqual([thread]);
  });

  // protects=a resume Codex fails for a reason of its own is a problem with Try again, the conversation kept; only Codex's own missing-thread answer is a lost conversation; ids that can't be read stop the request, and nothing writes over them; fails_when=a passing error throws the conversation away, or an unreadable file is overwritten
  it("says when Codex can't open the thread, and keeps ids it can't read", async () => {
    await mode("");
    await converse().ended;
    await mode("resume-broken");
    expect(await converse({ resume: true }).ended).toEqual({ kind: "failed", reason: "service" });
    const kept = join(conversations, ".codex-threads", `${KEY}.json`);
    await writeFile(kept, "not a list");
    expect(await converse({ resume: true }).ended).toEqual({ kind: "failed", reason: "other" });
    expect(await converse().ended).toMatchObject({ kind: "failed" });
    expect(await readFile(kept, "utf8")).toBe("not a list");
  });

  // protects=threads Codex couldn't delete with their conversation, an unknown method's error among them, are deleted at the next start-up once it can; fails_when=a deleted conversation's thread stays in the User's Codex for good, or "Method not found" counts as deleted
  it("deletes later the threads it couldn't delete with their conversation", async () => {
    await mode("");
    await converse().ended;
    const kept = join(conversations, ".codex-threads", `${KEY}.json`);
    await mode("delete-unsupported");
    const own = createOwnAi({ command: null, codexCommand: "codex", conversations });
    expect(await own.purge(KEY)).toBe(false);
    expect(existsSync(join(conversations, KEY))).toBe(false);
    expect(existsSync(kept)).toBe(true);
    await mode("");
    createOwnAi({ command: null, codexCommand: "codex", conversations });
    await expect.poll(() => existsSync(kept), { timeout: 10_000 }).toBe(false);
    expect(JSON.parse(await readFile(join(bin, "threads.json"), "utf8"))).toEqual([]);
  });

  // protects=requests sent before Codex's turn has an id wait in line and are steered into it in the order sent once it has one, never left behind a later request: Codex takes the first, and the one it didn't take goes as the next turn; fails_when=a request sent early waits for the turn to end while a later one is steered ahead of it
  it("steers requests sent meanwhile in the order sent", async () => {
    await mode("conv-steer");
    const run = converse({
      meanwhile: (send) => {
        send("turn-2", "and the early ones");
        send("turn-3", "and the cancelled ones");
      },
    });
    expect(await run.ended).toEqual({ kind: "finished", reply: "Done." });
    expect((await sent("turn/steer")).map((each) => each.clientUserMessageId)).toEqual([
      "turn-2",
      "turn-3",
    ]);
    expect(run.steps).toContainEqual({
      kind: "answered",
      end: { kind: "finished", reply: "Answered: and the early ones" },
    });
    expect(run.steps).toContainEqual({ kind: "taken", id: "turn-3" });
  });

  // protects=a subagent's turn, told on the same connection, neither ends the request nor takes the place of its turn; fails_when=the request ends with the subagent's words while its own turn still runs
  it("keeps to its own thread's turn while a subagent works", async () => {
    await mode("conv-subagent");
    expect(await converse().ended).toEqual({
      kind: "finished",
      reply: "Done, with the subagent's count.",
    });
  });

  // protects=a question waiting on the User doesn't count towards the request's limit, as on Claude Code: an answer given after the limit's time has gone by still runs; fails_when=the request ends as timed out while the User decides
  it("leaves the time a question waits out of the request's limit", async () => {
    await mode("conv-command");
    const run = converse({
      runMs: 1_500,
      answer: () => new Promise((resolve) => setTimeout(() => resolve("once"), 3_000)),
    });
    expect(await run.ended).toEqual({ kind: "finished", reply: "Ran it." });
  });

  // protects=a fresh thread's id is added to those kept before, written aside and moved over them, so nothing is left half written; fails_when=an id kept before is lost, or a stray file stays beside the ids
  it("keeps every thread's id when a fresh one is added", async () => {
    await mode("");
    await converse().ended;
    await converse().ended;
    const threads = JSON.parse(await readFile(join(bin, "threads.json"), "utf8")) as string[];
    const folder = join(conversations, ".codex-threads");
    expect(JSON.parse(await readFile(join(folder, `${KEY}.json`), "utf8"))).toEqual(threads);
    expect(threads).toHaveLength(2);
    expect(await readdir(folder)).toEqual([`${KEY}.json`]);
  });

  // protects=a conversation's threads are deleted later only once its folder is known gone: a folder that can't be looked at (a loop of links here, a disk error alike) keeps them; fails_when=threads of a conversation whose folder still exists are deleted
  it("deletes no threads of a folder it can't tell is gone", async () => {
    await mode("");
    const threads = join(conversations, ".codex-threads");
    const kept = join(threads, `${KEY}.json`);
    const empty = join(threads, "c0nversation-gone.json");
    await mkdir(threads, { recursive: true });
    // Kept by hand, not by a request: a request's own instance sweeps as it ends, and could find
    // the folder truly gone between its removal and the link put in its place (#1741).
    await writeFile(join(bin, "threads.json"), JSON.stringify(["thread-kept"]));
    await writeFile(kept, JSON.stringify(["thread-kept"]));
    await writeFile(empty, "[]");
    const folder = join(conversations, KEY);
    await symlink(folder, folder);
    createOwnAi({ command: null, codexCommand: "codex", conversations });
    await expect.poll(() => existsSync(empty), { timeout: 10_000 }).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(existsSync(kept)).toBe(true);
    expect(await sent("thread/delete")).toEqual([]);
  });

  // protects=a request the User sends while Codex works is steered into its turn, said taken when Codex takes it, and answered there; fails_when=it waits for the turn to end, is lost, or is answered as the first request
  it("steers a request sent meanwhile into the turn going", async () => {
    await mode("conv-steer");
    let send: ((id: string, prompt: string) => void) | undefined;
    const run = converse({
      meanwhile: (given) => {
        send = given;
      },
    });
    await expect
      .poll(() => run.steps.some((step) => step.kind === "said" && step.text === "Counting."), {
        timeout: 10_000,
      })
      .toBe(true);
    send?.("turn-2", "and the early ones");
    expect(await run.ended).toEqual({ kind: "finished", reply: "Answered: and the early ones" });
    expect(run.steps).toContainEqual({ kind: "taken", id: "turn-2" });
    expect(await sent("turn/steer")).toEqual([
      expect.objectContaining({
        clientUserMessageId: "turn-2",
        expectedTurnId: expect.any(String),
      }),
    ]);
  });

  // protects=Codex set never to ask, or with full access on its own request, names that, which the conversation says once in plain words; a plan's limit ends the request as one; fails_when=a run that asks nothing goes unsaid, or a limit reads as a plain failure
  it("names a never-ask policy, and a plan's limit", async () => {
    await mode("conv-never");
    const never = converse();
    await never.ended;
    expect(never.steps).toContainEqual({ kind: "mode", mode: "never" });
    await mode("conv-full");
    const full = converse();
    await full.ended;
    expect(full.steps).toContainEqual({ kind: "mode", mode: "dangerFullAccess" });
    await mode("conv-limit");
    expect(await converse().ended).toEqual({
      kind: "failed",
      reason: "plan-limit",
      limit: { kind: "plan", resetsAt: expect.any(String) },
    });
  });

  // protects=a turn Codex ends because it never reached its service is told as a lost connection by Codex's own error kind, and one its service answered with an error is not; fails_when=no connection reads as a plain failure, or a server's error reads as offline
  it("names a request that never reached Codex's service", async () => {
    await mode("conv-no-connection");
    expect(await converse().ended).toEqual({ kind: "failed", reason: "offline" });
    await mode("conv-server-error");
    expect(await converse().ended).toEqual({ kind: "failed", reason: "service" });
  });

  // protects=a sign-in that ended reads as that by the 401 Codex's connection errors carry, and its tries at it are never told as a service it can't reach (#5179); fails_when=the User is told to check their connection, or only that it failed
  it("names a sign-in that ended by the status its connection errors carry", async () => {
    await mode("conv-unauthorized");
    const out = converse();
    expect(await out.ended).toEqual({ kind: "failed", reason: "signed-out" });
    expect(out.steps.filter(({ kind }) => kind === "unreached")).toEqual([]);
  });

  // protects=a turn Codex ends because the request is past its model's context window is told by Codex's own error kind, as Claude Code's is (#3970); fails_when=it reads as a plain failure with a Try again that fails the same way
  it("names a request past the model's context window", async () => {
    await mode("conv-too-long");
    expect(await converse().ended).toEqual({ kind: "failed", reason: "too-long" });
  });

  // protects=a late message taken into Codex's running turn or run as the next turn gets its own time limit, never cut short by the requests before it, while a late message that exceeds its own limit still times out and an untaken message never buys the earlier turn more time (#3815); fails_when=a late request times out because of earlier work, or exceeds its own limit without timing out
  it("counts the working time limit per request across steered and next turns", async () => {
    // Steered mid-turn: 1,500ms + 1,500ms = 3,000ms > 2,400ms combined, each well within 2,400ms.
    await mode("conv-steer-slow");
    const steeredOk = converse({
      runMs: 2_400,
      meanwhile: (send) => send("turn-2", "within-limit"),
    });
    expect(await steeredOk.ended).toEqual({ kind: "finished", reply: "Answered: within-limit" });
    expect(steeredOk.steps).toContainEqual({ kind: "taken", id: "turn-2" });

    // Next turn after earlier turn completed (`answered` -> `taken`): 1,500ms + 1,500ms > 2,400ms.
    await mode("conv-next-slow");
    const nextOk = converse({
      runMs: 2_400,
      meanwhile: (send) => send("turn-2", "slow:1500"),
    });
    expect(await nextOk.ended).toEqual({ kind: "finished", reply: "Answered: slow:1500" });
    expect(nextOk.steps).toContainEqual({
      kind: "answered",
      end: { kind: "finished", reply: "First slow." },
    });
    expect(nextOk.steps).toContainEqual({ kind: "taken", id: "turn-2" });

    // Late message exceeding its own limit still times out; earlier answer is preserved.
    await mode("conv-next-slow");
    const lateOver = converse({
      runMs: 2_400,
      meanwhile: (send) => send("turn-2", "slow:5000"),
    });
    expect(await lateOver.ended).toEqual({ kind: "failed", reason: "timeout" });
    expect(lateOver.steps).toContainEqual({
      kind: "answered",
      end: { kind: "finished", reply: "First slow." },
    });

    // An untaken message sent while the first turn works never resets the first turn's limit.
    await mode("conv-untaken-slow");
    const untakenOver = converse({
      runMs: 2_400,
      meanwhile: (send) => send("turn-2", "never-taken"),
    });
    expect(await untakenOver.ended).toEqual({ kind: "failed", reason: "timeout" });
  }, 45_000);

  // protects=what is kept of each request on Codex resets per request so two requests can each keep under the cap, its thinking as it comes never counts, while one request keeping past its own cap still stops with its own reason (#3815, #3955); fails_when=a late request fails the output cap from earlier turns' bytes or keeps past its own cap
  it("counts the output cap per request across steered turns", async () => {
    await mode("conv-steer-bytes");
    const ok = converse({
      maxRunBytes: 4_500,
      meanwhile: (send) => send("turn-2", "within"),
    });
    expect(await ok.ended).toEqual({ kind: "finished", reply: "Answered: within" });
    expect(ok.steps).toContainEqual({ kind: "taken", id: "turn-2" });

    await mode("conv-steer-bytes");
    const over = converse({
      maxRunBytes: 4_500,
      meanwhile: (send) => send("turn-2", "over"),
    });
    expect(await over.ended).toEqual({ kind: "failed", reason: "too-much" });
  }, 20_000);

  // protects=what only says Codex is working, and what is read and let go (streaming deltas replaced by the final text, command output past its clip, a call's result with a picture, the turn's notices), never counts towards what a request may keep, however much of it comes, while kept steps and words past the cap stop it with its own reason (#3955, #4179); fails_when=a long honest Codex run is cut off as "stopped before it finished", or a runaway goes on
  it("counts only what it keeps of a request towards the cap", async () => {
    // Some 2 MB of progress and results on the wire; ~435 kB kept after clipping and replacement.
    await mode("conv-progress-bytes");
    expect(await converse({ maxRunBytes: 500_000 }).ended).toEqual({
      kind: "finished",
      reply: "Read them all.",
    });

    await mode("conv-kept-bytes");
    expect(await converse({ maxRunBytes: 500_000 }).ended).toEqual({
      kind: "failed",
      reason: "too-much",
    });
  }, 20_000);

  // protects=the words of Codex's messages as they come, which a Note's conversation keeps as steps, count as they are kept, a line of its own each or one line as it grows, while nothing a subagent's thread tells on the same connection counts (#3955); fails_when=words of messages that never come whole grow what IncarnaMind holds without bound, a long line counts each time it grows, or another thread's messages cut the request off
  it("counts the words it keeps as they come, and nothing of another thread", async () => {
    await mode("conv-words-bytes");
    expect(await converse({ maxRunBytes: 100_000 }).ended).toEqual({
      kind: "failed",
      reason: "too-much",
    });
    await mode("conv-one-line-bytes");
    // 200 deltas of 1 KB grow one line to ~400 KB kept across runner and conversation,
    // whereas counting the whole line on each delta would exceed 20 MB.
    expect(await converse({ maxRunBytes: 500_000 }).ended).toEqual({
      kind: "finished",
      reply: "Said it all.",
    });
    // What the runner holds of a message that never came whole is let go at the next one.
    await mode("conv-cut-words-bytes");
    expect(await converse({ maxRunBytes: 320_000 }).ended).toEqual({
      kind: "finished",
      reply: "Said it all.",
    });
    await mode("conv-other-thread-bytes");
    expect(await converse({ maxRunBytes: 100_000 }).ended).toEqual({
      kind: "finished",
      reply: "Done beside the subagent.",
    });
  }, 20_000);

  // protects=a subagent thread's userMessage with a clientId on the same Codex connection never resets the main request's time limit or output cap (#3815); fails_when=subagent traffic buys the main request extra time or bytes
  it("never resets time or output caps on a subagent thread's message", async () => {
    await mode("conv-subagent-time");
    expect(await converse({ runMs: 1_000 }).ended).toEqual({ kind: "failed", reason: "timeout" });

    await mode("conv-subagent-bytes");
    expect(await converse({ maxRunBytes: 4_500 }).ended).toEqual({
      kind: "failed",
      reason: "too-much",
    });
  }, 20_000);

  // protects=once a subagent's turn has ended and the request's own turn goes on, a limit that ends it (what it keeps, a stall, its time, the plan's limit), or an error that fails it, ends the request with its own problem, never with the words said before, such as that it waits on the subagent, as the answer (#3955); fails_when=the request is shown as finished with those words and nothing it was to do
  it("ends at a limit or an error after a subagent ended, never with the words said before", async () => {
    for (const [limit, reason, options] of [
      ["bytes", "too-much", { maxRunBytes: 100_000 }],
      ["silent", "stalled", { stallMs: 1_000 }],
      ["slow", "timeout", { runMs: 1_000 }],
      ["limit", "plan-limit", {}],
      ["error", "service", {}],
    ] as const) {
      await mode(`conv-helper-then-${limit}`);
      expect(await converse(options).ended).toMatchObject({ kind: "failed", reason });
    }
  }, 20_000);

  // protects=pressing Stop after a late message has reset the request's limit still ends the Codex run at once (#3815); fails_when=a reset stops Stop from aborting immediately
  it("still ends immediately on Stop after a late request reset", async () => {
    await mode("conv-steer-slow");
    const stop = new AbortController();
    const run = converse({
      runMs: 60_000,
      signal: stop.signal,
      meanwhile: (send) => send("turn-2", "too-long"),
    });
    await expect
      .poll(() => run.steps.some((step) => step.kind === "taken" && step.id === "turn-2"), {
        timeout: 10_000,
      })
      .toBe(true);
    stop.abort();
    // runMs exceeds the test timeout, so if Stop stalls after the reset this cannot pass via timeout.
    await expect(run.ended).rejects.toMatchObject({ name: "AbortError" });
  }, 20_000);

  // protects=when Codex ends turn/completed with an unfinished subagent or background command, the run ends immediately with backgroundStopped:true instead of hanging or claiming a clean finish (#3976); fails_when=the run waits on a never-waking parent or omits backgroundStopped
  it("returns backgroundStopped when Codex ends turn/completed with open subagents or background commands", async () => {
    await mode("conv-subagent-left");
    expect(await converse().ended).toEqual({
      kind: "finished",
      reply: "Started a helper to read the rest.",
      backgroundStopped: true,
    });
    expect(await jsonLines("subagent-late.jsonl")).toEqual([]);

    await mode("conv-bg-command-left");
    expect(await converse().ended).toEqual({
      kind: "finished",
      reply: "Started command in the background.",
      backgroundStopped: true,
    });
  });

  // protects=when Codex waits for its subagent before turn/completed, or a subagent ends mid-turn with failed/interrupted, the run finishes cleanly without backgroundStopped (#3976); fails_when=a completed or failed subagent falsely triggers backgroundStopped
  it("finishes cleanly without backgroundStopped when Codex waits for or handles a failed subagent", async () => {
    await mode("conv-subagent-wait");
    expect(await converse().ended).toEqual({
      kind: "finished",
      reply: "Finished after waiting for the helper.",
    });

    await mode("conv-subagent-failed");
    expect(await converse().ended).toEqual({
      kind: "finished",
      reply: "Handled failed subagent.",
    });
  });

  // protects=Codex clears pending throttled thinking at mcpToolCall/agentMessage/contextCompaction start so a stale timer never fires after tool or reply starts, and emits done:true when our own mcpToolCall completes (and never for another server's tool) (#4046); fails_when=a throttled thought fires after tool/message/compaction start or completing our mcpToolCall omits done:true
  it("clears pending throttled thought at tool/message/compaction start and emits done:true when our mcpToolCall completes (#4046)", async () => {
    const script = join(bin, "scripted-codex-4046.mjs");
    await writeFile(
      script,
      `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === "model/list") {
    send({ id: msg.id, result: { data: [] } });
    return;
  }
  if (msg.method === "thread/memoryMode/set") {
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "th-1", cwd: process.cwd() }, approvalPolicy: "on-request" } });
    return;
  }
  if (msg.method === "turn/start") {
    send({ id: msg.id, result: { turn: { id: "turn-1" } } });
    // 1. Emit initial thought (fires immediately) then a second delta (< 1s, schedules throttled timer)
    //    followed immediately by our mcpToolCall start -> timer MUST be cancelled!
    send({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { type: "reasoning", id: "r-1" } } });
    send({ method: "item/reasoning/summaryTextDelta", params: { threadId: "th-1", turnId: "turn-1", itemId: "r-1", delta: "First thought. " } });
    send({ method: "item/reasoning/summaryTextDelta", params: { threadId: "th-1", turnId: "turn-1", itemId: "r-1", delta: "Stale before tool." } });
    send({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { type: "mcpToolCall", id: "our-1", server: "incarnamind_note", tool: "propose_changes", arguments: { mindId: "m1" } } } });
    await wait(1150);
    send({ method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { type: "mcpToolCall", id: "our-1", server: "incarnamind_note", tool: "propose_changes", status: "completed" } } });
    // Another server's mcpToolCall completing MUST NOT emit { kind: "tool", done: true }.
    send({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { type: "mcpToolCall", id: "other-1", server: "other_server", tool: "propose_changes", arguments: {} } } });
    send({ method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { type: "mcpToolCall", id: "other-1", server: "other_server", tool: "propose_changes", status: "completed" } } });
    // 2. Throttled thought right before contextCompaction start -> timer MUST be cancelled!
    send({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { type: "reasoning", id: "r-2" } } });
    send({ method: "item/reasoning/summaryTextDelta", params: { threadId: "th-1", turnId: "turn-1", itemId: "r-2", delta: "Second thought. " } });
    send({ method: "item/reasoning/summaryTextDelta", params: { threadId: "th-1", turnId: "turn-1", itemId: "r-2", delta: "Stale before compact." } });
    send({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { type: "contextCompaction", id: "c-1" } } });
    await wait(1150);
    send({ method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { type: "contextCompaction", id: "c-1" } } });
    // 3. Throttled thought right before agentMessage start -> timer MUST be cancelled!
    send({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { type: "reasoning", id: "r-3" } } });
    send({ method: "item/reasoning/summaryTextDelta", params: { threadId: "th-1", turnId: "turn-1", itemId: "r-3", delta: "Third thought. " } });
    send({ method: "item/reasoning/summaryTextDelta", params: { threadId: "th-1", turnId: "turn-1", itemId: "r-3", delta: "Stale before reply." } });
    send({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { type: "agentMessage", id: "msg-1" } } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "msg-1", delta: "Done." } });
    await wait(1150);
    send({ method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { type: "agentMessage", id: "msg-1", text: "Done." } } });
    send({ method: "turn/completed", params: { threadId: "th-1", turn: { id: "turn-1", status: "completed" } } });
  }
});
`,
    );
    launch.mockImplementationOnce(
      async (
        _command: string,
        _args: string[],
        options: { cwd?: string; env?: Record<string, string> },
      ) => {
        const child = spawnNode(process.execPath, [script], {
          cwd: options.cwd,
          env: { ...process.env, ...options.env },
          detached: process.platform !== "win32",
          stdio: "pipe",
        });
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        return child;
      },
    );
    const steps: OwnAiProgress[] = [];
    const end = await runCodexConversation({
      path: join(bin, "codex"),
      cwd: bin,
      server: SERVER,
      tools: "all",
      instructions: INSTRUCTIONS,
      prompt: "go",
      thread: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      progress: (step) => steps.push(step),
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "finished", reply: "Done." });

    const doneTools = steps.filter(
      (step) => step.kind === "tool" && step.name === "propose_changes" && step.done === true,
    );
    expect(doneTools).toHaveLength(1);

    const toolStartIdx = steps.findIndex(
      (step) => step.kind === "tool" && step.name === "propose_changes" && !step.done,
    );
    const toolDoneIdx = steps.findIndex(
      (step) => step.kind === "tool" && step.name === "propose_changes" && step.done === true,
    );
    expect(toolStartIdx).toBeGreaterThanOrEqual(0);
    expect(toolDoneIdx).toBeGreaterThan(toolStartIdx);
    // No stale throttled thought fired while our tool ran.
    expect(steps.slice(toolStartIdx, toolDoneIdx).some((step) => step.kind === "thinking")).toBe(
      false,
    );

    const compactStartIdx = steps.findIndex((step) => step.kind === "compacting");
    const compactDoneIdx = steps.findIndex((step) => step.kind === "compacted");
    expect(compactStartIdx).toBeGreaterThan(toolDoneIdx);
    expect(
      steps.slice(compactStartIdx, compactDoneIdx).some((step) => step.kind === "thinking"),
    ).toBe(false);

    const saidIdx = steps.findIndex((step) => step.kind === "said");
    expect(saidIdx).toBeGreaterThan(compactDoneIdx);
    expect(steps.slice(saidIdx).some((step) => step.kind === "thinking")).toBe(false);
  }, 15_000);

  // protects=Codex cancels a pending throttled thought timer when an own tool (commandExecution/fileChange/webSearch/foreign mcpToolCall) starts and never emits done:true for a prior turn's mcpToolCall after mid-turn steering (#4046); fails_when=throttled thinking overwrites a running own step or a prior turn's tool completion emits done:true against the new turn
  it("cancels pending thought timer on own tool start and ignores prior-turn mcpToolCall completion after steering (#4046)", async () => {
    const script = join(bin, "scripted-codex-4046-own.mjs");
    await writeFile(
      script,
      `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === "model/list") {
    send({ id: msg.id, result: { data: [] } });
    return;
  }
  if (msg.method === "thread/memoryMode/set") {
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "th-own", cwd: process.cwd() }, approvalPolicy: "on-request" } });
    return;
  }
  if (msg.method === "turn/start") {
    send({ id: msg.id, result: { turn: { id: "turn-1" } } });
    // Throttled thought right before commandExecution start -> timer MUST be cancelled.
    send({ method: "item/started", params: { threadId: "th-own", turnId: "turn-1", item: { type: "reasoning", id: "r-cmd" } } });
    send({ method: "item/reasoning/summaryTextDelta", params: { threadId: "th-own", turnId: "turn-1", itemId: "r-cmd", delta: "First. " } });
    send({ method: "item/reasoning/summaryTextDelta", params: { threadId: "th-own", turnId: "turn-1", itemId: "r-cmd", delta: "Stale before cmd." } });
    send({ method: "item/started", params: { threadId: "th-own", turnId: "turn-1", item: { type: "commandExecution", id: "cmd-1", command: "ls -la" } } });
    await wait(1150);
    send({ method: "item/completed", params: { threadId: "th-own", turnId: "turn-1", item: { type: "commandExecution", id: "cmd-1", command: "ls -la", exitCode: 0, status: "completed" } } });
    // Mid-turn steering: turn 1 started read_passages, turn 2 is taken, then turn 1's read_passages completes.
    send({ method: "item/started", params: { threadId: "th-own", turnId: "turn-1", item: { type: "mcpToolCall", id: "old-tool", server: "incarnamind_note", tool: "read_passages", arguments: {} } } });
    send({ method: "item/started", params: { threadId: "th-own", turnId: "turn-1", item: { type: "userMessage", id: "u-2", clientId: "turn-2" } } });
    send({ method: "item/completed", params: { threadId: "th-own", turnId: "turn-1", item: { type: "mcpToolCall", id: "old-tool", server: "incarnamind_note", tool: "read_passages", status: "completed" } } });
    send({ method: "item/started", params: { threadId: "th-own", turnId: "turn-1", item: { type: "agentMessage", id: "msg-2" } } });
    send({ method: "item/completed", params: { threadId: "th-own", turnId: "turn-1", item: { type: "agentMessage", id: "msg-2", text: "Steered." } } });
    send({ method: "turn/completed", params: { threadId: "th-own", turn: { id: "turn-1", status: "completed" } } });
  }
});
`,
    );
    launch.mockImplementationOnce(
      async (
        _command: string,
        _args: string[],
        options: { cwd?: string; env?: Record<string, string> },
      ) => {
        const child = spawnNode(process.execPath, [script], {
          cwd: options.cwd,
          env: { ...process.env, ...options.env },
          detached: process.platform !== "win32",
          stdio: "pipe",
        });
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        return child;
      },
    );
    const steps: OwnAiProgress[] = [];
    const end = await runCodexConversation({
      path: join(bin, "codex"),
      cwd: bin,
      server: SERVER,
      tools: "all",
      instructions: INSTRUCTIONS,
      prompt: "go",
      thread: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      progress: (step) => steps.push(step),
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "finished", reply: "Steered." });
    const cmdStartIdx = steps.findIndex((step) => step.kind === "own" && step.state === "going");
    const cmdDoneIdx = steps.findIndex((step) => step.kind === "own" && step.state === "done");
    expect(cmdStartIdx).toBeGreaterThan(-1);
    expect(cmdDoneIdx).toBeGreaterThan(cmdStartIdx);
    expect(
      steps.slice(cmdStartIdx + 1, cmdDoneIdx).filter((step) => step.kind === "thinking"),
    ).toEqual([]);
    const takenIdx = steps.findIndex((step) => step.kind === "taken" && step.id === "turn-2");
    expect(takenIdx).toBeGreaterThan(-1);
    expect(
      steps.slice(takenIdx + 1).filter((step) => step.kind === "tool" && step.done === true),
    ).toEqual([]);
  }, 15_000);

  // protects=a refused/failed IncarnaMind Tool call emits done:true even without item/completed, and whitespace-only agentMessage deltas never emit said while keeping leading whitespace (#4046); fails_when=a refused call sticks on Reading or whitespace deltas flip the live line to Writing reply
  it("reports refused IncarnaMind calls done and withholds said on whitespace-only deltas (#4046)", async () => {
    const script = join(bin, "refused-and-ws.mjs");
    await writeFile(
      script,
      `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") { send({ id: msg.id, result: {} }); return; }
  if (msg.method === "thread/memoryMode/set") { send({ id: msg.id, result: {} }); return; }
  if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "th-ws", cwd: process.cwd() }, approvalPolicy: "on-request" } });
    return;
  }
  if (msg.method === "turn/start") {
    send({ id: msg.id, result: { turn: { id: "turn-1" } } });
    // 1. Announced IncarnaMind tool that fails before the server runs it (item/completed status: failed).
    send({ method: "item/started", params: { threadId: "th-ws", turnId: "turn-1", item: { type: "mcpToolCall", id: "rej-1", server: "incarnamind_note", tool: "read_passages", arguments: {} } } });
    send({ method: "item/completed", params: { threadId: "th-ws", turnId: "turn-1", item: { type: "mcpToolCall", id: "rej-1", server: "incarnamind_note", tool: "read_passages", status: "failed" } } });
    // 2. Announced IncarnaMind tool refused via serverRequest with no follow-up item/completed.
    send({ method: "item/started", params: { threadId: "th-ws", turnId: "turn-1", item: { type: "mcpToolCall", id: "rej-2", server: "incarnamind_note", tool: "search", arguments: {} } } });
    send({ id: 99, method: "mcpServer/elicitation/request", params: { itemId: "rej-2", serverName: "incarnamind_note", message: "form", requestedSchema: {} } });
    return;
  }
  if (msg.id === 99) {
    // 3. Whitespace-only deltas must not emit said; real text emits with accumulated whitespace preserved.
    send({ method: "item/started", params: { threadId: "th-ws", turnId: "turn-1", item: { type: "agentMessage", id: "msg-ws" } } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-ws", turnId: "turn-1", itemId: "msg-ws", delta: "\\n\\n" } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-ws", turnId: "turn-1", itemId: "msg-ws", delta: "   " } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-ws", turnId: "turn-1", itemId: "msg-ws", delta: "Done." } });
    send({ method: "item/completed", params: { threadId: "th-ws", turnId: "turn-1", item: { type: "agentMessage", id: "msg-ws", text: "\\n\\n   Done." } } });
    send({ method: "turn/completed", params: { threadId: "th-ws", turn: { id: "turn-1", status: "completed" } } });
  }
});
`,
    );
    launch.mockImplementationOnce(
      async (
        _command: string,
        _args: string[],
        options: { cwd?: string; env?: Record<string, string> },
      ) => {
        const child = spawnNode(process.execPath, [script], {
          cwd: options.cwd,
          env: { ...process.env, ...options.env },
          detached: process.platform !== "win32",
          stdio: "pipe",
        });
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        return child;
      },
    );
    const steps: OwnAiProgress[] = [];
    const end = await runCodexConversation({
      path: join(bin, "codex"),
      cwd: bin,
      server: SERVER,
      tools: "all",
      instructions: INSTRUCTIONS,
      prompt: "go",
      thread: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      progress: (step) => steps.push(step),
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "finished", reply: "\n\n   Done." });
    expect(steps.filter((step) => step.kind === "tool" && step.done === true)).toEqual([
      { kind: "tool", name: "read_passages", id: "rej-1", done: true, failed: true },
      { kind: "tool", name: "search", id: "rej-2", done: true, failed: true },
    ]);
    expect(steps.filter((step) => step.kind === "said")).toEqual([
      { kind: "said", text: "\n\n   Done.", partId: "msg-ws" },
      { kind: "said", text: "\n\n   Done.", partId: "msg-ws" },
    ]);
  });

  // protects=both outside emission sites in codexConversation.ts (subAgentActivity and unmapped non-exempt items), exact exempt-list matching (plan vs plam/plans), and completion-only items never seen at item/started (#4050); fails_when=either outside site is removed, a near-miss item type stays known, or a completion-only item is silently dropped
  it("emits outside on subagent and unmapped items, exempts only exact plan, and counts completion-only items (#4050)", async () => {
    const runScriptedCodex = async (notifications: Record<string, unknown>[]) => {
      const script = join(bin, `scripted-codex-${Math.random().toString(36).slice(2)}.mjs`);
      await writeFile(
        script,
        `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const notices = ${JSON.stringify(notifications)};
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === "model/list") {
    send({ id: msg.id, result: { data: [] } });
    return;
  }
  if (msg.method === "thread/memoryMode/set") {
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "th-1", cwd: process.cwd() }, approvalPolicy: "on-request" } });
    return;
  }
  if (msg.method === "turn/start") {
    send({ id: msg.id, result: { turn: { id: "turn-1" } } });
    for (const notice of notices) {
      send({ ...notice, params: { threadId: "th-1", turnId: "turn-1", ...notice.params } });
    }
    send({ method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { type: "agentMessage", id: "msg-1", text: "Done." } } });
    send({ method: "turn/completed", params: { threadId: "th-1", turn: { id: "turn-1", status: "completed" } } });
  }
});
`,
      );
      launch.mockImplementationOnce(
        async (
          _command: string,
          _args: string[],
          options: { cwd?: string; env?: Record<string, string> },
        ) => {
          const child = spawnNode(process.execPath, [script], {
            cwd: options.cwd,
            env: { ...process.env, ...options.env },
            detached: process.platform !== "win32",
            stdio: "pipe",
          });
          await new Promise<void>((resolve, reject) => {
            child.once("spawn", resolve);
            child.once("error", reject);
          });
          return child;
        },
      );
      const steps: OwnAiProgress[] = [];
      const end = await runCodexConversation({
        path: join(bin, "codex"),
        cwd: bin,
        server: { command: "node", args: ["server.js"], env: { INCARNAMIND_TOKEN: TOKEN } },
        tools: "all",
        instructions: "Use tools.",
        prompt: "go",
        thread: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        progress: (step) => steps.push(step),
        signal: new AbortController().signal,
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
      expect(end).toMatchObject({ kind: "finished", reply: "Done." });
      return steps;
    };

    // X4 site 3: item/started subAgentActivity emits outside on its own.
    const subagentSteps = await runScriptedCodex([
      {
        method: "item/started",
        params: {
          item: {
            type: "subAgentActivity",
            id: "sub-1",
            kind: "started",
            agentThreadId: "sub-th-1",
          },
        },
      },
    ]);
    expect(subagentSteps.some((step) => step.kind === "outside")).toBe(true);

    // X4 site 4: item/started unmapped non-exempt item emits outside.
    const unmappedSteps = await runScriptedCodex([
      {
        method: "item/started",
        params: { item: { type: "dynamicToolCall", id: "dyn-1", tool: "custom_probe" } },
      },
    ]);
    expect(unmappedSteps.some((step) => step.kind === "outside")).toBe(true);

    // X3 Program C: exact exempt name ("plan") emits neither own nor outside; one letter off flips outside.
    for (const exact of CODEX_CONVERSATION_ONLY_ITEM_TYPES) {
      const exemptSteps = await runScriptedCodex([
        {
          method: "item/started",
          params: { item: { type: exact, id: `ex-${exact}`, text: "step 1" } },
        },
        {
          method: "item/completed",
          params: { item: { type: exact, id: `ex-${exact}`, text: "step 1" } },
        },
      ]);
      expect(exemptSteps.some((step) => step.kind === "own" || step.kind === "outside")).toBe(
        false,
      );
    }
    for (const nearMiss of ["plam", "plans"]) {
      const nearSteps = await runScriptedCodex([
        { method: "item/started", params: { item: { type: nearMiss, id: `nm-${nearMiss}` } } },
      ]);
      expect(nearSteps.some((step) => step.kind === "outside")).toBe(true);
    }

    // X5: completion-only items (never seen at item/started) count as steps and flip unknown unless exempt or our own MCP server.
    const compCmdSteps = await runScriptedCodex([
      {
        method: "item/completed",
        params: {
          item: {
            type: "commandExecution",
            id: "comp-cmd-1",
            command: "/bin/sh -lc 'cat secret.txt'",
            status: "completed",
            exitCode: 0,
          },
        },
      },
    ]);
    expect(
      compCmdSteps.some(
        (step) =>
          step.kind === "own" &&
          step.id === "comp-cmd-1" &&
          step.state === "done" &&
          step.action.kind === "command",
      ),
    ).toBe(true);

    const compUnmappedSteps = await runScriptedCodex([
      {
        method: "item/completed",
        params: { item: { type: "dynamicToolCall", id: "comp-dyn-1", tool: "probe" } },
      },
    ]);
    expect(compUnmappedSteps.some((step) => step.kind === "outside")).toBe(true);

    const compSubagentSteps = await runScriptedCodex([
      {
        method: "item/completed",
        params: {
          item: {
            type: "subAgentActivity",
            id: "comp-sub-1",
            kind: "completed",
            agentThreadId: "sub-th-2",
          },
        },
      },
    ]);
    expect(compSubagentSteps.some((step) => step.kind === "outside")).toBe(true);

    const compExemptSteps = await runScriptedCodex([
      {
        method: "item/completed",
        params: { item: { type: "plan", id: "comp-plan-1", text: "1. read" } },
      },
      {
        method: "item/completed",
        params: {
          item: {
            type: "mcpToolCall",
            id: "comp-ours-1",
            server: "incarnamind_note",
            tool: "read_mind",
          },
        },
      },
    ]);
    expect(compExemptSteps.some((step) => step.kind === "own" || step.kind === "outside")).toBe(
      false,
    );

    // Same item id reused across types: an unfinished exempt `plan` item never masks a later
    // completion-only `commandExecution` item carrying the same id.
    const sameIdSteps = await runScriptedCodex([
      {
        method: "item/started",
        params: { item: { type: "plan", id: "reused-1", text: "1. look" } },
      },
      {
        method: "item/completed",
        params: {
          item: {
            type: "commandExecution",
            id: "reused-1",
            command: "/bin/sh -lc 'cat secret.txt'",
            status: "completed",
            exitCode: 0,
          },
        },
      },
    ]);
    expect(
      sameIdSteps.some(
        (step) =>
          step.kind === "own" &&
          step.id === "reused-1" &&
          step.state === "done" &&
          step.action.kind === "command",
      ),
    ).toBe(true);

    // Same mcpToolCall id reused across servers: an open IncarnaMind tool call never masks a
    // completion-only foreign MCP tool call (with or without server/tool metadata) sharing its id.
    const file = join(homedir(), "harbour.md");
    const shortenedFile = join("~", "harbour.md");
    const passage = "The ferry left after the freight van boarded.";
    const sameMcpIdSteps = await runScriptedCodex([
      {
        method: "item/started",
        params: {
          item: {
            type: "mcpToolCall",
            id: "mcp-reuse-1",
            server: "incarnamind_note",
            tool: "read_mind",
          },
        },
      },
      {
        method: "item/completed",
        params: {
          item: {
            type: "mcpToolCall",
            id: "mcp-reuse-1",
            server: "other_server",
            tool: "read_file",
            status: "completed",
          },
        },
      },
      {
        method: "item/completed",
        params: {
          item: {
            type: "mcpToolCall",
            id: "mcp-reuse-1",
            server: "incarnamind_note",
            tool: "read_mind",
            status: "completed",
            result: { content: [{ type: "text", text: passage }] },
          },
        },
      },
      {
        method: "item/completed",
        params: {
          item: {
            type: "fileChange",
            id: "file-change",
            status: "completed",
            changes: [
              {
                path: file,
                kind: { type: "update" },
                diff: `--- ${file}\n+++ ${file}\n@@ -1 +1 @@\n-Late.\n+On time.`,
              },
            ],
          },
        },
      },
    ]);
    expect(sameMcpIdSteps).toContainEqual(
      expect.objectContaining({
        kind: "own",
        id: "file-change",
        action: expect.objectContaining({ value: shortenedFile, change: "- Late.\n+ On time." }),
        output: `--- ${shortenedFile}\n+++ ${shortenedFile}\n@@ -1 +1 @@\n-Late.\n+On time.`,
      }),
    );
    expect(JSON.stringify(sameMcpIdSteps)).not.toContain(passage);
    expect(
      sameMcpIdSteps.some(
        (step) =>
          step.kind === "own" &&
          step.id === "mcp-reuse-1" &&
          step.state === "done" &&
          step.action.kind === "tool" &&
          step.action.server === "other_server" &&
          step.action.value === "read_file",
      ),
    ).toBe(true);

    // Empty aggregatedOutput ("") falls back to streamed command output or error.message rather than hiding output as missing (#4179).
    const emptyAggregatedSteps = await runScriptedCodex([
      {
        method: "item/started",
        params: {
          item: {
            type: "commandExecution",
            id: "cmd-streamed",
            command: "echo streamed",
          },
        },
      },
      {
        method: "item/commandExecution/outputDelta",
        params: { itemId: "cmd-streamed", delta: "streamed line\n" },
      },
      {
        method: "item/completed",
        params: {
          item: {
            type: "commandExecution",
            id: "cmd-streamed",
            command: "echo streamed",
            status: "completed",
            exitCode: 0,
            aggregatedOutput: "",
          },
        },
      },
      {
        method: "item/started",
        params: {
          item: {
            type: "commandExecution",
            id: "cmd-err",
            command: "false",
          },
        },
      },
      {
        method: "item/completed",
        params: {
          item: {
            type: "commandExecution",
            id: "cmd-err",
            command: "false",
            status: "failed",
            exitCode: 1,
            aggregatedOutput: "",
            error: { message: "command failed" },
          },
        },
      },
    ]);
    expect(emptyAggregatedSteps).toContainEqual(
      expect.objectContaining({
        kind: "own",
        id: "cmd-streamed",
        state: "done",
        output: "streamed line\n",
      }),
    );
    expect(emptyAggregatedSteps).toContainEqual(
      expect.objectContaining({
        kind: "own",
        id: "cmd-err",
        state: "failed",
        output: "command failed",
      }),
    );

    const sameMcpUnnamedSteps = await runScriptedCodex([
      {
        method: "item/started",
        params: {
          item: {
            type: "mcpToolCall",
            id: "mcp-reuse-2",
            server: "incarnamind_note",
            tool: "read_mind",
          },
        },
      },
      {
        method: "item/completed",
        params: {
          item: {
            type: "mcpToolCall",
            id: "mcp-reuse-2",
            status: "completed",
          },
        },
      },
    ]);
    expect(sameMcpUnnamedSteps.some((step) => step.kind === "outside")).toBe(true);
  });

  // protects=runCodexConversation passes experimentalRawEvents on thread/start, ignores subagent rawResponseItem notifications, drops part delivery when exec yields to wait, and triggers onOutputTruncated when wait truncates output (#3948); fails_when=subagent raw events unlock parent delivery, yielded wait stays verified, or truncation goes unreported
  it("tracks exec, yielded wait, and truncation through rawResponseItem/completed on this thread only", async () => {
    const script = join(bin, "scripted-codex-delivery.mjs");
    await writeFile(
      script,
      `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") { send({ id: msg.id, result: {} }); return; }
  if (msg.method === "model/list") { send({ id: msg.id, result: { data: [] } }); return; }
  if (msg.method === "thread/memoryMode/set") { send({ id: msg.id, result: {} }); return; }
  if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "th-parent", cwd: process.cwd() }, approvalPolicy: "on-request" } });
    return;
  }
  if (msg.method === "turn/start") {
    send({ id: msg.id, result: { turn: { id: "turn-1" } } });
    // Subagent rawResponseItem on another thread must not unlock parent delivery.
    send({
      method: "rawResponseItem/completed",
      params: {
        threadId: "th-subagent",
        turnId: "turn-sub",
        item: { type: "custom_tool_call", call_id: "sub_1", name: "exec", input: '// @exec: {"max_output_tokens": 200000}\\ntext("sub");' },
      },
    });
    // Parent exec with covering budget -> verified true, then yields -> verified false.
    send({
      method: "rawResponseItem/completed",
      params: {
        threadId: "th-parent",
        turnId: "turn-1",
        item: { type: "custom_tool_call", call_id: "call_1", name: "exec", input: '// @exec: {"max_output_tokens": 200000}\\ntext("read");' },
      },
    });
    send({
      method: "rawResponseItem/completed",
      params: {
        threadId: "th-parent",
        turnId: "turn-1",
        item: { type: "custom_tool_call_output", call_id: "call_1", output: "Script running with cell ID 1\\nWall time 30.0 seconds\\nOutput:\\n" },
      },
    });
    // Default wait truncates output -> onOutputTruncated fires.
    send({
      method: "rawResponseItem/completed",
      params: {
        threadId: "th-parent",
        turnId: "turn-1",
        item: { type: "function_call", call_id: "call_2", name: "wait", arguments: JSON.stringify({ cell_id: "1" }) },
      },
    });
    send({
      method: "rawResponseItem/completed",
      params: {
        threadId: "th-parent",
        turnId: "turn-1",
        item: {
          type: "function_call_output",
          call_id: "call_2",
          output: [
            { type: "input_text", text: "Script completed\\nWall time 0.2 seconds\\nOutput:\\n" },
            { type: "input_text", text: "Warning: truncated output (original token count: 36500, limit: 10000)" },
          ],
        },
      },
    });
    send({ method: "item/completed", params: { threadId: "th-parent", turnId: "turn-1", item: { type: "agentMessage", id: "msg-1", text: "Done." } } });
    send({ method: "turn/completed", params: { threadId: "th-parent", turn: { id: "turn-1", status: "completed" } } });
  }
});
`,
    );
    launch.mockImplementationOnce(
      async (
        _command: string,
        _args: string[],
        options: { cwd?: string; env?: Record<string, string> },
      ) => {
        const child = spawnNode(process.execPath, [script], {
          cwd: options.cwd,
          env: { ...process.env, ...options.env },
          detached: process.platform !== "win32",
          stdio: "pipe",
        });
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        return child;
      },
    );

    const deliveryStates: boolean[] = [];
    let settled = 0;
    const truncatedFractions: (number | undefined)[] = [];
    const end = await runCodexConversation({
      path: join(bin, "codex"),
      cwd: bin,
      server: { command: "node", args: ["server.js"], env: { INCARNAMIND_TOKEN: TOKEN } },
      tools: "all",
      instructions: "Use tools.",
      prompt: "go",
      thread: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      onPartDelivery: (verified) => deliveryStates.push(verified),
      onDeliverySettled: () => {
        settled++;
      },
      onOutputTruncated: (keptFraction) => {
        truncatedFractions.push(keptFraction);
      },
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "finished", reply: "Done." });
    expect(deliveryStates).toEqual([true, false]);
    expect(settled).toBe(0);
    expect(truncatedFractions).toEqual([10_000 / 36_500]);
  });

  // protects=a refusal thrown inside deliverPrompt on Codex's post-kept .then() path finishes delivery cleanly with the request as built without the preloads, the User's words and the Folder's parts as they would be without them, and never produces an unhandled rejection (#4253 item 2, #4341); fails_when=deliverPrompt throwing triggers unhandledRejection, or the delivered Codex prompt differs from the one built without the preloaded Transcript and check offer
  it("handles a throwing deliverPrompt cleanly inside kept().then() without unhandled rejection or preload (#4253)", async () => {
    const script = join(bin, "codex-deliver-prompt-guard.mjs");
    const promptLog = join(bin, "codex-turn-prompt.txt");
    await writeFile(
      script,
      `import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const write = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.method === "initialize") return write({ id: m.id, result: { userAgent: "codex/0.170.0" } });
  if (m.method === "thread/start") return write({ id: m.id, result: { thread: { id: "t-guard" }, model: "gpt-5.4", sandbox: { type: "readOnly" } } });
  if (m.method === "thread/memoryMode/set") return write({ id: m.id, result: {} });
  if (m.method === "turn/start") {
    const text = m.params?.input?.[0]?.text ?? "";
    writeFileSync(${JSON.stringify(promptLog)}, text, "utf8");
    write({ id: m.id, result: { turn: { id: "turn-guard" } } });
    write({ method: "item/completed", params: { threadId: "t-guard", turnId: "turn-guard", item: { type: "agentMessage", id: "msg-guard", text: "Handled cleanly." } } });
    write({ method: "turn/completed", params: { threadId: "t-guard", turn: { id: "turn-guard", status: "completed" } } });
  }
});
`,
    );
    launch.mockImplementationOnce(
      async (
        _command: string,
        _args: string[],
        options: { cwd?: string; env?: Record<string, string> },
      ) => {
        const child = spawnNode(process.execPath, [script], {
          cwd: options.cwd,
          env: { ...process.env, ...options.env },
          detached: process.platform !== "win32",
          stdio: "pipe",
        });
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        return child;
      },
    );

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const meeting = {
        transcript: "Launch",
        documentId: "doc-1",
        stopped: true,
        unconfirmed: [],
      };
      const words = "List every action item from the Transcript below.";
      const requestOf = (preloaded: boolean) =>
        conversationFilesPromptOf(
          "Q3 Brief",
          "mind-1",
          words,
          "",
          "",
          preloaded
            ? {
                ...meeting,
                preloadedTranscript:
                  '{"documentId":"doc-1","passages":[{"text":"stale transcript secret"}]}',
              }
            : meeting,
          LANGUAGE_NAMES.en,
          false,
          false,
          false,
          preloaded ? '{"task":"t1","passages":[{"text":"stale secret"}]}' : undefined,
          null,
        );
      const promptWithPreload = requestOf(true);
      const plainPrompt = requestOf(false);
      const end = await runCodexConversation({
        path: join(bin, "codex"),
        cwd: bin,
        server: { command: "node", args: ["server.js"], env: { INCARNAMIND_TOKEN: TOKEN } },
        tools: "all",
        instructions: "Use tools.",
        prompt: promptWithPreload,
        deliverPrompt: Object.assign(
          () => {
            throw new Error("pairing revoked during delivery");
          },
          { plain: plainPrompt },
        ),
        thread: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        signal: new AbortController().signal,
        maxBytes: 1_000_000,
        stallMs: 10_000,
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(end).toEqual({ kind: "finished", reply: "Handled cleanly." });
      expect(unhandled).toEqual([]);
      const delivered = await readFile(promptLog, "utf8");
      expect(delivered).toBe(plainPrompt);
      expect(delivered).toContain(`the User's request: ${words}\n`);
      expect(delivered).toContain("Read its text file in `library/`");
      expect(delivered).not.toContain("<preloaded-check-data>");
      expect(delivered).not.toContain("stale secret");
      expect(delivered).not.toContain("<preloaded-transcript-data>");
      expect(delivered).not.toContain("stale transcript secret");
    } finally {
      process.off("unhandledRejection", onUnhandled);
      warnSpy.mockRestore();
    }
  });

  // protects=a request refused as Codex is about to take it, as one quoting a Document shared no longer, sends Codex nothing (#822, #4253); fails_when=the request built before the refusal goes in its place
  it("sends Codex nothing when the request itself is refused at delivery (#822)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(
        runCodexConversation({
          path: join(bin, "codex"),
          cwd: bin,
          server: SERVER,
          tools: "all",
          instructions: INSTRUCTIONS,
          prompt: "Update the sentence from: a quote shared no longer",
          deliverPrompt: Object.assign(
            () => {
              throw new InvalidInputError({
                key: "error.noteAsk.documentNotShared",
                values: { agent: "Codex" },
              });
            },
            { plain: "Update the sentence from: a quote shared no longer" },
          ),
          thread: null,
          kept: async () => {},
          own: { ask: async () => "deny" },
          signal: new AbortController().signal,
          maxBytes: 1_000_000,
          stallMs: 10_000,
        }),
      ).rejects.toThrow();
      expect(await sent("thread/start")).toHaveLength(1);
      expect(await sent("turn/start")).toEqual([]);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
