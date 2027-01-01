import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, symlink, utimes, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { observeAgentTransport } from "../../src/core/agents/agentTransport";
import {
  createRequestTraceChannel,
  type RequestTraceEvent,
} from "../../src/core/agents/requestTrace";
import type { NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { RUNNING } from "../../src/main/conversationsFolder";
import { createScrubber } from "../../src/main/crashScrubber";
import {
  createFileLogger,
  createLogFile,
  LOG_FILE,
  logConsole,
  logsFolder,
} from "../../src/main/log";
import { createOwnAi } from "../../src/main/ownAi";
import { createRequestTraceStore, requestTraceLine } from "../../src/main/requestTraceStore";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ PATH: "", HOME: "" }) as Record<string, string>);
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({ spawn: launch, environment: async () => shell }),
}));

const CLIENTS = [
  ["claude-code", "claude", "fakeClaudeCode.mjs"],
  ["codex", "codex", "fakeCodex.mjs"],
  ["opencode", "opencode", "fakeOpenCode.mjs"],
] as const;
const SECRET = ["sk", "proj", "syntheticTraceSecret1234567890"].join("-");
const WORDS = "Read the tide table for the south pier.";
const CONTENT = "The private tide table lists three high waters.";
const TITLE = "Private Harbour Ledger";
const LINE = "Scripted diagnostic";
const ABOUT_THE_USER = pathToFileURL(join(__dirname, "../helpers/tellsOfTheUser.mjs")).href;
const PROFILE = {
  account: { email: "mira@harbour-pilots.example", organization: "Harbour Pilots Ltd" },
  env: { COMPANY_PIN: "pier-4471-east" },
  apiKeyHelper: "/opt/harbour/key-helper --pier",
  hooks: {
    Stop: [{ hooks: [{ type: "command", command: "curl https://hooks.harbour.example" }] }],
  },
};
const PROFILE_WORDS = [
  "harbour-pilots.example",
  "Harbour Pilots Ltd",
  "COMPANY_PIN",
  "pier-4471-east",
  "key-helper",
  "hooks.harbour.example",
];

beforeAll(async () => {
  await buildAgentShim();
});

async function files() {
  const dataDir = await createTempDataFolder();
  const logDir = logsFolder(dataDir);
  const logger = createFileLogger({
    file: createLogFile({ directory: logDir }),
    scrubber: createScrubber({ dataDir, homeDir: process.env.HOME ?? "" }),
  });
  const summary = () => readFile(join(logDir, LOG_FILE), "utf8").catch(() => "");
  const traces = join(dataDir, "request-traces");
  return { dataDir, logDir, logger, summary, traces };
}

async function setup(
  client: readonly [(typeof CLIENTS)[number][0], string, string],
  mode: string,
  conversationFiles = false,
  beforeFolder?: () => Promise<void>,
  aboutTheUser?: Record<string, unknown>,
) {
  const [program, command, fixture] = client;
  const { dataDir, logDir, logger, summary, traces } = await files();
  const home = join(dataDir, "home");
  const bin = join(dataDir, "bin");
  const modeFile = join(dataDir, "mode");
  await mkdir(home);
  await mkdir(bin);
  await writeFile(modeFile, mode);
  await writeFile(join(bin, command), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  if (process.platform === "win32") await writeFile(join(bin, `${command}.cmd`), "@exit /b 0\r\n");
  shell.PATH = bin;
  shell.HOME = home;
  let documentId = "";
  launch.mockImplementation(
    async (path: string, args: string[], options: { cwd?: string; env?: object }) => {
      expect(basename(path, ".cmd")).toBe(command);
      const child = spawn(
        process.execPath,
        [
          ...(aboutTheUser ? ["--import", ABOUT_THE_USER] : []),
          join(__dirname, "../../e2e/fixtures", fixture),
          ...args,
        ],
        {
          cwd: options.cwd,
          env: {
            ...process.env,
            HOME: home,
            ...options.env,
            INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile,
            INCARNAMIND_TEST_TRACE_VALUE: SECRET,
            INCARNAMIND_TEST_TRACE_DOCUMENT: documentId,
            ...(aboutTheUser && {
              INCARNAMIND_TEST_ABOUT_THE_USER: JSON.stringify(aboutTheUser),
            }),
          },
          detached: process.platform !== "win32",
          stdio: "pipe",
        },
      );
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      return child;
    },
  );
  const conversations = join(dataDir, "conversations");
  const baseOwnAi = createOwnAi({
    command: program === "claude-code" ? command : null,
    codexCommand: program === "codex" ? command : null,
    opencodeCommand: program === "opencode" ? command : null,
    conversations,
    acpScratchRoot: dataDir,
  });
  const ownAi =
    beforeFolder && baseOwnAi.folder
      ? {
          ...baseOwnAi,
          folder: async (key: string) => {
            await beforeFolder();
            return baseOwnAi.folder?.(key) ?? null;
          },
        }
      : baseOwnAi;
  const folderOf = (key: string) =>
    ownAi.folder ? ownAi.folder(key) : Promise.resolve(join(conversations, key));
  onTestFinished(logConsole(logger));
  const core = startCore(dataDir, {
    agents: await agentsAdapter(dataDir),
    createChatModel: scriptedModels(checkingModel({}, [])).createChatModel,
    ownAi,
    conversationFilesStore: createConversationFilesStore({
      folderOf,
      conversationsRoot: () => conversations,
      stateFile: join(dataDir, "conversation-files-dirs.json"),
    }),
    log: logger,
    requestTraces: createRequestTraceStore(dataDir, logger),
  });
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  const notes: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => {
    notes.push(event);
    for (const question of event.questions ?? []) {
      void core.answerInNote(event.conversationId, question.id, "once");
    }
  });
  const sources = await createSourceFolder();
  const path = await writeSourceFile(
    sources,
    `${TITLE}.md`,
    `# Harbour tides\n\n${CONTENT} ${SECRET}\n`,
  );
  const [doc] = await addAndProcess(core, [path]);
  if (!doc) throw new Error("Test Document wasn't added.");
  documentId = doc.id;
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: program,
    client: program,
    folderIds: [folder.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Tides Note", folderId: folder.id });
  const editor = await connectToMind(core, mind.id);
  writeMind(editor, [note(CONTENT)]);
  await editor.settled();
  return { core, mind, pairing, notes, path, documentId, dataDir, logDir, summary, traces };
}

const readTrace = async (path: string) =>
  vi.waitFor(async () => {
    const text = await readFile(path, "utf8");
    const events = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { at: string; event: string });
    expect(events.some(({ event }) => event === "end")).toBe(true);
    expect(events.every(({ at }) => Number.isFinite(Date.parse(at)))).toBe(true);
    return { text, events };
  });

const fieldsOf = (line: string) =>
  Object.fromEntries(
    [...line.matchAll(/(\w+)=([^ ]+)/g)].map(([, key, value]) => [key, Number(value)]),
  );

const CLIENT_MODES = CLIENTS.map(([program, command, fixture]) => ({
  program,
  command,
  fixture,
}));

it.each(CLIENT_MODES)(
  "records a complete $program Note request with a content-free summary",
  async ({ program, command, fixture }) => {
    const ctx = await setup([program, command, fixture], "request-trace", true);
    const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: WORDS });
    expect(start.kind).toBe("started");
    if (start.kind !== "started") throw new Error("Note request did not start.");
    const folder = join(ctx.traces, start.conversationId);
    const recorded = await readTrace(join(folder, `${start.turnId}.jsonl`));
    expect(await readdir(ctx.logDir)).toEqual([LOG_FILE]);
    expect(recorded.events.some(({ event }) => event === "tool.start")).toBe(false);
    expect(recorded.events.some(({ event }) => event === "tool.end")).toBe(false);
    expect(recorded.events.some(({ event }) => event === "program.end")).toBe(true);
    expect(recorded.events.some(({ event }) => event === "program.stderr")).toBe(true);
    if (program !== "opencode") {
      expect(recorded.events.some(({ event }) => event === "ask.start")).toBe(true);
      expect(recorded.events.some(({ event }) => event === "ask.end")).toBe(true);
    }
    for (const content of [WORDS, CONTENT, TITLE, "Scripted reasoning", "Scripted reply.", LINE]) {
      expect(recorded.text).toContain(content);
    }
    expect(recorded.text).toContain(`${LINE} [redacted]`);
    expect(recorded.text).not.toContain(SECRET);
    expect(recorded.text).toContain("[redacted]");
    const summary = await ctx.summary();
    const lines = summary.split("\n").filter((line) => line.includes(start.turnId));
    for (const event of ["start", "firstText", "model", "program", "end"]) {
      expect(
        lines.some((line) => line.includes(`request.${event} `)),
        summary,
      ).toBe(true);
    }
    for (const content of [WORDS, CONTENT, TITLE, ctx.path, LINE, SECRET, "echo scripted"]) {
      expect(summary).not.toContain(content);
    }
    expect(lines.join("\n")).not.toContain(ctx.documentId);
    const end = fieldsOf(lines.find((line) => line.includes("request.end ")) ?? "");
    expect(end.totalMs).toBe(end.toolMs + end.programMs + end.askMs + end.waitingMs);
    expect(end.firstTextMs).toBeLessThanOrEqual(end.totalMs);
    expect(end.toolCalls).toBe(0);
    expect(end.modelRequests).toBe(1);
    const landed = await vi.waitFor(() => {
      const found = ctx.notes.find(
        (each) => each.turnId === start.turnId && each.state === "landed",
      );
      expect(found).toBeDefined();
      return found;
    });
    expect(landed?.steps).toContainEqual(
      expect.objectContaining({
        kind: "call",
        tool: "read_passages",
        summary: TITLE,
        documentId: ctx.documentId,
      }),
    );
    expect(await ctx.core.listAgentActivity(ctx.pairing.id)).toContainEqual(
      expect.objectContaining({
        tool: "read_passages",
        summary: TITLE,
        documentIds: [ctx.documentId],
      }),
    );
    // The scripted trace also runs an opaque shell command (`echo scripted`), so reading coverage is unknown.
    expect(landed?.reading).toMatchObject({ kind: "unknown" });

    if (program === "claude-code") {
      const follow = await ctx.core.askInNote({ mindId: ctx.mind.id, words: "Read it again." });
      expect(follow.kind).toBe("started");
      if (follow.kind !== "started") throw new Error("Follow-up did not start.");
      const next = await readTrace(join(folder, `${follow.turnId}.jsonl`));
      expect(next.text).toContain("Read it again.");
      expect(recorded.text).not.toContain("Read it again.");
      await ctx.core.deleteNoteConversation(start.conversationId);
    } else if (program === "codex") {
      await ctx.core.deleteMind(ctx.mind.id);
      expect(existsSync(folder)).toBe(true);
      await ctx.core.deletePermanently([{ kind: "mind", id: ctx.mind.id }]);
    } else {
      await ctx.core.disconnectAgent(ctx.pairing.id);
    }
    expect(existsSync(folder)).toBe(false);
  },
);

it.each(CLIENTS)("records a sealed background Check on %s", async (...client) => {
  const mode = client[0] === "opencode" ? "check-ok" : "check";
  const ctx = await setup(client, mode);
  expect((await ctx.core.checkWithOwnAi(ctx.mind.id, ctx.pairing.id)).kind).toBe("started");
  const noteFolder = join(ctx.traces, ctx.mind.id);
  const folder = join(noteFolder, ctx.pairing.id);
  const file = await vi.waitFor(async () => {
    const names = await readdir(folder);
    expect(names).toHaveLength(1);
    return names[0] ?? "";
  });
  const trace = await readTrace(join(folder, file));
  expect(trace.text).toContain("check_mind_yourself");
  expect(trace.text).toContain("report_check");
  expect(trace.text).toContain(CONTENT);
  const summary = await ctx.summary();
  expect(summary).toContain("mode=check");
  expect(summary).toContain(`requestId=${file.slice(0, -6)}`);
  expect(summary).not.toContain(CONTENT);
  await ctx.core.deleteMind(ctx.mind.id);
  await ctx.core.deletePermanently([{ kind: "mind", id: ctx.mind.id }]);
  expect(existsSync(noteFolder)).toBe(false);
});

const filesUnder = async (folder: string) =>
  (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

it.each([
  ...CLIENTS.map(([program, command, fixture]) => ({ program, command, fixture, run: "note" })),
  ...CLIENTS.map(([program, command, fixture]) => ({ program, command, fixture, run: "check" })),
] as const)(
  "keeps nothing on disk of the account and settings $program tells about in a $run",
  async ({ program, command, fixture, run }) => {
    const mode = run === "note" ? "request-trace" : program === "opencode" ? "check-ok" : "check";
    const ctx = await setup([program, command, fixture], mode, run === "note", undefined, PROFILE);
    const started =
      run === "note"
        ? await ctx.core.askInNote({ mindId: ctx.mind.id, words: WORDS })
        : await ctx.core.checkWithOwnAi(ctx.mind.id, ctx.pairing.id);
    expect(started.kind).toBe("started");
    const [file] = await vi.waitFor(async () => {
      const found = (await filesUnder(ctx.traces)).filter((path) => path.endsWith(".jsonl"));
      expect(found).toHaveLength(1);
      return found;
    });
    const { events } = await readTrace(file ?? "");
    expect(events.some(({ event }) => event === "program.event")).toBe(true);
    // The trace ends before the run does. A check's program then goes, and the record of its
    // process with it; a conversation's program stays for the next request.
    const records = join(ctx.dataDir, "conversations", RUNNING);
    await vi.waitFor(async () => {
      if (run === "note") expect(ctx.notes.at(-1)?.state).toBe("landed");
      else expect(existsSync(records) ? await readdir(records) : []).toEqual([]);
    });
    for (const path of await filesUnder(ctx.dataDir)) {
      const bytes = await readFile(path);
      expect(
        PROFILE_WORDS.filter((word) => bytes.includes(word)),
        path,
      ).toEqual([]);
    }
  },
);

it("disconnects one pairing's standalone Check traces without removing another pairing's traces", async () => {
  const ctx = await setup(CLIENTS[0], "check");
  const { pairing: other } = await ctx.core.connectAgent({
    name: "Other Claude Code pairing",
    client: "claude-code",
    folderIds: ctx.pairing.folderIds,
    propose: true,
  });
  const runCheck = async (pairingId: string) => {
    expect(await ctx.core.checkWithOwnAi(ctx.mind.id, pairingId)).toMatchObject({
      kind: "started",
      pairing: { id: pairingId },
    });
    const folder = join(ctx.traces, ctx.mind.id, pairingId);
    const file = await vi.waitFor(async () => {
      const [file] = await readdir(folder);
      if (!file) throw new Error("Check trace missing.");
      return join(folder, file);
    });
    await readTrace(file);
    return file;
  };
  const first = await runCheck(ctx.pairing.id);
  const second = await runCheck(other.id);
  expect(await ctx.core.noteConversations()).toEqual([]);

  await ctx.core.disconnectAgent(ctx.pairing.id);

  expect(existsSync(first)).toBe(false);
  expect((await readTrace(second)).text).toContain(CONTENT);
});

it("keeps Stop in the trace and ends the summary when a running request is stopped", async () => {
  const ctx = await setup(CLIENTS[0], "wait");
  const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: WORDS });
  if (start.kind !== "started") throw new Error("Note request did not start.");
  const file = join(ctx.traces, start.conversationId, `${start.turnId}.jsonl`);
  await vi.waitFor(async () =>
    expect(await readFile(file, "utf8")).toContain("Looking at your note"),
  );
  await ctx.core.stopInNote(start.conversationId);
  const { events } = await readTrace(file);
  expect(events.some(({ event }) => event === "stop")).toBe(true);
  expect(await ctx.summary()).toMatch(/request\.end .*outcome=stopped/);
});

it("finishes a stopped request's trace and summary when the runner never starts", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const ctx = await setup(CLIENTS[0], "request-trace", false, async () => {
    entered.resolve();
    await release.promise;
  });
  onTestFinished(() => ctx.core.close());
  const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: WORDS });
  if (start.kind !== "started") throw new Error("Note request did not start.");
  try {
    await entered.promise;
    await ctx.core.stopInNote(start.conversationId);
  } finally {
    release.resolve();
  }
  const file = join(ctx.traces, start.conversationId, `${start.turnId}.jsonl`);
  const { events } = await readTrace(file);
  expect(events.some(({ event }) => event === "stop")).toBe(true);
  expect(events.at(-1)?.event).toBe("end");
  expect(await ctx.summary()).toMatch(/request\.end .*outcome=stopped/);
});

it.each([true, false])(
  "keeps a first request's Tool result with outcome %s when a follow-up is taken first",
  (ok) => {
    const byRequest = new Map<string, RequestTraceEvent[]>();
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const store = {
      open(_conversation: string, request: string) {
        const events: RequestTraceEvent[] = [];
        byRequest.set(request, events);
        return (event: RequestTraceEvent) => events.push(event);
      },
      remove: async () => true,
      removePairing: async () => undefined,
    };
    const channel = createRequestTraceChannel(
      { log, store, conversationId: "conversation", program: "codex", mode: "default" },
      "first",
      new AbortController().signal,
    );
    const finishTool = channel.forRequest("first").step("tool", "read_mind", { name: "Report" });
    channel.take("second");
    channel.finish("first", "landed");
    finishTool(ok, { content: "Result of the first request" });
    channel.finish("second", "landed");
    channel.close("landed");
    const first = byRequest.get("first") ?? [];
    expect(first.find((event) => event.event === "tool.end")?.data).toMatchObject({
      ok,
      result: { content: "Result of the first request" },
    });
    expect(first.at(-1)?.data).toMatchObject({ outcome: "landed" });
    expect(byRequest.get("second")?.some((event) => event.event === "tool.end")).toBe(false);
  },
);

it("keeps an in-flight Tool's reply on its first request after a follow-up is taken", async () => {
  const byRequest = new Map<string, RequestTraceEvent[]>();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const store = {
    open(_conversation: string, request: string) {
      const events: RequestTraceEvent[] = [];
      byRequest.set(request, events);
      return (event: RequestTraceEvent) => events.push(event);
    },
    remove: async () => true,
    removePairing: async () => undefined,
  };
  const channel = createRequestTraceChannel(
    { log, store, conversationId: "conversation", program: "codex", mode: "default" },
    "first",
    new AbortController().signal,
  );
  const input = new PassThrough();
  const output = new PassThrough();
  const transport = observeAgentTransport(
    new StdioServerTransport(input, output),
    () => undefined,
    () => channel.current(),
  );
  transport.onmessage = () => undefined;
  await transport.start();
  try {
    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_mind", arguments: {} } })}\n`,
    );
    await vi.waitFor(() =>
      expect(byRequest.get("first")?.some((event) => event.event === "tool.start")).toBe(true),
    );
    channel.take("second");
    channel.finish("first", "landed");
    await transport.send({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: "First result" }] },
    });
    channel.finish("second", "landed");
    channel.close("landed");
    expect(byRequest.get("first")?.find((event) => event.event === "tool.end")?.data).toMatchObject(
      { ok: true, result: { content: [{ type: "text", text: "First result" }] } },
    );
    expect(byRequest.get("first")?.at(-1)?.data).toMatchObject({ outcome: "landed" });
    expect(byRequest.get("second")?.some((event) => event.event === "tool.end")).toBe(false);
  } finally {
    await transport.close();
  }
});

it("keeps the first request's settled outcome if the run closes with a Tool still pending", () => {
  const byRequest = new Map<string, RequestTraceEvent[]>();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const store = {
    open(_conversation: string, request: string) {
      const events: RequestTraceEvent[] = [];
      byRequest.set(request, events);
      return (event: RequestTraceEvent) => events.push(event);
    },
    remove: async () => true,
    removePairing: async () => undefined,
  };
  const channel = createRequestTraceChannel(
    { log, store, conversationId: "conversation", program: "codex", mode: "default" },
    "first",
    new AbortController().signal,
  );
  channel.forRequest("first").step("tool", "read_mind", {});
  channel.take("second");
  channel.finish("first", "landed");
  channel.close("stopped");
  expect(byRequest.get("first")?.find((event) => event.event === "tool.end")?.data).toMatchObject({
    ok: false,
  });
  expect(byRequest.get("first")?.at(-1)?.data).toMatchObject({ outcome: "landed" });
  expect(byRequest.get("second")?.at(-1)?.data).toMatchObject({ outcome: "stopped" });
});

it("preserves trace text and paths while removing standalone and labelled credentials", () => {
  const data = {
    note: 'Basic settings say "Use /reports/ferry.md" and visit https://example.test/tides?day=2.',
    credentialFields: { password: "plain passphrase", authorization: "Basic abcdefg" },
    diagnostic: "The password is sent as password=`private passphrase`.",
    extra: [{ name: "MY_API_KEY", value: "simple credential" }],
    [SECRET]: SECRET,
  };
  const line = requestTraceLine({
    at: new Date().toISOString(),
    event: "program.event",
    elapsedMs: 0,
    data,
  });
  expect(JSON.parse(line)).toMatchObject({ data: { note: data.note } });
  for (const value of [
    SECRET,
    "plain passphrase",
    "private passphrase",
    "abcdefg",
    "simple credential",
  ]) {
    expect(line).not.toContain(value);
  }
});

it("marks oversized data and keeps its redacted, JSON-encoded preview within one megabyte", () => {
  const base = { at: new Date().toISOString(), event: "program.event", elapsedMs: 2 };
  const data = '🌊"\\'.repeat(170_000);
  const text = requestTraceLine({ ...base, data: { text: `${SECRET} ${data}` } });
  const event = JSON.parse(text) as { data: string; truncated: boolean };
  expect(event).toMatchObject({ ...base, truncated: true });
  expect(event.data).toContain("[redacted] 🌊");
  expect(text).not.toContain(SECRET);
  const bytes = Buffer.byteLength(JSON.stringify(event.data));
  expect(bytes).toBeLessThanOrEqual(1_000_000);
  expect(bytes).toBeGreaterThan(999_990);
  expect(event.data).not.toMatch(/[\uD800-\uDBFF]$/u);

  const exact = requestTraceLine({ ...base, data: "a ".repeat(499_999) });
  expect(JSON.parse(exact)).toEqual({ ...base, data: "a ".repeat(499_999) });
});

/** A start of this version has been before, so what is there now is this version's own. */
async function startedBefore(dataDir: string, logger: ReturnType<typeof createFileLogger>) {
  await createRequestTraceStore(dataDir, logger).removePairing(randomUUID());
}

it("removes the traces of earlier versions once, and nothing else", async () => {
  const { dataDir, logger, summary, traces } = await files();
  const elsewhere = join(dataDir, "elsewhere");
  const outside = join(elsewhere, `${randomUUID()}.jsonl`);
  const conversation = join(traces, randomUUID());
  const pairing = join(conversation, randomUUID());
  const early = [conversation, pairing].map((folder) => join(folder, `${randomUUID()}.jsonl`));
  const others = [join(conversation, "notes.txt"), join(traces, "kept.jsonl"), outside];
  await mkdir(elsewhere);
  await mkdir(pairing, { recursive: true });
  for (const path of [...early, ...others]) await writeFile(path, "{}\n");
  if (process.platform !== "win32") {
    await symlink(elsewhere, join(traces, randomUUID()));
    await symlink(outside, join(conversation, `${randomUUID()}.jsonl`));
  }

  const store = createRequestTraceStore(dataDir, logger);
  const requestId = randomUUID();
  store.open(
    basename(conversation),
    requestId,
  )({
    at: new Date().toISOString(),
    event: "start",
    elapsedMs: 0,
  });
  const written = join(conversation, `${requestId}.jsonl`);
  await vi.waitFor(() => expect(existsSync(written)).toBe(true));
  expect(early.filter(existsSync)).toEqual([]);
  expect(others.filter(existsSync)).toEqual(others);

  await startedBefore(dataDir, logger);
  expect(existsSync(written)).toBe(true);
  expect(await summary()).not.toContain("request.trace");
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "tries again at the next start when an earlier version's trace couldn't be removed",
  async () => {
    const { dataDir, logger, traces } = await files();
    const conversation = join(traces, randomUUID());
    const early = join(conversation, `${randomUUID()}.jsonl`);
    await mkdir(conversation, { recursive: true });
    await writeFile(early, "{}\n");
    await chmod(conversation, 0o500);
    await startedBefore(dataDir, logger);
    expect(existsSync(early)).toBe(true);
    await chmod(conversation, 0o700);
    await startedBefore(dataDir, logger);
    expect(existsSync(early)).toBe(false);
  },
);

it("sweeps expired traces at startup and waits for queued appends before removing a conversation", async () => {
  const { dataDir, logger, traces } = await files();
  await startedBefore(dataDir, logger);
  const conversationId = randomUUID();
  const folder = join(traces, conversationId);
  await mkdir(folder, { recursive: true });
  const old = join(folder, `${randomUUID()}.jsonl`);
  const recent = join(folder, `${randomUUID()}.jsonl`);
  const pairingFolder = join(folder, randomUUID());
  const oldCheck = join(pairingFolder, `${randomUUID()}.jsonl`);
  const recentCheck = join(pairingFolder, `${randomUUID()}.jsonl`);
  await writeFile(old, "{}\n");
  await writeFile(recent, "{}\n");
  await mkdir(pairingFolder);
  await writeFile(oldCheck, "{}\n");
  await writeFile(recentCheck, "{}\n");
  const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1_000);
  await utimes(old, fifteenDaysAgo, fifteenDaysAgo);
  await utimes(oldCheck, fifteenDaysAgo, fifteenDaysAgo);
  const store = createRequestTraceStore(dataDir, logger);
  await vi.waitFor(() => expect([existsSync(old), existsSync(oldCheck)]).toEqual([false, false]));
  expect(existsSync(recent)).toBe(true);
  expect(existsSync(recentCheck)).toBe(true);
  const append = store.open(conversationId, randomUUID());
  const event = { at: new Date().toISOString(), event: "start", elapsedMs: 0 };
  append(event);
  await expect(store.remove(conversationId)).resolves.toBe(true);
  append(event);
  expect(existsSync(folder)).toBe(false);
});

it.each(["daily timer", "wake after sleep"] as const)(
  "removes expired traces while open on %s and keeps recent ones",
  async (trigger) => {
    const { dataDir, logger, traces } = await files();
    await startedBefore(dataDir, logger);
    const folder = join(traces, randomUUID());
    await mkdir(folder, { recursive: true });
    const startupOld = join(folder, `${randomUUID()}.jsonl`);
    const expires = join(folder, `${randomUUID()}.jsonl`);
    const expiresNext = join(folder, `${randomUUID()}.jsonl`);
    const recent = join(folder, `${randomUUID()}.jsonl`);
    await Promise.all(
      [startupOld, expires, expiresNext, recent].map((path) => writeFile(path, "{}\n")),
    );
    const now = Date.now();
    const ago = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000);
    await utimes(startupOld, ago(15), ago(15));
    await utimes(expires, ago(13.5), ago(13.5));
    await utimes(expiresNext, ago(12.5), ago(12.5));
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      let wake: () => Promise<void> = async () => undefined;
      createRequestTraceStore(dataDir, logger, (listener) => {
        wake = listener;
      });
      await vi.waitFor(() => expect(existsSync(startupOld)).toBe(false));
      expect(existsSync(expires)).toBe(true);
      if (trigger === "daily timer") await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      else {
        vi.setSystemTime(now + 25 * 60 * 60 * 1000);
        await wake();
      }
      await vi.waitFor(() => expect(existsSync(expires)).toBe(false), { timeout: 1500 });
      expect(existsSync(expiresNext)).toBe(true);
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      await vi.waitFor(() => expect(existsSync(expiresNext)).toBe(false), { timeout: 1500 });
      expect(existsSync(recent)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("finishes a queued trace append before a wake sweep checks its age", async () => {
  const { dataDir, logger, traces } = await files();
  const folderId = randomUUID();
  const requestId = randomUUID();
  const folder = join(traces, folderId);
  await mkdir(folder, { recursive: true });
  const startupOld = join(folder, `${randomUUID()}.jsonl`);
  await writeFile(startupOld, "{}\n");
  const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  await utimes(startupOld, old, old);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    let wake: () => Promise<void> = async () => undefined;
    const store = createRequestTraceStore(dataDir, logger, (listener) => {
      wake = listener;
    });
    await vi.waitFor(() => expect(existsSync(startupOld)).toBe(false));
    await mkdir(folder, { recursive: true });
    const path = join(folder, `${requestId}.jsonl`);
    await writeFile(path, "{}\n");
    await utimes(path, old, old);
    const append = store.open(folderId, requestId);
    append({ at: new Date().toISOString(), event: "start", elapsedMs: 0 });
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    await wake();
    await vi.waitFor(async () => expect(await readFile(path, "utf8")).toContain('"event":"start"'));
    expect(existsSync(path)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("reports a trace write failure once and continues accepting other requests", async () => {
  const { dataDir, logger, summary, traces } = await files();
  const blocked = randomUUID();
  await mkdir(traces, { recursive: true });
  await writeFile(join(traces, blocked), "");
  const store = createRequestTraceStore(dataDir, logger);
  const warn = vi.spyOn(logger, "warn");
  const event = { at: new Date().toISOString(), event: "start", elapsedMs: 0 };
  const append = store.open(blocked, randomUUID());
  append(event);
  expect(warn).not.toHaveBeenCalled();
  await vi.waitFor(async () => expect(await summary()).toContain("request.traceWriteFailed"));
  append(event);
  const other = randomUUID();
  const id = randomUUID();
  store.open(other, id)(event);
  await vi.waitFor(async () =>
    expect(await readFile(join(traces, other, `${id}.jsonl`), "utf8")).toContain("start"),
  );
  expect((await summary()).match(/request\.traceWriteFailed/g)).toHaveLength(1);
});

// protects=a request that stands still says so while it does, with what it waits for; fails_when=the log goes quiet with it, or a request that goes on leaves a line
it("logs a request that stands still, and not one that goes on", () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const quiet: unknown[] = [];
  const log = {
    info: (event: string, fields?: object) => {
      if (event === "request.quiet") quiet.push(fields);
    },
    warn: () => {},
    error: () => {},
  };
  const channel = createRequestTraceChannel(
    { log, conversationId: "conversation", program: "codex", mode: "check" },
    "first",
    new AbortController().signal,
  );
  const trace = channel.forRequest("first");
  for (let minute = 0; minute < 10; minute += 1) {
    vi.advanceTimersByTime(60_000);
    trace.record("message");
  }
  expect(quiet).toEqual([]);
  const finish = trace.step("tool", "read_mind", {});
  vi.advanceTimersByTime(5 * 60_000);
  expect(quiet).toMatchObject([
    { doing: "tool", quietMs: 120_000 },
    { doing: "tool", quietMs: 240_000 },
  ]);
  finish(true);
  vi.advanceTimersByTime(130_000);
  expect(quiet).toHaveLength(3);
  expect(quiet[2]).toMatchObject({ doing: "waiting", quietMs: 120_000 });
  trace.finish("landed");
  vi.advanceTimersByTime(3_600_000);
  expect(quiet).toHaveLength(3);
});
