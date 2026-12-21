/**
 * The input at a Note's foot, the window's side (#3627, #3731): a request goes to the core, the
 * label follows what the core says of it, the changes it made in the Note asked from are applied
 * once, in the window that asked, through the assistant's own path (`applyTurn`), a connection
 * that may only read is let to propose changes in place, and the active conversation follows the
 * User across Notes.
 */
import { isDeepStrictEqual } from "node:util";
import { Editor, getSchema } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { DOMParser } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  type AgentPairing,
  type AskAgentInput,
  type AskAgentResult,
  MIND_CONTENT_FIELD,
  type NoteConversationSummary,
  type NoteRequestInput,
  type NoteRequestStart,
  type NoteTurnEvent,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
import { noteTurnPacket } from "../../src/shared/noteTurnStream";
import { NODE_CHARACTER, recordProposalRequest } from "../../src/shared/proposals";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
const claude = { id: "p1", name: "Claude Code", client: "claude-code" } as AgentPairing;
const bridge = {
  turns: [] as ((event: NoteTurnEvent) => void)[],
  on: (event: string, listener: (event: NoteTurnEvent) => void) => {
    if (event === "agents.noteTurn") bridge.turns.push(listener);
    return () => undefined;
  },
  start: {
    kind: "started",
    pairing: claude,
    conversationId: "c1",
    turnId: "t1",
  } as NoteRequestStart,
  asked: [] as NoteRequestInput[],
  askInNote: async (input: NoteRequestInput) => {
    bridge.asked.push(input);
    return bridge.start;
  },
  updated: [] as unknown[],
  updateAgent: async (pairingId: string, input: unknown) => {
    bridge.updated.push([pairingId, input]);
    return claude;
  },
  listAgentsToAsk: async () => [claude],
  handed: [] as AskAgentInput[],
  askAgent: async (input: AskAgentInput): Promise<AskAgentResult> => {
    bridge.handed.push(input);
    return { kind: "opened" };
  },
  now: null as NoteTurnEvent | null,
  noteTurnNow: async () => bridge.now,
  runningTurns: [] as NoteTurnEvent[],
  noteRunningTurns: async () => bridge.runningTurns,
  discardInNote: async () => true,
  stops: [] as string[],
  stopInNote: async (key: string) => {
    bridge.stops.push(key);
  },
  conversations: [] as NoteConversationSummary[],
  noteConversations: async () => bridge.conversations,
  latestByMind: {} as Record<string, string | null>,
  latestCalls: [] as [string, string | undefined][],
  latestNoteConversation: async (mindId: string, pairingId?: string) => {
    bridge.latestCalls.push([mindId, pairingId]);
    return bridge.latestByMind[mindId] ?? null;
  },
  deleted: [] as string[],
  deleteNoteConversation: async (conversationId: string) => {
    bridge.deleted.push(conversationId);
    bridge.conversations = bridge.conversations.filter((each) => each.id !== conversationId);
  },
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
vi.stubGlobal("window", view);
vi.stubGlobal("document", page);
vi.stubGlobal("navigator", { userAgent: "node" });
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
vi.stubGlobal("requestAnimationFrame", (callback: () => void) => setTimeout(callback, 0));
vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
vi.stubGlobal("getComputedStyle", () => ({
  fontStyle: "",
  fontWeight: "",
  fontSize: "",
  fontFamily: "",
}));

const applyTurn = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../src/renderer/src/askedChanges", async (original) => ({
  ...(await original<typeof import("../../src/renderer/src/askedChanges")>()),
  applyTurn,
}));

const {
  allowAndAskAgain,
  askAgainInNote,
  askedAgain,
  askedFromTurn,
  askFromSelection,
  askFromStoredTurn,
  askFromUnseenTurn,
  askInNote,
  deleteNoteConversation,
  discardInNote,
  discardUnsentInNote,
  editRequest,
  firstWordsOf,
  isGoing,
  keepInInput,
  seedConversationFor,
  seedRunning,
  selectConversation,
  selectedForRequest,
  sendUnsent,
  setNoteDraft,
  startNewConversation,
  stopInNote,
  turnApplied,
  useEditedRequests,
  useNoteAsks,
  useNoteColumns,
  useNoteConversations,
  useNoteTrails,
  withGivenBack,
  withoutCitations,
  writingAsAsked,
} = await import("../../src/renderer/src/ownAiInNote");
const { putNoteAgents, useAskable } = await import("../../src/renderer/src/askYourAiStore");
const { useNotices } = await import("../../src/renderer/src/notices");
const { useUndo } = await import("../../src/renderer/src/undo");
const { waitForNoteTurn } = await import("../../src/renderer/src/citationUpdateState");
const { clientId } = await import("../../src/renderer/src/clientId");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { appliedIn, pendingIn, ProposalReview, resolveInEditor } = await import(
  "../../src/renderer/src/editor/proposalReview"
);
const { registerMindEditor } = await import("../../src/renderer/src/editor/openEditors");

const event = (rest: Partial<NoteTurnEvent>): NoteTurnEvent => ({
  conversationId: "c1",
  mindId: "m1",
  turnId: "t1",
  pairingId: "p1",
  state: "working",
  doing: null,
  startedAt: "2026-11-22T10:00:00.000Z",
  problem: null,
  reply: "",
  citations: [],
  checkDoc: null,
  applied: [],
  waiting: [],
  made: [],
  fresh: false,
  renewed: false,
  quiet: false,
  model: null,
  steps: [],
  documentsFound: 0,
  questions: [],
  mode: null,
  modeNew: false,
  queued: [],
  held: [],
  askedIn: null,
  ...rest,
});
const tell = (each: NoteTurnEvent) => {
  for (const listener of bridge.turns) listener(each);
};
const ask = (conversationId = "c1") => useNoteAsks.getState().byConversation[conversationId];

beforeEach(() => {
  applyTurn.mockClear();
  bridge.asked = [];
  bridge.updated = [];
  bridge.handed = [];
  bridge.deleted = [];
  bridge.stops = [];
  bridge.runningTurns = [];
  bridge.conversations = [];
  bridge.latestByMind = {};
  bridge.latestCalls = [];
  bridge.start = { kind: "started", pairing: claude, conversationId: "c1", turnId: "t1" };
  useNoteAsks.setState({
    byConversation: {},
    pendingByPairing: {},
    lastByMind: {},
    endedByTurn: {},
  });
  useNoteColumns.setState({
    open: false,
    activeByPairing: {},
    seeded: {},
    draftByMind: {},
    at: null,
    changed: 0,
    turnsCache: null,
    historyOpenRequested: false,
  });
  useNoteConversations.setState({ list: [], loaded: false });
  try {
    localStorage.clear();
  } catch {
    // ignore
  }
});

describe("the input at a Note's foot (#3627)", () => {
  test("retains live steps without sending completed reasoning again", async () => {
    const conversationId = "streamed-conversation";
    const turnId = "streamed-steps";
    const earlier = { kind: "reasoning", id: "first", text: "Read the report." } as const;
    const preview = { kind: "call", tool: "hand_over_file", summary: "", going: true } as const;
    await seedRunning(conversationId);
    const initial = event({ conversationId, turnId, steps: [earlier, preview] });
    tell(initial);
    expect(useNoteTrails.getState().byTurn[turnId]?.steps).toEqual([earlier, preview]);

    const finished = event({ conversationId, turnId, state: "stopped", steps: [earlier] });
    const packet = noteTurnPacket(finished, initial.steps, isDeepStrictEqual);
    expect(packet.steps).toEqual([]);
    tell(packet);

    expect(useNoteTrails.getState().byTurn[turnId]?.steps).toEqual([earlier]);
  });

  // protects=the label follows the request: working, what the agent is doing, then what it did; the changes it made in the Note asked from are applied once, through the assistant's own path, with what the line counts; fails_when=the label doesn't follow, the changes aren't applied, or they are applied twice
  test("follows a request, and applies its changes once in the window that asked", async () => {
    expect(await askInNote("m1", { words: "shorter", quote: "", selection: null })).toBe("started");
    expect(bridge.asked).toEqual([{ mindId: "m1", words: "shorter", clientId }]);
    expect(ask()).toMatchObject({ state: "working", agent: "Claude Code" });
    const reading = { kind: "call", tool: "read_mind", summary: "Ferry notes", count: 1 } as const;
    tell(event({ doing: reading }));
    expect(ask()?.doing).toEqual(reading);
    const applied = [{ mindId: "m1", request: "r1", changed: 1, added: 0, tables: 0 }];
    tell(event({ state: "landed", applied, reply: "Shorter." }));
    expect(ask()).toMatchObject({ state: "landed", changed: 1, reply: "Shorter." });
    await vi.waitFor(() => expect(applyTurn).toHaveBeenCalledOnce());
    expect(applyTurn).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ mindId: "m1", requests: ["r1"], changed: 1, wrote: 0 }),
      expect.any(Function),
      { made: false, created: false, askedFrom: null },
    );
    tell(event({ state: "landed", applied }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(applyTurn).toHaveBeenCalledOnce();
  });

  // protects=a request that ended stays ended, whatever of it the window hears later, and says it is quiet only while it works; fails_when=a late word puts the line back on Working with nothing to stop, or a quiet sign outlives the run
  test("keeps an ended request ended, and its quiet sign to its run", async () => {
    await askInNote("m1", { words: "shorter", quote: "", selection: null });
    tell(event({ quiet: true }));
    expect(ask()?.quiet).toBe(true);
    tell(event({ quiet: false }));
    expect(ask()?.quiet).toBe(false);
    tell(event({ quiet: true }));
    tell(event({ state: "landed", reply: "Shorter.", quiet: true }));
    expect(ask()).toMatchObject({ state: "landed", quiet: false });
    tell(event({ state: "working", doing: { kind: "thinking" } }));
    expect(ask()).toMatchObject({ state: "landed", reply: "Shorter." });
  });

  // protects=a request that had to begin a new conversation, Claude Code having lost the Note's, says so once in the window that asked; fails_when=the User never learns the AI forgot what came before
  test("says when a request began a new conversation", async () => {
    await askInNote("m1", { words: "shorter", quote: "", selection: null });
    tell(event({ state: "landed", reply: "Shorter.", fresh: true }));
    expect(useNotices.getState().confirmation).toMatchObject({ message: "noteAsk.fresh" });
  });

  // protects=what reads the Notes after a turn, such as Write notes' Check, waits until every Note the turn changed is applied, even when one of them fails, and the failure is said (#3762); fails_when=the first Note's failure lets the wait end while another Note's changes are still being applied, or the failure goes unsaid
  test("waits for every Note's changes, one failing or not, before the turn counts as applied", async () => {
    await askInNote("m1", { words: "shorter", quote: "", selection: null });
    const later = Promise.withResolvers<undefined>();
    applyTurn
      .mockImplementationOnce(async () => {
        throw new Error("This note couldn’t be changed.");
      })
      .mockImplementationOnce(() => later.promise);
    tell(
      event({
        state: "landed",
        applied: [
          { mindId: "m1", request: "r1", changed: 1, added: 0, tables: 0 },
          { mindId: "m2", request: "r2", changed: 1, added: 0, tables: 0 },
        ],
      }),
    );
    await vi.waitFor(() => expect(applyTurn).toHaveBeenCalledTimes(2));
    let done = false;
    void turnApplied("t1").then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toBe(false);
    later.resolve(undefined);
    await vi.waitFor(() => expect(done).toBe(true));
    expect(useNotices.getState().errors).toEqual([
      expect.objectContaining({ message: "This note couldn’t be changed." }),
    ]);
  });

  // protects=a request taken while a call of the one before still runs takes the line at once, and each request's end applies its own changes once in the window that asked, whichever ends first, the earlier never taking the line back (#3765); fails_when=the line stays on the earlier request, an end heard while another request has the line is dropped and its changes never applied, or the earlier request's late end replaces the later one's line
  test("follows the request taken next while the one before ends late, and applies each one's changes", async () => {
    await askInNote("m1", { words: "shorter", quote: "", selection: null });
    tell(event({ turnId: "t1", startedAt: "2026-11-22T10:00:00.000Z" }));
    bridge.start = { kind: "sent", pairing: claude, conversationId: "c1", turnId: "t2" };
    expect(await askInNote("m1", { words: "and the fares", quote: "", selection: null })).toBe(
      "sent",
    );
    tell(event({ turnId: "t1", queued: ["t2"] }));
    const later = { turnId: "t2", startedAt: "2026-11-22T10:00:05.000Z" };
    tell(event({ ...later }));
    expect(ask()).toMatchObject({ turnId: "t2", state: "working" });
    const second = [{ mindId: "m1", request: "r2", changed: 1, added: 0, tables: 0 }];
    tell(event({ ...later, state: "landed", applied: second, reply: "A tenth." }));
    await vi.waitFor(() => expect(applyTurn).toHaveBeenCalledOnce());
    expect(applyTurn).toHaveBeenLastCalledWith(
      "t2",
      expect.objectContaining({ requests: ["r2"] }),
      expect.any(Function),
      expect.anything(),
    );
    const first = [{ mindId: "m1", request: "r1", changed: 1, added: 0, tables: 0 }];
    tell(event({ turnId: "t1", state: "landed", applied: first }));
    await vi.waitFor(() => expect(applyTurn).toHaveBeenCalledTimes(2));
    expect(applyTurn).toHaveBeenLastCalledWith(
      "t1",
      expect.objectContaining({ requests: ["r1"] }),
      expect.any(Function),
      expect.anything(),
    );
    expect(ask()).toMatchObject({ turnId: "t2", state: "landed", reply: "A tenth." });
  });

  // protects=a request another window sent shows its line here but applies only there; fails_when=two windows apply one turn's changes
  test("doesn't apply a turn another window asked", async () => {
    tell(
      event({
        turnId: "t9",
        state: "landed",
        applied: [{ mindId: "m1", request: "r9", changed: 1, added: 0, tables: 0 }],
      }),
    );
    expect(ask()?.state).toBe("landed");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(applyTurn).not.toHaveBeenCalled();
  });

  // protects=a connection that may only read is let to propose changes from the Note, the switch Settings shows, and the same request goes again with its selection; fails_when=Allow sends the User to Settings, forgets the request, or loses its selection
  test("lets the agent propose changes, and sends the same request again", async () => {
    const selection = [{ blockId: "a", before: "The ", after: "." }];
    await askInNote("m1", { words: "bold", quote: "ferry", selection });
    tell(event({ state: "failed", problem: "read-only" }));
    expect(ask()?.problem).toBe("read-only");
    bridge.start = { kind: "started", pairing: claude, conversationId: "c1", turnId: "t2" };
    await allowAndAskAgain("m1", "c1");
    expect(bridge.updated).toEqual([["p1", { propose: true }]]);
    expect(bridge.asked.at(-1)).toEqual({
      mindId: "m1",
      conversationId: "c1",
      words: "bold",
      quote: "ferry",
      selection,
      clientId,
    });
    expect(ask()).toMatchObject({ state: "working", turnId: "t2" });
  });

  // protects=a request another window sent, taken after this window's, is sent again by its own record, never with this window's earlier words and selection (#3765); fails_when=Try again on the later request sends the earlier one's words, and its changes apply at once to the earlier selection
  test("sends a request another window sent again by its own record", async () => {
    const selection = [{ blockId: "a", before: "The ", after: "." }];
    await askInNote("m1", { words: "bold", quote: "ferry", selection });
    tell(event({ state: "landed" }));
    tell(event({ turnId: "t9", state: "working" }));
    tell(event({ turnId: "t9", state: "failed", problem: "timeout" }));
    const failed = ask();
    if (!failed) throw new Error("Expected the later request's line");
    expect(failed.asked).toEqual({ words: "", quote: "", selection: null });
    expect(askedAgain(failed, { request: "and the dates", quote: "" })).toEqual({
      words: "and the dates",
      quote: "",
      selection: null,
    });
  });

  // protects=Send on a request never sent, pressed twice quickly, sends it once (#3765); fails_when=the second press sends it again before the first came back
  test("sends a request never sent once for two quick presses", async () => {
    const turn = { id: "t5", request: "and add a title" };
    await Promise.all([sendUnsent("c1", "m1", turn), sendUnsent("c1", "m1", turn)]);
    expect(bridge.asked).toEqual([
      {
        mindId: "m1",
        conversationId: "c1",
        words: "and add a title",
        clientId,
        replacingTurnId: "t5",
      },
    ]);
  });

  // protects=askInNote forwards explicit purpose to core.askInNote, and re-asking from a stored Write notes turn via sendUnsent, askedAgain, allowAndAskAgain, or askFromStoredTurn preserves purpose (#4267); fails_when=askInNote or any stored-turn re-ask drops purpose
  test("forwards and preserves explicit Write notes purpose across askInNote, sendUnsent, askedAgain, allowAndAskAgain, and askFromStoredTurn", async () => {
    const purpose = { kind: "meeting-notes" } as const;
    await askInNote(
      "m1",
      { words: "Write the notes from the call", quote: "", selection: null, caret: "" },
      { pairingId: "p1", purpose },
    );
    expect(bridge.asked.at(-1)).toMatchObject({
      mindId: "m1",
      pairingId: "p1",
      words: "Write the notes from the call",
      purpose,
    });
    expect(ask()?.asked.purpose).toEqual(purpose);

    // sendUnsent carries stored purpose into core.askInNote.
    bridge.asked.length = 0;
    await sendUnsent("c1", "m1", {
      id: "t-unsent-write",
      request: "Write the notes from the call",
      quote: "",
      purpose,
    });
    expect(bridge.asked).toEqual([
      {
        mindId: "m1",
        conversationId: "c1",
        words: "Write the notes from the call",
        clientId,
        purpose,
        replacingTurnId: "t-unsent-write",
      },
    ]);

    // askedFromTurn / askedAgain / allowAndAskAgain / askFromStoredTurn all preserve stored purpose.
    const storedTurn = {
      id: "t-failed-write",
      mindId: "m1",
      mindTitle: "Meeting",
      mindDeleted: false,
      request: "Write the notes from the call",
      quote: "",
      reply: "",
      outcome: "failed" as const,
      problem: "read-only" as const,
      at: "2026-12-08T10:00:00.000Z",
      citations: [],
      checkDoc: null,
      questions: [],
      closed: [],
      mode: null,
      changedCount: 0,
      purpose,
    };
    expect(askedFromTurn(storedTurn)).toEqual({
      words: "Write the notes from the call",
      quote: "",
      selection: null,
      purpose,
    });
    expect(askFromStoredTurn(storedTurn, "c1", "Claude Code", "p1").asked.purpose).toEqual(purpose);

    // Simulate a failure from another window (ask.asked.words === "") falling back to stored turn.
    tell(
      event({
        conversationId: "c-other-window",
        turnId: "t-other-window",
        state: "failed",
        problem: "timeout",
      }),
    );
    const fromOtherWindow = ask("c-other-window");
    if (!fromOtherWindow) throw new Error("Expected failed ask");
    expect(fromOtherWindow.asked.words).toBe("");
    expect(askedAgain(fromOtherWindow, storedTurn)).toEqual({
      words: "Write the notes from the call",
      quote: "",
      selection: null,
      purpose,
    });

    // askFromUnseenTurn routes through askedFromTurn so OtherNoteActivityLine carries purpose.
    const unseenWrite = askFromUnseenTurn({
      conversationId: "c-unseen",
      turnId: "t-unseen",
      mindId: "m1",
      mindTitle: "Meeting",
      pairingId: "p1",
      agent: "Claude Code",
      state: "failed",
      request: "Write the notes from the call",
      quote: "",
      purpose,
      reply: "",
      problem: "timeout",
      changed: 0,
      waiting: [],
      made: [],
      at: "2026-12-08T10:00:00.000Z",
    });
    expect(unseenWrite.asked).toEqual({
      words: "Write the notes from the call",
      quote: "",
      selection: null,
      purpose,
    });
    const unseenQuoted = askFromUnseenTurn({
      conversationId: "c-unseen-quote",
      turnId: "t-unseen-quote",
      mindId: "m1",
      mindTitle: "Meeting",
      pairingId: "p1",
      agent: "Claude Code",
      state: "failed",
      request: "Tighten this paragraph",
      quote: "Selected sentence.",
      reply: "",
      problem: "timeout",
      changed: 0,
      waiting: [],
      made: [],
      at: "2026-12-08T10:00:00.000Z",
    });
    expect(unseenQuoted.asked).toEqual({
      words: "Tighten this paragraph",
      quote: "Selected sentence.",
      selection: null,
    });

    // Not-sent Send on a turn asked about selected words still sends its words, as on main (#4267).
    bridge.asked.length = 0;
    await sendUnsent("c1", "m1", {
      id: "t-unsent-quoted",
      request: "Tighten this paragraph",
      quote: "Selected sentence.",
    });
    expect(bridge.asked).toEqual([
      {
        mindId: "m1",
        conversationId: "c1",
        words: "Tighten this paragraph",
        clientId,
        replacingTurnId: "t-unsent-quoted",
      },
    ]);

    bridge.asked.length = 0;
    await allowAndAskAgain("m1", "c-missing", storedTurn, "p1");
    expect(bridge.asked.at(-1)).toMatchObject({
      mindId: "m1",
      conversationId: "c-missing",
      words: "Write the notes from the call",
      purpose,
    });
  });

  // protects=with no agent to run it in the background, the caller asks by the link and the label stays out; fails_when=a request that went nowhere shows as working
  test("leaves the link to the caller when no agent runs it", async () => {
    bridge.start = { kind: "link" };
    expect(await askInNote("m1", { words: "shorter", quote: "", selection: null })).toBe("link");
    expect(ask()).toBeUndefined();
  });

  // protects=when preflight emits working and then falls back to link, the conversation does not stay stuck working; fails_when=Working remains in useNoteAsks after askInNote returns link
  test("clears working state when preflight falls back to link after emitting working", async () => {
    const originalAsk = bridge.askInNote;
    bridge.askInNote = async (input: NoteRequestInput) => {
      bridge.asked.push(input);
      tell(
        event({
          conversationId: "c-missing",
          mindId: "m1",
          turnId: "t-missing",
          pairingId: "p1",
          state: "working",
        }),
      );
      tell(
        event({
          conversationId: "c-missing",
          mindId: "m1",
          turnId: "t-missing",
          pairingId: "p1",
          state: "stopped",
        }),
      );
      return { kind: "link" };
    };
    try {
      expect(
        await askInNote(
          "m1",
          { words: "shorter", quote: "", selection: null },
          { conversationId: null, pairingId: "p1" },
        ),
      ).toBe("link");
      expect(useNoteAsks.getState().byConversation["c-missing"]).toBeUndefined();
      expect(useNoteAsks.getState().pendingByPairing.p1).toBeUndefined();
    } finally {
      bridge.askInNote = originalAsk;
    }
  });

  // protects=Send again, Try again and Ask again on a request of the conversation, with no agent to run it in the background now, hand its words to the User's AI by the link, as Send at the input does; fails_when=the press does nothing at all
  test("sends a request again by the link when no agent runs it here", async () => {
    bridge.start = { kind: "link" };
    const asked = { words: "and the fares", quote: "", selection: null };
    expect(await askAgainInNote("m1", asked, "c1")).toBe(true);
    expect(bridge.handed).toEqual([
      expect.objectContaining({
        pairingId: "p1",
        mindId: "m1",
        ask: { kind: "question", text: "and the fares" },
      }),
    ]);
    expect(ask()).toBeUndefined();
  });

  // protects=a selection action while the conversation's request runs sends nothing and says why, as Return at the input does; fails_when=it is dropped without a word, or shown as if it were the running one
  test("doesn't send a selection action while a request runs, and says so", async () => {
    await askInNote("m1", { words: "shorter", quote: "", selection: null });
    const schema = getSchema(noteExtensions());
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: "a" }, content: [{ type: "text", text: "Fares rose." }] },
      ],
    });
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1, 6) });
    expect(await askFromSelection(state, "m1", "Explain this")).toBe("busy");
    expect(bridge.asked).toHaveLength(1);
    expect(useNotices.getState().confirmation).toMatchObject({
      message: "noteAsk.busy",
      params: { agent: "Claude Code" },
    });
  });

  // protects=a selection action the core refuses, a run another window began meanwhile going, says so as one refused here does and isn't shown as on its way (#3765); fails_when=it reads as started while nothing about the words selected was sent
  test("says so when a run begun elsewhere leaves a selection action unsent", async () => {
    bridge.start = { kind: "busy", pairing: claude };
    const schema = getSchema(noteExtensions());
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: "a" }, content: [{ type: "text", text: "Fares rose." }] },
      ],
    });
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1, 6) });
    expect(await askFromSelection(state, "m1", "Explain this")).toBe("busy");
    expect(ask()).toBeUndefined();
    expect(useNotices.getState().confirmation).toMatchObject({
      message: "noteAsk.busy",
      params: { agent: "Claude Code" },
    });
  });

  // protects=the pill shows a reply's first words as the User reads them: no Markdown marks, no Citation tokens, the first line that has words; fails_when=the pill shows "**", "*", "_", "# " or "[cite:…]"
  test("shows a reply's first words, its marks and Citation tokens left out", () => {
    expect(
      firstWordsOf("## Summary\n\n**Ten interviews** [cite:ab12cd34] say the boat is fine."),
    ).toBe("Summary");
    expect(firstWordsOf("- **Kofi** says the ramp is hard [cite:x9y8z7w6].\n- Mei agrees.")).toBe(
      "Kofi says the ramp is hard.",
    );
    expect(
      firstWordsOf(
        "I have drafted a one-page board summary covering *Harbour-Operations-Manual-2026*, `v2`, and [notes](https://example.com) (Harbour_Operations_Manual, 2*3*4).",
      ),
    ).toBe(
      "I have drafted a one-page board summary covering Harbour-Operations-Manual-2026, v2, and notes (Harbour_Operations_Manual, 2*3*4).",
    );
    expect(firstWordsOf("已完成关于*港口*运营与_码头_扩建的摘要。\n第二行")).toBe(
      "已完成关于港口运营与码头扩建的摘要。",
    );
  });

  // protects=the selection a request carries: its words, and for each top-level Block the text before and after them, which the core holds a change inside to; fails_when=the core gets offsets or text it can't compare with the Note's
  test("reads the selection as its words and the text kept around them", () => {
    const schema = getSchema(noteExtensions());
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "a" },
          content: [{ type: "text", text: "The ferry carried 212,000 passengers in 2025." }],
        },
        { type: "paragraph", attrs: { id: "b" }, content: [{ type: "text", text: "Fares rose." }] },
      ],
    });
    const from = 1 + "The ferry carried ".length;
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, from, from + "212,000 passengers".length),
    });
    expect(selectedForRequest(state)).toEqual({
      quote: "212,000 passengers",
      selection: [{ blockId: "a", before: "The ferry carried ", after: " in 2025." }],
    });
    const across = EditorState.create({
      doc,
      selection: TextSelection.create(doc, from, doc.content.size - 2),
    });
    expect(selectedForRequest(across)?.selection).toEqual([
      { blockId: "a", before: "The ferry carried ", after: "" },
      { blockId: "b", before: "", after: "." },
    ]);

    // A Citation after the words reads as one mark, as the core reads it, so dropping it is a change.
    const cited = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "c" },
          content: [
            { type: "text", text: "Fares rose." },
            { type: "citation", attrs: { passageId: "p1", quote: "Fares rose." } },
          ],
        },
      ],
    });
    const withCitation = EditorState.create({
      doc: cited,
      selection: TextSelection.create(cited, 1, 1 + "Fares".length),
    });
    expect(selectedForRequest(withCitation)?.selection).toEqual([
      { blockId: "c", before: "", after: ` rose.${NODE_CHARACTER}` },
    ]);
  });
});

describe("conversation follows across Notes (#3731)", () => {
  // protects=first open after upgrade seeds from the opened Note's newest conversation, then follows across Notes until New conversation or History switches it; fails_when=opening a second Note resets the active conversation or New conversation fails to clear activeId
  test("seeds from the first opened Note, then follows across Notes", async () => {
    bridge.conversations = [
      {
        id: "c-pier",
        pairingId: "p1",
        agent: "Claude Code",
        title: null,
        firstRequest: "Check the east pier piles",
        notes: [{ mindId: "m-pier", title: "Pier inspection", deleted: false }],
        updatedAt: "2026-11-26T10:00:00.000Z",
        running: false,
      },
      {
        id: "c-harbour",
        pairingId: "p1",
        agent: "Claude Code",
        title: null,
        firstRequest: "Summarise Berth 2",
        notes: [{ mindId: "m-harbour", title: "Harbour notes", deleted: false }],
        updatedAt: "2026-11-25T10:00:00.000Z",
        running: false,
      },
    ];
    bridge.latestByMind = { "m-pier": "c-pier", "m-harbour": "c-harbour" };

    await seedConversationFor("m-pier", "p1");
    expect(bridge.latestCalls).toEqual([["m-pier", "p1"]]);
    expect(useNoteColumns.getState().activeByPairing.p1).toBe("c-pier");

    // Opening Harbour notes does not overwrite the active conversation once seeded.
    await seedConversationFor("m-harbour", "p1");
    expect(useNoteColumns.getState().activeByPairing.p1).toBe("c-pier");

    // New conversation clears active conversation to null while leaving earlier ones in History.
    startNewConversation("p1");
    expect(useNoteColumns.getState().activeByPairing.p1).toBeNull();
    expect(useNoteColumns.getState().open).toBe(true);

    // Choosing an earlier conversation from History makes it active again.
    selectConversation("p1", "c-harbour");
    expect(useNoteColumns.getState().activeByPairing.p1).toBe("c-harbour");

    // Deleting the active conversation resets activeId to null and removes it from the list.
    await deleteNoteConversation("c-harbour");
    expect(bridge.deleted).toEqual(["c-harbour"]);
    expect(useNoteColumns.getState().activeByPairing.p1).toBeNull();
    expect(useNoteConversations.getState().list.map((each) => each.id)).toEqual(["c-pier"]);
  });
});

describe("what the User's own AI asks (#3653)", () => {
  const question = {
    id: "q1",
    action: { kind: "command" as const, value: "python3 late.py" },
    answers: ["deny" as const, "once" as const],
    suggested: [],
    forRequest: [],
    read: null,
  };

  // protects=a window opened while a question waits (on macOS, the window closed and opened again while the run goes on) shows its card and the waiting dot, from the core; fails_when=the question shows only in the window that was open when it came
  test("a window opened while a question waits reads it from the core", async () => {
    useNoteAsks.setState({ byConversation: {} });
    bridge.now = event({ questions: [question] });
    await seedRunning("c1");
    expect(ask()).toMatchObject({ state: "working", turnId: "t1", questions: [question] });
    // A window that already knows of the request keeps what it knows.
    bridge.now = event({ questions: [] });
    await seedRunning("c1");
    expect(ask()?.questions).toEqual([question]);
  });

  // protects=a question no longer shows once the request ends, whatever the event before said; fails_when=a stopped or landed request keeps its card
  test("leaves no question once the request ends", () => {
    useNoteAsks.setState({ byConversation: {} });
    tell(event({ questions: [question] }));
    expect(ask()?.questions).toEqual([question]);
    tell(event({ state: "landed", questions: [question] }));
    expect(ask()?.questions).toEqual([]);
  });
});

describe("words given back to the input", () => {
  // protects=words a held message's editor kept, its message gone, go after what the input holds, on a line of their own; a sent request's Edit still fills only an empty input (#3765); fails_when=the kept words are dropped because the input holds text, or a sent request's Edit writes over what is typed
  test("keep what is typed, the kept words on a new line after it", () => {
    useEditedRequests.setState({ byMind: {} });
    keepInInput("m1", "and where");
    const kept = useEditedRequests.getState().byMind.m1;
    expect(kept).toEqual({ words: "and where", after: true });
    if (!kept) throw new Error("Nothing kept");
    expect(withGivenBack("who builds it ", kept)).toBe("who builds it\nand where");
    expect(withGivenBack("  ", kept)).toBe("and where");
    editRequest("m1", "what does the plan add");
    const edited = useEditedRequests.getState().byMind.m1;
    if (!edited) throw new Error("Nothing given back");
    expect(withGivenBack("who builds it", edited)).toBe("who builds it");
    expect(withGivenBack("", edited)).toBe("what does the plan add");
  });

  // protects=words kept from two editors before the input takes them are both kept, in order (#3765); fails_when=the second replaces the first
  test("keep both when two editors' words are kept before the input takes them", () => {
    useEditedRequests.setState({ byMind: {} });
    keepInInput("m1", "and where");
    keepInInput("m1", "and who");
    expect(useEditedRequests.getState().byMind.m1).toEqual({
      words: "and where\nand who",
      after: true,
    });
  });

  // protects=live pill text strips minted tokens, short & legacy sentence handles, inline quote tags (with nested brackets), and partial streaming tags while keeping benign brackets (#3753, #4065); fails_when=raw citation tags flash in the Note pill or benign brackets are stripped
  test("strips complete and streaming citation tags from reply previews", () => {
    expect(withoutCitations("Output rose 4% [cite:abcd1234].")).toBe("Output rose 4%.");
    expect(withoutCitations("Output rose 4% [cite:k3x9a.2].")).toBe("Output rose 4%.");
    expect(withoutCitations("Output rose 4% [:7.12ka].")).toBe("Output rose 4%.");
    expect(withoutCitations("Output rose 4% [:7.12ka, .13bd].")).toBe("Output rose 4%.");
    expect(withoutCitations("Streaming [:7.12k")).toBe("Streaming");
    expect(withoutCitations("Streaming [:7.")).toBe("Streaming");
    expect(withoutCitations("Streaming [:7")).toBe("Streaming");
    expect(withoutCitations("Keep [:alpha:] and [:)] and [:30].")).toBe(
      "Keep [:alpha:] and [:)] and [:30].",
    );
    expect(
      withoutCitations("Clocks run [cite:p-1: 06:00 [winter schedule]] and hold [cite:k3x9"),
    ).toBe("Clocks run and hold");
  });
});

describe("a change made while the request runs (#3885)", () => {
  /** The Note "m1" open in an editor that draws as written what a request asked here makes. */
  function openNote() {
    const doc = new Y.Doc();
    const editor = new Editor({
      element: document.createElement("div"),
      injectCSS: false,
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
        ProposalReview.configure({
          asked: (_state, request) => writingAsAsked(doc, "m1", request),
        }),
      ],
    });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    return { doc, editor };
  }

  /** The core writes a paragraph the request proposes, as its own update to the Note. */
  function proposed(doc: Y.Doc, request: string, { pairingId = "p1", asked = true } = {}) {
    doc.transact(() => {
      recordProposalRequest(doc, request, {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId,
        createdAt: "2026-11-28T10:00:00.000Z",
        ...(asked && { requested: "edit" as const, instruction: "add a summary" }),
      });
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.setAttribute("id", `block-${request}`);
      paragraph.setAttribute(PROPOSAL_ATTRIBUTE, {
        id: `change-${request}`,
        request,
        kind: "insert",
      } as unknown as string);
      paragraph.insert(0, [new Y.XmlText("The 07:40 crossing leaves late.")]);
      doc.getXmlFragment(MIND_CONTENT_FIELD).push([paragraph]);
    }, "core");
  }

  const waiting = (editor: Editor) => pendingIn(editor.state).map((each) => each.request);
  const written = (editor: Editor) => appliedIn(editor.state).map((each) => each.request);

  // protects=while a request asked here runs, each change it makes in the Note asked from is drawn as written from its first frame, never as waiting with Accept and Reject, and applies with the rest once it ends; a change of another connection's, one not asked for here (as in another Note), or one made once the request ended, still waits (#3885); fails_when=the Note shows a running request's change as waiting, or draws as written a change no request asked here makes
  test("draws a running request's changes as written, and applies them when it ends", async () => {
    bridge.start = { kind: "started", pairing: claude, conversationId: "c5", turnId: "t5" };
    const { doc, editor } = openNote();
    const unregister = registerMindEditor("m1", editor);
    try {
      await askInNote("m1", { words: "add a summary", quote: "", selection: null });
      const working = { conversationId: "c5", turnId: "t5" };
      tell(event({ ...working }));
      proposed(doc, "r1");
      expect(waiting(editor)).toEqual([]);
      expect(written(editor)).toEqual(["r1"]);
      const first = { mindId: "m1", request: "r1", changed: 0, added: 1, tables: 0 };
      tell(event({ ...working, applied: [first] }));
      proposed(doc, "r2");
      proposed(doc, "theirs", { pairingId: "p2" });
      proposed(doc, "unasked", { asked: false });
      expect(written(editor)).toEqual(["r1", "r2"]);
      expect(waiting(editor)).toEqual(["theirs", "unasked"]);
      const both = [first, { ...first, request: "r2" }];
      tell(event({ ...working, applied: both }));
      tell(event({ ...working, state: "landed", applied: both }));
      await vi.waitFor(() => expect(applyTurn).toHaveBeenCalledOnce());
      expect(applyTurn).toHaveBeenCalledWith(
        "t5",
        expect.objectContaining({ mindId: "m1", requests: ["r1", "r2"], wrote: 2 }),
        expect.any(Function),
        expect.anything(),
      );
      proposed(doc, "late");
      expect(waiting(editor)).toEqual(["theirs", "unasked", "late"]);
    } finally {
      unregister();
      editor.destroy();
    }
  });

  // protects=a Note opened while a request asked here still writes in it draws what the request wrote as written; a Stop keeps it written and applies it as at an end, its line saying what changed, with Undo, and no reply (ADR-0034, #3885); fails_when=a Note opened mid-request shows its changes as waiting, or a stopped request's changes go back to waiting or are never applied
  test("draws them in a Note opened meanwhile, and applies them on Stop", async () => {
    bridge.start = { kind: "started", pairing: claude, conversationId: "c6", turnId: "t6" };
    await askInNote("m1", { words: "add a summary", quote: "", selection: null });
    const working = { conversationId: "c6", turnId: "t6" };
    const applied = [{ mindId: "m1", request: "r6", changed: 0, added: 1, tables: 0 }];
    tell(event({ ...working, applied }));
    const { doc, editor } = openNote();
    proposed(doc, "r6");
    const unregister = registerMindEditor("m1", editor);
    try {
      expect(written(editor)).toEqual(["r6"]);
      tell(event({ ...working, state: "stopped", applied }));
      expect(written(editor)).toEqual(["r6"]);
      expect(waiting(editor)).toEqual([]);
      expect(useNoteAsks.getState().byConversation.c6).toMatchObject({
        state: "stopped",
        changed: 1,
        reply: "",
      });
      await vi.waitFor(() => expect(applyTurn).toHaveBeenCalledOnce());
      expect(applyTurn).toHaveBeenCalledWith(
        "t6",
        expect.objectContaining({ mindId: "m1", requests: ["r6"], wrote: 1 }),
        expect.any(Function),
        expect.anything(),
      );
    } finally {
      unregister();
      editor.destroy();
    }
  });

  // protects=a window that didn't ask, with the same Note open, draws a running request's changes as written from their first frame, keeps them so through its end while the window that asked applies them, Stop included, and never applies them itself; a change in another Note, or one not asked for, still waits (#3901); fails_when=a second window shows a running or just-ended request's changes with Accept and Reject, or applies them too
  test("draws another window's running request as written, through its end", async () => {
    const { doc, editor } = openNote();
    const unregister = registerMindEditor("m1", editor);
    try {
      const working = { conversationId: "c7", turnId: "t7", askedIn: "window-a" };
      tell(event({ ...working }));
      proposed(doc, "r7");
      proposed(doc, "unasked7", { asked: false });
      expect(written(editor)).toEqual(["r7"]);
      expect(waiting(editor)).toEqual(["unasked7"]);
      const applied = [{ mindId: "m1", request: "r7", changed: 0, added: 1, tables: 0 }];
      tell(event({ ...working, applied }));
      for (const state of ["stopped", "landed"] as const) {
        tell(event({ ...working, state, applied }));
        expect(written(editor)).toEqual(["r7"]);
        expect(waiting(editor)).toEqual(["unasked7"]);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(applyTurn).not.toHaveBeenCalled();
    } finally {
      unregister();
      editor.destroy();
    }
  });

  // protects=once the window that asked is gone, a request's changes still draw as written while it runs, and show as waiting once it ends, as no window will apply them; so do they where the request ended with no window named (#3901); fails_when=changes nobody will apply stay drawn as written after the request ends
  test("draws them as waiting once the request ends with no window to apply them", () => {
    const { doc, editor } = openNote();
    const unregister = registerMindEditor("m1", editor);
    try {
      const working = { conversationId: "c8", turnId: "t8", askedIn: "window-a" };
      const applied = [{ mindId: "m1", request: "r8", changed: 0, added: 1, tables: 0 }];
      tell(event({ ...working }));
      proposed(doc, "r8");
      tell(event({ ...working, applied }));
      tell(event({ ...working, applied, askedIn: null }));
      expect(written(editor)).toEqual(["r8"]);
      tell(event({ ...working, applied, askedIn: null, state: "landed" }));
      expect(written(editor)).toEqual([]);
      expect(waiting(editor)).toEqual(["r8"]);
      // A working word told late, after the end, draws nothing as written again.
      tell(event({ ...working, applied, askedIn: null }));
      expect(waiting(editor)).toEqual(["r8"]);
    } finally {
      unregister();
      editor.destroy();
    }
  });

  // protects=a request that ended while the window that asked was still there keeps its changes drawn as written here until that window applies them, and shows them as waiting once the core tells again of that end with no window named, as when that window goes first (#3901); fails_when=changes the window that asked never applied stay looking written in another window
  test("draws them as waiting when the window that asked goes before applying them", () => {
    const { doc, editor } = openNote();
    const unregister = registerMindEditor("m1", editor);
    try {
      const working = { conversationId: "c10", turnId: "t10", askedIn: "window-a" };
      const applied = [{ mindId: "m1", request: "r10", changed: 0, added: 1, tables: 0 }];
      tell(event({ ...working }));
      proposed(doc, "r10");
      tell(event({ ...working, applied }));
      tell(event({ ...working, applied, state: "landed" }));
      expect(written(editor)).toEqual(["r10"]);
      tell(event({ ...working, applied, state: "landed", askedIn: null }));
      expect(written(editor)).toEqual([]);
      expect(waiting(editor)).toEqual(["r10"]);
    } finally {
      unregister();
      editor.destroy();
    }
  });

  // protects=a request asked from this window names this window to the core, which tells every window that it applies the request's changes (#3901); fails_when=the core can't tell which window applies them
  test("names the window it was asked from", async () => {
    bridge.start = { kind: "started", pairing: claude, conversationId: "c9", turnId: "t9" };
    await askInNote("m1", { words: "add a summary", quote: "", selection: null });
    expect(bridge.asked.at(-1)?.clientId).toBe(clientId);
  });

  // protects=each Note keeps its own unsent draft without leaking into another Note, and clearing removes the entry (#3919); fails_when=drafts are shared across Notes or empty keys linger
  test("keeps unsent drafts per Note and merges saved drafts on reload", async () => {
    const { withReloadedNoteDrafts } = await import("../../src/renderer/src/noteConversations");
    setNoteDraft("m1", "Question for Note 1");
    setNoteDraft("m2", "Question for Note 2");
    expect(useNoteColumns.getState().draftByMind).toEqual({
      m1: "Question for Note 1",
      m2: "Question for Note 2",
    });
    setNoteDraft("m1", "");
    expect(useNoteColumns.getState().draftByMind).toEqual({ m2: "Question for Note 2" });
    expect(
      withReloadedNoteDrafts(
        { m2: "Typed after reload" },
        { m1: "Saved for Note 1", m2: "Stale", bad: 42, empty: "" },
      ),
    ).toEqual({
      m1: "Saved for Note 1",
      m2: "Typed after reload",
    });
  });

  // protects=a window sitting on New conversation is never yanked onto another window's History or new conversation, while a window opened on an empty pairing still adopts the first conversation started elsewhere (#3937); fails_when=heard(event) overwrites an explicit New conversation (null) with another window's conversation
  test("keeps a window on New conversation when another window sends in another conversation", async () => {
    // 1. Both windows open with 0 conversations: Window B adopts the first conversation started by Window A.
    bridge.conversations = [];
    bridge.runningTurns = [];
    await seedConversationFor("m1", claude.id);
    expect(useNoteColumns.getState().activeByPairing[claude.id]).toBeNull();
    tell(event({ conversationId: "c-first", turnId: "t-first", pairingId: claude.id }));
    expect(useNoteColumns.getState().activeByPairing[claude.id]).toBe("c-first");

    // 2. Window B clicks New conversation: Window A sending in an old History conversation or starting a new one leaves Window B on null.
    startNewConversation(claude.id);
    expect(useNoteColumns.getState().activeByPairing[claude.id]).toBeNull();
    tell(event({ conversationId: "c-history", turnId: "t-history", pairingId: claude.id }));
    expect(useNoteColumns.getState().activeByPairing[claude.id]).toBeNull();
    tell(event({ conversationId: "c-other-new", turnId: "t-other-new", pairingId: claude.id }));
    expect(useNoteColumns.getState().activeByPairing[claude.id]).toBeNull();

    // 3. Window B deletes its active conversation while History exists: another window's turn leaves Window B on null.
    selectConversation(claude.id, "c-first");
    bridge.conversations = [
      {
        id: "c-first",
        pairingId: claude.id,
        agent: "Claude Code",
        title: null,
        firstRequest: "first",
        notes: [{ mindId: "m1", title: "Note", deleted: false }],
        updatedAt: "2026-11-29T00:00:00.000Z",
        running: false,
      },
      {
        id: "c-second",
        pairingId: claude.id,
        agent: "Claude Code",
        title: null,
        firstRequest: "second",
        notes: [{ mindId: "m1", title: "Note", deleted: false }],
        updatedAt: "2026-11-29T00:00:00.000Z",
        running: false,
      },
    ];
    await deleteNoteConversation("c-first");
    expect(useNoteColumns.getState().activeByPairing[claude.id]).toBeNull();
    tell(event({ conversationId: "c-second", turnId: "t-second", pairingId: claude.id }));
    expect(useNoteColumns.getState().activeByPairing[claude.id]).toBeNull();
  });

  // protects=a request sent from the box whose conversation is deleted before the core has answered leaves nothing working, and the next request from the box goes to the core (#4213); fails_when=the deleted request shows as working with nothing to stop it, or the box holds the next request behind it
  test.each(["its end heard first", "the answer heard first"])(
    "a request whose conversation is deleted before the core answers leaves the box free, %s",
    async (order) => {
      const answered = Promise.withResolvers<NoteRequestStart>();
      const before = bridge.askInNote;
      bridge.askInNote = async (input) => {
        bridge.asked.push(input);
        return answered.promise;
      };
      try {
        const sent = askInNote(
          "m1",
          { words: "first", quote: "", selection: null },
          { pairingId: claude.id, conversationId: "c-gone" },
        );
        await new Promise((r) => setTimeout(r, 0));
        const deleting = deleteNoteConversation("c-gone");
        const ended = () =>
          tell(event({ conversationId: "c-gone", turnId: "t-gone", state: "stopped" }));
        if (order === "its end heard first") ended();
        answered.resolve({
          kind: "started",
          pairing: claude,
          conversationId: "c-gone",
          turnId: "t-gone",
        });
        await sent;
        if (order === "the answer heard first") ended();
        await deleting;
      } finally {
        bridge.askInNote = before;
      }
      expect(Object.values(useNoteAsks.getState().byConversation).filter(isGoing)).toEqual([]);
      expect(Object.values(useNoteAsks.getState().pendingByPairing).filter(isGoing)).toEqual([]);
      bridge.start = {
        kind: "started",
        pairing: claude,
        conversationId: "c-next",
        turnId: "t-next",
      };
      expect(await askInNote("m1", { words: "second", quote: "", selection: null })).toBe(
        "started",
      );
      expect(bridge.asked.at(-1)?.words).toBe("second");
    },
  );

  test("holds landed writes until turn end while allowing Accept/Reject/typing/queuing during the closing turn (#4272)", async () => {
    bridge.start = { kind: "started", pairing: claude, conversationId: "c-land", turnId: "t-land" };
    const { doc, editor } = openNote();
    const unregister = registerMindEditor("m1", editor);
    try {
      await askInNote("m1", { words: "write summary", quote: "", selection: null });
      const working = { conversationId: "c-land", turnId: "t-land" };
      tell(event({ ...working }));

      // 1) Landed write during the closing turn waits for turn end while early apply is off (#4272).
      proposed(doc, "r-landed");
      const applied = [{ mindId: "m1", request: "r-landed", changed: 0, added: 1, tables: 0 }];
      tell(event({ ...working, doing: { kind: "landed", what: "written" }, applied }));
      await new Promise((r) => setTimeout(r, 15));
      expect(applyTurn).toHaveBeenCalledTimes(0);
      expect(writingAsAsked(doc, "m1", "r-landed")).toBe(true);

      // 2) Waiting Proposals can be Accepted and Rejected immediately while state === "working".
      proposed(doc, "wait-accept", { asked: false });
      proposed(doc, "wait-reject", { asked: false });
      expect(waiting(editor)).toEqual(["wait-accept", "wait-reject"]);
      const toAccept = pendingIn(editor.state).find((p) => p.request === "wait-accept");
      const toReject = pendingIn(editor.state).find((p) => p.request === "wait-reject");
      expect(toAccept).toBeDefined();
      expect(toReject).toBeDefined();
      resolveInEditor(editor, new Set([toAccept?.id ?? ""]), "accept");
      resolveInEditor(editor, new Set([toReject?.id ?? ""]), "reject");
      expect(waiting(editor)).toEqual([]);
      expect(editor.getText()).toContain("The 07:40 crossing leaves late.");

      // 3) User can type directly in the Note while the closing turn is still running.
      expect(editor.isEditable).toBe(true);
      editor.commands.insertContent(" User typed during closing turn.");
      expect(editor.getText()).toContain("User typed during closing turn.");

      // 4) User can send the next request while the closing turn is still running (queues cleanly without error).
      const errorsBefore = useNotices.getState().errors.length;
      bridge.start = { kind: "sent", pairing: claude, conversationId: "c-land", turnId: "t-next" };
      const queued = await askInNote(
        "m1",
        { words: "Check this note", quote: "", selection: null },
        { conversationId: "c-land", intoRunning: true },
      );
      expect(queued).toBe("sent");
      expect(ask("c-land")?.held).toContain("t-next");
      expect(useNotices.getState().errors).toHaveLength(errorsBefore);

      // 5) When the turn ends, applyTurn runs once for r-landed and user typing is preserved.
      tell(event({ ...working, state: "landed", applied, reply: "Done." }));
      await vi.waitFor(() => expect(applyTurn).toHaveBeenCalledTimes(1));
      expect(applyTurn).toHaveBeenCalledWith(
        "t-land",
        expect.objectContaining({ mindId: "m1", requests: ["r-landed"], wrote: 1 }),
        expect.any(Function),
        expect.anything(),
      );
      expect(editor.getText()).toContain("User typed during closing turn.");

      // A turn asked in another window must NOT call applyTurn here.
      proposed(doc, "r-other-window");
      tell(
        event({
          conversationId: "c-other-win",
          turnId: "t-other-win",
          askedIn: "other-window-client",
          state: "landed",
          applied: [{ mindId: "m1", request: "r-other-window", changed: 0, added: 1, tables: 0 }],
          reply: "Done.",
        }),
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(applyTurn).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
      editor.destroy();
    }
  });

  // protects=a request stopped during preflight (before core.askInNote resolves) with a held message behind it never resurrects as working in byConversation or blocks the held follow-up from landing, and a late working event or stale seedRunning never resurrects an already-stopped turn (#4313); fails_when=askInNote overwrites byConversation with the stopped turn in working state or heard() re-adds an ended turn
  test("a request stopped before askInNote resolves does not stay working with a held follow-up or after Discard, and late working events cannot resurrect it (#4313)", async () => {
    const originalAsk = bridge.askInNote;
    try {
      // Case 1: T1 stops during preflight while T2 is held behind it; T1's stopped event and T2's
      // working event arrive before core.askInNote(T1) resolves with { kind: "started", turnId: T1 }.
      let resolveT1!: (value: NoteRequestStart) => void;
      bridge.askInNote = () =>
        new Promise<NoteRequestStart>((resolve) => {
          resolveT1 = resolve;
        });

      const pendingT1 = askInNote("m1", { words: "First request", quote: "", selection: null });
      tell(event({ conversationId: "c-stop-held", turnId: "t1-stop", state: "working" }));
      tell(
        event({
          conversationId: "c-stop-held",
          turnId: "t1-stop",
          state: "working",
          held: ["t2-held"],
        }),
      );
      // Stop fires during preflight: core emits T1 stopped, then starts held T2.
      tell(
        event({
          conversationId: "c-stop-held",
          turnId: "t1-stop",
          state: "stopped",
          held: ["t2-held"],
        }),
      );
      tell(
        event({
          conversationId: "c-stop-held",
          turnId: "t2-held",
          state: "working",
          startedAt: "2026-11-22T10:00:01.000Z",
        }),
      );
      resolveT1({
        kind: "started",
        pairing: claude,
        conversationId: "c-stop-held",
        turnId: "t1-stop",
      });
      await pendingT1;

      expect(ask("c-stop-held")?.turnId).toBe("t2-held");
      expect(ask("c-stop-held")?.state).toBe("working");

      // Held T2 lands: byConversation must follow T2 to landed (never stuck on T1 working).
      tell(
        event({
          conversationId: "c-stop-held",
          turnId: "t2-held",
          state: "landed",
          startedAt: "2026-11-22T10:00:01.000Z",
          reply: "Held reply landed.",
        }),
      );
      expect(ask("c-stop-held")?.turnId).toBe("t2-held");
      expect(ask("c-stop-held")?.state).toBe("landed");

      // Case 2: T1 stops during preflight with no held follow-up (or held message discarded):
      // byConversation stays cleared (not resurrected as T1 working).
      let resolveT3!: (value: NoteRequestStart) => void;
      bridge.askInNote = () =>
        new Promise<NoteRequestStart>((resolve) => {
          resolveT3 = resolve;
        });
      const pendingT3 = askInNote(
        "m1",
        { words: "Stopped alone", quote: "", selection: null },
        { conversationId: null },
      );
      tell(event({ conversationId: "c-stop-alone", turnId: "t3-stop", state: "working" }));
      tell(event({ conversationId: "c-stop-alone", turnId: "t3-stop", state: "stopped" }));
      resolveT3({
        kind: "started",
        pairing: claude,
        conversationId: "c-stop-alone",
        turnId: "t3-stop",
      });
      await pendingT3;

      expect(ask("c-stop-alone")).toBeUndefined();

      // Case 3: A late working event (or stale seedRunning response) for an already-stopped turn
      // must never resurrect it in byConversation.
      tell(event({ conversationId: "c-stop-alone", turnId: "t3-stop", state: "working" }));
      expect(ask("c-stop-alone")).toBeUndefined();

      bridge.now = event({ conversationId: "c-stop-alone", turnId: "t3-stop", state: "working" });
      await seedRunning("c-stop-alone");
      expect(ask("c-stop-alone")).toBeUndefined();
    } finally {
      bridge.askInNote = originalAsk;
      bridge.now = null;
    }
  });

  // protects=interaction between #4313 (endedByTurn guard) and #4287 (discard/undo & Update the sentence) never leaves a stopped turn working or a promoted running turn hidden as ended; fails_when=discarding a just-promoted turn poisons endedByTurn or undoing a discard leaves endedByTurn set
  test("Stop before start + Discard + Undo, Discard at promotion + Stop, and held Update discard + new request stay consistent (#4313 + #4287)", async () => {
    const originalAsk = bridge.askInNote;
    const originalRunning = bridge.runningTurns;
    try {
      // Order 1: Stop before start with one message held, then Discard, then Undo of Discard.
      let resolveT1!: (value: NoteRequestStart) => void;
      bridge.askInNote = () =>
        new Promise<NoteRequestStart>((resolve) => {
          resolveT1 = resolve;
        });
      const pendingT1 = askInNote(
        "m1",
        { words: "First preflight", quote: "", selection: null },
        { conversationId: null },
      );
      tell(event({ conversationId: "c-ord1", turnId: "t1-o1", state: "working", held: ["t2-o1"] }));
      tell(event({ conversationId: "c-ord1", turnId: "t1-o1", state: "stopped", held: [] }));
      resolveT1({ kind: "started", pairing: claude, conversationId: "c-ord1", turnId: "t1-o1" });
      await pendingT1;
      expect(ask("c-ord1")).toBeUndefined();
      expect(useNoteAsks.getState().endedByTurn["t1-o1"]?.state).toBe("stopped");

      bridge.runningTurns = [];
      await discardUnsentInNote("c-ord1", { id: "t2-o1", request: "Held message" });
      expect(useNoteAsks.getState().endedByTurn["t2-o1"]?.state).toBe("stopped");
      await useUndo.getState().undo();
      expect(useNoteAsks.getState().endedByTurn["t2-o1"]).toBeUndefined();
      expect(useNoteAsks.getState().endedByTurn["t1-o1"]?.state).toBe("stopped");
      expect(ask("c-ord1")).toBeUndefined();
      // Restored t2-o1 can now run cleanly without being dropped as ended.
      tell(event({ conversationId: "c-ord1", turnId: "t2-o1", state: "working" }));
      expect(ask("c-ord1")?.turnId).toBe("t2-o1");
      expect(ask("c-ord1")?.state).toBe("working");
      tell(event({ conversationId: "c-ord1", turnId: "t2-o1", state: "landed", reply: "Ok." }));
      expect(ask("c-ord1")?.state).toBe("landed");

      // Order 2: Discard at the exact instant a held message is promoted to running in core, then Stop.
      tell(event({ conversationId: "c-ord2", turnId: "t1-o2", state: "working", held: ["t2-o2"] }));
      tell(event({ conversationId: "c-ord2", turnId: "t1-o2", state: "landed", reply: "First." }));
      // Core has promoted t2-o2 to running before its working event reaches the renderer.
      bridge.runningTurns = [
        event({
          conversationId: "c-ord2",
          turnId: "t2-o2",
          state: "working",
          startedAt: "2026-11-22T10:00:02.000Z",
        }),
      ];
      await discardInNote("c-ord2", "t2-o2");
      expect(useNoteAsks.getState().endedByTurn["t2-o2"]).toBeUndefined();
      expect(ask("c-ord2")?.turnId).toBe("t2-o2");
      expect(ask("c-ord2")?.state).toBe("working");
      // Stop then ends t2-o2 cleanly.
      bridge.runningTurns = [];
      tell(
        event({
          conversationId: "c-ord2",
          turnId: "t2-o2",
          state: "stopped",
          startedAt: "2026-11-22T10:00:02.000Z",
        }),
      );
      expect(ask("c-ord2")).toBeUndefined();
      expect(useNoteAsks.getState().endedByTurn["t2-o2"]?.state).toBe("stopped");

      // Order 3: Held "Update the sentence" discarded, then a new request runs and lands.
      tell(
        event({ conversationId: "c-ord3", turnId: "t1-o3", state: "working", held: ["t-upd-o3"] }),
      );
      const waitingUpdate = waitForNoteTurn(useNoteAsks, "c-ord3", "t-upd-o3", true);
      bridge.runningTurns = [
        event({ conversationId: "c-ord3", turnId: "t1-o3", state: "working" }),
      ];
      await discardInNote("c-ord3", "t-upd-o3");
      expect(await waitingUpdate).toEqual({ state: "stopped", changed: 0 });
      expect(ask("c-ord3")?.turnId).toBe("t1-o3");
      expect(ask("c-ord3")?.held).toEqual([]);
      tell(event({ conversationId: "c-ord3", turnId: "t1-o3", state: "landed", reply: "Done 1." }));
      tell(
        event({
          conversationId: "c-ord3",
          turnId: "t3-o3",
          state: "working",
          startedAt: "2026-11-22T10:00:03.000Z",
        }),
      );
      expect(ask("c-ord3")?.turnId).toBe("t3-o3");
      expect(ask("c-ord3")?.state).toBe("working");
      tell(
        event({
          conversationId: "c-ord3",
          turnId: "t3-o3",
          state: "landed",
          startedAt: "2026-11-22T10:00:03.000Z",
          reply: "Done 3.",
        }),
      );
      expect(ask("c-ord3")?.turnId).toBe("t3-o3");
      expect(ask("c-ord3")?.state).toBe("landed");
    } finally {
      bridge.askInNote = originalAsk;
      bridge.runningTurns = originalRunning;
      bridge.now = null;
    }
  });

  // protects=an earlier blank Send whose conversation was already adopted never clears a later blank Send's waiting entry when its askInNote resolves (#4392, #4504 follow-up); fails_when=the second putPending(pendingKey, null) in askInNote clears another request's waiting entry without checking ownership
  test("an adopted blank Send resolving later does not clear a newer stopped blank Send's waiting entry (#4392)", async () => {
    const originalAsk = bridge.askInNote;
    const { putNoteAgents, useAskable } = await import("../../src/renderer/src/askYourAiStore");
    const { stopInNote } = await import("../../src/renderer/src/ownAiInNote");
    const askable = useAskable.getState();
    try {
      putNoteAgents("mind-A", [claude]);
      putNoteAgents("mind-B", [claude]);
      const returns: ((value: NoteRequestStart) => void)[] = [];
      bridge.askInNote = () =>
        new Promise<NoteRequestStart>((resolve) => {
          returns.push(resolve);
        });

      const first = askInNote(
        "mind-A",
        { words: "First", quote: "", selection: null },
        { conversationId: null, pairingId: claude.id },
      );
      // First request's conversation is adopted before its askInNote resolves, clearing pendingByPairing[p1].
      tell(
        event({
          mindId: "mind-A",
          pairingId: claude.id,
          conversationId: "conv-1",
          turnId: "t-1",
          state: "working",
        }),
      );
      expect(useNoteAsks.getState().pendingByPairing[claude.id]).toBeUndefined();

      // Second request (Note B) takes the waiting slot and is stopped before returning.
      const second = askInNote(
        "mind-B",
        { words: "Second", quote: "", selection: null },
        { conversationId: null, pairingId: claude.id },
      );
      await stopInNote("mind-B");
      expect(useNoteAsks.getState().pendingByPairing[claude.id]?.mindId).toBe("mind-B");
      expect(useNoteAsks.getState().pendingByPairing[claude.id]?.stopping).toBe(true);

      // Now the first request's askInNote resolves: it must NOT clear Note B's waiting entry.
      returns[0]?.({
        kind: "started",
        pairing: claude,
        conversationId: "conv-1",
        turnId: "t-1",
      });
      await first;
      expect(useNoteAsks.getState().pendingByPairing[claude.id]?.mindId).toBe("mind-B");
      expect(useNoteAsks.getState().pendingByPairing[claude.id]?.stopping).toBe(true);

      tell(
        event({
          mindId: "mind-B",
          pairingId: claude.id,
          conversationId: "conv-2",
          turnId: "t-2",
          state: "working",
        }),
      );
      returns[1]?.({
        kind: "started",
        pairing: claude,
        conversationId: "conv-2",
        turnId: "t-2",
      });
      await second;
    } finally {
      bridge.askInNote = originalAsk;
      useAskable.setState(askable, true);
    }
  });

  describe("a Stop pressed before the request has its conversation (#4392)", () => {
    const originalAsk = bridge.askInNote;
    const askable = useAskable.getState();
    let returns: ((value: NoteRequestStart) => void)[] = [];
    beforeEach(() => {
      returns = [];
      bridge.askInNote = () => new Promise<NoteRequestStart>((resolve) => returns.push(resolve));
      putNoteAgents("mind-A", [claude]);
      putNoteAgents("mind-B", [claude]);
    });
    afterEach(() => {
      bridge.askInNote = originalAsk;
      useAskable.setState(askable, true);
    });
    const send = (mindId: string, conversationId?: string | null) =>
      askInNote(
        mindId,
        { words: "Sum up", quote: "", selection: null },
        { pairingId: claude.id, ...(conversationId !== undefined && { conversationId }) },
      );
    const stop = (mindId: string) =>
      stopInNote(mindId, { conversationId: null, pairingId: claude.id, mindId, startedAt: null });
    const started = (conversationId: string): NoteRequestStart => ({
      kind: "started",
      pairing: claude,
      conversationId,
      turnId: `t-${conversationId}`,
    });
    const works = (mindId: string, conversationId: string, askedIn: string | null = null) =>
      tell(
        event({
          mindId,
          pairingId: claude.id,
          state: "working",
          conversationId,
          turnId: `t-${conversationId}`,
          askedIn,
        }),
      );

    // protects=the Stop reaches the request's own conversation when its first working event comes before the Send returns, and no other conversation says Stopping; fails_when=heard() adopts the conversation without passing the Stop on to the core
    test("stops its conversation when the first event comes before the Send returns", async () => {
      const sending = send("mind-B", null);
      await stop("mind-B");
      works("mind-B", "conv-other", "window-2");
      expect(ask("conv-other")?.stopping).toBeUndefined();
      expect(bridge.stops).toEqual(["mind-B"]);
      works("mind-B", "conv-new");
      expect(ask("conv-new")?.stopping).toBe(true);
      expect(bridge.stops).toEqual(["mind-B", "conv-new"]);
      returns[0]?.(started("conv-new"));
      await sending;
      expect(ask("conv-new")?.stopping).toBe(true);
      expect(bridge.stops).toEqual(["mind-B", "conv-new"]);
    });

    // protects=the same for a request sent before its Note's conversation was chosen; fails_when=the Stop is dropped once the working event has put the conversation in place
    test("stops its conversation when the request named none", async () => {
      const sending = send("mind-B");
      await stop("mind-B");
      works("mind-B", "conv-new");
      returns[0]?.(started("conv-new"));
      await sending;
      expect(ask("conv-new")?.stopping).toBe(true);
      expect(bridge.stops).toEqual(["mind-B", "conv-new"]);
    });

    // protects=a request the User did not stop runs on when the same program has a stopped one waiting, and the stopped one is still stopped; fails_when=a Send takes the waiting place's Stop without owning it
    test.each([
      ["an earlier conversation of the Note", "mind-A", "conv-old"],
      ["another Note", "mind-B", "conv-old"],
      ["another Note's new conversation", "mind-B", null],
    ])("leaves a request to %s running", async (_name, mindId, conversationId) => {
      const first = send("mind-A", null);
      await stop("mind-A");
      const second = send(mindId, conversationId);
      const at = conversationId ?? "conv-second";
      if (conversationId === null) works(mindId, at);
      returns[1]?.(started(at));
      await second;
      expect(ask(at)?.state).toBe("working");
      expect(ask(at)?.stopping).toBeUndefined();
      expect(bridge.stops).toEqual(["mind-A"]);

      works("mind-A", "conv-first");
      returns[0]?.(started("conv-first"));
      await first;
      expect(ask("conv-first")?.stopping).toBe(true);
      expect(ask(at)?.stopping).toBeUndefined();
      expect(bridge.stops).toEqual(["mind-A", "conv-first"]);
    });
  });

  // protects=while a blank Note's first Send is in flight on pairing P, interleaved working events from another Note (or an already-known conversation or another window) on pairing P never switch the active conversation away from the blank Note, and a link failure never wipes the other Note's running conversation (#4113); fails_when=heard() adopts another Note's conversation id or unsent() clears another Note's working state
  test("interleaved working event from another Note on the same pairing during a blank Send never switches the active conversation (#4113)", async () => {
    const originalAsk = bridge.askInNote;
    try {
      // Note A already has a running conversation (conv-A) on pairing `claude`.
      tell(
        event({
          conversationId: "conv-A",
          mindId: "mind-A",
          turnId: "t-A1",
          pairingId: claude.id,
          state: "working",
        }),
      );
      // Note B also had an older known conversation (conv-B-old) on the same pairing.
      tell(
        event({
          conversationId: "conv-B-old",
          mindId: "mind-B",
          turnId: "t-B-old",
          pairingId: claude.id,
          state: "working",
        }),
      );

      // User opens Note B on a blank conversation for pairing `claude` and presses Send.
      useNoteColumns.setState((state) => ({
        activeByPairing: { ...state.activeByPairing, [claude.id]: null },
        seeded: { ...state.seeded, [claude.id]: true },
      }));
      let resolveBlank!: (value: NoteRequestStart) => void;
      bridge.askInNote = () =>
        new Promise<NoteRequestStart>((resolve) => {
          resolveBlank = resolve;
        });

      const pendingBlank = askInNote(
        "mind-B",
        { words: "Fresh blank question on Note B", quote: "", selection: null },
        { conversationId: null, pairingId: claude.id },
      );

      // 1. Interleaved progress from Note A on the same pairing must NOT switch activeByPairing.
      tell(
        event({
          conversationId: "conv-A",
          mindId: "mind-A",
          turnId: "t-A1",
          pairingId: claude.id,
          state: "working",
          reply: "Still working on Note A",
        }),
      );
      expect(useNoteColumns.getState().activeByPairing[claude.id]).toBeNull();
      expect(ask("conv-A")?.reply).toBe("Still working on Note A");

      // 2. Interleaved progress from an already-known conversation on Note B must NOT be adopted.
      tell(
        event({
          conversationId: "conv-B-old",
          mindId: "mind-B",
          turnId: "t-B-old",
          pairingId: claude.id,
          state: "working",
          reply: "Old Note B run",
        }),
      );
      expect(useNoteColumns.getState().activeByPairing[claude.id]).toBeNull();

      // 3. Interleaved progress from another window starting a brand-new conversation on Note B must NOT be adopted.
      tell(
        event({
          conversationId: "conv-B-other-win",
          mindId: "mind-B",
          turnId: "t-B-other",
          pairingId: claude.id,
          state: "working",
          askedIn: "other-window-client",
        }),
      );
      expect(useNoteColumns.getState().activeByPairing[claude.id]).toBeNull();

      // 4. Note B's own brand-new working event IS adopted immediately.
      tell(
        event({
          conversationId: "conv-B-new",
          mindId: "mind-B",
          turnId: "t-B-new",
          pairingId: claude.id,
          state: "working",
        }),
      );
      expect(useNoteColumns.getState().activeByPairing[claude.id]).toBe("conv-B-new");

      resolveBlank({
        kind: "started",
        pairing: claude,
        conversationId: "conv-B-new",
        turnId: "t-B-new",
      });
      await pendingBlank;
      expect(useNoteColumns.getState().activeByPairing[claude.id]).toBe("conv-B-new");

      // 5. A blank Send on Note B that returns { kind: "link" } while Note A is running must neither
      // switch activeByPairing to conv-A nor wipe conv-A's working state.
      useNoteColumns.setState((state) => ({
        activeByPairing: { ...state.activeByPairing, [claude.id]: null },
      }));
      let resolveLink!: (value: NoteRequestStart) => void;
      bridge.askInNote = () =>
        new Promise<NoteRequestStart>((resolve) => {
          resolveLink = resolve;
        });
      const pendingLink = askInNote(
        "mind-B",
        { words: "Another blank Send", quote: "", selection: null },
        { conversationId: null, pairingId: claude.id },
      );
      tell(
        event({
          conversationId: "conv-A",
          mindId: "mind-A",
          turnId: "t-A1",
          pairingId: claude.id,
          state: "working",
          reply: "Note A keeps running",
        }),
      );
      resolveLink({ kind: "link" });
      await expect(pendingLink).resolves.toBe("link");
      expect(useNoteColumns.getState().activeByPairing[claude.id]).toBeNull();
      expect(ask("conv-A")?.state).toBe("working");
      expect(ask("conv-A")?.reply).toBe("Note A keeps running");

      // 6. Even when adoptFirstByPairing is on (e.g. a second window opened with zero conversations)
      // and Note B is closed/not visible, a brand-new conversation started on Note A while Note B's
      // blank Send is in flight must NOT hijack activeByPairing away from Note B.
      useNoteColumns.setState((state) => ({
        activeByPairing: { ...state.activeByPairing, [claude.id]: null },
        adoptFirstByPairing: { ...state.adoptFirstByPairing, [claude.id]: true },
        draftByMind: { ...state.draftByMind, "mind-A": "" },
      }));
      let resolveAdopt!: (value: NoteRequestStart) => void;
      bridge.askInNote = () =>
        new Promise<NoteRequestStart>((resolve) => {
          resolveAdopt = resolve;
        });
      const pendingAdopt = askInNote(
        "mind-B",
        { words: "Blank Send with adoptFirst on", quote: "", selection: null },
        { conversationId: null, pairingId: claude.id },
      );
      tell(
        event({
          conversationId: "conv-A-fresh",
          mindId: "mind-A",
          turnId: "t-A-fresh",
          pairingId: claude.id,
          state: "working",
        }),
      );
      expect(useNoteColumns.getState().activeByPairing[claude.id]).toBeNull();
      tell(
        event({
          conversationId: "conv-B-fresh",
          mindId: "mind-B",
          turnId: "t-B-fresh",
          pairingId: claude.id,
          state: "working",
        }),
      );
      expect(useNoteColumns.getState().activeByPairing[claude.id]).toBe("conv-B-fresh");
      resolveAdopt({
        kind: "started",
        pairing: claude,
        conversationId: "conv-B-fresh",
        turnId: "t-B-fresh",
      });
      await pendingAdopt;
      expect(useNoteColumns.getState().activeByPairing[claude.id]).toBe("conv-B-fresh");
      expect(ask("conv-A-fresh")?.state).toBe("working");
    } finally {
      bridge.askInNote = originalAsk;
    }
  });

  // protects=Case 4 (#4104): when a request is stopped during the socket wait and the wait rejects (emitting stopped before askInNote resolves with started), both alone and while Note B has a different live turn running in the same conversation, the start response never writes a working row over stopped or replaces Note B's live turn; fails_when=askInNote overwrites byConversation with a working row for the stopped turn or replaces Note B's live turn
  test("Case 4 (#4104): stopped-start response never writes working over stopped or replaces Note B's live turn in the same conversation", async () => {
    const originalAsk = bridge.askInNote;
    try {
      // 4a: Stopped during socket wait on its own (stopped emitted before started resolves).
      let resolveAlone!: (value: NoteRequestStart) => void;
      bridge.askInNote = () =>
        new Promise<NoteRequestStart>((resolve) => {
          resolveAlone = resolve;
        });
      const pendingAlone = askInNote(
        "note-a",
        { words: "Stop during socket wait", quote: "", selection: null },
        { conversationId: "c-4a", pairingId: claude.id },
      );
      tell(
        event({
          conversationId: "c-4a",
          mindId: "note-a",
          turnId: "t-4a",
          state: "working",
        }),
      );
      tell(
        event({
          conversationId: "c-4a",
          mindId: "note-a",
          turnId: "t-4a",
          state: "stopped",
        }),
      );
      resolveAlone({
        kind: "started",
        pairing: claude,
        conversationId: "c-4a",
        turnId: "t-4a",
      });
      await pendingAlone;
      expect(ask("c-4a")).toBeUndefined();

      // 4b: Note A stopped during socket wait while Note B started a live turn in the same
      // conversation, and Note A's stopped event arrives before Note A's started response resolves.
      let resolveA!: (value: NoteRequestStart) => void;
      bridge.askInNote = () =>
        new Promise<NoteRequestStart>((resolve) => {
          resolveA = resolve;
        });
      const pendingA = askInNote(
        "note-a",
        { words: "Note A ask", quote: "", selection: null },
        { conversationId: "c-4b", pairingId: claude.id },
      );
      tell(
        event({
          conversationId: "c-4b",
          mindId: "note-a",
          turnId: "t-a",
          state: "working",
          startedAt: "2026-11-22T10:00:00.000Z",
        }),
      );
      // Note B takes over the conversation with a live turn while Note A is settling.
      tell(
        event({
          conversationId: "c-4b",
          mindId: "note-a",
          turnId: "t-a",
          state: "stopped",
          startedAt: "2026-11-22T10:00:00.000Z",
        }),
      );
      tell(
        event({
          conversationId: "c-4b",
          mindId: "note-b",
          turnId: "t-b",
          state: "working",
          startedAt: "2026-11-22T10:00:01.000Z",
        }),
      );
      resolveA({
        kind: "started",
        pairing: claude,
        conversationId: "c-4b",
        turnId: "t-a",
      });
      await pendingA;
      expect(ask("c-4b")?.turnId).toBe("t-b");
      expect(ask("c-4b")?.mindId).toBe("note-b");
      expect(ask("c-4b")?.state).toBe("working");

      // 4c: Note A's start response resolves while Note B already has a different live turn
      // running in the same conversation, even before Note A's terminal event is recorded.
      let resolveA2!: (value: NoteRequestStart) => void;
      bridge.askInNote = () =>
        new Promise<NoteRequestStart>((resolve) => {
          resolveA2 = resolve;
        });
      const pendingA2 = askInNote(
        "note-a",
        { words: "Note A late start", quote: "", selection: null },
        { conversationId: "c-4c", pairingId: claude.id },
      );
      tell(
        event({
          conversationId: "c-4c",
          mindId: "note-b",
          turnId: "t-b2",
          state: "working",
          startedAt: "2026-11-22T10:00:02.000Z",
        }),
      );
      resolveA2({
        kind: "started",
        pairing: claude,
        conversationId: "c-4c",
        turnId: "t-a2",
      });
      await pendingA2;
      expect(ask("c-4c")?.turnId).toBe("t-b2");
      expect(ask("c-4c")?.mindId).toBe("note-b");
      expect(ask("c-4c")?.state).toBe("working");
    } finally {
      bridge.askInNote = originalAsk;
    }
  });
});
