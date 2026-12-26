/**
 * A Check run in the background on the User's own Claude Code, Codex or OpenCode whose model names
 * one of the run's Tools without its server's prefix (#4348). Each stand-in speaks its program's
 * stream and reaches IncarnaMind's server only as it was told to; a name it has no tool by it
 * refuses itself, as its program does, so nothing reaches the server.
 */
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { beforeAll, expect, it, onTestFinished, vi } from "vitest";
import type { OwnAiCheckEnd } from "../../src/core/api";
import * as agentCommand from "../../src/main/agentCommand";
import { createScrubber } from "../../src/main/crashScrubber";
import {
  createFileLogger,
  createLogFile,
  LOG_FILE,
  logConsole,
  logsFolder,
} from "../../src/main/log";
import { createOwnAi } from "../../src/main/ownAi";
import { createRequestTraceStore } from "../../src/main/requestTraceStore";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ PATH: "", HOME: "" }) as Record<string, string>);
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({ spawn: launch, environment: async () => shell }),
}));

/**
 * Each program: its command, its stand-in, the mode in which it checks with no slip, the problem a
 * stop shows the User, and how a stop reads in the run's own record and in the log.
 */
const PROGRAMS = {
  "claude-code": {
    name: "Claude Code",
    command: "claude",
    standIn: "fakeClaudeCode.mjs",
    right: "check",
    stopped: "failed",
    stray: (name: string) => `a call to ${name}`,
    logged: (what: string) => `A run of the User's own AI failed: StrayRunError (${what})`,
  },
  codex: {
    name: "Codex",
    command: "codex",
    standIn: "fakeCodex.mjs",
    right: "check",
    stopped: "outside",
    stray: (name: string) => `an item of its own (tool_call ${name})`,
    logged: (what: string) => `A check run on Codex showed ${what}, so it was stopped.`,
  },
  opencode: {
    name: "OpenCode",
    command: "opencode",
    standIn: "fakeOpenCode.mjs",
    right: "check-ok",
    stopped: "isolation",
    stray: (name: string) => `a tool call outside IncarnaMind's server (${name})`,
    logged: (what: string) => `A sealed check run on OpenCode showed ${what}, so it was stopped.`,
  },
} as const;
type Program = keyof typeof PROGRAMS;

const TIDES = "Spring tides happen twice a month, at new moon and full moon.";
const SPRING = "Spring tides come twice in every month.";
const NEAP = "Neap tides have the largest range of the month.";

beforeAll(async () => {
  await buildAgentShim();
});

/** A User with no model set up, Tides in "Harbour", and `client` connected to it. */
async function connected(client: Program) {
  const program = PROGRAMS[client];
  const dataDir = await createTempDataFolder();
  const logger = createFileLogger({
    file: createLogFile({ directory: logsFolder(dataDir) }),
    scrubber: createScrubber({ dataDir, homeDir: process.env.HOME ?? "" }),
  });
  onTestFinished(logConsole(logger));
  const home = join(dataDir, "home");
  const bin = join(dataDir, "bin");
  const modeFile = join(dataDir, "mode");
  await mkdir(home);
  await mkdir(bin);
  await writeFile(join(bin, program.command), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  if (process.platform === "win32") {
    await writeFile(join(bin, `${program.command}.cmd`), "@exit /b 0\r\n");
  }
  shell.PATH = bin;
  shell.HOME = home;
  const starts: string[][] = [];
  launch.mockImplementation(
    async (path: string, args: string[], options: { cwd?: string; env?: object }) => {
      starts.push(args);
      expect(basename(path, ".cmd")).toBe(program.command);
      const child = spawn(
        process.execPath,
        [join(__dirname, "../../e2e/fixtures", program.standIn), ...args],
        {
          cwd: options.cwd,
          env: {
            ...process.env,
            HOME: home,
            ...options.env,
            INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile,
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
  const core = startCore(dataDir, {
    agents: await agentsAdapter(dataDir),
    createChatModel: scriptedModels(checkingModel({}, [])).createChatModel,
    ownAi: createOwnAi({
      command: client === "claude-code" ? "claude" : null,
      codexCommand: client === "codex" ? "codex" : null,
      opencodeCommand: client === "opencode" ? "opencode" : null,
      conversations: join(dataDir, "conversations"),
    }),
    log: logger,
    requestTraces: createRequestTraceStore(dataDir, logger),
  });
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const sources = await createSourceFolder();
  const [tides] = await addAndProcess(core, [await writeSourceFile(sources, "Tides.md", TIDES)]);
  if (!tides) throw new Error("Tides wasn't added.");
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(tides.id, harbour.id);
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: program.name,
    client,
    folderIds: [harbour.id],
    propose: false,
  });

  const readLog = () => readFile(join(logsFolder(dataDir), LOG_FILE), "utf8");

  /**
   * A Note of SPRING and NEAP checked by the stand-in doing `mode`: how it ended, its marks, its
   * record. The stand-in reports once `logged` is in the log.
   */
  const checked = async (mode: string, logged?: string) => {
    if (logged) await writeFile(`${modeFile}.held`, "");
    await writeFile(modeFile, mode);
    const mind = await core.createMind({ title: "Tide notes", folderId: harbour.id });
    const editor = await connectToMind(core, mind.id);
    writeMind(editor, [note(SPRING), note(NEAP)]);
    await editor.settled();
    expect((await core.checkWithOwnAi(mind.id, pairing.id)).kind).toBe("started");
    if (logged) {
      await vi.waitFor(async () => expect(await readLog()).toContain(logged));
      await rm(`${modeFile}.held`);
    }
    const end = await vi.waitFor(() => {
      const found = ends.find((each) => each.mindId === mind.id);
      if (!found) throw new Error("The Check hasn't ended.");
      return found;
    });
    await editor.settled();
    const versions = new Map(
      (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
    );
    const marks = claimSpans(readMind(editor), null).map((span) => [
      span.sentence.text,
      claimCheckShown(span.check, {
        footing: "not-yet-known",
        text: span.sentence.text,
        versions,
        folderId: harbour.id,
        scope: null,
      }).state,
    ]);
    const folder = join(dataDir, "request-traces", mind.id, pairing.id);
    const record = await vi.waitFor(async () => {
      const [file] = await readdir(folder);
      const text = await readFile(join(folder, file ?? ""), "utf8");
      const events = text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { event: string; data?: unknown });
      expect(events.some(({ event }) => event === "end")).toBe(true);
      return events;
    });
    const log = await readLog();
    editor.doc.destroy();
    return { end, marks, record, log };
  };
  return { checked, program, core, harbour, pairing, modeFile, ends, starts };
}

const CLIENTS = Object.keys(PROGRAMS) as Program[];

it("a Check whose Codex preflight does not answer can be tried again", async () => {
  const { core, harbour, pairing, modeFile, ends, starts } = await connected("codex");
  const short = agentCommand.short;
  const spy = vi
    .spyOn(agentCommand, "short")
    .mockImplementation((path, args, options) =>
      short(path, args, args[1] === "prompt-input" ? { ...options, timeoutMs: 500 } : options),
    );
  onTestFinished(() => spy.mockRestore());
  await writeFile(modeFile, "slow-preflight");
  const mind = await core.createMind({ title: "Tide notes", folderId: harbour.id });
  const editor = await connectToMind(core, mind.id);
  writeMind(editor, [note(SPRING)]);
  await editor.settled();
  const first = await core.checkWithOwnAi(mind.id, pairing.id);
  expect(first).toMatchObject({ kind: "problem", problem: "no-answer" });
  expect(ends).toHaveLength(0);
  expect(starts.filter((args) => args[0] === "exec")).toHaveLength(0);
  expect(starts.filter((args) => args[1] === "prompt-input")).toHaveLength(1);
  spy.mockRestore();
  await writeFile(modeFile, "check");
  expect((await core.checkWithOwnAi(mind.id, pairing.id)).kind).toBe("started");
  await vi.waitFor(() => expect(ends).toHaveLength(1), { timeout: 30_000 });
  expect(ends[0]).toMatchObject({ outcome: "landed" });
  editor.doc.destroy();
  await core.close();
}, 60_000);

// protects=a model that names report_check without its prefix once, which its program refuses as a tool it doesn't have, then calls it by its right name, lands the same marks as a model that named it right the first time, and the slip is written down by name and count in the run's own record and the log, never the Note's words (#4348); fails_when=the slip of a name ends a Check that would have landed, its marks differ, or it goes unrecorded
it.each(CLIENTS)(
  "lands the same marks on %s after a bare report_check, which it refuses, as without it",
  async (client) => {
    const { checked, program } = await connected(client);
    const right = await checked(program.right);
    const slipped = await checked(
      "check-bare",
      `A check run on ${program.name} called report_check without its prefix, which ${program.name} refuses; the run goes on (1 in a row, 1 in all).`,
    );
    expect(right.end).toMatchObject({ outcome: "landed", problem: null });
    expect(slipped.end).toMatchObject({ outcome: "landed", problem: null });
    expect(right.marks).toEqual([
      [SPRING, "unsupported"],
      [NEAP, "unsupported"],
    ]);
    expect(slipped.marks).toEqual(right.marks);
    expect(right.record.filter(({ event }) => event === "tool.bareName")).toEqual([]);
    const slips = slipped.record.filter(({ event }) => event === "tool.bareName");
    expect(slips.map(({ data }) => data)).toEqual([{ name: "report_check", inARow: 1, total: 1 }]);
    const lines = slipped.log.split("\n").filter((line) => line.includes("report_check"));
    expect(lines.join("\n")).not.toContain(SPRING);
  },
  60_000,
);

// protects=a model that keeps naming report_check bare isn't left to run for the run's fifteen minutes: the third in a row ends the Check as a stray call does, and the stop says what and how often in the run's own record and the log (#4348); fails_when=the Check runs on until its time, or ends with no word of why
it.each(CLIENTS)(
  "ends a Check on %s whose model keeps naming report_check bare at the third",
  async (client) => {
    const { checked, program } = await connected(client);
    const looped = await checked("check-bare-loop");
    const what = "report_check without its prefix 3 times in a row";
    expect(looped.end).toMatchObject({ outcome: "failed", problem: program.stopped });
    expect(looped.marks).toEqual([]);
    expect(looped.record.filter(({ event }) => event === "tool.bareName")).toHaveLength(2);
    expect(looped.record.find(({ event }) => event === "error")?.data).toMatchObject({
      message: `A check run on ${program.name} showed ${what}, so it was stopped.`,
    });
    expect(looped.log).toContain(program.logged(what));
  },
  60_000,
);

// protects=a model that names report_check bare once between right calls, which starts the count in a row again each time, isn't left to run for the run's fifteen minutes: the tenth bare name in the run ends the Check, and the stop says so in the run's own record and the log (#4348); fails_when=slips between right calls run until the run's time
it.each(CLIENTS)(
  "ends a Check on %s whose model names report_check bare between right calls at the tenth",
  async (client) => {
    const { checked, program } = await connected(client);
    const between = await checked("check-bare-between");
    const what = "report_check without its prefix 10 times in the run";
    expect(between.end).toMatchObject({ outcome: "failed", problem: program.stopped });
    expect(between.marks).toEqual([]);
    const slips = between.record.filter(({ event }) => event === "tool.bareName");
    expect(slips.map(({ data }) => data)).toEqual(
      Array.from({ length: 9 }, (_, at) => ({ name: "report_check", inARow: 1, total: at + 1 })),
    );
    expect(between.record.find(({ event }) => event === "error")?.data).toMatchObject({
      message: `A check run on ${program.name} showed ${what}, so it was stopped.`,
    });
    expect(between.log).toContain(program.logged(what));
  },
  60_000,
);

// protects=a bare call its program shows as more than refused (answered as done, going ahead, or carrying more than its name) says a tool of that name ran, so the Check ends there as a stray call does, before anything it gave back is used, and says so in the run's own record and the log (#4348); fails_when=a bare call that ran lets the Check go on
it.each(CLIENTS)(
  "ends a Check on %s at a bare report_check that ran",
  async (client) => {
    const { checked, program } = await connected(client);
    const ran = await checked("check-bare-ran");
    const what = `a call to report_check without its prefix that ${program.name} ran`;
    expect(ran.end).toMatchObject({ outcome: "failed", problem: program.stopped });
    expect(ran.marks).toEqual([]);
    expect(ran.record.find(({ event }) => event === "error")?.data).toMatchObject({
      message: `A check run on ${program.name} showed ${what}, so it was stopped.`,
    });
    expect(ran.log).toContain(program.logged(what));
  },
  60_000,
);

// protects=a call to a tool of the program's own, another server's Tool or a name of IncarnaMind's the run wasn't given still ends the Check before anything could run it, and the stop names the tool in the run's own record and the log (#4348); fails_when=the bare-name exception lets another name through, or a stop doesn't say which tool it was
it.each(
  CLIENTS.flatMap((client) =>
    ["Read", "mcp__github__report_check", "read_mind", "Report_check"].map(
      (name) => [client, name] as const,
    ),
  ),
)(
  "ends a Check on %s at a call to %s, naming it",
  async (client, name) => {
    const { checked, program } = await connected(client);
    const stopped = await checked(`check-call:${name}`);
    const what = program.stray(name);
    expect(stopped.end).toMatchObject({ outcome: "failed", problem: program.stopped });
    expect(stopped.marks).toEqual([]);
    expect(stopped.record.find(({ event }) => event === "error")?.data).toMatchObject({
      message: `A check run on ${program.name} showed ${what}, so it was stopped.`,
    });
    expect(stopped.log).toContain(program.logged(what));
  },
  60_000,
);
