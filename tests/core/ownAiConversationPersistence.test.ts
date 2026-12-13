import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiClient, OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { decideOwnAiPreflight } from "../../src/core/agents/ownAiPreflight";
import { dispatchNarrowOwnAiCheck } from "../../src/core/answers/checks/checkAnywayPolicy";
import { type AgentPairing, ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { DATABASE_FILE } from "../../src/core/core";
import { migrate, openDatabase } from "../../src/core/storage";
import { migrations } from "../../src/core/storage/migrations";
import { translate } from "../../src/shared/i18n";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

function gate() {
  let open = () => {};
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  let reached = () => {};
  const at = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return { shut, open: () => open(), at, reached: () => reached() };
}

function makeRunner(
  act: (request: RunRequest) => Promise<RunEnd>,
  status: (client: OwnAiClient) => Promise<OwnAiStatus> = async () => ({ kind: "ready" }),
  installed: (client: OwnAiClient) => Promise<boolean> = async () => true,
) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed,
    status,
    choosesModes: (client) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      runs.push(request);
      request.started?.();
      return act(request);
    },
  };
  return { adapter, runs };
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function setup(ownAi: OwnAiRunner) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, { ownAi });
  const close = () => core.close();
  cleanups.push(async () => close());
  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  // A Check with no Document to check against starts nothing (#4244).
  const [log] = await addAndProcess(core, [
    await writeSourceFile(await createSourceFolder(), "Harbour log.md", "Berth 2 reopened.\n"),
  ]);
  if (log) await core.assignDocumentGroup(log.id, folder.id);
  const claude = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const codex = await core.connectAgent({
    name: "Codex",
    client: "codex",
    folderIds: [folder.id],
    propose: true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const noteA = await core.createMind({ title: "Harbour report", folderId: folder.id });
  const noteB = await core.createMind({ title: "Ferry schedule", folderId: folder.id });
  const noteC = await core.createMind({ title: "Dock notes", folderId: folder.id });
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const reopen = (nextRunner: OwnAiRunner = ownAi) => {
    core.close();
    const reopened = startCore(dataDir, { ownAi: nextRunner });
    cleanups.push(async () => reopened.close());
    return reopened;
  };
  return {
    dataDir,
    core,
    claude: claude.pairing,
    codex: codex.pairing,
    noteA,
    noteB,
    noteC,
    events,
    reopen,
  };
}

describe("own-AI note conversation state lives in the core", () => {
  it("saves blank-conversation request and queued follow-up before preflight, marks both Not sent with problem on sign-in failure, and survives restart", async () => {
    const checks = gate();
    const run = makeRunner(
      async () => ({ kind: "finished", reply: "Never runs." }),
      async () => {
        checks.reached();
        await checks.shut;
        return { kind: "signed-out" };
      },
    );
    const { core, claude, noteA, reopen } = await setup(run.adapter);

    const firstAsk = core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: null,
      words: "First request while signed out",
    });
    await checks.at;

    const runningBeforeReturn = await core.noteRunningTurns();
    expect(runningBeforeReturn).toHaveLength(1);
    const convId = runningBeforeReturn[0]?.conversationId ?? "";
    expect(convId).not.toBe("");

    const secondStart = await core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: convId,
      intoRunning: true,
      words: "Queued follow-up while sign-in is pending",
    });
    expect(secondStart).toMatchObject({ kind: "sent", conversationId: convId });

    const beforeResolve = await core.noteConversation(convId);
    expect(beforeResolve.map((t) => [t.request, t.outcome])).toEqual([
      ["First request while signed out", "working"],
      ["Queued follow-up while sign-in is pending", "held"],
    ]);

    checks.open();
    const firstResult = await firstAsk;
    expect(firstResult).toMatchObject({
      kind: "problem",
      problem: "signed-out",
      conversationId: convId,
    });

    const afterFail = await core.noteConversation(convId);
    expect(afterFail.map((t) => [t.request, t.outcome, t.problem])).toEqual([
      ["First request while signed out", "unsent", "signed-out"],
      ["Queued follow-up while sign-in is pending", "unsent", null],
    ]);
    expect(afterFail[0]?.client).toBe("claude-code");
    expect(afterFail[0]?.agent).toBe("Claude Code");

    const restarted = reopen();
    const afterRestart = await restarted.noteConversation(convId);
    expect(afterRestart.map((t) => [t.request, t.outcome, t.problem])).toEqual([
      ["First request while signed out", "unsent", "signed-out"],
      ["Queued follow-up while sign-in is pending", "unsent", null],
    ]);
    expect(afterRestart[0]?.client).toBe("claude-code");
    expect(afterRestart[0]?.agent).toBe("Claude Code");
  });

  it("keeps blank conversation B's preflight-failed turns separate from stored conversation A on the same pairing", async () => {
    let status: OwnAiStatus = { kind: "ready" };
    const checks = gate();
    const run = makeRunner(
      async () => ({ kind: "finished", reply: "Answer in A." }),
      async () => {
        if (status.kind === "signed-out") {
          checks.reached();
          await checks.shut;
        }
        return status;
      },
    );
    run.adapter.preflightFresh = async () => status.kind === "ready";
    const { core, claude, noteA, events, reopen } = await setup(run.adapter);

    const startA = await core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: null,
      words: "Question in A",
    });
    expect(startA.kind).toBe("started");
    const convA = startA.kind === "started" ? startA.conversationId : "";
    await expect
      .poll(() => events.some((e) => e.conversationId === convA && e.state === "landed"))
      .toBe(true);

    status = { kind: "signed-out" };
    const askB1 = core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: null,
      words: "First in B",
    });
    await checks.at;
    const convB =
      (await core.noteRunningTurns()).find((e) => e.conversationId !== convA)?.conversationId ?? "";
    expect(convB).not.toBe("");
    expect(convB).not.toBe(convA);

    const askB2 = await core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: convB,
      intoRunning: true,
      words: "Follow-up in B",
    });
    expect(askB2).toMatchObject({ kind: "sent", conversationId: convB });
    checks.open();
    await expect(askB1).resolves.toMatchObject({ kind: "problem", conversationId: convB });

    expect((await core.noteConversation(convA)).map((t) => [t.request, t.outcome])).toEqual([
      ["Question in A", "landed"],
    ]);
    expect(
      (await core.noteConversation(convB)).map((t) => [t.request, t.outcome, t.problem]),
    ).toEqual([
      ["First in B", "unsent", "signed-out"],
      ["Follow-up in B", "unsent", null],
    ]);

    const restarted = reopen();
    expect((await restarted.noteConversation(convA)).map((t) => t.request)).toEqual([
      "Question in A",
    ]);
    expect((await restarted.noteConversation(convB)).map((t) => [t.request, t.outcome])).toEqual([
      ["First in B", "unsent"],
      ["Follow-up in B", "unsent"],
    ]);
  });

  it("persists usage-limit details (program, key/plan, resetsAt) and queued unsent turn across restart", async () => {
    const step = gate();
    const resetsAt = "2026-12-06T03:09:00.000Z";
    const run = makeRunner(async () => {
      step.reached();
      await step.shut;
      return {
        kind: "failed",
        reason: "plan-limit",
        limit: { kind: "key", resetsAt },
      };
    });
    const { core, claude, noteA, events, reopen } = await setup(run.adapter);

    const started = await core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: null,
      words: "Summarise harbour report",
    });
    expect(started.kind).toBe("started");
    const convId = started.kind === "started" ? started.conversationId : "";
    await step.at;
    await core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: convId,
      intoRunning: true,
      words: "Add a short title",
    });
    step.open();
    await expect
      .poll(() => events.some((e) => e.conversationId === convId && e.state === "failed"))
      .toBe(true);

    const liveTurns = await core.noteConversation(convId);
    expect(liveTurns.map((t) => [t.request, t.outcome, t.problem])).toEqual([
      ["Summarise harbour report", "failed", "plan-limit"],
      ["Add a short title", "unsent", null],
    ]);
    expect(liveTurns[0]?.limit).toEqual({ kind: "key", resetsAt });
    expect(liveTurns[0]?.agent).toBe("Claude Code");
    expect(liveTurns[0]?.client).toBe("claude-code");

    const restarted = reopen();
    const storedTurns = await restarted.noteConversation(convId);
    expect(storedTurns.map((t) => [t.request, t.outcome, t.problem])).toEqual([
      ["Summarise harbour report", "failed", "plan-limit"],
      ["Add a short title", "unsent", null],
    ]);
    expect(storedTurns[0]?.limit).toEqual({ kind: "key", resetsAt });
    expect(storedTurns[0]?.agent).toBe("Claude Code");
    expect(storedTurns[0]?.client).toBe("claude-code");
  });

  it("tracks unseen finished turns per Note across pairings, survives restart, and clears when marked seen", async () => {
    const run = makeRunner(async (request) => ({
      kind: "finished",
      reply: `Reply from ${request.client}`,
    }));
    const { dataDir, core, claude, codex, noteA, noteB, events, reopen } = await setup(run.adapter);

    const startA = await core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: null,
      words: "Check harbour report",
    });
    const convA = startA.kind === "started" ? startA.conversationId : "";
    const startB = await core.askInNote({
      mindId: noteB.id,
      pairingId: codex.id,
      conversationId: null,
      words: "Check ferry schedule",
    });
    const convB = startB.kind === "started" ? startB.conversationId : "";
    await expect.poll(() => events.filter((e) => e.state === "landed").length).toBe(2);

    const unseenLive = await core.noteUnseenTurns();
    expect(unseenLive).toHaveLength(2);
    expect(
      unseenLive.map((u) => [u.mindId, u.conversationId, u.pairingId, u.reply]).sort(),
    ).toEqual(
      [
        [noteA.id, convA, claude.id, "Reply from claude-code"],
        [noteB.id, convB, codex.id, "Reply from codex"],
      ].sort(),
    );

    const restarted = reopen();
    const unseenAfterRestart = await restarted.noteUnseenTurns();
    expect(unseenAfterRestart).toHaveLength(2);
    expect(unseenAfterRestart.map((u) => [u.mindId, u.conversationId, u.pairingId]).sort()).toEqual(
      [
        [noteA.id, convA, claude.id],
        [noteB.id, convB, codex.id],
      ].sort(),
    );

    await restarted.markNoteTurnsSeen({ mindId: noteA.id });
    const afterSeeingA = await restarted.noteUnseenTurns();
    expect(afterSeeingA.map((u) => u.mindId)).toEqual([noteB.id]);

    restarted.close();
    const third = startCore(dataDir, { ownAi: run.adapter });
    cleanups.push(async () => third.close());
    const afterSecondRestart = await third.noteUnseenTurns();
    expect(afterSecondRestart.map((u) => u.mindId)).toEqual([noteB.id]);
    const turnB = afterSecondRestart[0]?.turnId ?? "";
    await third.markNoteTurnsSeen({ turnId: turnB });
    expect(await third.noteUnseenTurns()).toEqual([]);
  });

  it("emits a terminal state and records Not sent when preflight returns link because the program is unsupported", async () => {
    let available = true;
    const run = makeRunner(
      async () => ({ kind: "finished", reply: "Unused" }),
      async () => (available ? { kind: "ready" } : { kind: "unsupported" }),
    );
    const { core, claude, noteA, events, reopen } = await setup(run.adapter);

    available = false;
    const start = await core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: null,
      words: "Check the harbour draft",
    });
    expect(start).toEqual({ kind: "link" });

    expect(events.map((e) => [e.state, e.problem])).toEqual([
      ["working", null],
      ["stopped", null],
    ]);
    const convId = events[0]?.conversationId ?? "";
    expect(convId).not.toBe("");
    expect(await core.noteConversation(convId)).toMatchObject([
      { request: "Check the harbour draft", outcome: "unsent", problem: null },
    ]);

    const restarted = reopen();
    expect(await restarted.noteConversation(convId)).toMatchObject([
      { request: "Check the harbour draft", outcome: "unsent", problem: null },
    ]);
  });

  // protects=first request after a Note opens with an installed external AI program that is then removed returns a missing problem instead of link fallback so typed words are kept (#4226); fails_when=askInNote returns kind link and drops words when a previously seen binary disappears
  it("reports missing problem on first request when a seen program disappears instead of link fallback", async () => {
    let present = true;
    const run = makeRunner(
      async () => ({ kind: "finished", reply: "Unused" }),
      async () => ({ kind: "missing" }),
    );
    const { core, claude, noteA, events } = await setup({
      ...run.adapter,
      installed: async () => present,
    });

    expect((await core.listNoteAgents(noteA.id)).some((each) => each.id === claude.id)).toBe(true);
    present = false;

    const start = await core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: null,
      words: "Keep these typed words when missing",
    });
    expect(start).toMatchObject({
      kind: "problem",
      problem: "missing",
      pairing: { id: claude.id },
    });
    expect(events.map((e) => [e.state, e.problem])).toEqual([
      ["working", null],
      ["failed", "missing"],
    ]);
  });

  // protects=Ask and Check share one preflight decision: a binary on disk whose status probe returns missing reports unreachable (can't be reached right now, never isn't installed), a seen-installed or ticked-only binary removed from disk reports missing on both Ask and Check instead of falling back to link, and a never-installed legacy pairing keeps link fallback (#4243, #4260); fails_when=status failure on an installed binary says isn't installed, or Check falls back to link for a seen-installed missing program
  it("shares preflight decisions across Ask and Check: unreachable when on disk with failing status, missing when removed, link when never installed (#4260)", async () => {
    // 1. Direct shared decision coverage across Ask and Check modes.
    for (const mode of ["ask", "check"] as const) {
      expect(
        decideOwnAiPreflight({
          installed: true,
          stillInstalled: true,
          wasPreviouslyKnown: true,
          status: { kind: "missing" },
          mode,
        }),
      ).toEqual({ kind: "problem", problem: "unreachable" });
      expect(
        decideOwnAiPreflight({
          installed: true,
          stillInstalled: false,
          wasPreviouslyKnown: true,
          status: { kind: "missing" },
          mode,
        }),
      ).toEqual({ kind: "problem", problem: "missing" });
      expect(decideOwnAiPreflight({ installed: false, wasPreviouslyKnown: true, mode })).toEqual({
        kind: "problem",
        problem: "missing",
      });
      expect(decideOwnAiPreflight({ installed: false, wasPreviouslyKnown: false, mode })).toEqual({
        kind: "link",
      });
    }

    // 2. Binary IS on disk (installed() stays true), status() returns missing (broken binary / --version failure):
    //    both Ask and Check report "unreachable", never "missing" ("isn't installed").
    const brokenRun = makeRunner(
      async () => ({ kind: "finished", reply: "Unused" }),
      async () => ({ kind: "missing" }),
    );
    const broken = await setup({
      ...brokenRun.adapter,
      installed: async () => true,
    });
    expect(
      (await broken.core.listNoteAgents(broken.noteA.id)).some(
        (each) => each.id === broken.claude.id,
      ),
    ).toBe(true);
    const askBroken = await broken.core.askInNote({
      mindId: broken.noteA.id,
      pairingId: broken.claude.id,
      conversationId: null,
      words: "Keep these words when version probe fails",
    });
    expect(askBroken).toMatchObject({
      kind: "problem",
      problem: "unreachable",
      pairing: { id: broken.claude.id },
    });
    expect(broken.events.map((e) => [e.state, e.problem])).toEqual([
      ["working", null],
      ["failed", "unreachable"],
    ]);
    const checkBroken = await broken.core.checkWithOwnAi(broken.noteA.id, broken.claude.id);
    expect(checkBroken).toMatchObject({
      kind: "problem",
      problem: "unreachable",
      pairing: { id: broken.claude.id },
    });

    // Localized wording for unreachable never claims the program isn't installed (en & zh-CN).
    expect(translate("en", "noteAsk.problem.unreachable", { agent: "Claude Code" })).toBe(
      "Claude Code can’t be reached right now.",
    );
    expect(translate("zh-CN", "noteAsk.problem.unreachable", { agent: "Claude Code" })).toBe(
      "暂时无法连接 Claude Code。",
    );
    expect(translate("en", "agents.ownCheck.problem.unreachable", { agent: "Claude Code" })).toBe(
      "Claude Code can’t be reached right now.",
    );
    expect(
      translate("zh-CN", "agents.ownCheck.problem.unreachable", { agent: "Claude Code" }),
    ).toBe("暂时无法连接 Claude Code。");

    // 3. Binary seen installed on open, then deleted off disk before Check (and mid-preflight before status):
    //    both Ask and Check report "missing" (NOT link).
    let onDisk = true;
    const removedRun = makeRunner(
      async () => ({ kind: "finished", reply: "Unused" }),
      async () => {
        onDisk = false;
        return { kind: "missing" };
      },
    );
    const removed = await setup({
      ...removedRun.adapter,
      installed: async () => onDisk,
    });
    expect(await removed.core.ownAiRunsHere()).toContain("claude-code");
    const midPreflightAsk = await removed.core.askInNote({
      mindId: removed.noteA.id,
      pairingId: removed.claude.id,
      conversationId: null,
      words: "Binary vanished mid-preflight",
    });
    expect(midPreflightAsk).toMatchObject({
      kind: "problem",
      problem: "missing",
      pairing: { id: removed.claude.id },
    });
    // Now onDisk is false: Check must also report missing rather than falling back to link!
    const checkAfterRemoval = await removed.core.checkWithOwnAi(removed.noteA.id);
    expect(checkAfterRemoval).toMatchObject({
      kind: "problem",
      problem: "missing",
      pairing: { id: removed.codex.id },
    });
    const checkClaudeAfterRemoval = await removed.core.checkWithOwnAi(
      removed.noteA.id,
      removed.claude.id,
    );
    expect(checkClaudeAfterRemoval).toMatchObject({
      kind: "problem",
      problem: "missing",
      pairing: { id: removed.claude.id },
    });

    // 4. Never-installed negative control — installed() is false from the start -> both Ask and Check keep link fallback.
    const absentRun = makeRunner(
      async () => ({ kind: "finished", reply: "Unused" }),
      async () => ({ kind: "missing" }),
    );
    const absent = await setup({
      ...absentRun.adapter,
      installed: async () => false,
    });
    expect(
      await absent.core.askInNote({
        mindId: absent.noteA.id,
        pairingId: absent.claude.id,
        conversationId: null,
        words: "Never installed program",
      }),
    ).toEqual({ kind: "link" });
    expect(await absent.core.checkWithOwnAi(absent.noteA.id, absent.claude.id)).toEqual({
      kind: "link",
    });

    // 5. Ticked-only pairing whose program is not installed reports missing on both Ask and Check.
    const ticked = await absent.core.setOwnAiProgram("opencode", true);
    const opencodePairing = ticked.pairings.find((each) => each.client === "opencode");
    expect(opencodePairing).toBeDefined();
    expect(ticked.tickedOnly).toContain(opencodePairing?.id);
    expect(
      await absent.core.askInNote({
        mindId: absent.noteA.id,
        pairingId: opencodePairing?.id ?? "",
        conversationId: null,
        words: "Ticked-only missing program",
      }),
    ).toMatchObject({
      kind: "problem",
      problem: "missing",
      pairing: { id: opencodePairing?.id },
    });
    expect(await absent.core.checkWithOwnAi(absent.noteA.id, opencodePairing?.id)).toMatchObject({
      kind: "problem",
      problem: "missing",
      pairing: { id: opencodePairing?.id },
    });

    // 6. Multi-pairing Check: askable order, named pairing (#4269), grant coverage, and unnamed fallback.
    let claudeInstalled = true;
    let claudeDisappearsOnStatus = false;
    const probedInstalled: OwnAiClient[] = [];
    const dualRun = makeRunner(
      async () => ({ kind: "finished", reply: "Checked." }),
      async (client) => {
        if (client === "claude-code" && claudeDisappearsOnStatus) {
          claudeInstalled = false;
          return { kind: "missing" };
        }
        return { kind: "ready" };
      },
    );
    const dual = await setup({
      ...dualRun.adapter,
      installed: async (client) => {
        probedInstalled.push(client);
        return client === "claude-code" ? claudeInstalled : client === "codex";
      },
    });
    // Put Claude newest on the same Folder so askable orders Claude ahead of Codex.
    await dual.core.disconnectAgent(dual.claude.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const reconnectedClaude = await dual.core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: dual.noteA.folderId ? [dual.noteA.folderId] : [],
      propose: true,
    });
    expect(await dual.core.ownAiRunsHere()).toEqual(
      expect.arrayContaining(["claude-code", "codex"]),
    );

    // 6a. When both are ready and no pairing is named, Check runs the first askable pairing — the
    // same pairing listAgentsToAsk puts first on the control.
    const nextCheckEnd = () =>
      new Promise<void>((resolve) => {
        const off = dual.core.on("agents.ownCheck", () => {
          off();
          resolve();
        });
      });
    const askableDual = await dual.core.listAgentsToAsk(dual.noteA.id);
    expect(askableDual.map((each) => each.id)).toEqual([
      reconnectedClaude.pairing.id,
      dual.codex.id,
    ]);
    const bothReadyDone = nextCheckEnd();
    const bothReadyCheck = await dual.core.checkWithOwnAi(dual.noteA.id);
    expect(bothReadyCheck).toMatchObject({
      kind: "started",
      pairing: { id: reconnectedClaude.pairing.id },
    });
    dual.core.stopOwnAiCheck(dual.noteA.id);
    await bothReadyDone;

    // 6b. Named pairing gone (#4269): when a control names Claude (passes pairingId) and Claude
    // disappears (before installed() or during status()), Check NEVER probes or runs Codex even
    // though Codex is ready on the same Note.
    dualRun.runs.length = 0;
    probedInstalled.length = 0;
    claudeInstalled = false;
    expect(
      await dual.core.checkWithOwnAi(dual.noteA.id, reconnectedClaude.pairing.id),
    ).toMatchObject({
      kind: "problem",
      pairing: { id: reconnectedClaude.pairing.id },
      problem: "missing",
    });
    expect(
      await dual.core.checkItem({
        item: { kind: "note", mindId: dual.noteA.id },
        pairingId: reconnectedClaude.pairing.id,
      }),
    ).toMatchObject({
      kind: "own-ai",
      targetId: dual.noteA.id,
      start: {
        kind: "problem",
        pairing: { id: reconnectedClaude.pairing.id },
        problem: "missing",
      },
    });
    expect(probedInstalled).toEqual(["claude-code", "claude-code"]);
    expect(dualRun.runs).toEqual([]);

    probedInstalled.length = 0;
    claudeInstalled = true;
    claudeDisappearsOnStatus = true;
    expect(
      await dual.core.checkWithOwnAi(dual.noteA.id, reconnectedClaude.pairing.id),
    ).toMatchObject({
      kind: "problem",
      pairing: { id: reconnectedClaude.pairing.id },
      problem: "missing",
    });
    expect(probedInstalled).toEqual(["claude-code", "claude-code"]);
    expect(dualRun.runs).toEqual([]);
    claudeDisappearsOnStatus = false;

    // 6c. Unnamed Check button (pairingId omitted): when the first pairing disappears, Check falls
    // through only to another pairing whose grant covers the Note (never to a pairing outside it).
    const claudeOnlyFolder = await dual.core.createLibraryGroup({
      name: "Claude Only",
      description: "",
    });
    const claudeOnlyNote = await dual.core.createMind({
      title: "Private Note",
      folderId: claudeOnlyFolder.id,
    });
    await dual.core.updateAgent(reconnectedClaude.pairing.id, {
      folderIds: [dual.noteA.folderId ?? "", claudeOnlyFolder.id].filter(Boolean),
    });
    probedInstalled.length = 0;
    claudeInstalled = false;
    expect(await dual.core.checkWithOwnAi(claudeOnlyNote.id)).toMatchObject({
      kind: "problem",
      pairing: { id: reconnectedClaude.pairing.id },
      problem: "missing",
    });
    expect(probedInstalled).toEqual(["claude-code"]);

    // On noteA (where Codex's grant covers the Note), unnamed Check falls through to Codex both
    // when Claude disappears before installed() and when Claude disappears during status().
    probedInstalled.length = 0;
    const dualCheck = await dual.core.checkWithOwnAi(dual.noteA.id);
    expect(probedInstalled[0]).toBe("claude-code");
    expect(dualCheck).toMatchObject({
      kind: "started",
      pairing: { client: "codex" },
    });
    dual.core.stopOwnAiCheck(dual.noteA.id);

    probedInstalled.length = 0;
    claudeInstalled = true;
    claudeDisappearsOnStatus = true;
    const midPreflightCheck = await dual.core.checkWithOwnAi(dual.noteA.id);
    expect(probedInstalled[0]).toBe("claude-code");
    expect(midPreflightCheck).toMatchObject({
      kind: "started",
      pairing: { client: "codex" },
    });
    dual.core.stopOwnAiCheck(dual.noteA.id);

    // 6d. Narrow single-sentence Check defers sealed `missing` until ACP fallback is tried, and
    // preserves `missing` if ACP cannot run.
    const narrowInput = {
      mindId: dual.noteA.id,
      narrow: { targets: [], allDocuments: false },
      signal: new AbortController().signal,
      onReady: () => true,
    };
    const sealedMissing: {
      checkNarrowed: Parameters<typeof dispatchNarrowOwnAiCheck>[1]["checkNarrowed"];
    } = {
      checkNarrowed: async () => ({
        kind: "problem",
        pairing: reconnectedClaude.pairing,
        problem: "missing",
      }),
    };
    const acpReady: Parameters<typeof dispatchNarrowOwnAiCheck>[2] = {
      checkNarrowed: async () => ({ kind: "done", landed: true, problem: null }),
    };
    const acpNone: Parameters<typeof dispatchNarrowOwnAiCheck>[2] = {
      checkNarrowed: async () => ({ kind: "no-own-ai" }),
    };
    const fallbackToAcp = await dispatchNarrowOwnAiCheck(
      narrowInput,
      sealedMissing,
      acpReady,
      () => [] as readonly AgentPairing[],
    );
    expect(fallbackToAcp).toEqual({ kind: "done", landed: true, problem: null });
    const preserveMissing = await dispatchNarrowOwnAiCheck(
      narrowInput,
      sealedMissing,
      acpNone,
      () => [] as readonly AgentPairing[],
    );
    expect(preserveMissing).toMatchObject({
      kind: "problem",
      pairing: { id: reconnectedClaude.pairing.id },
      problem: "missing",
    });
  });

  it("sends a queued follow-up when Stop interrupts the first turn during status preflight", async () => {
    const statusGate = gate();
    let statusCalls = 0;
    const run = makeRunner(
      async (request) => ({
        kind: "finished",
        reply: `Handled: ${request.prompt.includes("Queued follow-up") ? "follow-up" : "first"}`,
      }),
      async () => {
        statusCalls += 1;
        if (statusCalls === 1) {
          statusGate.reached();
          await statusGate.shut;
        }
        return { kind: "ready" };
      },
    );
    const { core, claude, noteA, events, reopen } = await setup(run.adapter);

    const firstAsk = core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: null,
      words: "First request",
    });
    await statusGate.at;
    const convId = events[0]?.conversationId ?? "";
    expect(convId).not.toBe("");

    const queued = await core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: convId,
      intoRunning: true,
      words: "Queued follow-up",
    });
    expect(queued).toMatchObject({ kind: "sent", conversationId: convId });

    await core.stopInNote(convId);
    statusGate.open();
    await expect(firstAsk).resolves.toMatchObject({ kind: "started", conversationId: convId });

    await expect
      .poll(() => events.some((e) => e.conversationId === convId && e.state === "landed"))
      .toBe(true);

    expect(
      (await core.noteConversation(convId)).map((t) => [t.request, t.outcome, t.problem]),
    ).toEqual([
      ["First request", "stopped", null],
      ["Queued follow-up", "landed", null],
    ]);

    const restarted = reopen();
    expect(
      (await restarted.noteConversation(convId)).map((t) => [t.request, t.outcome, t.problem]),
    ).toEqual([
      ["First request", "stopped", null],
      ["Queued follow-up", "landed", null],
    ]);
  });

  it("records Stopped rather than a failure when status preflight rejects after Stop", async () => {
    const statusGate = gate();
    const run = makeRunner(
      async () => ({ kind: "finished", reply: "Unused" }),
      async () => {
        statusGate.reached();
        await statusGate.shut;
        throw new Error("status probe failed after stop");
      },
    );
    const { core, claude, noteA, events, reopen } = await setup(run.adapter);

    const firstAsk = core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: null,
      words: "Check the quay",
    });
    await statusGate.at;
    const convId = events[0]?.conversationId ?? "";
    expect(convId).not.toBe("");

    await core.stopInNote(convId);
    statusGate.open();
    await expect(firstAsk).resolves.toMatchObject({ kind: "started", conversationId: convId });

    expect(
      events.filter((e) => e.conversationId === convId).map((e) => [e.state, e.problem]),
    ).toEqual([
      ["working", null],
      ["stopped", null],
    ]);
    expect(await core.noteConversation(convId)).toMatchObject([
      { request: "Check the quay", outcome: "stopped", problem: null },
    ]);

    const restarted = reopen();
    expect(await restarted.noteConversation(convId)).toMatchObject([
      { request: "Check the quay", outcome: "stopped", problem: null },
    ]);
  });

  it("rejects follow-ups with busy while deleteNoteConversation awaits preflight, while accepting follow-ups during a normal preflight", async () => {
    const statusGate = gate();
    const run = makeRunner(
      async () => ({ kind: "finished", reply: "Unused" }),
      async () => {
        statusGate.reached();
        await statusGate.shut;
        return { kind: "ready" };
      },
    );
    const { core, claude, noteA, events } = await setup(run.adapter);

    const firstAsk = core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: null,
      words: "First request",
    });
    await statusGate.at;
    const convId = events[0]?.conversationId ?? "";
    expect(convId).not.toBe("");

    // Before deletion starts, a follow-up during preflight is accepted as held.
    const normalFollowUp = await core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: convId,
      intoRunning: true,
      words: "Normal follow-up during preflight",
    });
    expect(normalFollowUp).toMatchObject({ kind: "sent", conversationId: convId });
    expect((await core.noteConversation(convId)).map((t) => t.request)).toEqual([
      "First request",
      "Normal follow-up during preflight",
    ]);

    // Once deletion starts (isDeleting set, preflight aborted and awaited), a follow-up from
    // another window is refused with busy so the caller keeps the User's draft and no held turn is inserted.
    const deleting = core.deleteNoteConversation(convId);
    const duringDelete = await core.askInNote({
      mindId: noteA.id,
      pairingId: claude.id,
      conversationId: convId,
      intoRunning: true,
      words: "Follow-up from another window during delete",
    });
    expect(duringDelete).toMatchObject({ kind: "busy", pairing: { id: claude.id } });
    expect((await core.noteConversation(convId)).map((t) => t.request)).toEqual([
      "First request",
      "Normal follow-up during preflight",
    ]);

    statusGate.open();
    await firstAsk;
    await deleting;

    expect(run.runs).toEqual([]);
    expect(await core.noteConversations()).toEqual([]);
    expect(await core.noteConversation(convId)).toEqual([]);
  });

  // protects=a profile created on main (schema 188, before own_ai_turns.purpose existed) upgrades cleanly through migration 189 and hydrates existing turns with purpose omitted while persisting purpose on new Write notes turns (#4267); fails_when=old rows with NULL purpose fail to hydrate, lose turns, or crash noteConversation/noteTurnsForMind
  it("keeps pre-189 Note turns with NULL purpose intact after upgrade and persists purpose on new turns", async () => {
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    const at = "2026-12-08T10:00:00.000Z";
    const mindId = "00000000-0000-4000-8000-000000000189";
    const pairingId = "00000000-0000-4000-8000-00000000018a";
    const convId = "00000000-0000-4000-8000-00000000018b";
    const oldTurnId = "00000000-0000-4000-8000-00000000018c";
    try {
      migrate(
        db,
        migrations.filter((migration) => migration.version < 189),
      );
      const colsBefore = db
        .all<{ name: string }>("PRAGMA table_info(own_ai_turns)")
        .map((row) => row.name);
      expect(colsBefore).not.toContain("purpose");
      db.run(
        "INSERT INTO minds (id, title, created_at, updated_at) VALUES (?, 'Harbour report', ?, ?)",
        [mindId, at, at],
      );
      db.run(
        `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, created_at, updated_at)
         VALUES (?, ?, ?, 'session-pre-189', ?, ?)`,
        [convId, mindId, pairingId, at, at],
      );
      db.run(
        `INSERT INTO own_ai_turns
           (id, conversation_id, mind_id, mind_title, request, selection, reply, outcome, created_at, updated_at)
         VALUES (?, ?, ?, 'Harbour report', 'Summarize the harbour notes', '', 'Three berths open.', 'landed', ?, ?)`,
        [oldTurnId, convId, mindId, at, at],
      );
    } finally {
      db.close();
    }

    const run = makeRunner(async () => ({ kind: "finished", reply: "Notes written." }));
    const core = startCore(dataDir, { ownAi: run.adapter });
    cleanups.push(async () => core.close());

    const byConv = await core.noteConversation(convId);
    const byMind = await core.noteTurnsForMind(mindId);
    expect(byConv).toHaveLength(1);
    expect(byConv[0]).toMatchObject({
      id: oldTurnId,
      mindId,
      request: "Summarize the harbour notes",
      reply: "Three berths open.",
      outcome: "landed",
    });
    expect("purpose" in (byConv[0] ?? {})).toBe(false);
    expect(byMind).toEqual(byConv);

    // Connect an AI on the upgraded profile and send a new turn with explicit purpose.
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));
    const started = await core.askInNote({
      mindId,
      pairingId: pairing.id,
      words: "Write the notes from the call",
      purpose: { kind: "meeting-notes" },
    });
    expect(started).toMatchObject({ kind: "started" });
    await vi.waitFor(() => expect(events.some((e) => e.state === "landed")).toBe(true));

    // Reopen the upgraded profile and verify both old (purpose omitted) and new (purpose persisted) turns survive.
    core.close();
    const reopened = startCore(dataDir, { ownAi: run.adapter });
    cleanups.push(async () => reopened.close());
    const afterReopen = await reopened.noteTurnsForMind(mindId);
    expect(afterReopen).toHaveLength(2);
    expect(afterReopen[0]).toMatchObject({
      id: oldTurnId,
      request: "Summarize the harbour notes",
      reply: "Three berths open.",
      outcome: "landed",
    });
    expect("purpose" in (afterReopen[0] ?? {})).toBe(false);
    expect(afterReopen[1]).toMatchObject({
      request: "Write the notes from the call",
      outcome: "landed",
      purpose: { kind: "meeting-notes" },
    });
  });
});
