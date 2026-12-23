import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type AgentPairing,
  DEFAULT_ASSISTANT,
  type Meeting,
  type Skill,
  type WindowLayout,
} from "../../src/core/api";
import type { askAgent, askFirstAgent } from "../../src/renderer/src/askYourAi";
import type { checkFromAssistant } from "../../src/renderer/src/mindCheck";
import type { askInNote, NoteAsk, turnApplied } from "../../src/renderer/src/ownAiInNote";
import { translate } from "../../src/shared/i18n";

/*
 * Write notes (#3762): the meeting's Note asks its own AI, as its input does, and checks what it
 * wrote in the same press, once, only when the request landed with changes; an AI reached only
 * through its own app gets the request by its link, with the meeting.
 */

type Asks = {
  byConversation: Readonly<Record<string, Partial<NoteAsk>>>;
  lastByMind: Readonly<Record<string, Partial<NoteAsk>>>;
  endedByTurn: Readonly<
    Record<string, { state: "landed" | "failed" | "stopped"; changed: number }>
  >;
};

const asks = vi.hoisted(() => {
  let state: Asks = { byConversation: {}, lastByMind: {}, endedByTurn: {} };
  const listeners = new Set<(next: Asks) => void>();
  return {
    getState: () => state,
    setState(next: Asks) {
      state = next;
      for (const listener of [...listeners]) listener(state);
    },
    subscribe(listener: (next: Asks) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    listeners,
  };
});
const ask = vi.hoisted(() => vi.fn<typeof askInNote>());
const askByPairing = vi.hoisted(() => vi.fn<typeof askAgent>());
const link = vi.hoisted(() => vi.fn<typeof askFirstAgent>());
const listAgentsToAsk = vi.hoisted(() => vi.fn<() => Promise<AgentPairing[]>>());
const listNoteAgents = vi.hoisted(() => vi.fn<() => Promise<AgentPairing[]>>());
const followMeetingFillUndo = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const fillMeetingNotes = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const check = vi.hoisted(() => vi.fn<typeof checkFromAssistant>());
const applied = vi.hoisted(() => vi.fn<typeof turnApplied>());
const selectPairing = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
const noneNotice = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const storeState = vi.hoisted(() => ({
  skills: [] as Skill[],
  settings: {
    language: "en" as "en" | "zh-CN",
    device: { meetingNotesAgentId: null as string | null },
  },
  layout: null as WindowLayout | null,
}));
vi.mock("../../src/renderer/src/core", () => ({
  core: { listAgentsToAsk, listNoteAgents, followMeetingFillUndo, fillMeetingNotes },
}));
vi.mock("../../src/renderer/src/meetingFillSteps", () => ({
  letGoOfUndoneFill: () => false,
}));
vi.mock("../../src/renderer/src/noteConversations", () => ({
  setSelectedPairingForMind: selectPairing,
}));
vi.mock("../../src/renderer/src/ownAiInNote", () => ({
  askInNote: ask,
  useNoteAsks: asks,
  turnApplied: applied,
}));
vi.mock("../../src/renderer/src/askYourAi", () => ({
  askAgent: askByPairing,
  askFirstAgent: link,
}));
vi.mock("../../src/renderer/src/askScopeReach", () => ({
  showNoAskableAgentNotice: noneNotice,
}));
vi.mock("../../src/renderer/src/mindCheck", () => ({ checkFromAssistant: check }));
vi.mock("../../src/renderer/src/askedChanges", () => ({
  followedOf: () => null,
  useAskedChanges: {
    getState: () => ({ outcomes: {} }),
    subscribe: () => () => undefined,
  },
}));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: { getState: () => ({ reportError, ...storeState }) },
}));

const { pendingTemplateOf, setPendingTemplate } = await import(
  "../../src/renderer/src/meetingNotesAsked"
);
const { meetingWriteNotesRequest, retryMeetingNotes, writeMeetingNotes } = await import(
  "../../src/renderer/src/writeMeetingNotes"
);

const meeting = { id: "meeting", mindId: "mind", stoppedAt: "2026-11-25T10:00:00.000Z" };
const WORDS = "Write the notes of this call.";

const CONVERSATION_ID = "conv-1";

/** The Note's request as the core tells it: `turnId` in `state`, having changed `changed` paragraphs. */
const told = (turnId: string, state: NoteAsk["state"], changed = 0) => {
  const entry: Partial<NoteAsk> = {
    conversationId: CONVERSATION_ID,
    mindId: meeting.mindId,
    turnId,
    state,
    changed,
  };
  asks.setState({
    byConversation: { [CONVERSATION_ID]: entry },
    lastByMind: { [meeting.mindId]: entry },
    endedByTurn:
      state === "working"
        ? asks.getState().endedByTurn
        : { ...asks.getState().endedByTurn, [turnId]: { state, changed } },
  });
};

/** Write notes pressed, its request started as turn "turn", and waiting for it to end. */
async function pressed() {
  ask.mockImplementation(async () => {
    told("turn", "working");
    return "started";
  });
  const press = writeMeetingNotes(meeting, WORDS);
  await vi.waitFor(() => expect(asks.listeners.size).toBe(1));
  return { press };
}

/** A window with the meeting's Note in front, in tab "note-tab". */
const noteInFront = (): WindowLayout => ({
  groups: [
    {
      id: "group",
      activeTabId: "note-tab",
      width: 1,
      tabs: [
        {
          id: "note-tab",
          item: { kind: "mind", mindId: meeting.mindId },
          preview: false,
          pinned: false,
          place: null,
          opened: 0,
        },
      ],
    },
  ],
  focusedGroupId: "group",
  reopenable: 0,
  conversationId: null,
  assistant: DEFAULT_ASSISTANT,
});

beforeEach(() => {
  vi.clearAllMocks();
  storeState.layout = null;
  asks.setState({ byConversation: {}, lastByMind: {}, endedByTurn: {} });
  asks.listeners.clear();
  check.mockResolvedValue(undefined);
  applied.mockResolvedValue(undefined);
  link.mockResolvedValue("asked");
  askByPairing.mockResolvedValue(true);
  listNoteAgents.mockReset();
  listNoteAgents.mockResolvedValue([]);
  listAgentsToAsk.mockReset();
  listAgentsToAsk.mockResolvedValue([
    { id: "agent-1" },
    { id: "codex-1" },
    { id: "chosen" },
  ] as unknown as AgentPairing[]);
});

describe("Write notes", () => {
  // protects=Write notes asks the Note's own AI as its input does, with nothing selected, waits for the request to land, and runs the Check once when it landed with changes, however often the core tells of it after; an earlier request's end doesn't count (#3762); fails_when=the Check runs before the notes are written, twice, or never, or the request goes elsewhere
  test("a request that lands with changes runs the Check once", async () => {
    const { press } = await pressed();
    expect(ask).toHaveBeenCalledWith(
      meeting.mindId,
      {
        words: WORDS,
        quote: "",
        selection: null,
        caret: "",
        composed: { kind: "meeting-notes", memo: false, language: "en" },
      },
      { purpose: { kind: "meeting-notes" } },
    );
    // An earlier request's end, and this one still working, end nothing.
    told("earlier", "landed", 3);
    told("turn", "working");
    expect(asks.listeners.size).toBe(1);
    expect(check).not.toHaveBeenCalled();

    told("turn", "landed", 2);
    expect(await press).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith(meeting.mindId);
    // It no longer listens: the core telling of it again runs nothing more.
    expect(asks.listeners.size).toBe(0);
    told("turn", "landed", 2);
    expect(check).toHaveBeenCalledTimes(1);
    expect(link).not.toHaveBeenCalled();
  });

  // protects=pressed in the Note's tab, the request belongs to it, as the Note's input asks; a Note the User closed before the notes land isn't opened again for the Check, and one they opened again in a new tab is checked (#4319); fails_when=the press passes no tab, the Check runs and opens the closed Note, or a Note shown again goes unchecked
  test.each([
    ["still open", "kept", true],
    ["closed", "closed", false],
    ["closed, then the Note opened in a new tab,", "reopened", true],
  ] as const)(
    "pressed in the Note's tab, the tab %s when the notes land",
    async (_how, tab, checks) => {
      storeState.layout = noteInFront();
      const { press } = await pressed();
      expect(ask.mock.calls[0]?.[2]).toMatchObject({ tabId: "note-tab" });
      if (tab !== "kept") {
        const front = noteInFront();
        const tabs = front.groups.flatMap((group) => group.tabs);
        storeState.layout = {
          ...front,
          groups: [
            tab === "reopened"
              ? {
                  id: "group",
                  activeTabId: "new-tab",
                  width: 1,
                  tabs: tabs.map((each) => ({ ...each, id: "new-tab" })),
                }
              : { id: "group", activeTabId: null, width: 1, tabs: [] },
          ],
        };
      }
      told("turn", "landed", 2);
      expect(await press).toBe(true);
      expect(applied).toHaveBeenCalledTimes(1);
      expect(check).toHaveBeenCalledTimes(checks ? 1 : 0);
    },
  );

  // protects=the Check starts only once the notes the request wrote are applied in the Note in this window: until then the core holds them as waiting, and a Check planned then finds nothing to check (#3762); fails_when=the Check starts as the request ends, before its notes are in the Note
  test("the Check waits for the notes written to be applied", async () => {
    let apply = () => {};
    applied.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          apply = resolve;
        }),
    );
    const { press } = await pressed();
    told("turn", "landed", 2);
    await vi.waitFor(() => expect(applied).toHaveBeenCalledWith("turn"));
    expect(check).not.toHaveBeenCalled();
    apply();
    expect(await press).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);
  });

  // protects=a request that lands with no change runs no Check: there is nothing new to check (#3762); fails_when=the Check runs over notes the AI didn't write
  test("a request that lands with no change runs no Check", async () => {
    const { press } = await pressed();
    told("turn", "landed", 0);
    expect(await press).toBe(true);
    expect(check).not.toHaveBeenCalled();
  });

  // protects=a request that failed or was stopped runs no Check, and the press still counts as sent: its line says what happened (#3762); fails_when=the Check runs after a failed or stopped request, or the press waits on forever
  test.each(["failed", "stopped"] as const)("a request %s runs no Check", async (state) => {
    const { press } = await pressed();
    told("turn", state, 2);
    expect(await press).toBe(true);
    expect(check).not.toHaveBeenCalled();
  });

  // protects=a request that has already ended when the press reads it is taken as it ended (#3762); fails_when=the press waits for an end the core told before it listened
  test("a request that has already landed when it is read is checked at once", async () => {
    ask.mockImplementation(async () => {
      told("turn", "landed", 1);
      return "started";
    });
    expect(await writeMeetingNotes(meeting, WORDS)).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);
  });

  // protects=a Check that can't start is said where the window says problems, never swallowed (#3762); fails_when=the failure is lost, or fails the press
  test("a Check that can't start is reported", async () => {
    const failure = new Error("The Check couldn't start.");
    check.mockRejectedValue(failure);
    const { press } = await pressed();
    told("turn", "landed", 1);
    expect(await press).toBe(true);
    expect(reportError).toHaveBeenCalledWith(failure);
  });

  // protects=an AI that can't run the request here gets it by its link, as the Note's input sends one, with the meeting, and no Check runs; the press is sent only when the link was asked (#3762); with no AI to take it at all, the notice says why, for its state (#4319); fails_when=Write notes says nothing while the User's AI could take it by its link, ends in silence with none, or loses the meeting it is for
  test.each([
    ["asked", true],
    ["none", false],
  ] as const)("“link” asks by the link with the meeting: %s", async (answer, sent) => {
    ask.mockResolvedValue("link");
    link.mockResolvedValue(answer);
    expect(await writeMeetingNotes(meeting, WORDS)).toBe(sent);
    expect(link).toHaveBeenCalledWith(
      meeting.mindId,
      { kind: "meeting", meetingId: meeting.id },
      { reportNone: true },
    );
    expect(check).not.toHaveBeenCalled();
  });

  // protects=a request held behind a reply running went: the conversation shows it and it runs once that reply ends, so the press counts as sent and its line goes, with nothing by the link (#3896); fails_when=the press says it wasn't sent while the conversation holds it, or it also goes by the link
  test("“sent”, held behind a reply running, counts as sent", async () => {
    ask.mockResolvedValue("sent");
    expect(await writeMeetingNotes(meeting, WORDS)).toBe(true);
    expect(link).not.toHaveBeenCalled();
  });

  // protects=a request refused at once ("problem") isn't sent: the line above the input says why and what to do, and nothing else runs (#3762); fails_when=Write notes reports it sent, asks by the link, or runs the Check
  test("“problem” is not sent, and nothing else runs", async () => {
    ask.mockResolvedValue("problem");
    expect(await writeMeetingNotes(meeting, WORDS)).toBe(false);
    expect(link).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  // protects=when a follow-up takes the conversation's visible slot before the Meeting turn ends, Write notes still resolves by turnId and runs the Check once (#3731); fails_when=Write notes hangs forever waiting for byConversation to show the Meeting turn again
  test("resolves and runs the Check even when a follow-up replaces the visible ask", async () => {
    const { press } = await pressed();
    // Follow-up takes over the conversation's visible slot while "turn" finishes in the background.
    asks.setState({
      byConversation: {
        [CONVERSATION_ID]: {
          conversationId: CONVERSATION_ID,
          mindId: meeting.mindId,
          turnId: "followup",
          state: "working",
          changed: 0,
        },
      },
      lastByMind: asks.getState().lastByMind,
      endedByTurn: { turn: { state: "landed", changed: 2 } },
    });
    expect(await press).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith(meeting.mindId);
  });

  // protects=when a specific AI (e.g. Codex) is named for meeting notes, Write notes passes its pairingId to askInNote and on link fallback hands the request to that AI, never another connected AI like Claude Code (#4267); fails_when=askInNote runs without pairingId or link fallback calls askFirstAgent
  test("passes the chosen agentId to askInNote and hands link fallback to that exact pairing", async () => {
    const claude = {
      id: "claude-1",
      name: "Claude Code",
      client: "claude-code",
      folderIds: [],
      createdAt: "2026-11-25T09:00:00.000Z",
    } as unknown as AgentPairing;
    const codex = {
      id: "codex-1",
      name: "Codex",
      client: "codex",
      folderIds: [],
      createdAt: "2026-11-25T09:05:00.000Z",
    } as unknown as AgentPairing;

    // 1. Hosted turn: askInNote receives { pairingId: codex.id } and auto-Check runs on landed changes.
    ask.mockImplementationOnce(async () => {
      told("turn-codex", "landed", 2);
      return "started";
    });
    expect(await writeMeetingNotes(meeting, WORDS, codex.id)).toBe(true);
    expect(ask).toHaveBeenCalledWith(
      meeting.mindId,
      {
        words: WORDS,
        quote: "",
        selection: null,
        caret: "",
        composed: { kind: "meeting-notes", memo: false, language: "en" },
      },
      { pairingId: codex.id, purpose: { kind: "meeting-notes" } },
    );
    expect(selectPairing).toHaveBeenCalledWith(meeting.mindId, codex.id);
    expect(check).toHaveBeenCalledTimes(1);
    expect(link).not.toHaveBeenCalled();

    // 2. Link fallback: hands off to Codex via askAgent, never askFirstAgent, without switching the hosted view.
    selectPairing.mockClear();
    ask.mockResolvedValueOnce("link");
    listAgentsToAsk.mockResolvedValueOnce([claude, codex]);
    const withTranscript = {
      ...meeting,
      transcript: {
        documentId: "doc-t1",
        state: "saved" as const,
        lines: 2,
        partials: [],
        problem: null,
        separating: false,
      },
    };
    expect(await writeMeetingNotes(withTranscript, WORDS, codex.id)).toBe(true);
    expect(listAgentsToAsk).toHaveBeenCalledWith(meeting.mindId, "doc-t1");
    expect(askByPairing).toHaveBeenCalledWith(codex, meeting.mindId, {
      kind: "meeting",
      meetingId: meeting.id,
    });
    expect(selectPairing).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
  });

  // protects=Write notes carries the chosen templateId in purpose and lets core own writeupTemplateId instead of calling followMeetingFillUndo from the renderer (#4270); fails_when=templateId is omitted from purpose or renderer still mutates writeupTemplateId via followMeetingFillUndo
  test("passes templateId in purpose without calling followMeetingFillUndo from the renderer", async () => {
    const teamSkill = {
      id: "skill-team",
      name: "meeting-team",
      enabled: true,
      meetingTemplate: true,
    } as unknown as Skill;
    expect(
      meetingWriteNotesRequest(
        { kind: "meeting", writeupTemplateId: teamSkill.id },
        [teamSkill],
        (key, params) => translate("en", key, params),
      ),
    ).toBe("Write the notes from the call using the “Team sync” template");
    expect(
      meetingWriteNotesRequest(
        { kind: "meeting", writeupTemplateId: teamSkill.id },
        [teamSkill],
        (key, params) => translate("zh-CN", key, params),
      ),
    ).toBe("按“团队例会”模板根据通话整理笔记");

    followMeetingFillUndo.mockClear();
    ask.mockImplementationOnce(async () => {
      told("turn-stop", "stopped", 0);
      return "started";
    });
    expect(
      await writeMeetingNotes(meeting, WORDS, "agent-1", {
        templateId: teamSkill.id,
      }),
    ).toBe(true);
    expect(ask).toHaveBeenCalledWith(
      meeting.mindId,
      {
        words: WORDS,
        quote: "",
        selection: null,
        caret: "",
        composed: { kind: "meeting-notes", memo: false, language: "en" },
      },
      { pairingId: "agent-1", purpose: { kind: "meeting-notes", templateId: teamSkill.id } },
    );
    expect(followMeetingFillUndo).not.toHaveBeenCalled();
  });

  // protects=a press for a chosen AI that can't read the Note asks nobody (#5036) and, with no AI to ask at all, shows the notice that says why, as the Note's foot does; with another AI connected, the card over the control says it instead (#4319); fails_when=the Note's own AI is asked, the press ends in silence, or it names the AI as gone while it is only paused
  test.each([
    ["no AI to ask at all", [], 1],
    ["another AI connected", [{ id: "other" }], 0],
  ] as const)("a chosen AI that can't read the Note, %s", async (_why, connected, notices) => {
    listAgentsToAsk.mockImplementation(async (mindId?: string | null) =>
      mindId === null ? ([...connected] as unknown as AgentPairing[]) : [],
    );
    expect(await writeMeetingNotes(meeting, WORDS, "chosen")).toBe(false);
    expect(noneNotice).toHaveBeenCalledTimes(notices);
    expect(ask).not.toHaveBeenCalled();
    expect(askByPairing).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
  });

  // protects=link fallback carries the chosen templateId (including explicit null) into askAgent and askFirstAgent (#4319); fails_when=templateId is dropped on link-only handoff
  test("forwards explicit templateId through link fallback to askAgent and askFirstAgent", async () => {
    const desktop = {
      id: "desktop-1",
      name: "Desktop AI",
      client: "other",
      folderIds: [],
      createdAt: "2026-11-25T09:00:00.000Z",
    } as unknown as AgentPairing;
    ask.mockResolvedValue("link");
    listAgentsToAsk.mockResolvedValue([desktop]);

    expect(
      await writeMeetingNotes(meeting, WORDS, desktop.id, { templateId: "skill-custom" }),
    ).toBe(true);
    expect(askByPairing).toHaveBeenCalledWith(desktop, meeting.mindId, {
      kind: "meeting",
      meetingId: meeting.id,
      templateId: "skill-custom",
    });

    expect(await writeMeetingNotes(meeting, WORDS, null, { templateId: null })).toBe(true);
    expect(link).toHaveBeenCalledWith(
      meeting.mindId,
      { kind: "meeting", meetingId: meeting.id, templateId: null },
      { reportNone: true },
    );
  });

  // protects=a template picked while no AI was connected is carried into writeMeetingNotes when Try again moves the meeting onto the User's own AI (#4319); fails_when=Try again drops the chosen template
  test("retryMeetingNotes starts writeMeetingNotes with the pending template once fill moves to own-ai", async () => {
    const teamSkill = {
      id: "skill-team",
      name: "meeting-team",
      enabled: true,
      meetingTemplate: true,
    } as unknown as Skill;
    storeState.skills = [teamSkill];
    storeState.settings = { language: "en", device: { meetingNotesAgentId: null } };
    setPendingTemplate(meeting.id, teamSkill.id);

    let currentMeetings: Meeting[] = [
      {
        ...meeting,
        kind: "meeting",
        status: "stopped",
        fill: { state: "off", mode: null, local: false, problem: null },
      } as unknown as Meeting,
    ];
    const listeners = new Set<() => void>();
    ask.mockImplementationOnce(async () => {
      told("turn-retry", "landed", 2);
      return "started";
    });
    fillMeetingNotes.mockImplementationOnce(async () => {
      currentMeetings = [
        {
          ...meeting,
          kind: "meeting",
          status: "stopped",
          fill: {
            state: "own-ai",
            agentId: "agent-1",
            mode: null,
            local: false,
            problem: null,
          },
        } as unknown as Meeting,
      ];
      for (const listener of [...listeners]) listener();
    });

    await retryMeetingNotes(
      meeting.id,
      () => currentMeetings,
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    );

    await vi.waitFor(() =>
      expect(ask).toHaveBeenCalledWith(
        meeting.mindId,
        {
          words: "Write the notes from the call using the “Team sync” template",
          quote: "",
          selection: null,
          caret: "",
          composed: {
            kind: "meeting-notes",
            memo: false,
            templateTitle: "Team sync",
            language: "en",
          },
        },
        { pairingId: "agent-1", purpose: { kind: "meeting-notes", templateId: teamSkill.id } },
      ),
    );
  });

  // protects=a persisted writeupTemplateId on a meeting that failed fill with no AI is still used on Try again after a restart (#4319), and the request is the AI's chosen for meeting notes, not the one the notes waited for (#5036); fails_when=restarting before connecting an AI drops the chosen template on Try again, or another AI gets the request
  test.each([
    [null, "agent-1"],
    ["chosen", "chosen"],
  ])(
    "retryMeetingNotes keeps the persisted template, with %s chosen in Settings",
    async (meetingNotesAgentId, asked) => {
      const teamSkill = {
        id: "skill-team",
        name: "meeting-team",
        enabled: true,
        meetingTemplate: true,
      } as unknown as Skill;
      storeState.skills = [teamSkill];
      storeState.settings = { language: "en", device: { meetingNotesAgentId } };
      setPendingTemplate(meeting.id, undefined);

      let currentMeetings: Meeting[] = [
        {
          ...meeting,
          kind: "meeting",
          status: "stopped",
          writeupTemplateId: teamSkill.id,
          fill: { state: "off", mode: null, local: false, problem: { kind: "no-model" } },
        } as unknown as Meeting,
      ];
      const listeners = new Set<() => void>();
      ask.mockImplementationOnce(async () => {
        told("turn-reloaded", "landed", 2);
        return "started";
      });
      fillMeetingNotes.mockImplementationOnce(async () => {
        currentMeetings = [
          {
            ...meeting,
            kind: "meeting",
            status: "stopped",
            writeupTemplateId: teamSkill.id,
            fill: {
              state: "own-ai",
              agentId: "agent-1",
              mode: null,
              local: false,
              problem: null,
            },
          } as unknown as Meeting,
        ];
        for (const listener of [...listeners]) listener();
      });

      await retryMeetingNotes(
        meeting.id,
        () => currentMeetings,
        (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      );

      await vi.waitFor(() =>
        expect(ask).toHaveBeenCalledWith(
          meeting.mindId,
          {
            words: "Write the notes from the call using the “Team sync” template",
            quote: "",
            selection: null,
            caret: "",
            composed: {
              kind: "meeting-notes",
              memo: false,
              templateTitle: "Team sync",
              language: "en",
            },
          },
          { pairingId: asked, purpose: { kind: "meeting-notes", templateId: teamSkill.id } },
        ),
      );
    },
  );

  // protects=concurrent Try again clicks dispatch writeMeetingNotes only once (#4319); fails_when=two rapid Try again presses start two handoffs for one template choice
  test("retryMeetingNotes supersedes an in-flight retry when pressed twice quickly", async () => {
    const teamSkill = {
      id: "skill-team",
      name: "meeting-team",
      enabled: true,
      meetingTemplate: true,
    } as unknown as Skill;
    storeState.skills = [teamSkill];
    storeState.settings = { language: "en", device: { meetingNotesAgentId: null } };
    setPendingTemplate(meeting.id, teamSkill.id);

    let currentMeetings: Meeting[] = [
      {
        ...meeting,
        kind: "meeting",
        status: "stopped",
        fill: { state: "off", mode: null, local: false, problem: { kind: "no-model" } },
      } as unknown as Meeting,
    ];
    const listeners = new Set<() => void>();
    const resolvers: Array<() => void> = [];
    fillMeetingNotes.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    ask.mockImplementation(async () => {
      told("turn-once", "landed", 1);
      return "started";
    });

    const subscribe = (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const first = retryMeetingNotes(meeting.id, () => currentMeetings, subscribe);
    const second = retryMeetingNotes(meeting.id, () => currentMeetings, subscribe);

    currentMeetings = [
      {
        ...meeting,
        kind: "meeting",
        status: "stopped",
        fill: { state: "own-ai", agentId: "agent-1", mode: null, local: false, problem: null },
      } as unknown as Meeting,
    ];
    for (const resolve of resolvers) resolve();
    await Promise.all([first, second]);

    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  });

  // protects=picking a newer template while a retry listener waits cancels the stale retry without overwriting or clearing the newer choice (#4319); fails_when=the older retry writes the replaced template or clears the newer pending entry
  test("retryMeetingNotes does not write a stale template or clear a newer choice", async () => {
    const firstSkill = {
      id: "skill-first",
      name: "meeting-team",
      enabled: true,
      meetingTemplate: true,
    } as unknown as Skill;
    storeState.skills = [firstSkill];
    storeState.settings = { language: "en", device: { meetingNotesAgentId: null } };
    setPendingTemplate(meeting.id, firstSkill.id);

    let currentMeetings: Meeting[] = [
      {
        ...meeting,
        kind: "meeting",
        status: "stopped",
        fill: { state: "off", mode: null, local: false, problem: { kind: "no-model" } },
      } as unknown as Meeting,
    ];
    const listeners = new Set<() => void>();
    fillMeetingNotes.mockResolvedValueOnce(undefined);

    await retryMeetingNotes(
      meeting.id,
      () => currentMeetings,
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    );

    // User picks a newer template before the meeting moves to own-ai.
    setPendingTemplate(meeting.id, "skill-newer");

    currentMeetings = [
      {
        ...meeting,
        kind: "meeting",
        status: "stopped",
        fill: { state: "own-ai", agentId: "agent-1", mode: null, local: false, problem: null },
      } as unknown as Meeting,
    ];
    for (const listener of [...listeners]) listener();

    expect(ask).not.toHaveBeenCalled();
    expect(pendingTemplateOf(meeting.id)).toBe("skill-newer");
  });
});
