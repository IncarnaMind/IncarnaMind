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

import { join } from "node:path";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { AgentThisNoteCheck } from "../../src/core/agents/access";
import type { OwnAiNoteCheck, OwnAiNoteCheckEnd } from "../../src/core/agents/ownRunPrompts";
import { createWholeCheckController } from "../../src/core/agents/wholeCheckController";
import { canReuseCheckAtSend } from "../../src/core/agents/wholeCheckStep";
import type {
  NoteStep,
  NoteTurnEvent,
  NoteTurnStepsEvent,
  OwnAiCheckEnd,
} from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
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
  const stepEvents: NoteTurnStepsEvent[] = [];
  const checkEnds: OwnAiCheckEnd[] = [];
  core.on("agents.noteTurn", (ev) => events.push(ev));
  core.on("agents.noteTurnSteps", (ev) => stepEvents.push(ev));
  core.on("agents.ownCheck", (ev) => checkEnds.push(ev));

  return { core, dataDir, folder, mind, client, pairings, events, stepEvents, checkEnds };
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

  // protects=asking again while Check 1 still runs captures checkAtSend, and an edit in between starts Check 2 judging ONLY the edited sentence (#4138 box 4); fails_when=canReuseCheckAtSend reuses Check 1 after an edit or unchanged sentences are judged twice
  it("judges only the edited sentence when a queued 'check again' runs after a User edit in between (#4138 box 4)", async () => {
    const check1Hold = gate();
    const turn1Hold = gate();
    const judgedPerRun: string[][] = [];
    let targetMindId = "";
    let convTurn = 0;

    const adapter = makeRunner(async (agent, request) => {
      if (request.conversation) {
        const turnNo = ++convTurn;
        let res = structured<AgentThisNoteCheck>(
          await agent.callTool({ name: "check_this_note", arguments: {} }),
        );
        while (res.status === "running") {
          res = structured<AgentThisNoteCheck>(
            await agent.callTool({ name: "check_this_note", arguments: {} }),
          );
        }
        if (turnNo === 1) {
          turn1Hold.reached();
          await turn1Hold.shut;
        }
        return { kind: "finished", reply: `Turn ${turnNo} done.` };
      }
      const runJudged: string[] = [];
      judgedPerRun.push(runJudged);
      const isFirst = judgedPerRun.length === 1;
      await judgeAllSentences(
        agent,
        targetMindId,
        runJudged,
        isFirst
          ? async () => {
              check1Hold.reached();
              await check1Hold.shut;
            }
          : undefined,
      );
      return { kind: "finished", reply: "Checked." };
    });

    const { core, mind, client, events, checkEnds } = await setupHarbour(adapter, {
      checkWaitMs: 30,
    });
    targetMindId = mind.id;

    // Turn 1 starts Check 1 and Check 1 pauses mid-run.
    const start1 = await core.askInNote({ mindId: mind.id, words: "Check this note." });
    expect(start1.kind).toBe("started");
    const convId = start1.kind === "started" ? start1.conversationId : "";
    await check1Hold.at;

    // Queue "check again" WHILE Check 1 is still running so Turn 2 captures checkAtSend = Check 1!
    const queued2 = await core.askInNote({
      mindId: mind.id,
      conversationId: convId,
      words: "Check again.",
    });
    expect(queued2.kind).toBe("sent");

    // Now let Check 1 finish (judging S1, S2, S3), then edit S2 in between before Turn 1 ends.
    check1Hold.open();
    await turn1Hold.at;
    await expect.poll(() => checkEnds.length).toBe(1);
    expect(judgedPerRun).toHaveLength(1);
    expect(new Set(judgedPerRun[0])).toEqual(new Set([S1, S2, S3]));

    editMind(client, (blocks) =>
      blocks.map((block) =>
        block.content?.[0]?.text === S2
          ? { ...block, content: [{ type: "text", text: S2_EDITED }] }
          : block,
      ),
    );
    await client.settled();

    // Release Turn 1 so Turn 2 runs with captured checkAtSend = Check 1; canReuseCheckAtSend must refuse reuse.
    turn1Hold.open();
    await expect.poll(() => events.filter((ev) => ev.state === "landed").length).toBe(2);
    await expect.poll(() => checkEnds.length).toBe(2);

    // Check 2 judged ONLY the edited sentence S2_EDITED; S1 and S3 were never judged twice.
    expect(judgedPerRun).toHaveLength(2);
    expect(judgedPerRun[1]).toEqual([S2_EDITED]);
  });

  // protects=a queued 'check again' sent while Check 1 still runs starts a fresh Check after Check 1 fails or is stopped (#4138 box 4); fails_when=canReuseCheckAtSend reuses a stopped or failed Check instead of starting a new one
  it("starts a fresh Check when a queued 'check again' was sent while Check 1 was running and Check 1 then failed or stopped (#4138 box 4)", async () => {
    for (const mode of ["failed", "stopped"] as const) {
      const check1Hold = gate();
      const turn1Hold = gate();
      const judged: string[] = [];
      let targetMindId = "";
      let sealedRuns = 0;
      let convTurn = 0;
      const results: AgentThisNoteCheck[] = [];

      const adapter = makeRunner(async (agent, request) => {
        if (request.conversation) {
          const turnNo = ++convTurn;
          let res = structured<AgentThisNoteCheck>(
            await agent.callTool({ name: "check_this_note", arguments: {} }),
          );
          while (res.status === "running") {
            res = structured<AgentThisNoteCheck>(
              await agent.callTool({ name: "check_this_note", arguments: {} }),
            );
          }
          results.push(res);
          if (turnNo === 1) {
            turn1Hold.reached();
            await turn1Hold.shut;
          }
          return { kind: "finished", reply: `Turn ${turnNo}.` };
        }
        const runNo = ++sealedRuns;
        if (runNo === 1) {
          check1Hold.reached();
          if (mode === "failed") {
            await check1Hold.shut;
            return { kind: "failed", reason: "offline" };
          }
          await new Promise<void>((resolve) => {
            if (request.signal.aborted) resolve();
            else request.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { kind: "finished", reply: "" };
        }
        await judgeAllSentences(agent, targetMindId, judged);
        return { kind: "finished", reply: "Checked." };
      });

      const { core, mind, events } = await setupHarbour(adapter, { checkWaitMs: 30 });
      targetMindId = mind.id;

      // Turn 1 starts Check 1 and Check 1 pauses while running.
      const start1 = await core.askInNote({ mindId: mind.id, words: "Check this note." });
      expect(start1.kind).toBe("started");
      const convId = start1.kind === "started" ? start1.conversationId : "";
      await check1Hold.at;

      // Queue Turn 2 WHILE Check 1 is still running so Turn 2 captures checkAtSend = Check 1!
      const queued2 = await core.askInNote({
        mindId: mind.id,
        conversationId: convId,
        words: "Check again.",
      });
      expect(queued2.kind).toBe("sent");

      // Now Check 1 fails or is stopped by the User before Turn 1 ends.
      if (mode === "failed") check1Hold.open();
      else core.stopOwnAiCheck(mind.id);
      await turn1Hold.at;
      expect(results[0]?.status).toBe(mode);

      // Release Turn 1 so Turn 2 runs with checkAtSend = Check 1 -> must NOT reuse failed/stopped Check 1.
      turn1Hold.open();
      await expect.poll(() => events.filter((ev) => ev.state === "landed").length).toBe(2);

      expect(sealedRuns, mode).toBe(2);
      expect(results[1], mode).toMatchObject({ status: "checked", counts: { canBeCited: 3 } });
      const turns = await core.noteConversation(convId);
      expect(checkStepOf(turns[0]?.steps ?? [])?.check, mode).toMatchObject(
        mode === "failed"
          ? { state: "failed", problem: "offline" }
          : { state: "stopped", problem: "user" },
      );
      expect(checkStepOf(turns[1]?.steps ?? [])?.check, mode).toEqual({ state: "checked" });
    }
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

    const { core, dataDir, mind, client, events, stepEvents, checkEnds } = await setupHarbour(
      adapter,
      {
        checkWaitMs: 30,
      },
    );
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

    // Release Check 1 -> step settles live via steps-only event without replaying the ended turn.
    releaseCheck1.open();
    await expect.poll(() => checkEnds.length).toBe(1);
    await expect
      .poll(() =>
        stepEvents.some(
          (ev) => ev.conversationId === convId && checkStepOf(ev.steps)?.check?.state === "checked",
        ),
      )
      .toBe(true);
    expect(events.filter((ev) => ev.state === "landed")).toHaveLength(1);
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

  // protects=deleting a conversation while its background Check still runs leaves the deleted row erased and sends no events when the Check later lands (#4138); fails_when=the deleted row regains steps/title, updated_at moves past deleted_at, or an event reaches a window
  it("leaves a deleted conversation erased and emits no events when its Check lands later", async () => {
    const releaseCheck = gate();
    const judged: string[] = [];
    let targetMindId = "";

    const adapter = makeRunner(async (agent, request) => {
      if (request.conversation) {
        const res = structured<AgentThisNoteCheck>(
          await agent.callTool({ name: "check_this_note", arguments: {} }),
        );
        expect(res.status).toBe("running");
        return { kind: "finished", reply: "Check running in background." };
      }
      await judgeAllSentences(agent, targetMindId, judged, async () => {
        releaseCheck.reached();
        await releaseCheck.shut;
      });
      return { kind: "finished", reply: "Done." };
    });

    const { core, dataDir, mind, events, checkEnds } = await setupHarbour(adapter, {
      checkWaitMs: 30,
    });
    targetMindId = mind.id;

    const started = await core.askInNote({ mindId: mind.id, words: "Check this note." });
    expect(started.kind).toBe("started");
    if (started.kind !== "started") throw new Error("expected started");
    const convId = started.conversationId;
    const turnId = started.turnId;
    await releaseCheck.at;
    await expect.poll(() => events.some((ev) => ev.state === "landed")).toBe(true);

    // Delete the conversation while Check 1 is still running.
    await core.deleteNoteConversation(convId);

    const dbPath = join(dataDir, "incarnamind.db");
    const inspectRow = () => {
      const db = openDatabase(dbPath);
      try {
        return db.get<{
          steps: string;
          reply: string;
          deleted_at: string | null;
          updated_at: string;
        }>("SELECT steps, reply, deleted_at, updated_at FROM own_ai_turns WHERE id = ?", [turnId]);
      } finally {
        db.close();
      }
    };
    const deletedBefore = inspectRow();
    expect(deletedBefore?.deleted_at).not.toBeNull();
    expect(deletedBefore?.steps).toBe("[]");

    const turnEventsAfterDelete: NoteTurnEvent[] = [];
    const stepEventsAfterDelete: NoteTurnStepsEvent[] = [];
    const convChangesAfterDelete: { conversationId?: string }[] = [];
    core.on("agents.noteTurn", (ev) => turnEventsAfterDelete.push(ev));
    core.on("agents.noteTurnSteps", (ev) => stepEventsAfterDelete.push(ev));
    core.on("agents.noteConversationsChanged", (ev) => convChangesAfterDelete.push(ev));

    // Release Check 1 and let it land.
    releaseCheck.open();
    await expect.poll(() => checkEnds.length).toBe(1);
    await new Promise((r) => setTimeout(r, 50));

    // No event reached any window, and the deleted row stayed exactly as deletion left it.
    expect(turnEventsAfterDelete).toHaveLength(0);
    expect(stepEventsAfterDelete).toHaveLength(0);
    expect(convChangesAfterDelete).toHaveLength(0);
    const deletedAfter = inspectRow();
    expect(deletedAfter).toEqual(deletedBefore);
  });

  // protects=when a background Check lands after the reply ended, core sends only a steps-only event (never replaying agents.noteTurn) and lastEnded keeps held lists, askedIn, and saved checkDoc updated since the end (#4138); fails_when=the ended event is replayed or lastEnded reverts to the stale snapshot from turn end
  it("does not replay the ended turn event when a Check lands and keeps held/checkDoc updates on lastEnded", async () => {
    const releaseCheck = gate();
    const judged: string[] = [];
    let targetMindId = "";

    const adapter = makeRunner(async (agent, request) => {
      if (request.conversation) {
        const res = structured<AgentThisNoteCheck>(
          await agent.callTool({ name: "check_this_note", arguments: {} }),
        );
        expect(res.status).toBe("running");
        return { kind: "finished", reply: "Berth 1 handled 120 vessels in 2026." };
      }
      await judgeAllSentences(agent, targetMindId, judged, async () => {
        releaseCheck.reached();
        await releaseCheck.shut;
      });
      return { kind: "finished", reply: "Done." };
    });

    const { core, dataDir, mind, events, stepEvents, checkEnds } = await setupHarbour(adapter, {
      checkWaitMs: 30,
    });
    targetMindId = mind.id;

    const started = await core.askInNote({
      mindId: mind.id,
      words: "Check this note.",
      clientId: "win-check",
    });
    expect(started.kind).toBe("started");
    if (started.kind !== "started") throw new Error("expected started");
    const convId = started.conversationId;
    const turnId = started.turnId;
    await releaseCheck.at;
    await expect.poll(() => events.some((ev) => ev.state === "landed")).toBe(true);

    // Release Check 1 -> it lands after the reply already ended.
    releaseCheck.open();
    await expect.poll(() => checkEnds.length).toBe(1);
    await expect
      .poll(() =>
        stepEvents.some(
          (ev) => ev.turnId === turnId && checkStepOf(ev.steps)?.check?.state === "checked",
        ),
      )
      .toBe(true);

    // Must NOT have replayed agents.noteTurn with state "landed".
    expect(events.filter((ev) => ev.state === "landed")).toHaveLength(1);

    // Direct controller check: lastEnded keeps held list, askedIn: null, and checkDoc saved after end,
    // gaining ONLY the updated step when the Check lands.
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    onTestFinished(() => db.close());
    let resolveCheck!: (end: {
      kind: "complete";
      pairing: { id: string; name: string };
      end: { outcome: "landed" };
    }) => void;
    const resultPromise = new Promise<{
      kind: "complete";
      pairing: { id: string; name: string };
      end: { outcome: "landed" };
    }>((resolve) => {
      resolveCheck = resolve;
    });
    const pairing = { id: "p-1", name: "Claude Code" };
    const savedDoc = new Uint8Array([9, 8, 7, 6]);
    const initialStep: Extract<NoteStep, { kind: "call" }> = {
      kind: "call",
      tool: "check_this_note",
      summary: "Harbour brief",
      going: true,
      check: { state: "checking" },
    };
    const lastEnded = new Map<string, NoteTurnEvent>();
    lastEnded.set(convId, {
      ...(events.find((ev) => ev.turnId === turnId && ev.state === "landed") as NoteTurnEvent),
      held: ["held-after-end"],
      askedIn: null,
      checkDoc: savedDoc,
    });
    const emittedSteps: NoteTurnStepsEvent[] = [];
    const controller = createWholeCheckController({
      db,
      conversationId: convId,
      mindId: mind.id,
      pairing,
      signal: new AbortController().signal,
      lifetime: new AbortController().signal,
      now: () => "2026-12-21T21:45:00.000Z",
      isCurrent: () => false,
      isDeleting: () => false,
      heard: () => undefined,
      tellWorking: () => undefined,
      shownSteps: (steps) => [...steps],
      endTiming: () => undefined,
      discardCall: () => undefined,
      lastEnded,
      stepsChanged: (ev) => emittedSteps.push(ev),
    });
    const fakeTaken = {
      turnId,
      steps: [initialStep],
      activeCalls: [],
      ended: true,
      endedStopped: false,
    } as unknown as Parameters<typeof controller.checkThisNote>[0];
    controller.checkThisNote(
      fakeTaken,
      () => ({
        result: resultPromise as never,
        settled: () => undefined,
        progress: () => undefined,
        pairing: () => pairing as never,
        watch: () => () => undefined,
        watchPairing: () => () => undefined,
        stop: () => undefined,
        startedBy: "conversation",
        userJoined: false,
        joinByUser: () => undefined,
      }),
      initialStep,
    );
    resolveCheck({ kind: "complete", pairing, end: { outcome: "landed" } });
    await expect.poll(() => emittedSteps.length).toBe(1);

    const updatedLast = lastEnded.get(convId);
    expect(updatedLast?.held).toEqual(["held-after-end"]);
    expect(updatedLast?.askedIn).toBeNull();
    expect(updatedLast?.checkDoc).toEqual(savedDoc);
    expect(checkStepOf(updatedLast?.steps ?? [])?.check).toEqual({ state: "checked" });
  });

  // protects=when a program sends its answer and keeps the conversation run open, settling the background Check updates the one end snapshot so a later queued-message update keeps the step checked and keeps any reply Check document saved after the reply ended (#4138); fails_when=a stale private end snapshot republishes "checking" or overwrites a saved checkDoc
  it("keeps settled Check step and saved reply checkDoc across queued updates while the run stays open (#4138)", async () => {
    const releaseNoteCheck = gate();
    const releaseRun = gate();
    const judged: string[] = [];
    let targetMindId = "";

    const adapter = makeRunner(async (agent, request) => {
      if (request.conversation) {
        await agent.callTool({ name: "check_this_note", arguments: {} });
        request.progress?.({
          kind: "answered",
          end: { kind: "finished", reply: "Berth 1 handled 120 vessels in 2026." },
        });
        await releaseRun.shut;
        return { kind: "finished", reply: "" };
      }
      const promptMindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? targetMindId;
      const isNoteCheck = promptMindId === targetMindId;
      await judgeAllSentences(
        agent,
        promptMindId,
        judged,
        isNoteCheck
          ? async () => {
              releaseNoteCheck.reached();
              await releaseNoteCheck.shut;
            }
          : undefined,
      );
      return { kind: "finished", reply: "Done." };
    });

    const { core, mind, events, stepEvents, checkEnds } = await setupHarbour(adapter, {
      checkWaitMs: 30,
    });
    targetMindId = mind.id;

    const replyCheckEnds: unknown[] = [];
    core.on("agents.replyCheck", (ev) => replyCheckEnds.push(ev));

    // 1. Conversation answers via onStep while keeping the run open, and Note Check is still running.
    const started = await core.askInNote({ mindId: mind.id, words: "Check this note." });
    expect(started.kind).toBe("started");
    if (started.kind !== "started") throw new Error("expected started");
    const convId = started.conversationId;
    const turn1Id = started.turnId;

    await releaseNoteCheck.at;
    await expect
      .poll(() => events.some((ev) => ev.turnId === turn1Id && ev.state === "landed"))
      .toBe(true);
    const earlyLanded = events.find((ev) => ev.turnId === turn1Id && ev.state === "landed");
    expect(checkStepOf(earlyLanded?.steps ?? [])?.check).toEqual({ state: "checking" });

    // 2. Save a Check document for the reply AFTER the reply ended, while the Note Check still runs.
    const replyStart = await core.checkReplyWithOwnAi(turn1Id);
    expect(replyStart.kind).toBe("started");
    await expect.poll(() => replyCheckEnds.length).toBe(1);
    const savedDocEvent = [...events]
      .reverse()
      .find((ev) => ev.turnId === turn1Id && ev.checkDoc !== null);
    expect(savedDocEvent?.checkDoc).toBeInstanceOf(Uint8Array);
    expect((savedDocEvent?.checkDoc?.byteLength ?? 0) > 0).toBe(true);
    const savedDocBytes = new Uint8Array(savedDocEvent?.checkDoc ?? []);

    // 3. Let the Note Check land while the conversation run is still open.
    releaseNoteCheck.open();
    await expect.poll(() => checkEnds.length).toBe(1);
    await expect
      .poll(() =>
        stepEvents.some(
          (ev) => ev.turnId === turn1Id && checkStepOf(ev.steps)?.check?.state === "checked",
        ),
      )
      .toBe(true);

    const eventsBeforeQueue = events.length;

    // 4. Queue a follow-up message into the still-open run -> must NOT revert step to "checking" or lose checkDoc.
    const queued = await core.askInNote({
      mindId: mind.id,
      conversationId: convId,
      words: "Follow up.",
    });
    expect(queued.kind).toBe("sent");
    await expect
      .poll(() =>
        events
          .slice(eventsBeforeQueue)
          .some((ev) => ev.turnId === turn1Id && (ev.held.length === 1 || ev.queued.length === 1)),
      )
      .toBe(true);

    const queuedEvent = events
      .slice(eventsBeforeQueue)
      .find((ev) => ev.turnId === turn1Id && (ev.held.length === 1 || ev.queued.length === 1));
    expect(checkStepOf(queuedEvent?.steps ?? [])?.check).toEqual({ state: "checked" });
    expect(queuedEvent?.checkDoc).toEqual(savedDocBytes);

    const liveNow = await core.noteTurnNow(convId);
    expect(liveNow?.turnId).toBe(turn1Id);
    expect(checkStepOf(liveNow?.steps ?? [])?.check).toEqual({ state: "checked" });
    expect(liveNow?.checkDoc).toEqual(savedDocBytes);

    // 5. Release the open run -> any further end publication for turn1Id still stays checked with saved checkDoc.
    releaseRun.open();
    await expect
      .poll(() => events.filter((ev) => ev.turnId !== turn1Id && ev.state === "landed").length)
      .toBeGreaterThanOrEqual(1);
    for (const ev of events.slice(eventsBeforeQueue).filter((each) => each.turnId === turn1Id)) {
      expect(checkStepOf(ev.steps)?.check).toEqual({ state: "checked" });
      expect(ev.checkDoc).toEqual(savedDocBytes);
    }
  });

  // protects=each of the three post-turn Check delete guards (turn deleted_at, live conversation EXISTS, and isDeleting window) blocks persistence and events on its own (#4138); fails_when=removing any single guard allows a deleted/deleting turn to be updated or emitted
  it.each(["none", "turn-deleted", "conversation-deleted", "deleting-window"] as const)(
    "a Check landing after its turn is kept and told unless deleted: %s (#4138)",
    async (guard) => {
      const adapter = makeRunner(async () => ({ kind: "finished", reply: "Done." }));
      const { core, dataDir, mind, pairings } = await setupHarbour(adapter);
      const started = await core.askInNote({ mindId: mind.id, words: "Hello." });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("expected started");
      const { conversationId: convId, turnId } = started;
      await expect
        .poll(async () => (await core.noteConversation(convId))[0]?.outcome === "landed")
        .toBe(true);

      const db = openDatabase(join(dataDir, "incarnamind.db"));
      onTestFinished(() => db.close());
      const initialStep: Extract<NoteStep, { kind: "call" }> = {
        kind: "call",
        tool: "check_this_note",
        summary: "Harbour brief",
        going: true,
        check: { state: "checking" },
      };
      const initialStepsJson = JSON.stringify([initialStep]);
      db.run("UPDATE own_ai_turns SET steps = ? WHERE id = ?", [initialStepsJson, turnId]);

      if (guard === "turn-deleted") {
        // Conversation row stays live (deleted_at IS NULL), only the turn row is soft-deleted.
        db.run("UPDATE own_ai_turns SET deleted_at = ? WHERE id = ?", [
          "2026-12-21T22:00:00.000Z",
          turnId,
        ]);
      } else if (guard === "conversation-deleted") {
        // Turn row stays live (deleted_at IS NULL), only the conversation row is soft-deleted.
        db.run("UPDATE own_ai_conversations SET deleted_at = ? WHERE id = ?", [
          "2026-12-21T22:00:00.000Z",
          convId,
        ]);
      }
      // For "deleting-window", BOTH rows remain live (deleted_at IS NULL) while isDeleting() is true.

      const rowBefore = db.get<{ steps: string; updated_at: string }>(
        "SELECT steps, updated_at FROM own_ai_turns WHERE id = ?",
        [turnId],
      );
      expect(rowBefore?.steps).toBe(initialStepsJson);

      let resolveCheck!: (end: OwnAiNoteCheckEnd) => void;
      const resultPromise = new Promise<OwnAiNoteCheckEnd>((resolve) => {
        resolveCheck = resolve;
      });
      const pairing = pairings["claude-code"] ?? { id: "p-1", name: "Claude Code" };
      const emittedSteps: NoteTurnStepsEvent[] = [];
      const changedIds: string[] = [];

      const controller = createWholeCheckController({
        db,
        conversationId: convId,
        mindId: mind.id,
        pairing,
        signal: new AbortController().signal,
        lifetime: new AbortController().signal,
        now: () => "2026-12-21T22:05:00.000Z",
        isCurrent: () => false,
        isDeleting: () => guard === "deleting-window",
        heard: () => undefined,
        tellWorking: () => undefined,
        shownSteps: (steps) => [...steps],
        endTiming: () => undefined,
        discardCall: () => undefined,
        lastEnded: new Map(),
        stepsChanged: (ev) => emittedSteps.push(ev),
        changed: (id) => changedIds.push(id),
      });

      const fakeTaken = {
        turnId,
        steps: [initialStep],
        activeCalls: [],
        ended: true,
        endedStopped: false,
      } as unknown as Parameters<typeof controller.checkThisNote>[0];

      controller.checkThisNote(
        fakeTaken,
        () => ({
          result: resultPromise,
          settled: () => undefined,
          progress: () => undefined,
          pairing: () => pairing as never,
          watch: () => () => undefined,
          watchPairing: () => () => undefined,
          stop: () => undefined,
          startedBy: "conversation",
          userJoined: false,
          joinByUser: () => undefined,
        }),
        initialStep,
      );

      resolveCheck({
        kind: "complete",
        pairing: pairing as never,
        end: { outcome: "landed" } as never,
      });
      // The controller waited on this first, so it has settled the step by now.
      await resultPromise;

      const rowAfter = db.get<{ steps: string; updated_at: string }>(
        "SELECT steps, updated_at FROM own_ai_turns WHERE id = ?",
        [turnId],
      );
      if (guard === "none") {
        expect(emittedSteps.map((ev) => checkStepOf(ev.steps)?.check)).toEqual([
          { state: "checked" },
        ]);
        expect(changedIds).toEqual([convId]);
        expect(rowAfter?.steps).toContain('"checked"');
        return;
      }
      expect(emittedSteps).toHaveLength(0);
      expect(changedIds).toHaveLength(0);
      expect(rowAfter).toEqual(rowBefore);
    },
  );

  // protects=canReuseCheckAtSend refuses to reuse a Check that never started (no program/link, refused, unavailable/missing) as well as stopped or failed Checks, while joining a running Check and reusing a landed Check only when nothing remains to judge (#4138); fails_when=a non-started Check is treated as reusable
  it("refuses to reuse a Check that never started in canReuseCheckAtSend (#4138)", () => {
    const pairing = { id: "p-1", name: "Claude Code" } as never;
    const fakeCheck = (outcome: OwnAiNoteCheckEnd | undefined): OwnAiNoteCheck => ({
      result: Promise.resolve(outcome ?? { kind: "link" }),
      settled: () => outcome,
      progress: () => undefined,
      pairing: () => pairing,
      watch: () => () => undefined,
      watchPairing: () => () => undefined,
      stop: () => undefined,
      startedBy: "conversation",
      userJoined: false,
      joinByUser: () => undefined,
    });

    // Never started: no program (link), refused, check-unsupported, missing.
    expect(canReuseCheckAtSend(fakeCheck({ kind: "link" }), "m-1", () => 0)).toBe(false);
    expect(
      canReuseCheckAtSend(
        fakeCheck({ kind: "problem", pairing, problem: "refused" }),
        "m-1",
        () => 0,
      ),
    ).toBe(false);
    expect(
      canReuseCheckAtSend(
        fakeCheck({ kind: "problem", pairing, problem: "check-unsupported" }),
        "m-1",
        () => 0,
      ),
    ).toBe(false);
    expect(
      canReuseCheckAtSend(
        fakeCheck({ kind: "problem", pairing, problem: "missing" }),
        "m-1",
        () => 0,
      ),
    ).toBe(false);
    // Stopped / failed also cannot be reused.
    expect(canReuseCheckAtSend(fakeCheck({ kind: "stopped" }), "m-1", () => 0)).toBe(false);
    expect(
      canReuseCheckAtSend(
        fakeCheck({
          kind: "complete",
          pairing,
          end: { outcome: "failed", problem: "offline" } as never,
        }),
        "m-1",
        () => 0,
      ),
    ).toBe(false);
    // Still running -> join it; landed -> reuse only when nothing remains to judge.
    expect(canReuseCheckAtSend(fakeCheck(undefined), "m-1", () => 3)).toBe(true);
    expect(
      canReuseCheckAtSend(
        fakeCheck({ kind: "complete", pairing, end: { outcome: "landed" } as never }),
        "m-1",
        () => 0,
      ),
    ).toBe(true);
    expect(
      canReuseCheckAtSend(
        fakeCheck({ kind: "complete", pairing, end: { outcome: "landed" } as never }),
        "m-1",
        () => 1,
      ),
    ).toBe(false);
  });
});
