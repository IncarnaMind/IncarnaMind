/**
 * One line for one press of Write notes that never reaches the User's own AI (#4319): a press
 * handed over by its link leaves no line, and a refused press takes the place of the Note's earlier
 * press that was never sent, with its own reason. A request the User typed, and a press that was
 * sent, always keep their line.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CoreAdapters, OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import type { NoteRequestPurpose } from "../../src/core/api";
import { startLiveAgentMeeting } from "../helpers/liveAgentMeeting";
import { until } from "../helpers/transcription";

type Summarize = NonNullable<CoreAdapters["summarizeWithMeetingAgent"]>;

const WRITE_NOTES: NoteRequestPurpose = { kind: "meeting-notes" };

/** The User's own AI program, as the preflight finds it: installed, signed in, allowed. */
function program() {
  const state: {
    installed: boolean;
    status: OwnAiStatus;
    fresh: boolean;
    consent: boolean;
    /** Holds a run until it settles. */
    running?: Promise<void>;
  } = {
    installed: true,
    status: { kind: "ready" },
    fresh: true,
    consent: true,
  };
  const adapter: OwnAiRunner = {
    installed: async () => state.installed,
    status: async () => state.status,
    preflightFresh: async () => state.fresh,
    purge: async () => true,
    choosesModes: (client) => client === "claude-code",
    async run(request) {
      request.started?.();
      await state.running;
      return { kind: "finished", reply: "Wrote the notes." };
    },
  };
  return { state, adapter };
}

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function stoppedMeeting(own: ReturnType<typeof program>) {
  const started = await startLiveAgentMeeting(
    vi.fn<Summarize>(),
    false,
    ["The launch is on Friday."],
    "claude-code",
    { ownAi: own.adapter },
  );
  const { core, meeting } = started;
  closers.push(() => core.close());
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, own.state.consent);
  });
  started.push(4500);
  await until(core, meeting.id, (state) => state.lines >= 1);
  await core.stopMeeting(meeting.id);
  await until(core, meeting.id, (state) => state.state === "saved" && !!state.documentId);
  const mindId = meeting.mindId;
  const ask = async (words: string, purpose?: NoteRequestPurpose) =>
    core.askInNote({
      mindId,
      pairingId: started.pairing.id,
      conversationId: await core.latestNoteConversation(mindId),
      words,
      ...(purpose && { purpose }),
    });
  const lines = async () => {
    const conversationId = await core.latestNoteConversation(mindId);
    const turns = conversationId ? await core.noteConversation(conversationId) : [];
    return turns.map((turn) => [turn.request.split("\n")[0], turn.outcome, turn.problem ?? null]);
  };
  return { core, mindId, pairingId: started.pairing.id, ask, lines };
}

const PRESS = "Write the notes from the call";
const EDITED = "Write the notes from the call, and name an owner for each point";

describe("one line for one press of Write notes (#4319)", { timeout: 60_000 }, () => {
  type Meeting = Awaited<ReturnType<typeof stoppedMeeting>>;
  test.each([
    [
      "the program isn't installed and never was",
      (own: ReturnType<typeof program>) => {
        own.state.installed = false;
      },
    ],
    [
      "the User took back sending to it",
      async (_own: ReturnType<typeof program>, meeting: Meeting) => {
        await meeting.core.revokeConsent("hosted-agents", `agent:${meeting.pairingId}`);
      },
    ],
    [
      "its settings can't be read",
      (own: ReturnType<typeof program>) => {
        own.state.status = { kind: "settings-unreadable" };
      },
    ],
    [
      "it can't run here",
      (own: ReturnType<typeof program>) => {
        own.state.status = { kind: "unsupported" };
      },
    ],
  ])("a press handed over by its link leaves no line when %s", async (_why, handOver) => {
    const own = program();
    const meeting = await stoppedMeeting(own);
    await handOver(own, meeting);
    const { ask, lines } = meeting;
    expect(await ask(PRESS, WRITE_NOTES)).toMatchObject({ kind: "link" });
    expect(await ask(PRESS, WRITE_NOTES)).toMatchObject({ kind: "link" });
    expect(await lines()).toEqual([]);
  });

  test("two refusals in a row leave one line, with the latest reason", async () => {
    const own = program();
    own.state.status = { kind: "signed-out" };
    const { ask, lines } = await stoppedMeeting(own);
    expect(await ask(PRESS, WRITE_NOTES)).toMatchObject({ kind: "problem", problem: "signed-out" });
    own.state.status = { kind: "missing" };
    expect(await ask(PRESS, WRITE_NOTES)).toMatchObject({
      kind: "problem",
      problem: "unreachable",
    });
    expect(await lines()).toEqual([[PRESS, "unsent", "unreachable"]]);
  });

  test("a refusal after a press that was sent keeps the sent one", async () => {
    const own = program();
    const { ask, lines } = await stoppedMeeting(own);
    const sent = await ask(PRESS, WRITE_NOTES);
    expect(sent).toMatchObject({ kind: "started" });
    await vi.waitFor(async () => expect((await lines())[0]?.[1]).toBe("landed"));
    own.state.fresh = false;
    own.state.installed = false;
    expect(await ask(PRESS, WRITE_NOTES)).toMatchObject({ kind: "problem", problem: "missing" });
    own.state.installed = true;
    own.state.status = { kind: "signed-out" };
    expect(await ask(PRESS, WRITE_NOTES)).toMatchObject({ kind: "problem", problem: "signed-out" });
    expect(await lines()).toEqual([
      [PRESS, "landed", null],
      [PRESS, "unsent", "signed-out"],
    ]);
  });

  test("a request the User typed is never taken by a refused press, nor takes one's place", async () => {
    const own = program();
    own.state.status = { kind: "signed-out" };
    const { ask, lines } = await stoppedMeeting(own);
    await ask(PRESS, WRITE_NOTES);
    await ask("Add the owners to each point");
    await ask(PRESS, WRITE_NOTES);
    expect(await lines()).toEqual([
      ["Add the owners to each point", "unsent", "signed-out"],
      [PRESS, "unsent", "signed-out"],
    ]);
  });

  test("a request typed with the press's own words neither takes a press's line nor gives up its own", async () => {
    const own = program();
    own.state.status = { kind: "signed-out" };
    const { ask, lines } = await stoppedMeeting(own);
    await ask(PRESS, WRITE_NOTES);
    await ask(PRESS);
    own.state.status = { kind: "settings-unreadable" };
    expect(await ask(PRESS)).toMatchObject({ kind: "link" });
    expect(await lines()).toEqual([
      [PRESS, "unsent", "signed-out"],
      [PRESS, "unsent", "signed-out"],
      [PRESS, "unsent", null],
    ]);
  });

  test("a waiting press whose words the User edited keeps its line when the next press is refused", async () => {
    const own = program();
    let finish = () => {};
    own.state.running = new Promise((done) => {
      finish = done;
    });
    const { core, ask, lines } = await stoppedMeeting(own);
    expect(await ask("Add the owners to each point")).toMatchObject({ kind: "started" });
    const waiting = await ask(PRESS, WRITE_NOTES);
    if (waiting.kind !== "sent") throw new Error(`The press did not wait: ${waiting.kind}.`);
    const edit = { conversationId: waiting.conversationId, turnId: waiting.turnId, clientId: "w" };
    await core.editHeldInNote({ ...edit, edit: { kind: "open" } });
    await core.editHeldInNote({ ...edit, edit: { kind: "save", words: EDITED } });
    own.state.fresh = false;
    own.state.status = { kind: "signed-out" };
    finish();
    await vi.waitFor(async () => expect((await lines())[1]?.[1]).toBe("unsent"));
    expect(await ask(PRESS, WRITE_NOTES)).toMatchObject({ kind: "problem", problem: "signed-out" });
    expect(await lines()).toEqual([
      ["Add the owners to each point", "landed", null],
      [EDITED, "unsent", "signed-out"],
      [PRESS, "unsent", "signed-out"],
    ]);
  });

  test.each([
    ["as pressed", PRESS],
    ["with its words edited", EDITED],
  ])(
    "a waiting press that goes by its link when it starts keeps its line, %s",
    async (_how, words) => {
      const own = program();
      let finish = () => {};
      own.state.running = new Promise((done) => {
        finish = done;
      });
      const { core, ask, lines } = await stoppedMeeting(own);
      expect(await ask("Add the owners to each point")).toMatchObject({ kind: "started" });
      const waiting = await ask(PRESS, WRITE_NOTES);
      if (waiting.kind !== "sent") throw new Error(`The press did not wait: ${waiting.kind}.`);
      if (words !== PRESS) {
        const edit = {
          conversationId: waiting.conversationId,
          turnId: waiting.turnId,
          clientId: "w",
        };
        await core.editHeldInNote({ ...edit, edit: { kind: "open" } });
        await core.editHeldInNote({ ...edit, edit: { kind: "save", words } });
      }
      own.state.fresh = false;
      own.state.status = { kind: "unsupported" };
      finish();
      await vi.waitFor(async () => expect((await lines())[1]?.[1]).toBe("unsent"));
      expect(await lines()).toEqual([
        ["Add the owners to each point", "landed", null],
        [words, "unsent", null],
      ]);
    },
  );
});
