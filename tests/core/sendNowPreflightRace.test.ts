/**
 * Preflight concurrency in Note conversations (#4113): Send now, Stop, Discard, Edit, and window
 * close while an earlier turn is still in preflight must never start a second concurrent run on
 * the same conversation, overwrite the live Running entry, or lose the pressed request.
 */
import { rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import {
  ALL_SHARED_ID,
  type NoteRequestStart,
  type NoteTurn,
  type NoteTurnEvent,
} from "../../src/core/api";
import { startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";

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
  request.own?.meanwhile?.((id, prompt) =>
    sent.push({ id, prompt: typeof prompt === "function" ? prompt() : prompt }),
  );
  return sent;
};

describe("Note conversation preflight concurrency (#4113)", () => {
  async function setup(options: {
    status: () => Promise<OwnAiStatus>;
    run: (request: RunRequest) => Promise<RunEnd>;
    preflightFresh?: () => Promise<boolean>;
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
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const { id: mindId } = await core.createMind({ title: "Harbour notes" });
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));
    return {
      core,
      mindId,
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
        const sent = meanwhileOf(request);
        request.progress?.({ kind: "said", text: "Starting Turn 1." });
        step.reached();
        await step.shut;
        receivedMeanwhile.push(...sent);
        const [next] = sent;
        if (next) request.progress?.({ kind: "taken", id: next.id });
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

      // Pressing Send now while Turn 1 is still preflighting must NOT start a second run.
      await env.core.sendNowInNote(convId, turn2Id);
      expect(env.runs).toHaveLength(0);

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
      await env.core.askInNote({
        mindId: env.mindId,
        words: "held three",
        clientId: "win-1",
      });
      const convId = convOf(turn2);

      // Edit open & cancel on turn2, then discard turn2, then close win-1 — all while Turn 1 is preflighting.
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
      env.core.windowGone("win-1");

      // Zero runs must have started while Turn 1 is still preflighting!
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

      // Turn 1 finishes unwinding while Turn 2 is actively preflighting on the same conversation.
      preflight1.open();
      await turn1Promise;
      expect(env.runs).toHaveLength(0);

      // Now release Turn 2's preflight: only Turn 2 runs and lands cleanly.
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
        ]);
      expect(env.runs.map(askedIn)).toEqual(["second request after stop"]);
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
        const sent = meanwhileOf(request);
        if (asked === "note A run") {
          noteARun.reached();
          await noteARun.shut;
          return { kind: "finished", reply: request.signal.aborted ? "" : "Done A." };
        }
        noteBRun.reached();
        await noteBRun.shut;
        receivedByConversation.set(asked, [...sent]);
        const [next] = sent;
        if (next) request.progress?.({ kind: "taken", id: next.id });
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
});
