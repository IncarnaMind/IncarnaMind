/**
 * Whole-Note conversation Check step lifecycle (#4138 boxes 3, 4, and 5):
 * - Box 3: step tracks checking/checked/stopped/failed/unavailable and names the checker program
 *   only when different from the conversation's program, persisted across reopen.
 * - Box 4: asking again joins a running Check, reuses a landed Check on an unchanged Note, judges
 *   only changed/never-judged sentences after a User edit in between, and starts fresh after a
 *   stopped or failed Check.
 * - Box 5: when the reply ends or fails while the Check still runs, the step settles from the Check
 *   itself (live and persisted), and app close during a Check settles it to stopped on reopen.
 */

import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { AgentThisNoteCheck } from "../../src/core/agents/access";
import type { NoteStep, NoteTurnEvent, OwnAiCheckEnd } from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, writeMind } from "../helpers/minds";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
}
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: T;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

interface Gate {
  reached(): void;
  open(): void;
  at: Promise<void>;
  shut: Promise<void>;
}

function gate(): Gate {
  let reached: () => void = () => undefined;
  let open: () => void = () => undefined;
  const at = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { reached: () => reached(), open: () => open(), at, shut };
}

const REPORT = [
  "# Harbour Log",
  "",
  "Berth 1 handled 120 vessels in 2026.",
  "Berth 2 handled 80 vessels in 2026.",
  "Berth 3 handled 60 vessels in 2026.",
  "Berth 2 handled 85 vessels in 2026.",
].join("\n\n");

const S1 = "Berth 1 handled 120 vessels in 2026.";
const S2 = "Berth 2 handled 80 vessels in 2026.";
const S3 = "Berth 3 handled 60 vessels in 2026.";
const S2_EDITED = "Berth 2 handled 85 vessels in 2026.";

function makeRunner(
  handle: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  extra?: Partial<OwnAiRunner>,
): OwnAiRunner {
  return {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client: string) => client === "claude-code",
    async purge() {
      return true;
    },
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        return await handle(agent, request);
      } finally {
        await agent.close();
      }
    },
    ...extra,
  };
}

async function judgeAllSentences(
  agent: Agent,
  mindId: string,
  judgedTexts: string[],
  beforeReport?: () => Promise<void>,
): Promise<void> {
  const drawn = structured<{
    task: string;
    sentences: { n: number; text: string }[];
  }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
  if (drawn.sentences.length === 0) return;

  const found = structured<{ passages?: { passageId?: string; text?: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "Berth" } }),
  );
  const passages = found.passages ?? [];
  let task = drawn.task;
  let sentences = drawn.sentences;
  while (sentences.length > 0) {
    if (beforeReport) await beforeReport();
    const results = await Promise.all(
      sentences.map(async (sentence) => {
        judgedTexts.push(sentence.text);
        const match = passages.find((p) => p.text?.includes(sentence.text)) ?? passages[0];
        if (!match?.passageId) {
          return { n: sentence.n, verdict: "not found", explanation: "Not in log." };
        }
        const cited = structured<{ citations?: { cite?: string }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: { citations: [{ passageId: match.passageId, quote: sentence.text }] },
          }),
        );
        const handle = cited.citations?.[0]?.cite;
        return { n: sentence.n, verdict: "supported", cites: handle ? [handle] : [] };
      }),
    );
    const rep = structured<{ task?: string; sentences?: typeof drawn.sentences }>(
      await agent.callTool({
        name: "report_check",
        arguments: { mindId, task, results },
      }),
    );
    if (!rep.task || !rep.sentences?.length) break;
    task = rep.task;
    sentences = rep.sentences;
  }
}

const checkStepOf = (steps: readonly NoteStep[]) =>
  steps.find(
    (step): step is Extract<NoteStep, { kind: "call" }> =>
      step.kind === "call" && step.tool === "check_this_note",
  );

async function setupHarbour(
  ownAi: OwnAiRunner,
  opts?: { checkWaitMs?: number; clients?: ("claude-code" | "codex")[] },
) {
  const { core, dataDir } = await startAgentsCore(checkingModel({}, []), {
    ownAi,
    ownAiCheckMs: 30_000,
    ...(opts?.checkWaitMs !== undefined && { agentCheckWaitMs: opts.checkWaitMs }),
  });
  onTestFinished(() => core.close());
  await core.setAgentsEnabled(true);
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });

  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const srcDir = await createSourceFolder();
  const [doc] = await addAndProcess(core, [await writeSourceFile(srcDir, "Log.md", REPORT)]);
  if (!doc) throw new Error("Document did not ingest.");
  await core.assignDocumentGroup(doc.id, folder.id);

  const pairings: Record<string, { id: string; name: string }> = {};
  for (const client of opts?.clients ?? ["claude-code"]) {
    const name = client === "codex" ? "Codex" : "Claude Code";
    const { pairing } = await core.connectAgent({
      name,
      client,
      folderIds: [folder.id],
      propose: true,
    });
    await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
    pairings[client] = pairing;
  }

  const mind = await core.createMind({ title: "Harbour brief", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(S1), note(S2), note(S3)]);
  await client.settled();

  const events: NoteTurnEvent[] = [];
  const checkEnds: OwnAiCheckEnd[] = [];
  core.on("agents.noteTurn", (ev) => events.push(ev));
  core.on("agents.ownCheck", (ev) => checkEnds.push(ev));

  return { core, dataDir, folder, mind, client, pairings, events, checkEnds };
}

describe("Whole-Note conversation Check lifecycle (#4138 boxes 3, 4, 5)", () => {
  beforeAll(buildAgentShim);

  // protects=check_this_note step tracks checking/checked without checkedBy for the same program, names checkedBy when another program ran the Check, and persists across reopen (#4138 box 3); fails_when=checkedBy is set for the same program, missing for a different checker, or lost on reopen
  it("records checking and checked steps for same and different checker programs and persists across reopen", async () => {
    const release = gate();
    const judged: string[] = [];
    let targetMindId = "";
    const adapter = makeRunner(async (agent, request) => {
      if (request.conversation) {
        let res = structured<AgentThisNoteCheck>(
          await agent.callTool({ name: "check_this_note", arguments: {} }),
        );
        while (res.status === "running") {
          res = structured<AgentThisNoteCheck>(
            await agent.callTool({ name: "check_this_note", arguments: {} }),
          );
        }
        return { kind: "finished", reply: "All checked." };
      }
      await judgeAllSentences(agent, targetMindId, judged, async () => {
        release.reached();
        await release.shut;
      });
      return { kind: "finished", reply: "Done." };
    });

    const { core, dataDir, mind, pairings, events } = await setupHarbour(adapter, {
      checkWaitMs: 30,
      clients: ["claude-code", "codex"],
    });
    targetMindId = mind.id;

    // 1. Different program: Codex starts via Check button; Claude Code joins via conversation.
    const codexId = pairings.codex?.id ?? "";
    const claudeId = pairings["claude-code"]?.id ?? "";
    await core.checkWithOwnAi(mind.id, codexId);
    await release.at;

    const started = await core.askInNote({
      mindId: mind.id,
      pairingId: claudeId,
      words: "Check this note.",
    });
    expect(started.kind).toBe("started");
    const convId = started.kind === "started" ? started.conversationId : "";

    await expect
      .poll(() =>
        events
          .filter((ev) => ev.state === "working")
          .some((ev) => {
            const step = checkStepOf(ev.steps);
            return step?.check?.state === "checking" && step.check.checkedBy === "Codex";
          }),
      )
      .toBe(true);

    release.open();
    await expect.poll(() => events.some((ev) => ev.state === "landed")).toBe(true);

    const landedEvent = events.find((ev) => ev.state === "landed");
    expect(checkStepOf(landedEvent?.steps ?? [])?.check).toEqual({
      state: "checked",
      checkedBy: "Codex",
    });

    // Persisted in SQLite and survives core close + reopen.
    const turnsBefore = await core.noteConversation(convId);
    expect(checkStepOf(turnsBefore[0]?.steps ?? [])?.check).toEqual({
      state: "checked",
      checkedBy: "Codex",
    });
    await core.close();

    const { core: reopened } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: adapter },
      { dataDir },
    );
    onTestFinished(() => reopened.close());
    const turnsAfter = await reopened.noteConversation(convId);
    expect(checkStepOf(turnsAfter[0]?.steps ?? [])?.check).toEqual({
      state: "checked",
      checkedBy: "Codex",
    });
  });

  // protects=same-program check omits checkedBy and unavailable check records unavailable state (#4138 box 3); fails_when=same-program step sets checkedBy or unavailable check is recorded as checked
  it("omits checkedBy when the same program checks and records unavailable when no program can run a background check", async () => {
    const judged: string[] = [];
    let targetMindId = "";
    let unavailable = false;
    const adapter = makeRunner(
      async (agent, request) => {
        if (request.conversation) {
          await agent.callTool({ name: "check_this_note", arguments: {} });
          return { kind: "finished", reply: "Handled." };
        }
        await judgeAllSentences(agent, targetMindId, judged);
        return { kind: "finished", reply: "Done." };
      },
      {
        status: async () => (unavailable ? { kind: "unsupported" } : { kind: "ready" }),
      },
    );

    const { core, mind, events } = await setupHarbour(adapter);
    targetMindId = mind.id;

    const first = await core.askInNote({ mindId: mind.id, words: "Check this note." });
    expect(first.kind).toBe("started");
    const convId = first.kind === "started" ? first.conversationId : "";
    await expect.poll(() => events.filter((ev) => ev.state === "landed").length).toBe(1);
    const firstTurn = (await core.noteConversation(convId))[0];
    expect(checkStepOf(firstTurn?.steps ?? [])?.check).toEqual({ state: "checked" });

    // Now background check becomes unsupported -> step records unavailable.
    unavailable = true;
    await core.askInNote({ mindId: mind.id, conversationId: convId, words: "Check again." });
    await expect.poll(() => events.filter((ev) => ev.state === "landed").length).toBe(2);
    const turns = await core.noteConversation(convId);
    expect(checkStepOf(turns[1]?.steps ?? [])?.check).toEqual({ state: "unavailable" });
    expect(checkStepOf(turns[1]?.steps ?? [])?.done).toBe(false);
  });

  // protects=asking again after a User edit between turns starts a new Check that judges ONLY the edited sentence and never re-judges unchanged sentences (#4138 box 4); fails_when=the edited sentence stays unchecked via stale checkAtSend or unchanged sentences are judged a second time
  it("judges only the edited sentence when a queued 'check again' runs after a User edit in between (#4138 box 4)", async () => {
    const turn1Hold = gate();
    const judgedPerRun: string[][] = [];
    let targetMindId = "";
    let convTurn = 0;

    const adapter = makeRunner(async (agent, request) => {
      if (request.conversation) {
        const turnNo = ++convTurn;
        await agent.callTool({ name: "check_this_note", arguments: {} });
        if (turnNo === 1) {
          turn1Hold.reached();
          await turn1Hold.shut;
        }
        return { kind: "finished", reply: `Turn ${turnNo} done.` };
      }
      const runJudged: string[] = [];
      judgedPerRun.push(runJudged);
      await judgeAllSentences(agent, targetMindId, runJudged);
      return { kind: "finished", reply: "Checked." };
    });

    const { core, mind, client, events, checkEnds } = await setupHarbour(adapter);
    targetMindId = mind.id;

    // Turn 1 starts and completes Check 1 (judging S1, S2, S3), then waits before replying.
    const start1 = await core.askInNote({ mindId: mind.id, words: "Check this note." });
    expect(start1.kind).toBe("started");
    const convId = start1.kind === "started" ? start1.conversationId : "";
    await turn1Hold.at;
    await expect.poll(() => checkEnds.length).toBe(1);
    expect(judgedPerRun).toHaveLength(1);
    expect(new Set(judgedPerRun[0])).toEqual(new Set([S1, S2, S3]));

    // User queues "check again" while Turn 1 is still open, AND edits S2 in the Note in between.
    await core.askInNote({ mindId: mind.id, conversationId: convId, words: "Check again." });
    editMind(client, (blocks) =>
      blocks.map((block) =>
        block.content?.[0]?.text === S2
          ? { ...block, content: [{ type: "text", text: S2_EDITED }] }
          : block,
      ),
    );
    await client.settled();

    // Release Turn 1 so Turn 2 runs and calls check_this_note.
    turn1Hold.open();
    await expect.poll(() => events.filter((ev) => ev.state === "landed").length).toBe(2);
    await expect.poll(() => checkEnds.length).toBe(2);

    // Check 2 judged ONLY the edited sentence S2_EDITED; S1 and S3 were never judged twice.
    expect(judgedPerRun).toHaveLength(2);
    expect(judgedPerRun[1]).toEqual([S2_EDITED]);
  });

  // protects=a queued 'check again' after a stopped or failed Check starts a fresh Check rather than returning the stale stopped/failed checkAtSend (#4138 box 4); fails_when=check_this_note returns the earlier stopped/failed Check instead of starting a new one
  it("starts a fresh Check when a queued 'check again' runs after a stopped or failed Check (#4138 box 4)", async () => {
    const check1Started = gate();
    const turn1Hold = gate();
    const judged: string[] = [];
    let targetMindId = "";
    let sealedRuns = 0;
    let convTurn = 0;
    const results: AgentThisNoteCheck[] = [];

    const adapter = makeRunner(async (agent, request) => {
      if (request.conversation) {
        const turnNo = ++convTurn;
        const res = structured<AgentThisNoteCheck>(
          await agent.callTool({ name: "check_this_note", arguments: {} }),
        );
        results.push(res);
        if (turnNo === 1) {
          turn1Hold.reached();
          await turn1Hold.shut;
        }
        return { kind: "finished", reply: `Turn ${turnNo}.` };
      }
      const runNo = ++sealedRuns;
      if (runNo === 1) {
        check1Started.reached();
        return { kind: "failed", reason: "offline" };
      }
      await judgeAllSentences(agent, targetMindId, judged);
      return { kind: "finished", reply: "Checked." };
    });

    const { core, mind, events } = await setupHarbour(adapter);
    targetMindId = mind.id;

    // Turn 1 triggers Check 1 which fails offline while Turn 1 is still active.
    const start1 = await core.askInNote({ mindId: mind.id, words: "Check this note." });
    expect(start1.kind).toBe("started");
    const convId = start1.kind === "started" ? start1.conversationId : "";
    await check1Started.at;
    await turn1Hold.at;
    expect(results[0]?.status).toBe("failed");

    // Queue Turn 2 while Turn 1 is still open, then release Turn 1.
    await core.askInNote({ mindId: mind.id, conversationId: convId, words: "Check again." });
    turn1Hold.open();
    await expect.poll(() => events.filter((ev) => ev.state === "landed").length).toBe(2);

    // Turn 2 started Check 2 and landed with all 3 sentences instead of replaying Turn 1's failure.
    expect(sealedRuns).toBe(2);
    expect(results[1]).toMatchObject({ status: "checked", counts: { canBeCited: 3 } });
    const turns = await core.noteConversation(convId);
    expect(checkStepOf(turns[0]?.steps ?? [])?.check).toMatchObject({
      state: "failed",
      problem: "offline",
    });
    expect(checkStepOf(turns[1]?.steps ?? [])?.check).toEqual({ state: "checked" });
  });

  // protects=when the reply ends while the Check still runs, the step stays checking and later settles live (and in SQLite) to checked or stopped from the Check itself (#4138 box 5); fails_when=the step is dropped or marked done/stopped when the reply ends early
  it("keeps the step checking after the reply ends early and settles it live to checked and stopped (#4138 box 5)", async () => {
    const releaseCheck1 = gate();
    const releaseCheck2 = gate();
    const judged: string[] = [];
    let targetMindId = "";
    let sealedRun = 0;

    const adapter = makeRunner(async (agent, request) => {
      if (request.conversation) {
        // Call check_this_note once (returns "running" after checkWaitMs), then reply immediately.
        const res = structured<AgentThisNoteCheck>(
          await agent.callTool({ name: "check_this_note", arguments: {} }),
        );
        expect(res.status).toBe("running");
        return { kind: "finished", reply: "Check started in the background." };
      }
      const runNo = ++sealedRun;
      if (runNo === 1) {
        await judgeAllSentences(agent, targetMindId, judged, async () => {
          releaseCheck1.reached();
          await releaseCheck1.shut;
        });
        return { kind: "finished", reply: "Done." };
      }
      // Run 2 waits until stopped by the User.
      releaseCheck2.reached();
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) resolve();
        else request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { kind: "finished", reply: "" };
    });

    const { core, dataDir, mind, client, events, checkEnds } = await setupHarbour(adapter, {
      checkWaitMs: 30,
    });
    targetMindId = mind.id;

    // 1. Reply finishes while Check 1 is still running -> step stays checking.
    const start1 = await core.askInNote({ mindId: mind.id, words: "Check this note." });
    expect(start1.kind).toBe("started");
    const convId = start1.kind === "started" ? start1.conversationId : "";
    await releaseCheck1.at;
    await expect
      .poll(() => events.filter((ev) => ev.state === "landed").length)
      .toBeGreaterThanOrEqual(1);

    const earlyEnd = events.find((ev) => ev.state === "landed");
    expect(checkStepOf(earlyEnd?.steps ?? [])?.check).toEqual({ state: "checking" });
    expect(checkStepOf(earlyEnd?.steps ?? [])?.going).toBe(true);
    expect(checkStepOf((await core.noteConversation(convId))[0]?.steps ?? [])?.check).toEqual({
      state: "checking",
    });

    // Release Check 1 -> step settles live to checked without reload.
    releaseCheck1.open();
    await expect.poll(() => checkEnds.length).toBe(1);
    await expect
      .poll(() =>
        events.some(
          (ev) => ev.state === "landed" && checkStepOf(ev.steps)?.check?.state === "checked",
        ),
      )
      .toBe(true);
    expect(checkStepOf((await core.noteConversation(convId))[0]?.steps ?? [])?.check).toEqual({
      state: "checked",
    });

    // 2. Edit Note so Check 2 has work; reply ends early, then User stops Check 2.
    editMind(client, (blocks) => [...blocks, note(S2_EDITED)]);
    await client.settled();
    await core.askInNote({ mindId: mind.id, conversationId: convId, words: "Check again." });
    await releaseCheck2.at;
    await expect
      .poll(async () => (await core.noteConversation(convId))[1]?.outcome === "landed")
      .toBe(true);
    expect(checkStepOf((await core.noteConversation(convId))[1]?.steps ?? [])?.check).toEqual({
      state: "checking",
    });

    core.stopOwnAiCheck(mind.id);
    await expect
      .poll(
        async () =>
          checkStepOf((await core.noteConversation(convId))[1]?.steps ?? [])?.check?.state,
      )
      .toBe("stopped");
    expect(checkStepOf((await core.noteConversation(convId))[1]?.steps ?? [])?.check).toMatchObject(
      {
        state: "stopped",
        problem: "user",
      },
    );

    // Survives reopen cleanly.
    await core.close();
    const { core: reopened } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: adapter },
      { dataDir },
    );
    onTestFinished(() => reopened.close());
    const reloaded = await reopened.noteConversation(convId);
    expect(checkStepOf(reloaded[0]?.steps ?? [])?.check).toEqual({ state: "checked" });
    expect(checkStepOf(reloaded[1]?.steps ?? [])?.check).toMatchObject({
      state: "stopped",
      problem: "user",
    });
  });

  // protects=when the conversation program fails while a button-started Check on another program continues, the step stays checking with that program's name and settles when the Check lands (#4138 box 5); fails_when=the step is marked failed when the conversation turn fails
  it("settles the step from a continuing button-started Check even when the conversation turn fails (#4138 box 5)", async () => {
    const releaseCheck = gate();
    const judged: string[] = [];
    let targetMindId = "";

    const adapter = makeRunner(async (agent, request) => {
      if (request.conversation) {
        await agent.callTool({ name: "check_this_note", arguments: {} });
        return { kind: "failed", reason: "offline" };
      }
      await judgeAllSentences(agent, targetMindId, judged, async () => {
        releaseCheck.reached();
        await releaseCheck.shut;
      });
      return { kind: "finished", reply: "Done." };
    });

    const { core, mind, pairings, events, checkEnds } = await setupHarbour(adapter, {
      checkWaitMs: 30,
      clients: ["claude-code", "codex"],
    });
    targetMindId = mind.id;

    // Codex starts the Check via the Check button.
    await core.checkWithOwnAi(mind.id, pairings.codex?.id);
    await releaseCheck.at;

    // Claude Code's conversation joins it, then fails offline while Codex keeps checking.
    const started = await core.askInNote({
      mindId: mind.id,
      pairingId: pairings["claude-code"]?.id,
      words: "Check this note.",
    });
    expect(started.kind).toBe("started");
    const convId = started.kind === "started" ? started.conversationId : "";

    await expect.poll(() => events.some((ev) => ev.state === "failed")).toBe(true);
    expect(checkStepOf((await core.noteConversation(convId))[0]?.steps ?? [])?.check).toEqual({
      state: "checking",
      checkedBy: "Codex",
    });

    releaseCheck.open();
    await expect.poll(() => checkEnds.length).toBe(1);
    await expect
      .poll(
        async () =>
          checkStepOf((await core.noteConversation(convId))[0]?.steps ?? [])?.check?.state,
      )
      .toBe("checked");
    expect(checkStepOf((await core.noteConversation(convId))[0]?.steps ?? [])?.check).toEqual({
      state: "checked",
      checkedBy: "Codex",
    });
  });

  // protects=closing IncarnaMind while a Check is still running after the reply ended settles the persisted check_this_note step to stopped on reopen (#4138 box 5); fails_when=the reopened turn stays stuck in checking forever
  it("settles a persisted still-checking step to stopped when IncarnaMind closes during the Check and reopens (#4138 box 5)", async () => {
    const checkRunning = gate();
    let targetMindId = "";

    const adapter = makeRunner(async (agent, request) => {
      if (request.conversation) {
        await agent.callTool({ name: "check_this_note", arguments: {} });
        return { kind: "finished", reply: "Checking now." };
      }
      checkRunning.reached();
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) resolve();
        else request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { kind: "finished", reply: "" };
    });

    const { core, dataDir, mind } = await setupHarbour(adapter, { checkWaitMs: 30 });
    targetMindId = mind.id;
    void targetMindId;

    const started = await core.askInNote({ mindId: mind.id, words: "Check this note." });
    expect(started.kind).toBe("started");
    const convId = started.kind === "started" ? started.conversationId : "";
    await checkRunning.at;
    await expect
      .poll(async () => (await core.noteConversation(convId))[0]?.outcome === "landed")
      .toBe(true);
    expect(checkStepOf((await core.noteConversation(convId))[0]?.steps ?? [])?.check).toEqual({
      state: "checking",
    });

    // Close IncarnaMind while the Check is still running.
    await core.close();

    // Reopen on the same dataDir -> startup recovery settles the step to stopped.
    const { core: reopened } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: adapter },
      { dataDir },
    );
    onTestFinished(() => reopened.close());
    const turns = await reopened.noteConversation(convId);
    const step = checkStepOf(turns[0]?.steps ?? []);
    expect(step?.check).toMatchObject({ state: "stopped", problem: "app-closed" });
    expect(step?.stopped).toBe(true);
    expect(step?.going).toBeUndefined();
  });
});
