/**
 * Always-on names-and-numbers request timing logs, persisted step `durationMs`, failed
 * `run_analysis` step outcome, and live "Starting Python…" phase (#4213).
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { AnalysisRuntime, CoreAdapters, OwnAiRunner } from "../../src/core/adapters";
import { parseTurnSteps, persistedStepsOf } from "../../src/core/agents/persistedSteps";
import { createFakeAnalysisRuntime, FAKE_PYTHON } from "../../src/core/analysis/fake";
import type { NoteDoing, NoteStep, NoteTurnEvent } from "../../src/core/api";
import { createScrubber } from "../../src/main/crashScrubber";
import { createFileLogger, createLogFile, LOG_FILE, logsFolder } from "../../src/main/log";
import { createRequestTraceStore } from "../../src/main/requestTraceStore";
import { endedBefore, noAnalysisOutput } from "../../src/shared/analysis";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";

beforeAll(async () => {
  await buildAgentShim();
});

const REQUEST_WORDS = "Check the private south pier harbour ledger.";
const DOC_TITLE = "SecretPierLedger";
const DOC_TEXT = "South pier cargo tonnage reached 918,400 tonnes in 2026.";
const REPLY_TEXT = "Checked the private south pier ledger figures cleanly.";

async function setupConversation(options: {
  client?: "antigravity" | "goose" | "claude-code";
  withTraceStore?: boolean;
  analysisRuntime?: AnalysisRuntime;
  run: OwnAiRunner["run"];
}) {
  const client = options.client ?? "antigravity";
  const dataDir = await createTempDataFolder();
  const logDir = logsFolder(dataDir);
  const logger = createFileLogger({
    file: createLogFile({ directory: logDir }),
    scrubber: createScrubber({ dataDir, homeDir: process.env.HOME ?? "" }),
  });
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    purge: async () => true,
    run: options.run,
  };
  const extra: Partial<CoreAdapters> = {
    ...(options.withTraceStore && { requestTraces: createRequestTraceStore(dataDir, logger) }),
    ...(options.analysisRuntime && { analysisRuntime: options.analysisRuntime }),
  };
  const agents = await agentsAdapter(dataDir);
  const core = startCore(dataDir, {
    agents,
    createChatModel: scriptedModels(checkingModel({}, [])).createChatModel,
    ownAi,
    log: logger,
    ...extra,
  });
  onTestFinished(() => core.close());
  const offConsent = core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  onTestFinished(() => offConsent());

  const sources = await createSourceFolder();
  const docPath = await writeSourceFile(sources, `${DOC_TITLE}.md`, `# Ledger\n\n${DOC_TEXT}\n`);
  const [doc] = await addAndProcess(core, [docPath]);
  if (!doc) throw new Error("Document was not added.");
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: client,
    client,
    folderIds: [folder.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Pier notes", folderId: folder.id });
  const editor = await connectToMind(core, mind.id);
  writeMind(editor, [note(DOC_TEXT)]);
  await editor.settled();

  const events: NoteTurnEvent[] = [];
  let settleEnd: ((event: NoteTurnEvent) => void) | null = null;
  const ended = new Promise<NoteTurnEvent>((resolve) => {
    settleEnd = resolve;
  });
  const offTurn = core.on("agents.noteTurn", (event) => {
    events.push(event);
    if (event.state !== "working") settleEnd?.(event);
  });
  onTestFinished(() => offTurn());

  const readLog = () => readFile(join(logDir, LOG_FILE), "utf8").catch(() => "");

  return {
    dataDir,
    core,
    agents,
    ownAi,
    logger,
    mind,
    folder,
    pairing,
    doc,
    docPath,
    events,
    ended,
    readLog,
  };
}

describe("Request timing logs, persisted step durations, and run_analysis failure/startup (#4213)", () => {
  // protects=every Note conversation request (including Antigravity without traceAllPrograms or a trace store) logs names-and-numbers request.start/firstTool/firstText/tool/end lines with zero user content and one line per step rather than per chunk, while writing zero JSONL trace files (#4213); fails_when=Antigravity omits request.* log lines, leaks user content, writes JSONL files by default, or logs per chunk
  it("logs names-and-numbers step timings for Antigravity with zero content leaks, zero JSONL files, and one line per step", async () => {
    const ctx = await setupConversation({
      client: "antigravity",
      withTraceStore: true,
      async run(request) {
        request.started?.();
        expect(request.trace).toBeDefined();
        expect(request.trace?.recording).toBe(false);
        const agent = await connectLegacyAgent(request.server);
        await agent.callTool({ name: "read_passages", arguments: { documentId: ctx.doc.id } });
        // Simulate 40 streamed text chunks — must produce at most one request.firstText line.
        let said = "";
        for (let i = 0; i < 40; i += 1) {
          said += i === 0 ? REPLY_TEXT : ` word${i}`;
          request.progress?.({ kind: "said", text: said, delta: ` word${i}` });
        }
        return { kind: "finished", reply: REPLY_TEXT };
      },
    });

    const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: REQUEST_WORDS });
    expect(start.kind).toBe("started");
    if (start.kind !== "started") throw new Error("Request did not start.");
    const done = await ctx.ended;
    expect(done.state).toBe("landed");

    const logText = await ctx.readLog();
    const lines = logText.split("\n").filter((line) => line.includes(start.turnId));
    expect(lines.filter((line) => line.includes("request.start "))).toHaveLength(1);
    expect(lines.filter((line) => line.includes("request.firstTool "))).toHaveLength(1);
    expect(lines.filter((line) => line.includes("request.firstText "))).toHaveLength(1);
    const toolLines = lines.filter((line) => line.includes("request.tool "));
    expect(toolLines).toHaveLength(1);
    expect(toolLines[0]).toContain("name=read_passages");
    expect(toolLines[0]).toMatch(/atMs=\d+/);
    expect(toolLines[0]).toMatch(/durationMs=\d+/);
    expect(toolLines[0]).toContain("outcome=ok");
    const endLines = lines.filter((line) => line.includes("request.end "));
    expect(endLines).toHaveLength(1);
    expect(endLines[0]).toMatch(/totalMs=\d+/);
    expect(endLines[0]).toContain("program=antigravity");

    // No user words, Document name/text, file path, or reply ever reach incarnamind.log,
    // and request.* timing lines never carry Document ids either.
    for (const secret of [REQUEST_WORDS, DOC_TITLE, DOC_TEXT, ctx.docPath, REPLY_TEXT]) {
      expect(logText).not.toContain(secret);
    }
    for (const line of lines) {
      expect(line).not.toContain(ctx.doc.id);
    }

    // No JSONL trace file is created for Antigravity by default.
    const tracesDir = join(ctx.dataDir, "request-traces");
    const files = existsSync(tracesDir) ? await readdir(tracesDir) : [];
    expect(files).toEqual([]);
  });

  // protects=every saved step keeps its durationMs across restart (call, own, libraryIndex) so reopened turns match live step timings (#4213); fails_when=durationMs is dropped from live steps or stripped during SQLite persistence/rehydration
  it("records and persists step durationMs across restart", async () => {
    const roundTripped = parseTurnSteps(
      JSON.stringify(
        persistedStepsOf([
          { kind: "libraryIndex", done: true, durationMs: 1_250 },
          { kind: "own", action: { kind: "command", value: "ls" }, durationMs: 3_400 },
          {
            kind: "call",
            tool: "run_analysis",
            summary: "Totals",
            done: false,
            durationMs: 45_000,
            startingPython: true,
          },
        ]),
      ),
    );
    expect(roundTripped).toEqual([
      { kind: "libraryIndex", done: true, durationMs: 1_250 },
      { kind: "own", action: { kind: "command", value: "" }, durationMs: 3_400 },
      { kind: "call", tool: "run_analysis", summary: "Totals", done: false, durationMs: 45_000 },
    ]);

    const ctx = await setupConversation({
      client: "antigravity",
      withTraceStore: false,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        await agent.callTool({ name: "read_passages", arguments: { documentId: ctx.doc.id } });
        request.progress?.({
          kind: "own",
          id: "own-1",
          state: "going",
          action: { kind: "command", value: "python3 check.py" },
        });
        await new Promise((resolve) => setTimeout(resolve, 25));
        request.progress?.({
          kind: "own",
          id: "own-1",
          state: "done",
          action: { kind: "command", value: "python3 check.py" },
        });
        return { kind: "finished", reply: "Done." };
      },
    });

    const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: "Read and run." });
    if (start.kind !== "started") throw new Error("Request did not start.");
    const landed = await ctx.ended;
    const callStep = landed.steps.find(
      (step): step is Extract<NoteStep, { kind: "call" }> =>
        step.kind === "call" && step.tool === "read_passages",
    );
    const ownStep = landed.steps.find(
      (step): step is Extract<NoteStep, { kind: "own" }> => step.kind === "own",
    );
    expect(typeof callStep?.durationMs).toBe("number");
    expect(callStep?.durationMs).toBeGreaterThanOrEqual(0);
    expect(typeof ownStep?.durationMs).toBe("number");
    expect(ownStep?.durationMs).toBeGreaterThanOrEqual(10);

    // Reopen a fresh core on the same SQLite database and confirm saved step durationMs survived.
    ctx.core.close();
    const reopened = startCore(ctx.dataDir, {
      agents: ctx.agents,
      ownAi: ctx.ownAi,
      log: ctx.logger,
    });
    onTestFinished(() => reopened.close());
    const turns = await reopened.noteConversation(start.conversationId);
    const savedSteps = turns[0]?.steps ?? [];
    const savedCall = savedSteps.find(
      (s): s is Extract<NoteStep, { kind: "call" }> =>
        s.kind === "call" && s.tool === "read_passages",
    );
    const savedOwn = savedSteps.find(
      (s): s is Extract<NoteStep, { kind: "own" }> => s.kind === "own",
    );
    expect(savedCall?.durationMs).toBe(callStep?.durationMs);
    expect(savedOwn?.durationMs).toBe(ownStep?.durationMs);
  });

  // protects=when run_analysis fails (Python fails to start, code errors, or bad inputs), its step is marked done:false (never "Worked out figures") and request.tool logs outcome=failed (#4213); fails_when=a failed run_analysis records done:true or logs outcome=ok
  it("marks failed run_analysis steps done:false and logs request.tool outcome=failed when Python fails to start", async () => {
    const failedRuntime = createFakeAnalysisRuntime({ unavailable: true });
    let toolReport = "";
    const ctx = await setupConversation({
      client: "antigravity",
      withTraceStore: false,
      analysisRuntime: failedRuntime,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const res = (await agent.callTool({
          name: "run_analysis",
          arguments: {
            title: "Count documents",
            inputs: [{ name: "docs", library: "documents" }],
            code: 'result("n", len(inputs["docs"]))',
          },
        })) as { structuredContent?: { id: string | null; report: string } };
        toolReport = res.structuredContent?.report ?? "";
        return { kind: "finished", reply: "Python did not start." };
      },
    });

    const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: "Count my documents." });
    if (start.kind !== "started") throw new Error("Request did not start.");
    const landed = await ctx.ended;

    expect(toolReport).toContain("unavailable");
    const step = landed.steps.find(
      (each): each is Extract<NoteStep, { kind: "call" }> =>
        each.kind === "call" && each.tool === "run_analysis",
    );
    expect(step).toMatchObject({ kind: "call", tool: "run_analysis", done: false });
    expect(typeof step?.durationMs).toBe("number");

    const logText = await ctx.readLog();
    const analysisLog = logText
      .split("\n")
      .find((line) => line.includes(start.turnId) && line.includes("name=run_analysis"));
    expect(analysisLog).toBeDefined();
    expect(analysisLog).toContain("outcome=failed");

    const turns = await ctx.core.noteConversation(start.conversationId);
    const saved = turns[0]?.steps?.find((s) => s.kind === "call" && s.tool === "run_analysis");
    expect(saved).toMatchObject({ kind: "call", tool: "run_analysis", done: false });
  });

  // protects=when Python raises a code error during run_analysis, the Tool still returns the run id and report for the AI, while the step is marked done:false and request.tool logs outcome=failed (#4213); fails_when=a code error reads as worked or drops the run id
  it("marks failed run_analysis steps done:false on Python code errors while keeping the run id", async () => {
    const errorRuntime: AnalysisRuntime = {
      languages: [FAKE_PYTHON],
      async run(_job, _signal, onPhase) {
        onPhase?.("running");
        return {
          end: { kind: "error", message: "ZeroDivisionError: division by zero", line: 1 },
          output: noAnalysisOutput(),
          ms: 12,
        };
      },
      close() {},
    };
    let toolResult: { id: string | null; report: string } | undefined;
    const ctx = await setupConversation({
      client: "antigravity",
      withTraceStore: false,
      analysisRuntime: errorRuntime,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const res = (await agent.callTool({
          name: "run_analysis",
          arguments: {
            title: "Divide by zero",
            inputs: [{ name: "docs", library: "documents" }],
            code: 'result("x", 1 / 0)',
          },
        })) as { structuredContent?: { id: string | null; report: string } };
        toolResult = res.structuredContent;
        return { kind: "finished", reply: "Division failed." };
      },
    });

    const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: "Divide by zero." });
    if (start.kind !== "started") throw new Error("Request did not start.");
    const landed = await ctx.ended;

    expect(toolResult?.id).toBeTruthy();
    expect(toolResult?.report).toContain("error on line 1");
    const step = landed.steps.find(
      (each): each is Extract<NoteStep, { kind: "call" }> =>
        each.kind === "call" && each.tool === "run_analysis",
    );
    expect(step).toMatchObject({ kind: "call", tool: "run_analysis", done: false });
    const logText = await ctx.readLog();
    const analysisLog = logText
      .split("\n")
      .find((line) => line.includes(start.turnId) && line.includes("name=run_analysis"));
    expect(analysisLog).toContain("outcome=failed");
  });

  // protects=when Python hits the 45 s start wait limit and keeps starting in the background, run_analysis tells the AI Python is still starting, the step keeps stillStarting:true (not failed, not "Worked out figures") across restart, and request.tool does not log outcome=failed (#4213); fails_when=still-starting reads as worked or as failed
  it("records stillStarting (neither worked nor failed) when Python is still starting at the wait limit", async () => {
    const slowRuntime: AnalysisRuntime = {
      languages: [FAKE_PYTHON],
      async run(_job, _signal, onPhase) {
        onPhase?.("starting");
        return endedBefore({
          kind: "unavailable",
          reason: "starting",
          detail: "Python is still starting.",
        });
      },
      close() {},
    };
    let toolResult: { id: string | null; report: string } | undefined;
    const ctx = await setupConversation({
      client: "antigravity",
      withTraceStore: false,
      analysisRuntime: slowRuntime,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const res = (await agent.callTool({
          name: "run_analysis",
          arguments: {
            title: "Count documents",
            inputs: [{ name: "docs", library: "documents" }],
            code: 'result("n", len(inputs["docs"]))',
          },
        })) as { structuredContent?: { id: string | null; report: string } };
        toolResult = res.structuredContent;
        return { kind: "finished", reply: "Python is still starting." };
      },
    });

    const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: "Count documents." });
    if (start.kind !== "started") throw new Error("Request did not start.");
    const landed = await ctx.ended;

    expect(toolResult?.id).toBeNull();
    expect(toolResult?.report).toContain("Python is still starting");
    expect(toolResult?.report).not.toMatch(/^Run /);
    const step = landed.steps.find(
      (each): each is Extract<NoteStep, { kind: "call" }> =>
        each.kind === "call" && each.tool === "run_analysis",
    );
    expect(step).toMatchObject({ kind: "call", tool: "run_analysis", stillStarting: true });
    expect(step?.done).toBeUndefined();

    const logText = await ctx.readLog();
    const analysisLog = logText
      .split("\n")
      .find((line) => line.includes(start.turnId) && line.includes("name=run_analysis"));
    expect(analysisLog).toContain("outcome=ok");

    const turns = await ctx.core.noteConversation(start.conversationId);
    const saved = turns[0]?.steps?.find(
      (s): s is Extract<NoteStep, { kind: "call" }> =>
        s.kind === "call" && s.tool === "run_analysis",
    );
    expect(saved).toMatchObject({ kind: "call", tool: "run_analysis", stillStarting: true });
    expect(saved?.done).toBeUndefined();
  });

  // protects=when Python is busy with other analyses, workings.ts treats the wait as not run (no fake Run id, no failed flag, outcome=ok) and Note steps keep pythonBusy:true across restart without marking worked or failed (#4213); fails_when=workings.ts counts a busy wait as a failed Run, mints a Run id, or renders it as worked/failed
  it("records pythonBusy (no Run id, neither worked nor failed) when Python was busy with other analyses", async () => {
    const busyRuntime: AnalysisRuntime = {
      languages: [FAKE_PYTHON],
      async run() {
        return endedBefore({
          kind: "unavailable",
          reason: "busy",
          detail: "Python was busy with other analyses.",
        });
      },
      close() {},
    };
    let toolResult: { id: string | null; report: string } | undefined;
    const ctx = await setupConversation({
      client: "antigravity",
      withTraceStore: false,
      analysisRuntime: busyRuntime,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const res = (await agent.callTool({
          name: "run_analysis",
          arguments: {
            title: "Count documents",
            inputs: [{ name: "docs", library: "documents" }],
            code: 'result("n", len(inputs["docs"]))',
          },
        })) as { structuredContent?: { id: string | null; report: string } };
        toolResult = res.structuredContent;
        return { kind: "finished", reply: "Python was busy with other analyses." };
      },
    });

    const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: "Count documents." });
    if (start.kind !== "started") throw new Error("Request did not start.");
    const landed = await ctx.ended;

    expect(toolResult?.id).toBeNull();
    expect(toolResult?.report).toContain("Python was busy with other analyses");
    expect(toolResult?.report).not.toMatch(/^Run /);
    const step = landed.steps.find(
      (each): each is Extract<NoteStep, { kind: "call" }> =>
        each.kind === "call" && each.tool === "run_analysis",
    );
    expect(step).toMatchObject({ kind: "call", tool: "run_analysis", pythonBusy: true });
    expect(step?.done).toBeUndefined();

    const logText = await ctx.readLog();
    const analysisLog = logText
      .split("\n")
      .find((line) => line.includes(start.turnId) && line.includes("name=run_analysis"));
    expect(analysisLog).toContain("outcome=ok");

    const turns = await ctx.core.noteConversation(start.conversationId);
    const saved = turns[0]?.steps?.find(
      (s): s is Extract<NoteStep, { kind: "call" }> =>
        s.kind === "call" && s.tool === "run_analysis",
    );
    expect(saved).toMatchObject({ kind: "call", tool: "run_analysis", pythonBusy: true });
    expect(saved?.done).toBeUndefined();
  });

  // protects=while run_analysis waits for Python to start, core emits startingPython:true on both doing and the active step, then clears it once Python is running (#4213); fails_when=no startingPython phase reaches the renderer
  it("emits startingPython live while Python starts and clears it once running", async () => {
    let releaseStart: (() => void) | null = null;
    let releaseRun: (() => void) | null = null;
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });

    const phasedRuntime: AnalysisRuntime = {
      languages: [FAKE_PYTHON],
      async run(_job, signal, onPhase) {
        if (signal.aborted) return endedBefore({ kind: "stopped" });
        onPhase?.("starting");
        await startGate;
        onPhase?.("running");
        await runGate;
        return {
          end: { kind: "done" },
          output: {
            ...noAnalysisOutput(),
            results: [{ kind: "figure", name: "n", label: "Count", unit: "", value: 1 }],
          },
          ms: 15,
        };
      },
      close() {},
    };

    const doings: (NoteDoing | null)[] = [];
    const startingStepSeen: boolean[] = [];
    let releasedStart = false;
    const ctx = await setupConversation({
      client: "antigravity",
      withTraceStore: false,
      analysisRuntime: phasedRuntime,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        await agent.callTool({
          name: "run_analysis",
          arguments: {
            title: "Count",
            inputs: [{ name: "docs", library: "documents" }],
            code: 'result("n", 1)',
          },
        });
        return { kind: "finished", reply: "Counted." };
      },
    });

    const offWatch = ctx.core.on("agents.noteTurn", (event) => {
      if (event.state !== "working") return;
      doings.push(event.doing);
      const step = event.steps.find(
        (each): each is Extract<NoteStep, { kind: "call" }> =>
          each.kind === "call" && each.tool === "run_analysis",
      );
      if (step?.startingPython) startingStepSeen.push(true);
      if (
        !releasedStart &&
        event.doing?.kind === "call" &&
        event.doing.tool === "run_analysis" &&
        event.doing.startingPython
      ) {
        releasedStart = true;
        releaseStart?.();
      } else if (
        releasedStart &&
        event.doing?.kind === "call" &&
        event.doing.tool === "run_analysis" &&
        !event.doing.startingPython
      ) {
        releaseRun?.();
      }
    });
    onTestFinished(() => offWatch());

    const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: "Count documents." });
    if (start.kind !== "started") throw new Error("Request did not start.");
    const landed = await ctx.ended;
    expect(landed.state).toBe("landed");
    expect(
      doings.some(
        (each) => each?.kind === "call" && each.tool === "run_analysis" && each.startingPython,
      ),
    ).toBe(true);
    expect(
      doings.some(
        (each) => each?.kind === "call" && each.tool === "run_analysis" && !each.startingPython,
      ),
    ).toBe(true);
    expect(startingStepSeen.length).toBeGreaterThan(0);

    // Persisted step never keeps transient startingPython flag.
    const turns = await ctx.core.noteConversation(start.conversationId);
    const saved = turns[0]?.steps?.find((s) => s.kind === "call" && s.tool === "run_analysis");
    expect(saved).toMatchObject({ kind: "call", tool: "run_analysis", done: true });
    expect("startingPython" in (saved ?? {})).toBe(false);
  });

  // protects=reads of our own MCP Tool description files (under an mcp container dir + our server + Tool JSON) never become steps or count in reading summaries, across any AI program, while a User's own file sharing a Tool name (even inside a folder named incarnamind) stays shown (#4213); fails_when=mcp/incarnamind_note/<tool>.json leaks into live or saved steps, or a User's own report_check.json or incarnamind/report_check.json is hidden
  it("hides reads of our own Tool description files while keeping a User file that shares a Tool name", async () => {
    const toolSchema1 = "/Users/alice/.agent/mcp/incarnamind_note/report_check.json";
    const toolSchema2 =
      "C:\\Users\\alice\\AppData\\Local\\agent\\mcp\\incarnamind_note\\run_analysis.json";
    const toolSchema3 = "/Users/alice/.cursor/mcps/incarnamind/tools/search.json";
    const userLinkedFile = "/Users/alice/Documents/Harbour/report_check.json";
    const userCapitalizedDir = "/Users/alice/IncarnaMind/report_check.json";
    const userMixedCaseMcpDir = "/Users/alice/Documents/MCP/IncarnaMind/search.json";
    const userMixedCaseToolsDir = "/Users/alice/Documents/mcps/incarnamind/Tools/search.json";
    const userUppercaseExt = "/Users/alice/Documents/mcp/incarnamind/search.JSON";
    const userLowercaseDir = "/Users/alice/Documents/incarnamind/report_check.json";
    const userMarkdownInIncarnamind = "/Users/alice/Documents/incarnamind/search.md";
    const userPrefixedFile = "/Users/alice/Documents/incarnamind_report_check.json";
    const ctx = await setupConversation({
      client: "antigravity",
      withTraceStore: false,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: ctx.doc.id },
        });
        // Reads of our own MCP Tool description files between real steps (second preceded by a preview).
        request.progress?.({
          kind: "own",
          id: "schema-1",
          action: { kind: "read", value: toolSchema1 },
          state: "going",
        });
        request.progress?.({
          kind: "own",
          id: "schema-1",
          action: { kind: "read", value: toolSchema1 },
          state: "done",
        });
        request.progress?.({
          kind: "own",
          id: "schema-2",
          action: { kind: "other", value: "Read" },
          state: "going",
          preview: true,
        });
        request.progress?.({
          kind: "own",
          id: "schema-2",
          action: { kind: "read", value: toolSchema2 },
          state: "done",
        });
        request.progress?.({
          kind: "own",
          id: "schema-3",
          action: { kind: "read", value: toolSchema3 },
          state: "going",
        });
        request.progress?.({
          kind: "own",
          id: "schema-3",
          action: { kind: "read", value: toolSchema3 },
          state: "done",
        });
        // A User's own files sharing a Tool name or mixed-case MCP/IncarnaMind folders stay shown.
        for (const [idx, path] of [
          userLinkedFile,
          userCapitalizedDir,
          userMixedCaseMcpDir,
          userMixedCaseToolsDir,
          userUppercaseExt,
          userLowercaseDir,
          userMarkdownInIncarnamind,
          userPrefixedFile,
        ].entries()) {
          const id = `user-file-${idx + 1}`;
          request.progress?.({
            kind: "own",
            id,
            action: { kind: "read", value: path },
            state: "going",
          });
          request.progress?.({
            kind: "own",
            id,
            action: { kind: "read", value: path },
            state: "done",
          });
        }
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: ctx.mind.id },
        });
        return { kind: "finished", reply: "Checked." };
      },
    });

    const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: "Check this Note." });
    if (start.kind !== "started") throw new Error("Request did not start.");
    const landed = await ctx.ended;

    const ownReads = landed.steps.filter(
      (each): each is Extract<NoteStep, { kind: "own" }> => each.kind === "own",
    );
    expect(ownReads.map((each) => each.action.value)).toEqual([
      userLinkedFile,
      userCapitalizedDir,
      userMixedCaseMcpDir,
      userMixedCaseToolsDir,
      userUppercaseExt,
      userLowercaseDir,
      userMarkdownInIncarnamind,
      userPrefixedFile,
    ]);
    expect(landed.steps.map((each) => (each.kind === "call" ? each.tool : each.kind))).toEqual([
      "read_passages",
      "own",
      "own",
      "own",
      "own",
      "own",
      "own",
      "own",
      "own",
      "read_mind",
    ]);

    const turns = await ctx.core.noteConversation(start.conversationId);
    const savedSteps = turns[0]?.steps ?? [];
    expect(savedSteps.map((each) => (each.kind === "call" ? each.tool : each.kind))).toEqual([
      "read_passages",
      "own",
      "own",
      "own",
      "own",
      "own",
      "own",
      "own",
      "own",
      "read_mind",
    ]);
  });
});
