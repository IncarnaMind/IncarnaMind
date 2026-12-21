/**
 * Preflight concurrency in Note conversations (#4113): Send now, Stop, Discard, Edit, and window
 * close while an earlier turn is still in preflight must never start a second concurrent run on
 * the same conversation, overwrite the live Running entry, or lose the pressed request.
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { stopPairingWork } from "../../src/core/agents/heldEdit";
import {
  ALL_SHARED_ID,
  type NoteFixRequest,
  type NoteRequestStart,
  type NoteTurn,
  type NoteTurnEvent,
} from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createFixQuoteDocument, writeFixQuoteMarks } from "../helpers/fixQuoteMarks";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

interface Gate {
  shut: Promise<void>;
  open(): void;
  at: Promise<void>;
  reached(): void;
}

function gate(): Gate {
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

const askedIn = (request: RunRequest | undefined) =>
  request?.prompt.match(/the User's request: (.*)/)?.[1] ?? "";

const idOf = (start: NoteRequestStart) =>
  start.kind === "started" || start.kind === "sent" ? start.turnId : "";

const convOf = (start: NoteRequestStart) =>
  start.kind === "started" || start.kind === "sent" ? start.conversationId : "";

const recordOf = (turn: NoteTurn) => [turn.request, turn.reply, turn.outcome] as const;

const meanwhileOf = (request: RunRequest) => {
  const sent: { id: string; prompt: string }[] = [];
  let notify: ((item: { id: string; prompt: string }) => void) | null = null;
  const first = new Promise<{ id: string; prompt: string }>((resolve) => {
    notify = resolve;
  });
  request.own?.meanwhile?.((id, prompt) => {
    const item = { id, prompt: typeof prompt === "function" ? prompt() : prompt };
    sent.push(item);
    notify?.(item);
    notify = null;
  });
  return { sent, first };
};

describe("Note conversation preflight concurrency (#4113)", () => {
  async function setup(options: {
    status: () => Promise<OwnAiStatus>;
    run: (request: RunRequest) => Promise<RunEnd>;
    preflightFresh?: () => Promise<boolean>;
    client?: "claude-code" | "antigravity";
    folderIds?: string[];
  }) {
    const runs: RunRequest[] = [];
    const activeRuns = new Set<string>();
    let maxConcurrent = 0;
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: options.status,
      ...(options.preflightFresh && { preflightFresh: options.preflightFresh }),
      choosesModes: () => false,
      purge: async () => true,
      run: async (request) => {
        runs.push(request);
        const key = `${runs.length}:${askedIn(request)}`;
        activeRuns.add(key);
        maxConcurrent = Math.max(maxConcurrent, activeRuns.size);
        try {
          return await options.run(request);
        } finally {
          activeRuns.delete(key);
        }
      },
    };
    const { core, dataDir } = await startAgentsCore(checkingModel({}), { ownAi });
    const client = options.client ?? "claude-code";
    const { pairing } = await core.connectAgent({
      name: client === "antigravity" ? "Antigravity" : "Claude Code",
      client,
      folderIds: options.folderIds ?? [ALL_SHARED_ID],
      propose: true,
    });
    const { id: mindId } = await core.createMind({ title: "Harbour notes" });
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));
    return {
      core,
      dataDir,
      mindId,
      pairingId: pairing.id,
      runs,
      events,
      maxConcurrent: () => maxConcurrent,
      shutdown: async () => {
        await core.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    };
  }

  // protects=Send now on a follow-up held while an earlier turn is still in preflight waits until that turn starts and hands off into its single run rather than starting a second concurrent run (#4113); fails_when=Send now starts a parallel run during preflight, overwrites running, or loses the pressed request
  it("defers Send now during paused preflight until Turn 1 begins, running only one active run and delivering Turn 2 into it", async () => {
    const preflight = gate();
    const step = gate();
    const receivedMeanwhile: { id: string; prompt: string }[] = [];
    const env = await setup({
      status: async () => {
        preflight.reached();
        await preflight.shut;
        return { kind: "ready" };
      },
      run: async (request) => {
        const { sent, first } = meanwhileOf(request);
        request.progress?.({ kind: "said", text: "Starting Turn 1." });
        step.reached();
        await step.shut;
        const next = await first;
        receivedMeanwhile.push(...sent);
        request.progress?.({ kind: "taken", id: next.id });
        return { kind: "finished", reply: "Answered Turn 2." };
      },
    });
    try {
      const turn1Promise = env.core.askInNote({ mindId: env.mindId, words: "first request" });
      await preflight.at;

      const turn2Start = await env.core.askInNote({
        mindId: env.mindId,
        words: "urgent follow-up",
      });
      expect(turn2Start).toMatchObject({ kind: "sent" });
      const convId = convOf(turn2Start);
      const turn2Id = idOf(turn2Start);

      // Before Send now: Turn 2 is held (editable, discardable, Send now visible).
      expect((await env.core.noteConversation(convId)).map(recordOf)).toEqual([
        ["first request", "", "working"],
        ["urgent follow-up", "", "held"],
      ]);

      // Pressing Send now while Turn 1 is still preflighting must NOT start a second run, must
      // immediately move Turn 2 into the going ("waiting") state so the UI drops Send now / Edit,
      // and must refuse to open its editor rather than silently cancelling the press.
      await env.core.sendNowInNote(convId, turn2Id);
      expect(env.runs).toHaveLength(0);
      expect((await env.core.noteConversation(convId)).map(recordOf)).toEqual([
        ["first request", "", "working"],
        ["urgent follow-up", "", "waiting"],
      ]);
      const latestEvent = env.events.filter((each) => each.conversationId === convId).at(-1);
      expect(latestEvent?.queued).toEqual([turn2Id]);
      expect(latestEvent?.held).toEqual([]);
      await expect(
        env.core.editHeldInNote({
          conversationId: convId,
          turnId: turn2Id,
          clientId: "win-1",
          edit: { kind: "open" },
        }),
      ).resolves.toBe(false);

      // Release preflight: Turn 1 starts as the single run and immediately receives Turn 2.
      preflight.open();
      await expect(turn1Promise).resolves.toMatchObject({
        kind: "started",
        conversationId: convId,
      });
      await step.at;
      expect(env.runs).toHaveLength(1);
      expect(askedIn(env.runs[0])).toBe("first request");
      expect(env.maxConcurrent()).toBe(1);

      step.open();
      await expect
        .poll(async () => (await env.core.noteConversation(convId)).map(recordOf))
        .toEqual([
          ["first request", "", "landed"],
          ["urgent follow-up", "Answered Turn 2.", "landed"],
        ]);
      expect(env.runs).toHaveLength(1);
      expect(env.maxConcurrent()).toBe(1);
      expect(receivedMeanwhile.map((each) => each.id)).toEqual([turn2Id]);
      expect(receivedMeanwhile[0]?.prompt).toContain("urgent follow-up");
    } finally {
      await env.shutdown();
    }
  });

  // protects=stopping a turn during preflight after Send now was pressed on a held follow-up starts the pressed request cleanly with no concurrent runs (#4113); fails_when=the pressed request is lost, runs behind an unpressed turn, or starts while preflight is still active
  it("starts the pressed Send-now follow-up when Turn 1 is stopped during paused preflight", async () => {
    const preflight = gate();
    const env = await setup({
      status: async () => {
        preflight.reached();
        await preflight.shut;
        return { kind: "ready" };
      },
      run: async (request) => ({ kind: "finished", reply: `Reply: ${askedIn(request)}` }),
    });
    try {
      const turn1Promise = env.core.askInNote({ mindId: env.mindId, words: "first request" });
      await preflight.at;

      const turn2 = await env.core.askInNote({ mindId: env.mindId, words: "second held" });
      const turn3 = await env.core.askInNote({ mindId: env.mindId, words: "third urgent" });
      const convId = convOf(turn2);

      await env.core.sendNowInNote(convId, idOf(turn3));
      expect(env.runs).toHaveLength(0);

      await env.core.stopInNote(convId);
      preflight.open();
      await turn1Promise;

      await expect
        .poll(async () => (await env.core.noteConversation(convId)).map(recordOf))
        .toEqual([
          ["first request", "", "stopped"],
          ["second held", "Reply: second held", "landed"],
          ["third urgent", "Reply: third urgent", "landed"],
        ]);
      expect(env.maxConcurrent()).toBe(1);
      expect(env.runs.map(askedIn)).toEqual(["third urgent", "second held"]);
    } finally {
      await env.shutdown();
    }
  });

  // protects=Discard, Edit close, and window close during paused preflight never trigger nextHeld to start a second concurrent run (#4113); fails_when=nextHeld starts a held request while Turn 1 is still in preflight
  it("never lets Discard, Edit close, or window close start a held request during paused preflight", async () => {
    const preflight = gate();
    const env = await setup({
      status: async () => {
        preflight.reached();
        await preflight.shut;
        return { kind: "ready" };
      },
      run: async (request) => ({ kind: "finished", reply: `Reply: ${askedIn(request)}` }),
    });
    try {
      const turn1Promise = env.core.askInNote({
        mindId: env.mindId,
        words: "first request",
        clientId: "win-1",
      });
      await preflight.at;

      const turn2 = await env.core.askInNote({
        mindId: env.mindId,
        words: "held two",
        clientId: "win-1",
      });
      const turn3 = await env.core.askInNote({
        mindId: env.mindId,
        words: "held three",
        clientId: "win-1",
      });
      const convId = convOf(turn2);

      // Edit open & cancel on turn2, discard turn2, open turn3's editor from a registered window,
      // and close that window — all while Turn 1 is still preflighting.
      await env.core.editHeldInNote({
        conversationId: convId,
        turnId: idOf(turn2),
        clientId: "win-1",
        edit: { kind: "open" },
      });
      await env.core.editHeldInNote({
        conversationId: convId,
        turnId: idOf(turn2),
        clientId: "win-1",
        edit: { kind: "cancel" },
      });
      await env.core.discardInNote(convId, idOf(turn2));
      const openTurn3 = {
        conversationId: convId,
        turnId: idOf(turn3),
        clientId: "win-1",
        edit: { kind: "open" as const },
      };
      env.core.windowCalled("win-1", "editHeldInNote", openTurn3);
      await expect(env.core.editHeldInNote(openTurn3)).resolves.toBe(true);
      await expect(env.core.sendNowInNote(convId, idOf(turn3))).rejects.toThrow();
      env.core.windowGone("win-1");

      // Zero runs must have started while Turn 1 is still preflighting, and windowGone actually
      // closed turn3's editor so turn3 is no longer blocked from running after Turn 1 finishes.
      expect(env.runs).toHaveLength(0);

      preflight.open();
      await turn1Promise;
      await expect
        .poll(async () => (await env.core.noteConversation(convId)).map(recordOf))
        .toEqual([
          ["first request", "Reply: first request", "landed"],
          ["held three", "Reply: held three", "landed"],
        ]);
      expect(env.maxConcurrent()).toBe(1);
      expect(env.runs.map(askedIn)).toEqual(["first request", "held three"]);
    } finally {
      await env.shutdown();
    }
  });

  // protects=a preflight failure after Send now marks both the preflighting turn and the pressed held turn unsent without starting a run (#4113); fails_when=the pressed turn starts behind a failed preflight
  it("marks both turns unsent without running when preflight fails after Send now", async () => {
    const preflight = gate();
    const env = await setup({
      status: async () => {
        preflight.reached();
        await preflight.shut;
        return { kind: "signed-out" };
      },
      run: async (request) => ({ kind: "finished", reply: `Reply: ${askedIn(request)}` }),
    });
    try {
      const turn1Promise = env.core.askInNote({ mindId: env.mindId, words: "first request" });
      await preflight.at;
      const turn2 = await env.core.askInNote({ mindId: env.mindId, words: "urgent follow-up" });
      const convId = convOf(turn2);

      await env.core.sendNowInNote(convId, idOf(turn2));
      expect(env.runs).toHaveLength(0);

      preflight.open();
      await expect(turn1Promise).resolves.toMatchObject({
        kind: "problem",
        problem: "signed-out",
        conversationId: convId,
      });
      expect(env.runs).toHaveLength(0);
      expect((await env.core.noteConversation(convId)).map(recordOf)).toEqual([
        ["first request", "", "unsent"],
        ["urgent follow-up", "", "unsent"],
      ]);
    } finally {
      await env.shutdown();
    }
  });

  // protects=stopping Turn 1 during paused preflight and immediately sending Turn 2 on the same conversation never lets Turn 1's late unwind overwrite or clobber Turn 2 (#4113); fails_when=Turn 1's stopPreflight overwrites Turn 2's live preflight or emits a stale stopped end over it
  it("keeps a second Send clean when Turn 1 is stopped during paused preflight and unwinds after Turn 2 enters preflight", async () => {
    const preflight1 = gate();
    const preflight2 = gate();
    let statusCalls = 0;
    const env = await setup({
      status: async () => {
        statusCalls += 1;
        const current = statusCalls === 1 ? preflight1 : preflight2;
        current.reached();
        await current.shut;
        return { kind: "ready" };
      },
      run: async (request) => ({ kind: "finished", reply: `Reply: ${askedIn(request)}` }),
    });
    try {
      const turn1Promise = env.core.askInNote({ mindId: env.mindId, words: "first request" });
      await preflight1.at;
      const convId = (await env.core.noteConversations())[0]?.id ?? "";
      expect(convId).toBeTruthy();

      await env.core.stopInNote(convId);
      const turn2Promise = env.core.askInNote({
        mindId: env.mindId,
        conversationId: convId,
        words: "second request after stop",
      });
      await preflight2.at;

      // Queue Turn 3 behind Turn 2 while Turn 2 is preparing: Turn 1's late stopPreflight must not
      // treat the conversation as idle, emit a stale stopped end over Turn 2, or call nextHeld to
      // start Turn 3 before Turn 2 finishes preparing.
      const turn3 = await env.core.askInNote({
        mindId: env.mindId,
        conversationId: convId,
        words: "held behind turn 2",
      });
      expect(turn3).toMatchObject({ kind: "sent", conversationId: convId });
      const turn2WorkingEvent = env.events.filter((each) => each.conversationId === convId).at(-1);
      expect(turn2WorkingEvent?.state).toBe("working");

      // Turn 1 finishes unwinding while Turn 2 is actively preflighting on the same conversation.
      preflight1.open();
      await turn1Promise;
      expect(env.runs).toHaveLength(0);
      const afterUnwind = env.events.filter((each) => each.conversationId === convId).at(-1);
      expect(afterUnwind?.turnId).toBe(turn2WorkingEvent?.turnId);
      expect(afterUnwind?.state).toBe("working");

      // Now release Turn 2's preflight: Turn 2 runs first, then Turn 3 runs behind it.
      preflight2.open();
      await expect(turn2Promise).resolves.toMatchObject({
        kind: "started",
        conversationId: convId,
      });
      await expect
        .poll(async () => (await env.core.noteConversation(convId)).map(recordOf))
        .toEqual([
          ["first request", "", "stopped"],
          ["second request after stop", "Reply: second request after stop", "landed"],
          ["held behind turn 2", "Reply: held behind turn 2", "landed"],
        ]);
      expect(env.runs.map(askedIn)).toEqual(["second request after stop", "held behind turn 2"]);
      expect(env.maxConcurrent()).toBe(1);
    } finally {
      await env.shutdown();
    }
  });

  // protects=two Notes sharing one program isolate preflight, Send now, and Stop per conversation without cross-talk (#4113); fails_when=stopping Note A aborts Note B's preflight or Note B's deferred Send now starts two runs on Note B
  it("isolates preflight, Send now, and Stop across two Notes on the same program", async () => {
    const noteBPreflight = gate();
    const noteARun = gate();
    const noteBRun = gate();
    const receivedByConversation = new Map<string, { id: string; prompt: string }[]>();
    let statusCalls = 0;
    const env = await setup({
      preflightFresh: async () => false,
      status: async () => {
        statusCalls += 1;
        if (statusCalls === 1) return { kind: "ready" };
        noteBPreflight.reached();
        await noteBPreflight.shut;
        return { kind: "ready" };
      },
      run: async (request) => {
        const asked = askedIn(request);
        const { sent, first } = meanwhileOf(request);
        if (asked === "note A run") {
          noteARun.reached();
          await noteARun.shut;
          return { kind: "finished", reply: request.signal.aborted ? "" : "Done A." };
        }
        noteBRun.reached();
        await noteBRun.shut;
        const next = await first;
        receivedByConversation.set(asked, [...sent]);
        request.progress?.({ kind: "taken", id: next.id });
        return { kind: "finished", reply: "Done B follow-up." };
      },
    });
    try {
      const { id: mindB } = await env.core.createMind({ title: "Second note" });
      // Note A starts running on the shared pairing.
      const startA = await env.core.askInNote({ mindId: env.mindId, words: "note A run" });
      expect(startA).toMatchObject({ kind: "started" });
      const convA = convOf(startA);
      await noteARun.at;

      // Note B enters paused preflight on its own blank conversation on the same pairing.
      const startBPromise = env.core.askInNote({
        mindId: mindB,
        conversationId: null,
        words: "note B first",
      });
      await noteBPreflight.at;

      // Queue a follow-up on Note B while Note B is preflighting and press Send now: must defer, not start.
      const followB = await env.core.askInNote({
        mindId: mindB,
        words: "note B urgent",
      });
      expect(followB).toMatchObject({ kind: "sent" });
      const convB = convOf(followB);
      expect(convB).not.toBe(convA);
      await env.core.sendNowInNote(convB, idOf(followB));
      expect(env.runs.map(askedIn)).toEqual(["note A run"]);

      // Stopping Note A stops only convA; Note B's preflight stays alive and starts cleanly once released.
      await env.core.stopInNote(convA);
      noteARun.open();
      noteBPreflight.open();
      await expect(startBPromise).resolves.toMatchObject({
        kind: "started",
        conversationId: convB,
      });
      await noteBRun.at;
      noteBRun.open();

      await expect
        .poll(async () => (await env.core.noteConversation(convA)).map(recordOf))
        .toEqual([["note A run", "", "stopped"]]);
      await expect
        .poll(async () => (await env.core.noteConversation(convB)).map(recordOf))
        .toEqual([
          ["note B first", "", "landed"],
          ["note B urgent", "Done B follow-up.", "landed"],
        ]);
      expect(env.runs.map(askedIn)).toEqual(["note A run", "note B first"]);
      expect(receivedByConversation.get("note B first")?.map((each) => each.id)).toEqual([
        idOf(followB),
      ]);
    } finally {
      await env.shutdown();
    }
  });

  // protects=a deferred Send now that can't be handed on leaves the first request running and the pressed one Not sent (#4113); fails_when=the hand-off error stops Turn 1 or leaves Turn 2 waiting
  it("keeps the first request running and shows the pressed one Not sent when a deferred Send now can't be handed on", async () => {
    const preflight = gate();
    const runGate = gate();
    const env = await setup({
      client: "antigravity",
      folderIds: [],
      status: async () => {
        preflight.reached();
        await preflight.shut;
        return { kind: "ready" };
      },
      run: async (request) => {
        runGate.reached();
        await runGate.shut;
        return { kind: "finished", reply: `Reply: ${askedIn(request)}` };
      },
    });
    try {
      const notesFolder = await env.core.createLibraryGroup({ name: "Notes", description: "" });
      const docsFolder = await env.core.createLibraryGroup({ name: "Docs", description: "" });
      await env.core.setAgentsEnabled(true);
      const offConsent = env.core.on("consent.requested", (request) => {
        void env.core.respondToConsent(request.requestId, true);
      });
      await env.core.updateAgent(env.pairingId, { folderIds: [notesFolder.id] });
      const { id: mindId } = await env.core.createMind({
        title: "Harbour notes",
        folderId: notesFolder.id,
      });
      const fix: NoteFixRequest = {
        language: "en",
        sentences: [
          {
            sentence: "Budget is wrong.",
            verdict: "contradicted",
            quote: "q".repeat(165_000),
            checkId: "check-budget",
          },
        ],
      };
      const doc = await createFixQuoteDocument(env.core, docsFolder.id, fix.sentences);
      await writeFixQuoteMarks(env.core, mindId, doc, fix.sentences);

      const turn1Promise = env.core.askInNote({
        mindId,
        pairingId: env.pairingId,
        words: "first request",
      });
      await preflight.at;

      // docsFolder is not shared yet, so allowFixQuote omits the oversized quote at queue time.
      const turn2 = await env.core.askInNote({
        mindId,
        pairingId: env.pairingId,
        words: "Fix it.",
        fix,
      });
      expect(turn2).toMatchObject({ kind: "sent" });
      const convId = convOf(turn2);
      const turn2Id = idOf(turn2);

      await env.core.sendNowInNote(convId, turn2Id);
      expect((await env.core.noteConversation(convId)).map((each) => each.outcome)).toEqual([
        "working",
        "waiting",
      ]);

      // Sharing all Documents before preflight finishes lets allowFixQuote include the 165 KB quote,
      // making the fix request exceed antigravity's 160 KB request bound at the deferred hand-off.
      await env.core.updateAgent(env.pairingId, { folderIds: [ALL_SHARED_ID] });

      preflight.open();
      await expect(turn1Promise).resolves.toMatchObject({
        kind: "started",
        conversationId: convId,
      });
      await runGate.at;

      expect(env.runs.map(askedIn)).toEqual(["first request"]);
      expect((await env.core.noteConversation(convId)).map((each) => each.outcome)).toEqual([
        "working",
        "unsent",
      ]);
      runGate.open();
      await expect
        .poll(async () => (await env.core.noteConversation(convId)).map((each) => each.outcome))
        .toEqual(["landed", "unsent"]);
      expect(env.runs.map(askedIn)).toEqual(["first request"]);
      offConsent();
    } finally {
      await env.shutdown();
    }
  });

  // protects=a deferred Send now's fix words follow what the conversation's own program can read at hand-off (#4113); fails_when=the words stay as they were when the request was held, or follow another program's reach
  it("gives a deferred Send now the fix words its own program may read at hand-off", async () => {
    const receivedByAsk: Record<string, string> = {};
    let currentPreflight = gate();
    const env = await setup({
      folderIds: [],
      preflightFresh: async () => false,
      status: async () => {
        currentPreflight.reached();
        await currentPreflight.shut;
        return { kind: "ready" };
      },
      run: async (request) => {
        const { first } = meanwhileOf(request);
        const next = await first;
        receivedByAsk[askedIn(request)] = next.prompt;
        request.progress?.({ kind: "taken", id: next.id });
        return { kind: "finished", reply: "Done." };
      },
    });
    try {
      const notesFolder = await env.core.createLibraryGroup({ name: "Notes", description: "" });
      const docsFolder = await env.core.createLibraryGroup({ name: "Docs", description: "" });
      const { id: mindId } = await env.core.createMind({
        title: "Harbour notes",
        folderId: notesFolder.id,
      });
      const quoteText = "UNIQUE_DEFERRED_QUOTE_MARKER";
      const fix: NoteFixRequest = {
        language: "en",
        sentences: [
          {
            sentence: "Quota is 10.",
            verdict: "contradicted",
            quote: quoteText,
            checkId: "check-quota",
          },
        ],
      };
      const doc = await createFixQuoteDocument(env.core, docsFolder.id, fix.sentences);
      await writeFixQuoteMarks(env.core, mindId, doc, fix.sentences);

      // Keep a second pairing sharing everything so only Pairing 1's own reach gates its fix quotes.
      await env.core.setAgentsEnabled(true);
      await env.core.connectAgent({
        name: "Other Claude",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });

      // Case 1: Pairing 1 shares all Documents -> the quote is sent at hand-off.
      await env.core.updateAgent(env.pairingId, { folderIds: [ALL_SHARED_ID] });
      const ask1 = env.core.askInNote({
        mindId,
        pairingId: env.pairingId,
        conversationId: null,
        words: "run with share",
      });
      await currentPreflight.at;
      const follow1 = await env.core.askInNote({
        mindId,
        pairingId: env.pairingId,
        words: "Fix quota.",
        fix,
      });
      await env.core.sendNowInNote(convOf(follow1), idOf(follow1));
      currentPreflight.open();
      await ask1;
      await expect.poll(() => receivedByAsk["run with share"]).toBeDefined();
      expect(receivedByAsk["run with share"]).toContain(quoteText);

      // Case 2: Pairing 1 loses access to docsFolder during preflight (while Other Claude keeps it)
      // -> the quote is left out for Pairing 1.
      currentPreflight = gate();
      const ask2 = env.core.askInNote({
        mindId,
        pairingId: env.pairingId,
        conversationId: null,
        words: "run without share",
      });
      await currentPreflight.at;
      const follow2 = await env.core.askInNote({
        mindId,
        pairingId: env.pairingId,
        words: "Fix quota again.",
        fix,
      });
      await env.core.sendNowInNote(convOf(follow2), idOf(follow2));
      await env.core.updateAgent(env.pairingId, { folderIds: [notesFolder.id] });
      currentPreflight.open();
      await ask2;
      await expect.poll(() => receivedByAsk["run without share"]).toBeDefined();
      expect(receivedByAsk["run without share"]).not.toContain(quoteText);
    } finally {
      await env.shutdown();
    }
  });

  // protects=a pressed Send now whose program is turned off while its row can't be kept as Not sent goes back to Held in every window, with Send now, Edit and Discard, and nothing runs (#4113); fails_when=the pressed request keeps showing Waiting, its editor refuses to open, or a run starts
  it("shows a pressed request Held again when its program is turned off and its row can't be kept Not sent", async () => {
    const preflight = gate();
    const env = await setup({
      status: async () => {
        preflight.reached();
        await preflight.shut;
        return { kind: "ready" };
      },
      run: async () => ({ kind: "finished", reply: "Should not run." }),
    });
    const db = openDatabase(join(env.dataDir, DATABASE_FILE));
    try {
      const turn1Promise = env.core.askInNote({ mindId: env.mindId, words: "first request" });
      await preflight.at;
      const turn2 = await env.core.askInNote({ mindId: env.mindId, words: "urgent follow-up" });
      const convId = convOf(turn2);
      const turn2Id = idOf(turn2);
      await env.core.sendNowInNote(convId, turn2Id);
      expect((await env.core.noteConversation(convId)).map(recordOf)).toEqual([
        ["first request", "", "working"],
        ["urgent follow-up", "", "waiting"],
      ]);

      db.run(`CREATE TRIGGER refuse_unsent BEFORE UPDATE ON own_ai_turns
        WHEN OLD.id = '${turn2Id}' AND NEW.outcome = 'unsent'
        BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
      const eventsBefore = env.events.length;
      const turnedOff = env.core.setOwnAiProgram("claude-code", false);
      await expect
        .poll(async () => (await env.core.noteConversation(convId)).at(-1)?.outcome)
        .toBe("held");
      const told = env.events
        .slice(eventsBefore)
        .filter((each) => each.conversationId === convId)
        .at(-1);
      expect(told?.held).toEqual([turn2Id]);
      expect(told?.queued ?? []).toEqual([]);
      await expect(
        env.core.editHeldInNote({
          conversationId: convId,
          turnId: turn2Id,
          clientId: "win-1",
          edit: { kind: "open" },
        }),
      ).resolves.toBe(true);

      preflight.open();
      await turnedOff;
      await turn1Promise;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(env.runs).toHaveLength(0);
      db.run("DROP TRIGGER refuse_unsent");
    } finally {
      db.close();
      await env.shutdown();
    }
  });

  // protects=a Discard from a second window on a request the first window just sent with Send now is taken until the AI takes the request, and then refused, so the request is sent once or never and never lost (#4113); fails_when=a discarded request still reaches the AI, a taken one is discarded, or either is sent twice
  it("takes a second window's Discard of a request sent with Send now until its AI takes it, then refuses it", async () => {
    const runGates = [gate(), gate()];
    const took = gate();
    const afterTake = gate();
    const offered: string[][] = [];
    const env = await setup({
      status: async () => ({ kind: "ready" }),
      run: async (request) => {
        const runIndex = offered.length;
        const runGate = runGates[runIndex];
        offered.push([]);
        runGate?.reached();
        await runGate?.shut;
        const { sent, first } = meanwhileOf(request);
        const next = runIndex === 1 ? await first : sent[0];
        offered[offered.length - 1] = sent.map((each) => each.id);
        if (next) {
          request.progress?.({ kind: "taken", id: next.id });
          took.reached();
          await afterTake.shut;
        }
        return { kind: "finished", reply: `Reply: ${askedIn(request)}` };
      },
    });
    try {
      const first = env.core.askInNote({ mindId: env.mindId, words: "first request" });
      await runGates[0]?.at;
      const discarded = await env.core.askInNote({ mindId: env.mindId, words: "second thought" });
      const convId = convOf(discarded);
      await env.core.sendNowInNote(convId, idOf(discarded));
      expect(await env.core.discardInNote(convId, idOf(discarded))).toBe(true);
      runGates[0]?.open();
      await first;
      await expect
        .poll(async () => (await env.core.noteConversation(convId)).map(recordOf))
        .toEqual([["first request", "Reply: first request", "landed"]]);
      expect(offered[0]).toEqual([]);

      const later = env.core.askInNote({ mindId: env.mindId, words: "third request" });
      await runGates[1]?.at;
      const kept = await env.core.askInNote({ mindId: env.mindId, words: "late thought" });
      await env.core.sendNowInNote(convOf(kept), idOf(kept));
      runGates[1]?.open();
      await took.at;
      expect(await env.core.discardInNote(convOf(kept), idOf(kept))).toBe(false);
      afterTake.open();
      await later;
      await expect
        .poll(async () => (await env.core.noteConversation(convOf(kept))).map(recordOf).slice(-2))
        .toEqual([
          ["third request", "", "landed"],
          ["late thought", "Reply: third request", "landed"],
        ]);
      expect(offered).toEqual([[], [idOf(kept)]]);
      expect(env.runs.map(askedIn)).toEqual(["first request", "third request"]);
      expect(env.maxConcurrent()).toBe(1);
    } finally {
      await env.shutdown();
    }
  });

  // protects=stopPairingWork aborts every in-flight preparation and active run for the pairing before invoking closeWarm (#4113); fails_when=closeWarm is awaited while preflighting entries are still unaborted
  it("aborts preflighting and running entries strictly before closing warm connections", async () => {
    const order: string[] = [];
    const preflightStop = new AbortController();
    const runningStop = new AbortController();
    const otherStop = new AbortController();
    const preflightEnded = gate();
    const runningEnded = gate();
    const warmGate = gate();
    preflightStop.signal.addEventListener("abort", () => order.push("abort:preflight"));
    runningStop.signal.addEventListener("abort", () => order.push("abort:running"));
    const preflighting = new Map([
      ["c1", { pairing: { id: "p1" }, stop: preflightStop, ended: preflightEnded.shut }],
      ["c-other", { pairing: { id: "p2" }, stop: otherStop, ended: Promise.resolve() }],
    ]);
    const running = new Map([
      ["c2", { pairing: { id: "p1" }, stop: runningStop, ended: runningEnded.shut }],
    ]);
    let closeCalls = 0;
    const done = stopPairingWork({
      pairingId: "p1",
      running,
      preflighting,
      closeWarm: async () => {
        closeCalls += 1;
        order.push(`closeWarm:${closeCalls}`);
        expect(preflightStop.signal.aborted).toBe(true);
        expect(runningStop.signal.aborted).toBe(true);
        expect(otherStop.signal.aborted).toBe(false);
        if (closeCalls === 1) {
          warmGate.reached();
          await warmGate.shut;
        }
      },
    });
    await warmGate.at;
    expect(order).toEqual(["abort:preflight", "abort:running", "closeWarm:1"]);
    warmGate.open();
    preflightEnded.open();
    runningEnded.open();
    await done;
    expect(order).toEqual(["abort:preflight", "abort:running", "closeWarm:1", "closeWarm:2"]);
  });
});
