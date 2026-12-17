/**
 * The line at a Note's foot after its AI wrote the meeting notes: Undo takes the notes and the line
 * away, and Redo brings both back as they were after the write, with the line's one Undo, so the
 * page draws no second line of its own (#4341).
 */
import type { Editor } from "@tiptap/react";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentPairing, Mind, NoteConversationSummary } from "../../src/core/api";
import type { AskedState } from "../../src/renderer/src/askedChanges";

const CLAUDE: AgentPairing = {
  id: "pairing-claude",
  name: "Claude Code",
  folderIds: ["folder-1"],
  client: "claude-code",
  propose: true,
  lastUsedAt: null,
  createdAt: "2026-12-13T09:00:00.000Z",
};

const MEETING: Mind = {
  id: "mind-meeting",
  title: "Meeting, 13 December",
  autoTitle: "",
  folderId: "folder-1",
  createdAt: "2026-12-13T09:00:00.000Z",
  updatedAt: "2026-12-13T09:00:00.000Z",
  kind: "note",
};

// What the Note's history says of a turn's change: Undo and Redo in the Note move it.
const history = vi.hoisted(() => {
  const states = new Map<string, AskedState>();
  const listeners = new Set<() => void>();
  return {
    set(turnId: string, mindId: string, state: AskedState) {
      states.set(`${turnId} ${mindId}`, state);
      for (const listener of listeners) listener();
    },
    get: (turnId: string, mindId: string): AskedState =>
      states.get(`${turnId} ${mindId}`) ?? "closed",
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clear: () => states.clear(),
  };
});

vi.mock("../../src/renderer/src/askedChanges", async (original) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await original<typeof import("../../src/renderer/src/askedChanges")>()),
    useAskedState: (turnId: string, mindId: string) =>
      useSyncExternalStore(history.subscribe, () => history.get(turnId, mindId)),
    undoAsked: (turnId: string, mindId: string) => history.set(turnId, mindId, "undone"),
  };
});

const page = new DOMParser().parseFromString(
  "<html><head></head><body></body></html>",
  "text/html",
);
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;
Object.assign(view.HTMLElement.prototype, {
  getClientRects: () => [{ width: 100, height: 20 }],
  setSelectionRange: () => undefined,
  scrollIntoView: () => undefined,
});

const INITIAL_CONVERSATIONS = (): NoteConversationSummary[] => [
  {
    id: "conv-meeting",
    pairingId: CLAUDE.id,
    agent: CLAUDE.name,
    client: "claude-code",
    title: null,
    firstRequest: "Write the meeting notes",
    notes: [{ mindId: MEETING.id, title: MEETING.title, deleted: false }],
    updatedAt: "2026-12-13T10:00:00.000Z",
    running: false,
  },
  {
    id: "conv-other",
    pairingId: CLAUDE.id,
    agent: CLAUDE.name,
    client: "claude-code",
    title: null,
    firstRequest: "Another question",
    notes: [],
    updatedAt: "2026-12-13T09:30:00.000Z",
    running: false,
  },
];

let liveConversations: NoteConversationSummary[] = INITIAL_CONVERSATIONS();

const bridge = {
  on: () => () => undefined,
  listApprovalRequests: async () => [],
  listUserQuestions: async () => [],
  listAgentsToAsk: async () => [CLAUDE],
  listNoteAgents: async () => [CLAUDE],
  listNoteConversations: async () => [...liveConversations],
  noteConversation: async () => [],
  noteConversations: async () => [...liveConversations],
  deleteNoteConversation: async (id: string) => {
    liveConversations = liveConversations.filter((each) => each.id !== id);
  },
  noteRunningTurns: async () => [],
  noteTurnsForMind: async () => [],
  noteUnseenTurns: async () => [],
  noteTurnNow: async () => null,
  latestNoteConversation: async () => null,
  noteModels: async () => ({
    pairingId: CLAUDE.id,
    client: "claude-code",
    models: [],
    chosenModel: null,
    mode: null,
    chosen: null,
    refused: false,
    offeredModes: [],
  }),
  ownAiModels: async () => [],
  ownAiRunsHere: async () => ["claude-code"],
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, {
  incarnamind: methods,
  incarnamindFiles: methods,
  reportError: () => undefined,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
});
for (const [key, value] of Object.entries({
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  HTMLTextAreaElement: view.HTMLTextAreaElement,
  Element: view.Element,
  Event: view.Event,
  CustomEvent: view.CustomEvent,
  Node: view.Node,
  ResizeObserver: view.ResizeObserver,
  getComputedStyle: () => ({ paddingTop: "0px", paddingBottom: "0px", maxHeight: "none" }),
  navigator: { languages: ["en-US"], language: "en-US", userAgent: "mac" },
  localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { useAppStore } = await import("../../src/renderer/src/store");
const { useNoteAsks, useNoteColumns, useNoteTrails } = await import(
  "../../src/renderer/src/ownAiInNote"
);
const { deleteNoteConversation, selectConversation, setNoteDraft } = await import(
  "../../src/renderer/src/noteConversations"
);
const { preloadAgentsToAsk } = await import("../../src/renderer/src/askYourAi");
const noteAskPath = "../../src/renderer/src/components/noteAsk/NoteAsk.tsx";
const { NoteAsk } = (await import(/* @vite-ignore */ noteAskPath)) as {
  NoteAsk: ComponentType<{ mindId: string; editor: Editor }>;
};

const WORDS = {
  en: { undo: "Undo", show: "Show conversation" },
  "zh-CN": { undo: "撤销", show: "显示对话" },
} as const;

const wrote = (turnId: string) => ({
  conversationId: "conv-meeting",
  mindId: MEETING.id,
  turnId,
  pairingId: CLAUDE.id,
  agent: CLAUDE.name,
  client: "claude-code",
  state: "landed" as const,
  doing: null,
  startedAt: "2026-12-13T10:00:00.000Z",
  problem: null,
  versions: null,
  reply: "Wrote meeting notes from the Transcript, with a Citation on each line.",
  citations: [],
  checkDoc: null,
  changed: 12,
  waiting: [],
  made: [],
  fresh: false,
  quiet: false,
  documentsFound: 1,
  questions: [],
  mode: null,
  queued: [],
  held: [],
  asked: { words: "Write the meeting notes", quote: "", selection: null, caret: "" },
});

const stubEditor = (): Editor =>
  ({
    state: {
      selection: { empty: true, from: 0, to: 0 },
      doc: { textBetween: () => "", forEach: () => undefined },
    },
    on: () => undefined,
    off: () => undefined,
  }) as unknown as Editor;

describe("Redo after Write notes brings back the line at the Note's foot (#4341)", () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
    history.clear();
  });

  async function showMeeting(language: "en" | "zh-CN") {
    liveConversations = INITIAL_CONVERSATIONS();
    useAppStore.setState({
      minds: [MEETING],
      settings: {
        ...(useAppStore.getState().settings ?? {}),
        language,
      } as ReturnType<typeof useAppStore.getState>["settings"],
      chatReadiness: { ready: false, reason: "no-provider" },
    });
    await preloadAgentsToAsk(MEETING.id);
    useNoteColumns.setState({
      open: false,
      place: "upward",
      activeByPairing: { [CLAUDE.id]: "conv-meeting" },
      selectedPairingByMind: {},
      seeded: { [CLAUDE.id]: true },
      draftByMind: {},
    });
    useNoteAsks.setState({
      byConversation: { "conv-meeting": wrote("turn-notes") },
      pendingByPairing: {},
      lastByMind: {},
      endedByTurn: {},
    });
    useNoteTrails.setState({ byTurn: {} });
    history.set("turn-notes", MEETING.id, "can-undo");
    return await mountMeeting();
  }

  async function mountMeeting() {
    const mount = page.createElement("div", {});
    host = mount;
    page.body.append(mount);
    root = createRoot(mount);
    await act(async () => {
      root?.render(createElement(NoteAsk, { mindId: MEETING.id, editor: stubEditor() }));
    });
    await act(async () => undefined);
    return mount;
  }

  async function closeMeetingTab() {
    if (root) await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
  }

  const lineOf = (mount: HTMLElement) => ({
    pill: mount.querySelector('[data-testid="note-ask-pill"]')?.textContent ?? null,
    undo: mount.querySelector('[data-testid="note-ask-undo"]')?.textContent ?? null,
    handle: mount.querySelector('[data-testid="note-ask-handle"]')?.textContent ?? null,
  });

  const pressUndo = (mount: HTMLElement) =>
    (mount.querySelector('[data-testid="note-ask-undo"]') as HTMLElement | null)?.click();

  const step = async (turnId: string, state: AskedState) => {
    await act(async () => history.set(turnId, MEETING.id, state));
    await act(async () => undefined);
  };

  const undoNotes = async (mount: HTMLElement) => {
    await act(async () => pressUndo(mount));
    await act(async () => undefined);
    expect(lineOf(mount).pill).toBeNull();
  };

  const run = async (change: () => unknown) => {
    await act(async () => {
      await change();
    });
    await act(async () => undefined);
  };

  /** After Redo of the notes, the foot shows no line of them and the conversation holds none. */
  const leftGone = (mount: HTMLElement) => {
    expect(lineOf(mount).pill).toBeNull();
    expect(useNoteAsks.getState().byConversation["conv-meeting"]).toBeUndefined();
  };

  for (const language of ["en", "zh-CN"] as const) {
    const words = WORDS[language];

    // protects=Undo then Redo of Write notes, twice in a row, leaves the foot as after the write: its line and its one Undo, the same ask in the conversation (#4341); fails_when=after Redo the foot says only Show conversation, so the page draws a second Undo line of its own
    it(`brings the line and its Undo back each time Redo brings the notes back (${language})`, async () => {
      const mount = await showMeeting(language);
      const written = lineOf(mount);
      expect(written.pill).toContain("Wrote meeting notes from the Transcript");
      expect(written.undo).toBe(words.undo);

      for (const round of [1, 2]) {
        await act(async () => pressUndo(mount));
        await act(async () => undefined);
        expect(lineOf(mount).pill, `round ${round}`).toBeNull();
        expect(lineOf(mount).handle).toContain(words.show);

        await step("turn-notes", "can-undo");
        expect(lineOf(mount), `round ${round}`).toEqual(written);
        expect(useNoteAsks.getState().byConversation["conv-meeting"]).toEqual(wrote("turn-notes"));
      }
    });

    // protects=an edit made after Undo leaves nothing for Redo to bring back, so the line stays gone (#4341); fails_when=a line with Undo comes back for notes no longer in the Note
    it(`leaves the line gone when an edit after Undo leaves Redo nothing to bring back (${language})`, async () => {
      const mount = await showMeeting(language);
      await act(async () => pressUndo(mount));
      await act(async () => undefined);
      await step("turn-notes", "closed");
      expect(lineOf(mount).pill).toBeNull();
      expect(lineOf(mount).handle).toContain(words.show);
      expect(useNoteAsks.getState().byConversation["conv-meeting"]).toBeUndefined();
    });

    // protects=a request sent after Undo keeps its own line when Redo brings the earlier notes back (#4341); fails_when=Redo puts the earlier write's line over the newer request's
    it(`keeps a newer request's line when Redo brings the earlier notes back (${language})`, async () => {
      const mount = await showMeeting(language);
      await act(async () => pressUndo(mount));
      await act(async () => undefined);
      const newer = { ...wrote("turn-newer"), reply: "The decision on the haulier agreements." };
      await act(async () =>
        useNoteAsks.setState(({ byConversation }) => ({
          byConversation: { ...byConversation, "conv-meeting": newer },
        })),
      );
      await step("turn-notes", "can-undo");
      expect(useNoteAsks.getState().byConversation["conv-meeting"]).toEqual(newer);
      expect(lineOf(mount).pill).toContain("The decision on the haulier agreements.");
    });

    // protects=a request sent after Undo supersedes the earlier line for good: once the newer request's line has gone too, Redo of the earlier notes brings nothing back (#4341); fails_when=the superseded line and its Undo come back over an empty foot
    it(`lets the line go once a newer request starts, even after that request's line goes (${language})`, async () => {
      const mount = await showMeeting(language);
      await undoNotes(mount);
      const newer = { ...wrote("turn-newer"), reply: "The decision on the haulier agreements." };
      await run(() =>
        useNoteAsks.setState(({ byConversation }) => ({
          byConversation: { ...byConversation, "conv-meeting": newer },
        })),
      );
      await run(() => useNoteAsks.setState({ byConversation: {} }));
      await step("turn-notes", "can-undo");
      leftGone(mount);
    });

    // protects=words typed into the box after Undo let the earlier line go, so Redo brings back the notes alone (#4341); fails_when=the earlier line comes back over what the User is writing
    it(`lets the line go once the User types in the box (${language})`, async () => {
      const mount = await showMeeting(language);
      await undoNotes(mount);
      await run(() => setNoteDraft(MEETING.id, "and the dates"));
      await step("turn-notes", "can-undo");
      leftGone(mount);
    });

    // protects=the line comes back only to the conversation it was taken from: another conversation shown after Undo lets it go, and going back doesn't bring it (#4341); fails_when=Redo puts the line into a conversation the foot no longer shows, or into the earlier one on return
    it(`lets the line go when another conversation is shown (${language})`, async () => {
      const mount = await showMeeting(language);
      await undoNotes(mount);
      await run(() => selectConversation(CLAUDE.id, "conv-other"));
      await step("turn-notes", "can-undo");
      await run(() => selectConversation(CLAUDE.id, "conv-meeting"));
      leftGone(mount);
    });

    // protects=deleting the conversation after Undo lets its line go, so Redo brings back no line of a conversation that is gone (#4341); fails_when=the deleted conversation's line comes back
    it(`lets the line go when its conversation is deleted (${language})`, async () => {
      const mount = await showMeeting(language);
      await undoNotes(mount);
      await run(() => deleteNoteConversation("conv-meeting"));
      expect(useNoteColumns.getState().activeByPairing[CLAUDE.id]).toBeNull();
      await step("turn-notes", "can-undo");
      leftGone(mount);
    });

    // protects=a newer request running in the same conversation while the Note's tab is closed drops the set-aside line even if that request's line clears before reopen (#4341); fails_when=reopening the tab and Redoing brings back the stale earlier line
    it(`drops the set-aside line when a newer request runs and clears while the Note's tab is closed (${language})`, async () => {
      const mount = await showMeeting(language);
      await undoNotes(mount);
      await closeMeetingTab();

      const newer = { ...wrote("turn-newer"), reply: "Follow-up answer while closed." };
      await run(() =>
        useNoteAsks.setState(({ byConversation }) => ({
          byConversation: { ...byConversation, "conv-meeting": newer },
        })),
      );
      await run(() => useNoteAsks.setState({ byConversation: {} }));

      const reopened = await mountMeeting();
      await step("turn-notes", "can-undo");
      leftGone(reopened);
    });

    // protects=a newer zero-change stopped turn recorded only in the trail while the Note's tab is closed still drops the set-aside line (#4341); fails_when=reopening the tab and Redoing brings back the stale earlier line
    it(`drops the set-aside line when a newer zero-change stopped request lands while the Note's tab is closed (${language})`, async () => {
      const mount = await showMeeting(language);
      await undoNotes(mount);
      await closeMeetingTab();

      await run(() =>
        useNoteTrails.setState(({ byTurn }) => ({
          byTurn: {
            ...byTurn,
            "turn-stopped": {
              conversationId: "conv-meeting",
              mindId: MEETING.id,
              state: "stopped",
              doing: null,
              steps: [],
              model: null,
              startedAt: "2026-12-13T10:05:00.000Z",
              endedAt: "2026-12-13T10:05:02.000Z",
              fresh: false,
              renewed: false,
              documentsFound: 0,
              mode: null,
              askingSince: null,
              waitedMs: 0,
              changed: 0,
            },
          },
        })),
      );

      const reopened = await mountMeeting();
      await step("turn-notes", "can-undo");
      leftGone(reopened);
    });

    // protects=switching away from the conversation and back while the Note's tab is closed drops the set-aside line (#4341); fails_when=reopening the tab and Redoing brings back the stale earlier line
    it(`drops the set-aside line when the conversation is switched away and back while the Note's tab is closed (${language})`, async () => {
      const mount = await showMeeting(language);
      await undoNotes(mount);
      await closeMeetingTab();

      await run(() => selectConversation(CLAUDE.id, "conv-other"));
      await run(() => selectConversation(CLAUDE.id, "conv-meeting"));

      const reopened = await mountMeeting();
      await step("turn-notes", "can-undo");
      leftGone(reopened);
    });

    // protects=typing and clearing a draft while the Note's tab is closed drops the set-aside line (#4341); fails_when=reopening the tab and Redoing brings back the stale earlier line
    it(`drops the set-aside line when the draft changes and clears while the Note's tab is closed (${language})`, async () => {
      const mount = await showMeeting(language);
      await undoNotes(mount);
      await closeMeetingTab();

      await run(() => setNoteDraft(MEETING.id, "temporary note"));
      await run(() => setNoteDraft(MEETING.id, ""));

      const reopened = await mountMeeting();
      await step("turn-notes", "can-undo");
      leftGone(reopened);
    });

    // protects=closing and reopening the Note's tab without any conversation change still lets Redo bring the line and its Undo back, and Undo takes it away again (#4341); fails_when=closing the tab loses the set-aside line when nothing changed or breaks Undo-Redo-Undo
    it(`still brings the line back on Redo after reopening a closed tab when nothing happened, and lets Undo take it away again (${language})`, async () => {
      const mount = await showMeeting(language);
      const written = lineOf(mount);
      await undoNotes(mount);
      await closeMeetingTab();

      const reopened = await mountMeeting();
      expect(lineOf(reopened).pill).toBeNull();
      await step("turn-notes", "can-undo");
      expect(lineOf(reopened)).toEqual(written);
      expect(useNoteAsks.getState().byConversation["conv-meeting"]).toEqual(wrote("turn-notes"));

      await undoNotes(reopened);
      expect(useNoteAsks.getState().byConversation["conv-meeting"]).toBeUndefined();
      await step("turn-notes", "can-undo");
      expect(lineOf(reopened)).toEqual(written);
    });

    // protects=Redo while the tab is closed restores the line on reopen when nothing happened, and drops it if the conversation switched before reopen (#4341); fails_when=Redo while closed either fails to restore on reopen or restores after a conversation switch
    it(`handles Redo while the tab is closed depending on whether the conversation moved before reopen (${language})`, async () => {
      const mount = await showMeeting(language);
      const written = lineOf(mount);
      await undoNotes(mount);
      await closeMeetingTab();

      await step("turn-notes", "can-undo");
      const reopened = await mountMeeting();
      expect(lineOf(reopened)).toEqual(written);

      await undoNotes(reopened);
      await closeMeetingTab();
      await step("turn-notes", "can-undo");
      await run(() => selectConversation(CLAUDE.id, "conv-other"));
      await run(() => selectConversation(CLAUDE.id, "conv-meeting"));

      const reopenedAfterSwitch = await mountMeeting();
      leftGone(reopenedAfterSwitch);
    });

    // protects=after a window close and app restart (history closed, fresh stores), no set-aside line comes back (#4341); fails_when=a stale set-aside line survives into a fresh window whose history is closed
    it(`leaves no stale line after a window close and restart (${language})`, async () => {
      const mount = await showMeeting(language);
      await undoNotes(mount);
      await closeMeetingTab();

      // App restart loses in-memory Undo history ("closed") and starts with an empty foot.
      history.clear();
      useNoteAsks.setState({
        byConversation: {},
        pendingByPairing: {},
        lastByMind: {},
        endedByTurn: {},
      });
      const restarted = await mountMeeting();
      leftGone(restarted);
    });
  }
});
