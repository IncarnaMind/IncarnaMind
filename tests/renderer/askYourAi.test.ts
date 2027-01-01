/**
 * Ask your AI (#3373) for each kind of User: one whose own AI is connected and who set up no
 * model is never asked for one above a Note, the page stays bare, the assistant starts folded with
 * a pill that asks that AI, and the chat box offers it in place of the setup card; one with a
 * model, and one with neither, see what they saw before.
 */
import { DOMParser } from "linkedom";
import type { ComponentType, ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type AgentActivity,
  type AgentPairing,
  type AgentSettings,
  ALL_SHARED_ID,
  type AskAgentInput,
  type AskedCheckEnd,
  type AssistantPlace,
  type ChatReadiness,
  type CheckItem,
  type CheckItemInput,
  type CheckItemStart,
  DEFAULT_ASSISTANT,
  NOT_IN_A_FOLDER_ID,
  type NoteRequestInput,
  type NoteRequestStart,
  type OwnAiCheckEnd,
  type OwnAiCheckProgress,
  type OwnAiCheckQuiet,
  type OwnAiCheckStart,
  type SearchScope,
  type WindowLayout,
} from "../../src/core/api";
import type { OwnAiPill } from "../../src/renderer/src/ownAiPanel";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;

const bridge = {
  agents: [] as AgentPairing[],
  asked: [] as AskAgentInput[],
  /** The agent's app took the link, as Claude Code's does. */
  opens: false,
  /** The agent's app was brought forward for the chat the User has open, as Claude's is (#3588). */
  fronts: false,
  /** What the core tells the windows of each call an agent made. */
  calls: [] as ((activity: AgentActivity) => void)[],
  /** What the core tells the windows when a check run in the background ends (#3606). */
  ends: [] as ((end: OwnAiCheckEnd) => void)[],
  /** What the core tells the windows when a check asked in the agent's own chat ends (#3961). */
  askedEnds: [] as ((end: AskedCheckEnd) => void)[],
  /** What the core tells the windows as that check's marks land (#3946). */
  counts: [] as ((progress: OwnAiCheckProgress) => void)[],
  /** What the core tells the windows when that check's program goes silent (#4995). */
  silences: [] as ((event: OwnAiCheckQuiet) => void)[],
  /** What the core tells the windows when the agents change. */
  changed: [] as ((settings?: AgentSettings) => void)[],
  on: (event: string, listener: (activity: AgentActivity) => void) => {
    if (event === "agents.activity") bridge.calls.push(listener);
    if (event === "agents.changed") {
      bridge.changed.push(listener as unknown as (settings?: AgentSettings) => void);
    }
    // Each event's listeners are kept by the type the core hands them.
    if (event === "agents.ownCheck") {
      bridge.ends.push(listener as unknown as (end: OwnAiCheckEnd) => void);
    }
    if (event === "agents.askedCheckEnded") {
      bridge.askedEnds.push(listener as unknown as (end: AskedCheckEnd) => void);
    }
    if (event === "agents.ownCheckQuiet") {
      bridge.silences.push(listener as unknown as (event: OwnAiCheckQuiet) => void);
    }
    if (event === "agents.ownCheckProgress") {
      bridge.counts.push(listener as unknown as (progress: OwnAiCheckProgress) => void);
    }
    return () => undefined;
  },
  /** How the core answers a Check with no model: by the link, unless a test runs it in the background. */
  background: { kind: "link" } as OwnAiCheckStart,
  inBackground: [] as { mindId: string; pairingId: string | undefined }[],
  checkWithOwnAi: async (mindId: string, pairingId?: string) => {
    bridge.inBackground.push({ mindId, pairingId });
    return bridge.background;
  },
  // With no model set up a Note's Check goes to the User's own AI, as the core decides (#4170).
  checkItem: async ({ item, pairingId }: CheckItemInput): Promise<CheckItemStart> => {
    if (item.kind !== "note") throw new Error("Only a Note is checked here.");
    const start = await bridge.checkWithOwnAi(item.mindId, pairingId);
    return start.kind === "link"
      ? { kind: "ask", targetId: item.mindId }
      : { kind: "own-ai", targetId: item.mindId, start };
  },
  /** The programs that can check the item, as the core finds them (#4995). */
  checkers: [] as AgentPairing[],
  listItemCheckers: async () => bridge.checkers,
  stopped: [] as string[],
  stopItemCheck: async (item: CheckItem) => {
    if (item.kind === "note") bridge.stopped.push(item.mindId);
  },
  signInOpened: 0,
  openClaudeCodeSignIn: async () => {
    bridge.signInOpened += 1;
    return { kind: "signing-in" };
  },
  /** Whether the User's command line is on this computer, as the core finds it (#3627). */
  runsHere: [] as string[],
  ownAiRunsHere: async () => bridge.runsHere,
  /** Optional per-item filter for listAgentsToAsk in tests with a connected AI that can't read everything. */
  canRead: null as
    | ((agent: AgentPairing, mindId: string | null, documentId?: string) => boolean)
    | null,
  noteAgents: null as AgentPairing[] | null,
  noteAskStarts: [] as NoteRequestInput[],
  nextNoteAskStart: null as ((input: NoteRequestInput) => NoteRequestStart) | null,
  askInNote: async (input: NoteRequestInput): Promise<NoteRequestStart> => {
    bridge.noteAskStarts.push(input);
    if (bridge.nextNoteAskStart) return bridge.nextNoteAskStart(input);
    return { kind: "link" };
  },
  listNoteAgents: async () =>
    bridge.noteAgents ??
    bridge.agents.filter((agent) => bridge.runsHere.includes(agent.client ?? "")),
  listAgentsToAsk: async (mindId: string | null, documentId?: string) =>
    bridge.canRead
      ? bridge.agents.filter((agent) => bridge.canRead?.(agent, mindId, documentId))
      : bridge.agents,
  // Connecting an agent turns connecting on.
  getAgents: async () => ({ enabled: bridge.agents.length > 0, pairings: bridge.agents }),
  listConversations: async () => [],
  listNoteConversations: async () => [],
  noteConversation: async () => [],
  noteUnseenTurns: async () => [],
  listChatProviders: async () => [],
  askAgent: async (input: AskAgentInput) => {
    bridge.asked.push(input);
    if (input.openChat) return { kind: "copy", text: "The request" };
    return bridge.opens ? { kind: "opened" } : { kind: "copy", text: "The request" };
  },
  /** How many lines were copied as each app was brought forward: the copy must come first. */
  frontedAfter: [] as number[],
  frontAgent: async () => {
    bridge.frontedAfter.push(copied.length);
    return bridge.fronts;
  },
  // The core keeps the assistant's place as the window asks.
  layout: null as WindowLayout | null,
  changeLayout: async (_window: string, change: { place: Partial<AssistantPlace> }) => {
    const layout = bridge.layout as WindowLayout;
    bridge.layout = { ...layout, assistant: { ...layout.assistant, ...change.place } };
    return bridge.layout;
  },
  /** How many Notes were created through the core bridge during a test. */
  createdMinds: 0,
  createMind: async () => {
    bridge.createdMinds += 1;
    return { id: `mind-${bridge.createdMinds}`, title: "" };
  },
  askInConversation: async () => ({
    asked: false,
    reason: "not-ready",
    readiness: { ready: false, reason: "no-provider" },
  }),
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
const copied: string[] = [];
const globals: Record<string, unknown> = {
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Event: view.Event,
  Node: view.Node,
  MutationObserver: view.MutationObserver,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => undefined,
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
vi.stubGlobal("navigator", {
  userAgent: "node",
  clipboard: {
    writeText: async (text: string) => {
      copied.push(text);
    },
  },
});

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useAppStore } = await import("../../src/renderer/src/store");
const { useNotices } = await import("../../src/renderer/src/notices");
const { useAnswers } = await import("../../src/renderer/src/answers");
const {
  agentsToAsk,
  askAgent,
  askedAbout,
  askFirstAgent,
  askNoteByLink,
  askOwnAiAbout,
  loadConnectedAgents,
  preloadAgentsToAsk,
  useAgentsToAsk,
  useAgentsToAskRead,
  useConnectedAgentsRead,
  useNoteAgentsRead,
  useOwnAiRunsHere,
  useReadAgentsToAsk,
} = await import("../../src/renderer/src/askYourAi");
const { useAskable } = await import("../../src/renderer/src/askYourAiStore");
const { cantReadWordingFor, decideNoneNotice } = await import(
  "../../src/renderer/src/askNoneNotice"
);
const { agentReachesScopeForNote, agentReachesScopeItems, targetFolderForScope } = await import(
  "../../src/renderer/src/askScopeReach"
);
const { noteScopeOutsideOf } = await import("../../src/renderer/src/noteScopeNotice");
const { searchWebWithOwnAi } = await import("../../src/renderer/src/askAboutNote");
const { askInNote } = await import("../../src/renderer/src/ownAiInNote");
const { useHomeView } = await import("../../src/renderer/src/home");
const { useOwnAiPillAt, useOwnAiRead } = await import("../../src/renderer/src/ownAiPanel");
// Loaded by path, as the other component tests are: the node typecheck reads no JSX.
const checkNotReadyPath = "../../src/renderer/src/editor/CheckNotReady.tsx";
const askedCheckLinePath = "../../src/renderer/src/editor/AskedCheckLine.tsx";
const {
  CheckNotReady,
}: {
  CheckNotReady: ComponentType<{
    mindId: string;
    readiness: Extract<ChatReadiness, { ready: false }>;
  }>;
} = await import(checkNotReadyPath);
const { setCheckProblem, useChecks } = await import("../../src/renderer/src/checks");
const {
  AskedCheckLine,
}: {
  AskedCheckLine: ComponentType<{ mindId: string; waiting?: "rest" | "none" | null }>;
} = await import(askedCheckLinePath);
const itemCardProblemPath = "../../src/renderer/src/viewer/useItemCardProblem.tsx";
const { useItemCardProblem }: { useItemCardProblem: (card: Record<string, unknown>) => unknown } =
  await import(itemCardProblemPath);
const healthCardBodyPath = "../../src/renderer/src/editor/HealthCardBody.tsx";
const { HealthCardBody }: { HealthCardBody: ComponentType<Record<string, unknown>> } = await import(
  healthCardBodyPath
);
const { checkButtonOf } = await import("../../src/renderer/src/editor/checkButtonState");
const { translate } = await import("../../src/shared/i18n");
const { QUIET_AFTER_MS, useAgentAsked, useAskedAgent } = await import(
  "../../src/renderer/src/askedAgent"
);
const { pressCheck, stopItemCheck } = await import("../../src/renderer/src/itemCheck");

const MIND = "mind-ferries";
const pairing = (name: string, client: string | null): AgentPairing => ({
  id: `pairing-${name}`,
  name,
  folderIds: ["folder-ferries"],
  client,
  propose: true,
  lastUsedAt: null,
  createdAt: "2026-11-19T10:00:00.000Z",
});
const NO_MODEL: ChatReadiness = { ready: false, reason: "no-provider" };
const MODEL = {
  ready: true,
  provider: { id: "anthropic", kind: "anthropic" },
  modelId: "claude-haiku-5-5",
  consent: "not-required",
} as unknown as ChatReadiness;

function user(
  readiness: ChatReadiness,
  agents: AgentPairing[],
  language = "en",
  assistant: AssistantPlace = DEFAULT_ASSISTANT,
) {
  bridge.agents = agents;
  bridge.noteAgents = null;
  bridge.layout = {
    groups: [
      {
        id: "group",
        tabs: [
          {
            id: "tab",
            item: { kind: "mind", mindId: MIND },
            preview: false,
            pinned: false,
            place: null,
            opened: 0,
          },
        ],
        activeTabId: "tab",
        width: 1,
      },
    ],
    focusedGroupId: "group",
    reopenable: 0,
    conversationId: null,
    assistant,
  } as WindowLayout;
  useAppStore.setState({
    chatReadiness: readiness,
    minds: [{ id: MIND, folderId: "folder-ferries" }],
    settings: { language, user: {}, device: { gettingStarted: {} } },
    layout: bridge.layout,
  } as never);
}

/** The pill that asks the User's own AI about the Note, once their AIs are read. */
async function pillShown(): Promise<OwnAiPill | null> {
  const container = page.createElement("div", {});
  page.body.append(container);
  const root = createRoot(container);
  let pill: OwnAiPill | null = null;
  const Probe = () => {
    useOwnAiRead();
    pill = useOwnAiPillAt(MIND);
    return null;
  };
  await act(async () => root.render(createElement(Probe)));
  await act(async () => undefined);
  await act(async () => undefined);
  unmount = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  return pill;
}

let unmount: (() => Promise<void>) | null = null;
/** The line a Check that no model can run leaves in the Note's card. */
async function checkLine(readiness: Extract<ChatReadiness, { ready: false }>) {
  setCheckProblem(MIND, { kind: "not-ready", readiness });
  const container = page.createElement("div", {});
  page.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(CheckNotReady, { mindId: MIND, readiness })));
  // The agents are read from the core as the card shows.
  await act(async () => undefined);
  unmount = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  return container as unknown as HTMLElement;
}

beforeEach(() => {
  bridge.asked = [];
  bridge.canRead = null;
  bridge.background = { kind: "link" };
  bridge.inBackground = [];
  bridge.stopped = [];
  bridge.opens = false;
  bridge.fronts = false;
  bridge.runsHere = [];
  bridge.checkers = [];
  bridge.frontedAfter = [];
  useAgentAsked.setState({ byKey: {} });
  copied.length = 0;
  useNotices.setState({ confirmation: null });
  useAnswers.setState({ blocked: {} } as never);
});
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

describe("the pill that asks the User's own AI", () => {
  const agents = [pairing("Claude Code", "claude-code"), pairing("VS Code", "vscode")];
  /** Agents reached only through their own apps: the pill asks them. */
  const desktop = [pairing("Claude", "claude-desktop"), pairing("VS Code", "vscode")];

  // protects=every profile, with a model set up in the app or not, gets the pill that asks its own AI about the Note, and none with no AI connected (#4255); fails_when=a model set up hides the pill, or a pill shows with no AI to ask
  test("asks the AIs connected, whatever model is set up, and is not there with none", async () => {
    user(NO_MODEL, desktop);
    expect(await pillShown()).toEqual({ mindId: MIND, documentId: null, agents: desktop });
    await unmount?.();
    user(MODEL, desktop);
    expect(await pillShown()).toEqual({ mindId: MIND, documentId: null, agents: desktop });
    await unmount?.();
    user(MODEL, []);
    expect(await pillShown()).toBeNull();
    await unmount?.();
    user(NO_MODEL, []);
    expect(await pillShown()).toBeNull();
  });

  // protects=a Note whose agent IncarnaMind runs in the background asks from its own input at its foot, so the pill gives way there; where its command line isn't on this computer, the pill still asks it by its link (#3627); fails_when=the pill and the Note's input both offer to ask, or a Note offers an input that can only open the link
  test("a Note whose agent runs in the background has its own input, not the pill", async () => {
    bridge.runsHere = ["claude-code"];
    user(NO_MODEL, agents);
    expect(await pillShown()).toBeNull();
    await unmount?.();
    bridge.runsHere = [];
    user(NO_MODEL, agents);
    expect(await pillShown()).toEqual({ mindId: MIND, documentId: null, agents });
  });

  // protects=opening a Note whose connected AI runs in-app never flashes the Ask pill before listNoteAgents resolves (#1741); fails_when=useOwnAiPillAt renders a non-null pill between listAgentsToAsk and listNoteAgents resolving
  test("never flashes the Ask pill while listNoteAgents is still in flight for a newly opened Note", async () => {
    const claudeCode = pairing("Claude Code", "claude-code");
    const freshMind = "mind-fresh-pill-flash";
    bridge.runsHere = ["claude-code"];
    user(NO_MODEL, [claudeCode]);
    // Seed runsHereRead as startup does, then open a brand-new Note where listNoteAgents arrives
    // after listAgentsToAsk.
    await pillShown();
    await unmount?.();

    let releaseNoteAgents: ((agents: AgentPairing[]) => void) | null = null;
    const originalListNoteAgents = bridge.listNoteAgents;
    bridge.listNoteAgents = async () =>
      await new Promise<AgentPairing[]>((resolve) => {
        releaseNoteAgents = resolve;
      });
    const seen: (OwnAiPill | null)[] = [];
    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    const Probe = () => {
      seen.push(useOwnAiPillAt(freshMind));
      return null;
    };
    try {
      await act(async () => root.render(createElement(Probe)));
      await act(async () => undefined);
      await act(async () => undefined);
      expect(seen.every((each) => each === null)).toBe(true);
      await act(async () => {
        releaseNoteAgents?.([claudeCode]);
      });
      await act(async () => undefined);
      expect(seen.every((each) => each === null)).toBe(true);
    } finally {
      bridge.listNoteAgents = originalListNoteAgents;
      await act(() => root.unmount());
      container.remove();
    }
  });
});

describe("the agents read again as they were (#3943)", () => {
  // protects=a Note's every mark and line is drawn once as it opens, not again each time the agents are read with nothing changed; fails_when=a read that finds the same agents hands out a new list
  test("keep the list the Note's marks and lines hold, and a change still reaches them", async () => {
    user(NO_MODEL, [pairing("Claude Code", "claude-code")]);
    bridge.runsHere = ["claude-code"];
    bridge.changed = [];
    const lists: (readonly AgentPairing[])[] = [];
    const runs: (readonly string[])[] = [];
    const Probe = () => {
      useReadAgentsToAsk(MIND);
      lists.push(useAgentsToAsk(MIND));
      runs.push(useOwnAiRunsHere());
      return null;
    };
    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    unmount = async () => {
      await act(() => root.unmount());
      container.remove();
    };
    await act(async () => root.render(createElement(Probe)));
    await act(async () => undefined);
    const drawn = lists.length;
    const [list, ran] = [lists.at(-1), runs.at(-1)];
    expect(list?.map((each) => each.name)).toEqual(["Claude Code"]);

    for (const read of bridge.changed) read();
    await act(async () => undefined);
    expect(lists.length, "nothing drew again").toBe(drawn);
    expect(lists.at(-1)).toBe(list);
    expect(runs.at(-1)).toBe(ran);

    bridge.agents = [...bridge.agents, pairing("VS Code", "vscode")];
    for (const read of bridge.changed) read();
    await act(async () => undefined);
    expect(lists.at(-1)?.map((each) => each.name)).toEqual(["Claude Code", "VS Code"]);
  });

  // protects=a Note opened with no AI connected paints its foot on frame 0 instead of shifting while ownAiRunsHere walks PATH, and preloadAgentsToAsk seeds a Note's readers before its tab mounts (#1741)
  test("a Note with no readers doesn't wait behind a slow ownAiRunsHere PATH check", async () => {
    user(NO_MODEL, []);
    const realOwnAiRunsHere = bridge.ownAiRunsHere;
    const realListAgentsToAsk = bridge.listAgentsToAsk;
    let releaseRuns: (value: string[]) => void = () => undefined;
    bridge.ownAiRunsHere = () =>
      new Promise<string[]>((resolve) => {
        releaseRuns = resolve;
      });
    try {
      const container = page.createElement("div", {});
      page.body.append(container);
      const root = createRoot(container);
      unmount = async () => {
        await act(() => root.unmount());
        container.remove();
      };
      // Seed the app-wide read (`null`) with 0 agents while `ownAiRunsHere()` is still pending.
      let rootRead: readonly AgentPairing[] | null = null;
      const RootProbe = () => {
        useReadAgentsToAsk(null);
        rootRead = useAgentsToAskRead(null);
        return null;
      };
      await act(async () => root.render(createElement(RootProbe)));
      await act(async () => undefined);
      expect(rootRead).toEqual([]);

      // Opening a brand-new Meeting Note sees `[]` synchronously on its very first render.
      const seenOnFirstRender: (readonly AgentPairing[] | null)[] = [];
      const NoteProbe = ({ mindId }: { mindId: string }) => {
        useReadAgentsToAsk(null);
        useReadAgentsToAsk(mindId);
        seenOnFirstRender.push(useAgentsToAskRead(mindId));
        return null;
      };
      await act(async () =>
        root.render(createElement(NoteProbe, { mindId: "fresh-meeting-note" })),
      );
      expect(seenOnFirstRender[0]).toEqual([]);

      // Once `ownAiRunsHere` has resolved once, connecting an agent and preloading a Note seeds
      // `byMind` without stalling on a slow repeat PATH check, while the background refresh still
      // updates `runsHere` when it lands.
      releaseRuns([]);
      await act(async () => undefined);
      const claude = pairing("Claude Code", "claude-code");
      bridge.agents = [claude];
      bridge.ownAiRunsHere = () =>
        new Promise<string[]>((resolve) => {
          releaseRuns = resolve;
        });
      bridge.listAgentsToAsk = async (mindId?: string | null) =>
        mindId === "unreadable-note" ? [] : [claude];
      await preloadAgentsToAsk("preloaded-meeting");

      const seen: {
        preloadedFirst: readonly AgentPairing[] | null | undefined;
        unreadable: readonly AgentPairing[] | null;
        readable: readonly AgentPairing[] | null;
        runsHere: readonly string[];
      } = { preloadedFirst: undefined, unreadable: null, readable: null, runsHere: [] };
      const BothProbe = () => {
        useReadAgentsToAsk(null);
        useReadAgentsToAsk("unreadable-note");
        useReadAgentsToAsk("readable-note");
        const preloaded = useAgentsToAskRead("preloaded-meeting");
        if (seen.preloadedFirst === undefined) seen.preloadedFirst = preloaded;
        seen.unreadable = useAgentsToAskRead("unreadable-note");
        seen.readable = useAgentsToAskRead("readable-note");
        seen.runsHere = useOwnAiRunsHere();
        return null;
      };
      await act(async () => root.render(createElement(BothProbe)));
      await act(async () => undefined);
      expect(seen.preloadedFirst?.map((each) => each.name)).toEqual(["Claude Code"]);
      expect(seen.unreadable).toEqual([]);
      expect(seen.readable?.map((each) => each.name)).toEqual(["Claude Code"]);
      expect(seen.runsHere).toEqual([]);

      releaseRuns(["claude-code"]);
      await act(async () => undefined);
      expect(seen.runsHere).toEqual(["claude-code"]);
    } finally {
      bridge.ownAiRunsHere = realOwnAiRunsHere;
      bridge.listAgentsToAsk = realListAgentsToAsk;
    }
  });

  // protects=when showNewMind's 150 ms preload bound expires before a slow listNoteAgents PATH scan resolves, the Note renders its settled footer on frame 0 and late arrival causes no state flip or focus change (#1741)
  test("late-arriving listNoteAgents after bounded preload causes no layout-affecting state flip or focus change (#1741)", async () => {
    const claude: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: [ALL_SHARED_ID],
    };
    user(NO_MODEL, [claude]);
    const realListNoteAgents = bridge.listNoteAgents;
    let releaseNoteAgents: (value: AgentPairing[]) => void = () => undefined;
    try {
      // Startup read already knows Claude Code is installed and runs in Notes.
      bridge.listNoteAgents = async () => [claude];
      await loadConnectedAgents();

      // New Note: listAgentsToAsk is fast, but listNoteAgents is stuck behind a slow PATH scan.
      const newMindId = "slow-path-note";
      useAppStore.setState({
        minds: [
          {
            id: newMindId,
            kind: "note",
            title: "",
            autoTitle: "",
            folderId: null,
            createdAt: "2026-12-20T10:00:00.000Z",
            updatedAt: "2026-12-20T10:00:00.000Z",
          },
        ],
      });
      bridge.listNoteAgents = (mindId?: string | null) =>
        mindId === newMindId
          ? new Promise<AgentPairing[]>((resolve) => {
              releaseNoteAgents = resolve;
            })
          : Promise.resolve([claude]);

      // Bounded preload returns before the slow PATH scan resolves.
      await preloadAgentsToAsk(newMindId, undefined, 20);

      // Focus sits on the newly opened Note's editor.
      const editor = page.createElement("div", {});
      editor.setAttribute("tabindex", "0");
      page.body.append(editor);
      let active: Element | null = editor;
      Object.defineProperty(page, "activeElement", {
        configurable: true,
        get: () => active,
      });
      const noteSnapshots: (readonly AgentPairing[] | null)[] = [];
      const externalSnapshots: (readonly AgentPairing[] | null)[] = [];
      const Probe = () => {
        noteSnapshots.push(useNoteAgentsRead(newMindId));
        externalSnapshots.push(useAgentsToAskRead(newMindId));
        return null;
      };
      const container = page.createElement("div", {});
      page.body.append(container);
      const root = createRoot(container);
      unmount = async () => {
        await act(() => root.unmount());
        container.remove();
        editor.remove();
        active = null;
      };

      await act(async () => root.render(createElement(Probe)));
      // Frame 0 already sees the settled hosted and external agents — no empty-then-pop-in flip.
      expect(noteSnapshots.at(-1)?.map((each) => each.name)).toEqual(["Claude Code"]);
      expect(externalSnapshots.at(-1)?.map((each) => each.name)).toEqual(["Claude Code"]);
      const rendersBeforeArrival = noteSnapshots.length;

      // Late arrival of listNoteAgents resolves after the Note is already open.
      releaseNoteAgents([claude]);
      await act(async () => undefined);
      await act(async () => undefined);
      expect(noteSnapshots.length).toBe(rendersBeforeArrival);
      expect(noteSnapshots.at(-1)?.map((each) => each.name)).toEqual(["Claude Code"]);
      expect(document.activeElement).toBe(editor);
    } finally {
      bridge.listNoteAgents = realListNoteAgents;
    }
  });

  // protects=a failed listNoteAgents read reports the error and keeps the last known hosted list instead of publishing an empty list, while a successful empty read stays authoritative (#4800)
  test("failed listNoteAgents keeps the cached hosted list while a successful empty list clears it", async () => {
    const claude = pairing("Claude Code", "claude-code");
    user(NO_MODEL, [claude]);
    bridge.runsHere = ["claude-code"];
    bridge.changed = [];
    const realListNoteAgents = bridge.listNoteAgents;
    const realReportError = useAppStore.getState().reportError;
    const reported: unknown[] = [];
    useAppStore.setState({ reportError: (error: unknown) => reported.push(error) });

    const seen: {
      hosted: readonly AgentPairing[] | null;
      connected: readonly AgentPairing[] | null;
    } = { hosted: null, connected: null };
    const Probe = () => {
      useReadAgentsToAsk(MIND);
      seen.hosted = useNoteAgentsRead(MIND);
      seen.connected = useConnectedAgentsRead(MIND);
      return null;
    };
    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    unmount = async () => {
      await act(() => root.unmount());
      container.remove();
    };

    try {
      // Seed the hosted list first (runsHereRead is still false, then becomes true).
      bridge.listNoteAgents = async () => [claude];
      await act(async () => root.render(createElement(Probe)));
      await act(async () => undefined);
      expect(seen.hosted?.map((each) => each.name)).toEqual(["Claude Code"]);
      expect(seen.connected?.map((each) => each.name)).toEqual(["Claude Code"]);

      // A failing reload after runsHereRead=true reports the error and keeps the cached hosted list.
      const firstFailure = new Error("hosted read failed");
      bridge.listNoteAgents = async () => {
        throw firstFailure;
      };
      for (const read of bridge.changed) read();
      await act(async () => undefined);
      await act(async () => undefined);
      expect(reported).toContain(firstFailure);
      expect(seen.hosted?.map((each) => each.name)).toEqual(["Claude Code"]);
      expect(seen.connected?.map((each) => each.name)).toEqual(["Claude Code"]);

      // A failing reload on the unread runsHereRead=false path also keeps the cached hosted list.
      useAskable.setState({ runsHereRead: false });
      const secondFailure = new Error("hosted read failed before runsHere");
      bridge.listNoteAgents = async () => {
        throw secondFailure;
      };
      for (const read of bridge.changed) read();
      await act(async () => undefined);
      await act(async () => undefined);
      expect(reported).toContain(secondFailure);
      expect(seen.hosted?.map((each) => each.name)).toEqual(["Claude Code"]);
      expect(seen.connected?.map((each) => each.name)).toEqual(["Claude Code"]);

      // A successful empty list stays authoritative and clears the cached hosted list.
      bridge.listNoteAgents = async () => [];
      for (const read of bridge.changed) read();
      await act(async () => undefined);
      await act(async () => undefined);
      expect(seen.hosted).toEqual([]);
    } finally {
      bridge.listNoteAgents = realListNoteAgents;
      useAppStore.setState({ reportError: realReportError });
    }
  });

  test("agents.changed prunes disconnected AIs immediately even when follow-up reads fail or a stale read resolves late", async () => {
    const claude = pairing("Claude Code", "claude-code");
    const realListNoteAgents = bridge.listNoteAgents;
    const realListAgentsToAsk = bridge.listAgentsToAsk;
    const realReportError = useAppStore.getState().reportError;
    useAppStore.setState({ reportError: () => undefined });
    const seen: {
      hosted: readonly AgentPairing[] | undefined;
      connected: readonly AgentPairing[] | undefined;
    } = { hosted: undefined, connected: undefined };

    function Probe() {
      useReadAgentsToAsk(MIND);
      seen.hosted = useNoteAgentsRead(MIND) ?? [];
      seen.connected = useConnectedAgentsRead(MIND) ?? [];
      return null;
    }

    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    unmount = async () => {
      await act(() => root.unmount());
      container.remove();
    };

    try {
      bridge.agents = [claude];
      bridge.listAgentsToAsk = async () => [claude];
      bridge.listNoteAgents = async () => [claude];
      await act(async () => root.render(createElement(Probe)));
      await act(async () => undefined);
      expect(seen.hosted?.map((each) => each.id)).toEqual([claude.id]);
      expect(seen.connected?.map((each) => each.id)).toEqual([claude.id]);

      // Start an in-flight read before Disconnect so we verify stale results cannot bring it back.
      let resolveStale!: (list: AgentPairing[]) => void;
      bridge.listNoteAgents = () =>
        new Promise<AgentPairing[]>((resolve) => {
          resolveStale = resolve;
        });
      void preloadAgentsToAsk(MIND);

      // Disconnect emits agents.changed with pairings: []; subsequent reads all fail (SQLITE_FULL).
      bridge.listAgentsToAsk = async () => {
        throw new Error("SQLITE_FULL");
      };
      bridge.listNoteAgents = async () => {
        throw new Error("SQLITE_FULL");
      };
      await act(async () => {
        for (const listener of bridge.changed) {
          listener({
            enabled: true,
            paused: null,
            pairings: [],
            skills: [],
            skillsOutOfDate: [],
            awaitingInstall: [],
            shimsOutOfDate: [],
          });
        }
      });
      expect(seen.hosted).toEqual([]);
      expect(seen.connected).toEqual([]);

      // Even after the pre-disconnect read resolves with the old pairing, it must not return.
      await act(async () => {
        resolveStale([claude]);
        await Promise.resolve();
      });
      expect(seen.hosted).toEqual([]);
      expect(seen.connected).toEqual([]);
    } finally {
      bridge.listNoteAgents = realListNoteAgents;
      bridge.listAgentsToAsk = realListAgentsToAsk;
      useAppStore.setState({ reportError: realReportError });
    }
  });

  test("agents.changed prunes once so two mounted read hooks both receive their refreshed lists", async () => {
    const claude = pairing("Claude Code", "claude-code");
    const codex = pairing("Codex", "codex");
    const realListNoteAgents = bridge.listNoteAgents;
    const realListAgentsToAsk = bridge.listAgentsToAsk;
    const mindA = "mind-multi-a";
    const mindB = "mind-multi-b";
    const seen: { a: readonly AgentPairing[] | null; b: readonly AgentPairing[] | null } = {
      a: null,
      b: null,
    };

    function Probe() {
      useReadAgentsToAsk(mindA);
      useReadAgentsToAsk(mindB);
      seen.a = useNoteAgentsRead(mindA);
      seen.b = useNoteAgentsRead(mindB);
      return null;
    }

    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    unmount = async () => {
      await act(() => root.unmount());
      container.remove();
    };

    try {
      bridge.listAgentsToAsk = async () => [claude];
      bridge.listNoteAgents = async () => [claude];
      await act(async () => root.render(createElement(Probe)));
      await act(async () => undefined);
      expect(seen.a?.map((each) => each.id)).toEqual([claude.id]);
      expect(seen.b?.map((each) => each.id)).toEqual([claude.id]);

      bridge.listAgentsToAsk = async () => [codex];
      bridge.listNoteAgents = async () => [codex];
      // Clone the payload per bridge listener, as Electron's contextBridge does across worlds.
      await act(async () => {
        for (const listener of bridge.changed) {
          listener({
            enabled: true,
            paused: null,
            pairings: [codex],
            skills: [],
            skillsOutOfDate: [],
            awaitingInstall: [],
            shimsOutOfDate: [],
          });
        }
      });
      await act(async () => undefined);
      expect(seen.a?.map((each) => each.id)).toEqual([codex.id]);
      expect(seen.b?.map((each) => each.id)).toEqual([codex.id]);
    } finally {
      bridge.listNoteAgents = realListNoteAgents;
      bridge.listAgentsToAsk = realListAgentsToAsk;
    }
  });

  test("agents.changed with enabled false keeps hosted Note candidates while clearing non-hosted askable and external connected lists", async () => {
    const claude = pairing("Claude Code", "claude-code");
    const desktop = pairing("Claude Desktop", "claude-desktop");
    const realListNoteAgents = bridge.listNoteAgents;
    const realListAgentsToAsk = bridge.listAgentsToAsk;
    const realReportError = useAppStore.getState().reportError;
    useAppStore.setState({ reportError: () => undefined });
    const seen: {
      askable: readonly AgentPairing[] | null;
      hosted: readonly AgentPairing[] | null;
      connected: readonly AgentPairing[] | null;
    } = { askable: null, hosted: null, connected: null };

    function Probe() {
      useReadAgentsToAsk(MIND);
      seen.askable = useAgentsToAskRead(MIND);
      seen.hosted = useNoteAgentsRead(MIND);
      seen.connected = useConnectedAgentsRead(MIND);
      return null;
    }

    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    unmount = async () => {
      await act(() => root.unmount());
      container.remove();
    };

    try {
      bridge.listAgentsToAsk = async () => [desktop, claude];
      bridge.listNoteAgents = async () => [claude];
      await act(async () => root.render(createElement(Probe)));
      await act(async () => undefined);
      expect(seen.askable?.map((each) => each.id)).toEqual([desktop.id, claude.id]);
      expect(seen.hosted?.map((each) => each.id)).toEqual([claude.id]);
      expect(seen.connected?.map((each) => each.id)).toEqual([claude.id, desktop.id]);

      bridge.listAgentsToAsk = async () => {
        throw new Error("SQLITE_FULL");
      };
      bridge.listNoteAgents = async () => {
        throw new Error("SQLITE_FULL");
      };
      await act(async () => {
        const event: AgentSettings = {
          enabled: false,
          paused: null,
          pairings: [desktop, claude],
          skills: [],
          skillsOutOfDate: [],
          awaitingInstall: [],
          shimsOutOfDate: [],
        };
        for (const listener of bridge.changed) listener(event);
      });
      expect(seen.askable).toEqual([]);
      expect(seen.hosted?.map((each) => each.id)).toEqual([claude.id]);
      expect(seen.connected?.map((each) => each.id)).toEqual([claude.id]);
    } finally {
      bridge.listNoteAgents = realListNoteAgents;
      bridge.listAgentsToAsk = realListAgentsToAsk;
      useAppStore.setState({ reportError: realReportError });
    }
  });

  test("an in-flight standalone loadConnectedAgents invalidated by agents.changed restarts and populates fresh agents", async () => {
    const { pruneOnAgentsChanged } = await import("../../src/renderer/src/askYourAiPrune");
    const oldAi = pairing("Old AI", "claude-code");
    const newAi = pairing("New AI", "codex");
    const realListNoteAgents = bridge.listNoteAgents;
    const realListAgentsToAsk = bridge.listAgentsToAsk;

    try {
      let resolveFirst!: (list: AgentPairing[]) => void;
      let calls = 0;
      bridge.listAgentsToAsk = () => {
        calls += 1;
        if (calls === 1) {
          return new Promise<AgentPairing[]>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve([newAi]);
      };
      bridge.listNoteAgents = async () => (calls === 1 ? [oldAi] : [newAi]);

      const firstLoad = loadConnectedAgents();
      pruneOnAgentsChanged({ enabled: true, pairings: [newAi] });
      resolveFirst([oldAi]);
      await firstLoad;
      await vi.waitFor(() => {
        expect(agentsToAsk(null).map((each) => each.id)).toEqual([newAi.id]);
      });
    } finally {
      bridge.listNoteAgents = realListNoteAgents;
      bridge.listAgentsToAsk = realListAgentsToAsk;
    }
  });
});

describe("asking an agent", () => {
  // protects=the action the card, the chat box and ⌘K run hands that agent the request and, where its app has no link, copies it and says where to paste it; fails_when=it asks another agent, changes what it was given, or copies silently
  test("copies the request for an agent with no link, and says where to paste it", async () => {
    user(NO_MODEL, [pairing("VS Code", "vscode")]);
    const ask = { kind: "question", text: "What did fuel cost in 2025?" } as const;
    expect(await askAgent(pairing("VS Code", "vscode"), MIND, ask)).toBe(true);
    expect(bridge.asked).toEqual([
      { pairingId: "pairing-VS Code", mindId: MIND, ask, onScreen: [], scope: null },
    ]);
    expect(copied).toEqual(["The request"]);
    expect(useNotices.getState().confirmation).toMatchObject({
      message: "agents.ask.copied",
      params: { agent: "VS Code" },
    });
  });

  // protects=a request opened in the agent's own app says so in IncarnaMind's window too, so the User knows where to send it; fails_when=the press leaves this window as it was, or the line is copied over what the User had copied
  test("says the agent's app opened with the request typed, and copies nothing", async () => {
    user(NO_MODEL, [pairing("Claude Code", "claude-code")]);
    bridge.opens = true;
    const ask = { kind: "note" } as const;
    expect(await askAgent(pairing("Claude Code", "claude-code"), MIND, ask)).toBe(true);
    expect(copied).toEqual([]);
    expect(useNotices.getState().confirmation).toMatchObject({
      message: "agents.ask.opened",
      params: { agent: "Claude Code" },
    });
  });
});

describe("a sentence the User asked their AI to fix (#3419)", () => {
  const request = (readAt: string | null, checkId = "check-1") => ({
    id: "request-1",
    pairingId: "pairing-Claude Code",
    mindId: MIND,
    sentences: [{ sentence: "Gross margin held at 40.3% in Q3.", checkId }],
    createdAt: "2026-11-19T10:00:00.000Z",
    readAt,
  });
  const agents = [pairing("Claude Code", "claude-code")];
  const sentence = "Gross margin held at 40.3% in Q3.";

  // protects=the card says the request waits for that agent until it reads it, and stops saying so once the sentence is edited or checked again or the agent can't read the Note; fails_when=a line names another agent, outlives an edit or a new check, or says read before it was
  test("waits for the agent, says when it read it, and goes with an edit or a new check", () => {
    expect(askedAbout([request(null)], agents, "check-1", sentence)).toEqual({
      agent: "Claude Code",
      read: false,
    });
    expect(askedAbout([request("2026-11-19T10:01:00.000Z")], agents, "check-1", sentence)).toEqual({
      agent: "Claude Code",
      read: true,
    });
    expect(askedAbout([request(null)], agents, "check-2", sentence)).toBeNull();
    expect(
      askedAbout([request(null)], agents, "check-1", "Gross margin was 38.1% in Q3."),
    ).toBeNull();
    expect(askedAbout([request(null)], [], "check-1", sentence)).toBeNull();
  });
});

describe("a Question asked of the User's own AI with a Document open (#3533)", () => {
  const withDocumentsOpen = (...documentIds: string[]) => {
    user(NO_MODEL, [pairing("Claude Code", "claude-code")]);
    const layout = bridge.layout as WindowLayout;
    const [note] = layout.groups;
    if (!note) throw new Error("No group.");
    const tab = (documentId: string) => ({
      id: `tab-${documentId}`,
      item: { kind: "document", documentId },
      preview: false,
      pinned: false,
      place: null,
      opened: 0,
    });
    const groups = [
      note,
      ...documentIds.map((documentId) => ({
        id: `group-${documentId}`,
        tabs: [tab(documentId)],
        activeTabId: `tab-${documentId}`,
        width: 1,
      })),
    ];
    useAppStore.setState({ layout: { ...layout, groups } } as never);
  };
  const scope: SearchScope = { folderIds: ["folder-ferries"], tagIds: [], documentIds: [] };
  const question = { kind: "question", text: "Summarise this document" } as const;

  // protects=a question goes to the agent with the Documents open on screen and the chat box's scope, as the assistant is given them; fails_when=either is left out, or another kind of ask carries them
  test("goes with the Documents open on screen and the scope, and no other ask does", async () => {
    withDocumentsOpen("doc-summary", "doc-tariffs");
    const claude = pairing("Claude Code", "claude-code");
    expect(await askAgent(claude, MIND, question, scope)).toBe(true);
    expect(bridge.asked.at(-1)).toEqual({
      pairingId: claude.id,
      mindId: MIND,
      ask: question,
      onScreen: ["doc-summary", "doc-tariffs"],
      scope,
    });
    expect(await askAgent(claude, MIND, { kind: "note" })).toBe(true);
    expect(await askAgent(claude, MIND, { kind: "check" })).toBe(true);
    for (const each of bridge.asked.slice(-2)) {
      expect(each).not.toHaveProperty("onScreen");
      expect(each).not.toHaveProperty("scope");
    }
  });

  // protects=with nothing open and no scope the question carries none; fails_when=a Document that isn't open is sent
  test("with nothing open it carries no Document", async () => {
    user(NO_MODEL, [pairing("Claude Code", "claude-code")]);
    await askAgent(pairing("Claude Code", "claude-code"), MIND, question);
    expect(bridge.asked.at(-1)).toMatchObject({ onScreen: [], scope: null });
  });
});

describe("a Check that no model can run, for each kind of User (#3533)", () => {
  const claude = pairing("Claude Code", "claude-code");
  const problemKind = () => useChecks.getState().problems[MIND]?.kind;

  // protects=with no model and an agent that can read the Note, the Check's line offers to ask that agent, as "Ask {agent}" is worded elsewhere, with the others behind the arrow and no model to set up, since that agent is the way the card checks (#3756), and pressing it asks for a check and clears the line; fails_when=the line is about asking, offers no agent, offers a model, or the press asks another kind of thing
  test("with no model and an agent: Ask {agent} asks it to check the Note", async () => {
    user(NO_MODEL, [claude, pairing("VS Code", "vscode")]);
    const line = await checkLine(NO_MODEL as never);
    expect(line.textContent).toContain("Ask Claude Code");
    expect(line.textContent).not.toContain("Set up a model");
    expect(line.textContent).not.toContain("Asking needs your AI");
    expect(line.querySelector('[data-testid="checks-ask-agent-others"]')).not.toBeNull();
    const ask = line.querySelector('[data-testid="checks-ask-agent-ask"]') as HTMLElement;
    await act(async () => ask.click());
    expect(bridge.asked).toEqual([{ pairingId: claude.id, mindId: MIND, ask: { kind: "check" } }]);
    expect(problemKind()).toBeUndefined();
  });

  // protects=with neither a model nor an agent the line says what a check needs, in words about checking, with the way to connect an AI; fails_when=it says asking, or offers no way on
  test("with no model and no agent: a line about checking, with the way to connect an AI", async () => {
    user(NO_MODEL, []);
    const line = await checkLine(NO_MODEL as never);
    expect(line.textContent).toContain("Checking needs your AI");
    expect(line.textContent).toContain("Connect your AI");
    expect(line.textContent).not.toContain("Asking");
    expect(line.querySelector('[data-testid="checks-ask-agent"]')).toBeNull();
  });

  // protects=the same line in Chinese; fails_when=Chinese gets English words
  test("says it in Chinese when the interface is", async () => {
    user(NO_MODEL, [claude], "zh-CN");
    expect((await checkLine(NO_MODEL as never)).textContent).toContain("Claude Code");
    await unmount?.();
    user(NO_MODEL, [], "zh-CN");
    expect((await checkLine(NO_MODEL as never)).textContent).toContain("核对需要连接你的 AI");
  });

  // protects=a model that is set up but can't be used (its key is gone) keeps its own explanation and no agent is offered; fails_when=the agent is offered for a problem the User fixes in Settings
  test("with a model that can't be used: its own explanation, as before", async () => {
    const missingKey = {
      ready: false,
      reason: "missing-api-key",
      provider: { id: "anthropic", kind: "anthropic" },
      modelId: "claude-haiku-5-5",
    } as unknown as Extract<ChatReadiness, { ready: false }>;
    user(missingKey, [claude]);
    const line = await checkLine(missingKey);
    expect(line.querySelector('[data-testid="checks-ask-agent"]')).toBeNull();
    expect(line.textContent).not.toContain("Ask Claude Code");
    expect(line.textContent).toContain("Set up");
  });
});

describe("continuing in the chat the User has open (#3588)", () => {
  // protects=Continue in the open chat asks as an Ask does, copies the line for the chat the User has open, and says it was copied and where to paste it: with the agent's app brought forward, or to open it where it can't be; fails_when=it asks for a new chat, copies nothing, or the notice says the app opened with the request typed
  test("copies the line and says where to paste it, the app brought forward or not", async () => {
    const claude = pairing("Claude", "claude-desktop");
    user(NO_MODEL, [claude]);
    bridge.fronts = true;
    expect(await askAgent(claude, MIND, { kind: "note" }, undefined, { openChat: true })).toBe(
      true,
    );
    expect(bridge.asked).toEqual([
      { pairingId: claude.id, mindId: MIND, ask: { kind: "note" }, openChat: true },
    ]);
    expect(copied).toEqual(["The request"]);
    expect(bridge.frontedAfter).toEqual([1]);
    expect(useNotices.getState().confirmation).toMatchObject({
      message: "agents.ask.continued",
      params: { agent: "Claude" },
    });

    const code = pairing("Claude Code", "claude-code");
    bridge.fronts = false;
    expect(await askAgent(code, MIND, { kind: "check" }, undefined, { openChat: true })).toBe(true);
    expect(copied).toEqual(["The request", "The request"]);
    expect(useNotices.getState().confirmation).toMatchObject({
      message: "agents.ask.continueCopied",
      params: { agent: "Claude Code" },
    });
  });

  // protects=the one-press default is unchanged: a new chat with the line typed, never the open chat; fails_when=a plain Ask carries openChat or copies where the app opened
  test("the default press still opens a new chat with the line typed", async () => {
    const code = pairing("Claude Code", "claude-code");
    user(NO_MODEL, [code]);
    bridge.opens = true;
    expect(await askAgent(code, MIND, { kind: "note" })).toBe(true);
    expect(bridge.asked).toEqual([{ pairingId: code.id, mindId: MIND, ask: { kind: "note" } }]);
    expect(copied).toEqual([]);
    expect(useNotices.getState().confirmation).toMatchObject({ message: "agents.ask.opened" });
  });

  // protects=the Check line's ⌄ is there with a single AI connected, so the open chat is one step away, named for more than other AIs; fails_when=the ⌄ shows only with a second AI, or keeps saying "Ask another AI"
  test.each([
    ["en", "More ways to ask"],
    ["zh-CN", "更多提问方式"],
  ] as const)("the Check line offers it with one AI connected (%s)", async (language, name) => {
    user(NO_MODEL, [pairing("Claude Code", "claude-code")], language);
    const line = await checkLine(NO_MODEL as never);
    expect(
      line.querySelector('[data-testid="checks-ask-agent-others"]')?.getAttribute("aria-label"),
    ).toBe(name);
  });
});

describe("a Check handed to the User's own AI says how it goes, until its marks land (#3587)", () => {
  const codex = pairing("Codex", "codex");
  const claude = pairing("Claude Code", "claude-code");
  let calls = 0;
  /** A call `agent` made, as the core tells the windows once it has recorded it. */
  const called = async (
    agent: AgentPairing,
    tool: AgentActivity["tool"],
    {
      mindId,
      documentIds = [],
      outcome = "done",
    }: { mindId?: string; documentIds?: string[]; outcome?: AgentActivity["outcome"] } = {},
  ) => {
    calls += 1;
    const activity: AgentActivity = {
      id: `call-${calls}`,
      pairingId: agent.id,
      tool,
      summary: "",
      outcome,
      problem: outcome === "done" ? null : "invalid",
      count: null,
      request: null,
      documentIds,
      effects: mindId ? [{ action: "read", scope: { kind: "mind", mindId } }] : [],
      durationMs: 10,
      at: new Date(Date.now() + 1000).toISOString(),
    };
    await act(async () => {
      for (const listener of bridge.calls) listener(activity);
    });
  };

  const askedLine = (waiting?: "rest" | "none") =>
    shown(createElement(AskedCheckLine, { mindId: MIND, waiting }));

  async function shown(element: ReactElement) {
    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(element));
    await act(async () => undefined);
    unmount = async () => {
      await act(() => root.unmount());
      container.remove();
    };
    const part = (testId: string) =>
      container.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
    return { container: container as unknown as HTMLElement, part };
  }

  /** The browser shows the popover; this DOM can't, so the ⌄'s menu hears that it opens. */
  async function openMenu(container: HTMLElement) {
    const menu = container.querySelector<HTMLElement>('[role="menu"]');
    if (!menu) throw new Error("The asked line has no ⌄ menu.");
    Object.assign(menu, { hidePopover: () => undefined, matches: () => false });
    // The menu's opening can't be animated here, which motion reports through `reportError`.
    Object.assign(view, { reportError: () => undefined });
    const opens = Object.assign(new view.Event("beforetoggle"), { newState: "open" });
    await act(async () => menu.dispatchEvent(opens));
  }

  // protects=from the press until the marks land the Note says in plain words that the AI was asked and the request is to be sent there, then that it is checking once that connection calls a Tool about the Note (read_request is not needed), and nothing once its report lands; a call about something else, or another AI's, changes nothing; fails_when=the line stays silent, says checking before the AI picked the Note up, or stays after the marks land
  test.each([
    [
      "en",
      [
        "Asked Codex: send the request there.",
        "Checking this note in Codex.",
        "Ask again",
        "More ways to ask",
      ],
    ],
    [
      "zh-CN",
      [
        "已交给 Codex：在那里发送请求即可。",
        "Codex 正在核对这篇笔记。",
        "再问一次",
        "更多提问方式",
      ],
    ],
  ] as const)("asked, checking, then its result (%s)", async (language, words) => {
    const [asked, checking, again, more] = words;
    user(NO_MODEL, [claude, codex], language);
    bridge.opens = true;
    expect(await askAgent(codex, MIND, { kind: "check" })).toBe(true);
    const { container, part } = await askedLine();
    expect(part("checks-asked")?.textContent).toBe(asked);
    expect(part("checks-asked")?.dataset.state).toBe("asked");
    expect(part("checks-asked-line-ask")?.textContent).toBe(again);
    // The User's own AI is the way this card checks: it offers no model to set up (#3756).
    expect(part("checks-asked-set-up")).toBeNull();
    expect(part("checks-asked-line-others")?.getAttribute("aria-label")).toBe(more);

    await called(claude, "check_mind_yourself", { mindId: MIND });
    await called(codex, "list_minds");
    await called(codex, "check_mind_yourself", { mindId: "another-note" });
    expect(part("checks-asked")?.textContent).toBe(asked);
    await called(codex, "check_mind_yourself", { mindId: MIND });
    expect(part("checks-asked")?.textContent).toBe(checking);
    expect(part("checks-asked")?.dataset.state).toBe("working");
    // Once it has the Note, its searches between say it is still at work.
    await called(codex, "search", { documentIds: ["harbour-report"] });
    expect(part("checks-asked")?.dataset.state).toBe("working");

    // A partial report batch keeps the line working until the core ends the ask (#3961).
    await called(codex, "report_check", { mindId: MIND });
    expect(part("checks-asked")?.dataset.state).toBe("working");
    await act(async () => {
      for (const listener of bridge.askedEnds) listener({ pairingId: codex.id, mindId: MIND });
    });
    expect(part("checks-asked")).toBeNull();
    expect(container.textContent).toBe("");
  });

  // protects=on a Note the User wrote the line ends only once the asked AI's report lands, as on one the AI wrote: a report IncarnaMind refused (a Note the AI wasn't asked to check, or one changed since) leaves it checking (#3622); fails_when=a refused report ends the line with no marks, or one that lands leaves it
  test("a refused report leaves the line checking, and the report that lands ends it", async () => {
    user(NO_MODEL, [claude, codex], "en");
    bridge.opens = true;
    expect(await askAgent(claude, MIND, { kind: "check" })).toBe(true);
    const { part } = await askedLine();
    await called(claude, "check_mind_yourself", { mindId: MIND });
    await called(claude, "report_check", { mindId: MIND, outcome: "refused" });
    expect(part("checks-asked")?.textContent).toBe("Checking this note in Claude Code.");
    await called(claude, "report_check", { mindId: MIND });
    await act(async () => {
      for (const listener of bridge.askedEnds) listener({ pairingId: claude.id, mindId: MIND });
    });
    expect(part("checks-asked")).toBeNull();
  });

  // protects=an AI that never picks the request up leaves no line that waits for ever: after a few minutes the line says nothing came and how to ask again, and Ask again asks the same AI once more; a call that comes after all makes it checking; fails_when=the line keeps saying asked or checking with nothing heard, or Ask again asks another AI
  test("an AI that never picks it up: the line says so, and how to ask again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      user(NO_MODEL, [codex]);
      expect(await askAgent(codex, MIND, { kind: "check" })).toBe(true);
      const { part } = await askedLine();
      expect(part("checks-asked")?.textContent).toBe(
        "Copied for Codex: paste the request there and send it.",
      );
      await act(async () => vi.advanceTimersByTime(QUIET_AFTER_MS - 1000));
      expect(part("checks-asked")?.dataset.state).toBe("asked");
      await act(async () => vi.advanceTimersByTime(1000));
      expect(part("checks-asked")?.textContent).toBe(
        "Nothing from Codex yet. Send the request, or ask again.",
      );
      expect(part("checks-asked")?.dataset.state).toBe("quiet");

      await called(codex, "read_request", { mindId: MIND });
      expect(part("checks-asked")?.dataset.state).toBe("working");
      await act(async () => vi.advanceTimersByTime(QUIET_AFTER_MS));
      expect(part("checks-asked")?.dataset.state).toBe("quiet");

      bridge.asked = [];
      await act(async () => part("checks-asked-line-ask")?.click());
      await act(async () => undefined);
      expect(bridge.asked).toEqual([{ pairingId: codex.id, mindId: MIND, ask: { kind: "check" } }]);
      expect(part("checks-asked")?.dataset.state).toBe("asked");
    } finally {
      vi.useRealTimers();
    }
  });

  // protects=a model set up while the User's own AI is asked to check ends that ask, so the Note offers its own Check again rather than an asked line no press can clear (#3587); fails_when=the asked line or state for the check outlives the model's setup
  test("a model set up meanwhile ends the asked check", async () => {
    user(NO_MODEL, [codex]);
    expect(await askAgent(codex, MIND, { kind: "check" })).toBe(true);
    const { container, part } = await askedLine();
    expect(part("checks-asked")?.dataset.state).toBe("asked");

    await act(async () => useAppStore.setState({ chatReadiness: MODEL }));
    expect(container.textContent).toBe("");
    expect(Object.values(useAgentAsked.getState().byKey)).toEqual([]);
  });

  // protects=while a check is asked, Ask again's ⌄ also offers Continue in the open chat, and choosing it asks the same AI for the chat the User has open and keeps the check asked, reading as copied (#3588); fails_when=the asked line's ⌄ lacks the choice, it asks for a new chat, or the line drops the asked state or still reads as opened
  test("Ask again's ⌄ continues in the open chat, and the check stays asked, as copied", async () => {
    user(NO_MODEL, [codex]);
    bridge.opens = true;
    expect(await askAgent(codex, MIND, { kind: "check" })).toBe(true);
    const { container, part } = await askedLine();
    expect(part("checks-asked")?.textContent).toBe("Asked Codex: send the request there.");
    await openMenu(container);
    expect(part("checks-asked-line-continue")?.textContent).toBe("Continue in the open chat");

    bridge.asked = [];
    await act(async () => part("checks-asked-line-continue")?.click());
    await act(async () => undefined);
    expect(bridge.asked).toEqual([
      { pairingId: codex.id, mindId: MIND, ask: { kind: "check" }, openChat: true },
    ]);
    expect(copied).toEqual(["The request"]);
    expect(part("checks-asked")?.dataset.state).toBe("asked");
    expect(part("checks-asked")?.textContent).toBe(
      "Copied for Codex: paste the request there and send it.",
    );
  });

  // protects=with Claude Code able to run it, one press checks in the background: no link opens and nothing is copied, the line says it is checking to a screen reader with no Stop of its own (the Note's button has it, #3756, #3840), stopping it stops it, and the line goes when the core says the marks landed (#3606); fails_when=the press opens Claude Code, the line waits for a request the User needn't send, says Stop a second time, or stays after the run ended
  test.each([
    ["en", "Checking this note in Claude Code."],
    ["zh-CN", "Claude Code 正在核对这篇笔记。"],
  ] as const)(
    "a check run in the background says so, can be stopped, and goes when it lands (%s)",
    async (language, checking) => {
      user(NO_MODEL, [claude, codex], language);
      bridge.background = { kind: "started", pairing: claude };
      expect(await pressCheck({ kind: "note", mindId: MIND })).toBe(true);
      expect(bridge.inBackground).toEqual([{ mindId: MIND, pairingId: undefined }]);
      expect(bridge.asked).toEqual([]);
      expect(copied).toEqual([]);
      const { container, part } = await askedLine();
      expect(part("checks-asked")?.textContent).toBe(checking);
      expect(part("checks-asked")?.dataset.state).toBe("working");
      expect(part("checks-asked")?.classList.contains("sr-only")).toBe(true);
      expect(part("checks-asked-stop")).toBeNull();
      expect(part("checks-asked-line-ask")).toBeNull();
      // A call it makes on the way changes nothing: the run says itself when it ends.
      await called(claude, "report_check", { mindId: MIND });
      expect(part("checks-asked")?.textContent).toBe(checking);

      await act(async () => stopItemCheck({ kind: "note", mindId: MIND }));
      expect(bridge.stopped).toEqual([MIND]);
      await act(async () => {
        for (const listener of bridge.ends)
          listener({ mindId: MIND, pairingId: claude.id, outcome: "landed", problem: null });
      });
      expect(part("checks-asked")).toBeNull();
      expect(container.textContent).toBe("");
    },
  );

  // protects=a check run in the background counts its sentences on the Note's Check button as its marks land, in English and Chinese (#3946); fails_when=the button says only "Checking…" while marks land, or counts another agent's run
  test.each([
    ["en", "Checking… 37 of 112"],
    ["zh-CN", "正在核对 37/112…"],
  ] as const)(
    "a check run in the background counts what it judged (%s)",
    async (language, words) => {
      user(NO_MODEL, [claude, codex], language);
      bridge.background = { kind: "started", pairing: claude };
      expect(await pressCheck({ kind: "note", mindId: MIND })).toBe(true);
      const running = () => {
        const asked = useAgentAsked.getState().byKey[`mind:${MIND}`];
        return checkButtonOf(
          {
            state: null,
            running: { words: "", done: 0, total: 0, ...asked?.progress },
            asked: null,
            waiting: false,
            justChecked: false,
            wholeCheck: false,
          },
          (key, values) => translate(language, key, values),
          language,
        )?.words;
      };
      await act(async () => {
        for (const listener of bridge.counts)
          listener({ mindId: MIND, pairingId: codex.id, done: 5, total: 112 });
      });
      expect(running()).toBe(translate(language, "checkButton.checking.uncounted"));
      await act(async () => {
        for (const listener of bridge.counts)
          listener({ mindId: MIND, pairingId: claude.id, done: 37, total: 112 });
      });
      expect(running()).toBe(words);
    },
  );

  // protects=a run that can't start or fails says why in plain words, in English and Chinese, naming no terminal when signed out and offering Sign in beside Check again, which runs it in the background again (#3815); fails_when=a failure leaves the line checking, names a terminal, omits Sign in, or Check again opens the link
  test.each(["settings-unreadable", "settings-invalid"] as const)(
    "a settings problem offers a retry in the background: %s",
    async (problem) => {
      user(NO_MODEL, [codex], "en");
      bridge.background = { kind: "problem", pairing: codex, problem };
      expect(await pressCheck({ kind: "note", mindId: MIND })).toBe(true);
      const { part } = await askedLine();
      expect(part("checks-asked-line-ask")?.textContent).toBe("Try again");
      bridge.background = { kind: "started", pairing: codex };
      await act(async () => part("checks-asked-line-ask")?.click());
      await act(async () => undefined);
      expect(bridge.inBackground.at(-1)).toEqual({ mindId: MIND, pairingId: codex.id });
      expect(bridge.asked).toEqual([]);
    },
  );

  test.each(["codex", "opencode"] as const)(
    "a settings-limited check opens the conversation: %s",
    async (client) => {
      const agent = pairing(client === "codex" ? "Codex" : "OpenCode", client);
      user(NO_MODEL, [agent], "en");
      bridge.background = { kind: "problem", pairing: agent, problem: "managed-settings" };
      expect(await pressCheck({ kind: "note", mindId: MIND })).toBe(true);
      const { part } = await askedLine();
      await act(async () => part("checks-asked-line-ask")?.click());
      await act(async () => undefined);
      expect(bridge.asked).toEqual([{ pairingId: agent.id, mindId: MIND, ask: { kind: "check" } }]);
    },
  );

  test.each([
    [
      "en",
      "Claude Code isn’t signed in on this computer.",
      "Claude Code stopped: your Claude plan or API key has reached its limit. Try again later.",
      "Sign in",
      "Check again",
    ],
    [
      "zh-CN",
      "Claude Code 尚未在这台电脑上登录。",
      "Claude Code 已停止：你的 Claude 订阅或 API 密钥已达用量上限。稍后再试。",
      "登录",
      "重新核对",
    ],
  ] as const)(
    "a run that can't start or fails says why, with Sign in and Check again (%s)",
    async (language, signedOut, limit, signIn, again) => {
      bridge.signInOpened = 0;
      user(NO_MODEL, [claude], language);
      bridge.background = { kind: "problem", pairing: claude, problem: "signed-out" };
      expect(await pressCheck({ kind: "note", mindId: MIND })).toBe(true);
      const { part } = await askedLine();
      expect(part("checks-asked")?.textContent).toBe(signedOut);
      expect(part("checks-asked")?.textContent).not.toMatch(/terminal|终端/i);
      expect(part("checks-asked")?.dataset.state).toBe("failed");
      expect(part("checks-asked-sign-in")?.textContent).toBe(signIn);
      expect(part("checks-asked-line-ask")?.textContent).toBe(again);

      await act(async () => part("checks-asked-sign-in")?.click());
      await act(async () => undefined);
      expect(bridge.signInOpened).toBe(1);

      bridge.background = { kind: "started", pairing: claude };
      await act(async () => part("checks-asked-line-ask")?.click());
      await act(async () => undefined);
      expect(bridge.inBackground.at(-1)).toEqual({ mindId: MIND, pairingId: claude.id });
      expect(bridge.asked).toEqual([]);
      expect(part("checks-asked")?.dataset.state).toBe("working");
      await act(async () => {
        for (const listener of bridge.ends)
          listener({
            mindId: MIND,
            pairingId: claude.id,
            outcome: "failed",
            problem: "plan-limit",
          });
      });
      expect(part("checks-asked")?.textContent).toBe(limit);
      expect(part("checks-asked-sign-in")).toBeNull();
    },
  );

  // protects=a check run in the background that stopped after some of its marks landed says why it stopped and that those marks stay, in English and Chinese, with Check again (#3955); fails_when=the User reads only that it stopped and thinks the marks they see are lost or wrong
  test.each([
    [
      "en",
      "Claude Code wrote more than IncarnaMind keeps for one check, so the check stopped. Try again. What it checked keeps its result.",
      "Check again",
    ],
    [
      "zh-CN",
      "Claude Code 写出的内容超过了 IncarnaMind 为一次核对保留的上限，核对已停止。再试一次。已核对的内容保留结果。",
      "重新核对",
    ],
  ] as const)(
    "a check that stopped part way says its marks stay (%s)",
    async (language, words, again) => {
      user(NO_MODEL, [claude], language);
      bridge.background = { kind: "started", pairing: claude };
      expect(await pressCheck({ kind: "note", mindId: MIND })).toBe(true);
      const { part } = await askedLine();
      await act(async () => {
        for (const listener of bridge.ends)
          listener({
            mindId: MIND,
            pairingId: claude.id,
            outcome: "failed",
            problem: "too-much",
            marked: true,
          });
      });
      expect(part("checks-asked")?.textContent).toBe(words);
      expect(part("checks-asked")?.dataset.state).toBe("failed");
      expect(part("checks-asked-line-ask")?.textContent).toBe(again);
    },
  );

  // protects=a signed-out Codex check tells the User how to sign in to Codex and check again in both languages, without offering Claude Code's Sign in button (#3815); fails_when=a signed-out Codex check leaves the User with no way forward or opens Claude Code sign-in
  test.each([
    [
      "en",
      "Codex isn’t signed in on this computer. Sign in to Codex, then Check again.",
      "Check again",
    ],
    ["zh-CN", "Codex 尚未在这台电脑上登录。先登录 Codex，再点“重新核对”。", "重新核对"],
  ] as const)(
    "a signed-out Codex check gives a clear way forward without Claude Code's Sign in button (%s)",
    async (language, expectedWords, again) => {
      user(NO_MODEL, [codex], language);
      bridge.background = { kind: "problem", pairing: codex, problem: "signed-out" };
      expect(await pressCheck({ kind: "note", mindId: MIND })).toBe(true);
      const { part } = await askedLine();
      expect(part("checks-asked")?.textContent).toBe(expectedWords);
      expect(part("checks-asked-sign-in")).toBeNull();
      expect(part("checks-asked-line-ask")?.textContent).toBe(again);
    },
  );

  const claudeEnds = (end: Partial<OwnAiCheckEnd>) =>
    act(async () => {
      for (const listener of bridge.ends)
        listener({
          mindId: MIND,
          pairingId: claude.id,
          outcome: "failed",
          problem: "plan-limit",
          ...end,
        });
    });

  // protects=where the program can't go on by itself, another that can check this Note is offered in words beside Check again, naming the rest when results are there, the others behind its ⌄ and those with no background check asked in their app last; the press checks the Note with that program (#4995); fails_when=a User whose plan ran out has to find the other program in Settings, or the press asks the one that failed
  test.each([
    ["en", "rest", "Check the rest with Codex", "Check the rest with OpenCode", "Ask Claude"],
    ["en", undefined, "Check with Codex", "Check with OpenCode", "Ask Claude"],
    ["zh-CN", "rest", "让 Codex 核对其余内容", "让 OpenCode 核对其余内容", "交给 Claude"],
  ] as const)(
    "another program is offered when this one's plan ran out (%s, %s)",
    async (language, waiting, first, second, byApp) => {
      const opencode = pairing("OpenCode", "opencode");
      const app = pairing("Claude", "claude-desktop");
      user(NO_MODEL, [claude, codex, opencode, app], language);
      bridge.checkers = [claude, codex, opencode];
      bridge.background = { kind: "started", pairing: claude };
      await pressCheck({ kind: "note", mindId: MIND });
      const { container, part } = await askedLine(waiting);
      expect(part("checks-asked-line-with")).toBeNull();
      await claudeEnds({ ...(waiting && { marked: true }), limit: { kind: "plan" } });
      expect(part("checks-asked-line-with")?.textContent).toBe(first);
      await openMenu(container);
      const behind = [...page.querySelectorAll('[data-testid="checks-asked-line-other"]')].map(
        (each) => (each as HTMLElement).textContent,
      );
      expect(behind).toEqual([second, byApp]);

      bridge.background = { kind: "started", pairing: codex };
      await act(async () => part("checks-asked-line-with")?.click());
      await act(async () => undefined);
      expect(bridge.inBackground.at(-1)).toEqual({ mindId: MIND, pairingId: codex.id });
      expect(bridge.asked).toEqual([]);
      expect(part("checks-asked")?.dataset.state).toBe("working");
    },
  );

  // protects=a check that only needs another try, or with no other program that can check the Note, offers none; fails_when=an outage sends the User to another plan, or a press is offered that can only fail
  test.each([
    ["offline", true],
    ["plan-limit", false],
  ] as const)("no other program is offered: %s", async (problem, able) => {
    user(NO_MODEL, [claude, codex], "en");
    bridge.checkers = able ? [claude, codex] : [claude];
    bridge.background = { kind: "started", pairing: claude };
    await pressCheck({ kind: "note", mindId: MIND });
    const { part } = await askedLine();
    await claudeEnds({ problem });
    expect(part("checks-asked-line-with")).toBeNull();
    expect(part("checks-asked-line-ask")).not.toBeNull();
  });

  // protects=plans the organization switched off offer no other try, which can only fail, and Close brings the Note's Check back; fails_when=Check again is offered, or the User can't leave the line
  test("plans switched off by the organization offer the other program and Close", async () => {
    user(NO_MODEL, [claude, codex], "en");
    bridge.checkers = [claude, codex];
    bridge.background = { kind: "started", pairing: claude };
    await pressCheck({ kind: "note", mindId: MIND });
    const { container, part } = await askedLine();
    await claudeEnds({ problem: "org-plan-off" });
    expect(part("checks-asked-line-ask")).toBeNull();
    expect(part("checks-asked-line-with")?.textContent).toBe("Check with Codex");
    await act(async () => part("checks-asked-line-close")?.click());
    expect(container.textContent).toBe("");
  });

  // protects=Codex signed out on this computer still can be asked in its app, which may be signed in (#4995); fails_when=the way that worked before is gone
  test("Codex signed out keeps Ask in its app", async () => {
    user(NO_MODEL, [codex], "en");
    bridge.background = { kind: "problem", pairing: codex, problem: "signed-out" };
    await pressCheck({ kind: "note", mindId: MIND });
    const { part } = await askedLine();
    expect(part("checks-asked-line-app")?.textContent).toBe("Ask Codex");
    await act(async () => part("checks-asked-line-app")?.click());
    await act(async () => undefined);
    expect(bridge.asked).toEqual([{ pairingId: codex.id, mindId: MIND, ask: { kind: "check" } }]);
  });

  // protects=a program that says nothing for a minute is told in the card while its check runs, and no longer once it answers; the program's own sentence shows under ours when it ends (#4995); fails_when=the User watches a dead check with no word, or the line stays after an answer
  test.each([
    ["en", "No answer from Claude Code for a minute", "Claude Code said: The tide is out."],
    ["zh-CN", "Claude Code 一分钟没有回应", "Claude Code 说：The tide is out."],
  ] as const)("a silent program, then its own sentence (%s)", async (language, silent, said) => {
    user(NO_MODEL, [claude], language);
    bridge.background = { kind: "started", pairing: claude };
    await pressCheck({ kind: "note", mindId: MIND });
    const { part } = await askedLine();
    const quiet = (is: boolean) =>
      act(async () => {
        for (const listener of bridge.silences)
          listener({ mindId: MIND, pairingId: claude.id, quiet: is });
      });
    expect(part("checks-asked-silent")).toBeNull();
    await quiet(true);
    expect(part("checks-asked-silent")?.textContent).toBe(silent);
    await quiet(false);
    expect(part("checks-asked-silent")).toBeNull();
    await claudeEnds({ problem: "service", said: "The tide is out." });
    expect(part("checks-asked-said")?.textContent).toBe(said);
  });

  // protects=a file's card says the same two things: that its program has said nothing for a minute, and the program's own sentence once it ends (#4995); fails_when=only a Note's card says them
  test.each([
    ["en", "No answer from Claude Code for a minute", "Claude Code said: The tide is out."],
    ["zh-CN", "Claude Code 一分钟没有回应", "Claude Code 说：The tide is out."],
  ] as const)("a file's card says both too (%s)", async (language, silent, said) => {
    user(NO_MODEL, [claude], language);
    bridge.background = { kind: "started", pairing: claude };
    await pressCheck({ kind: "note", mindId: MIND });
    const none = () => undefined;
    const FileCard = () => {
      const asked = useAskedAgent({ kind: "check", mindId: MIND });
      const problem = useItemCardProblem({
        item: { kind: "file", documentId: "doc-1" },
        version: undefined,
        wordFile: null,
        targetId: MIND,
        outcome: undefined,
        problem: null,
        asked: asked?.asked.state === "failed" ? asked : null,
        rest: false,
        changed: null,
        onTryAgain: none,
        onCheckWith: none,
        onClose: none,
      });
      const card = { testId: "file", stage: null, rows: [], onRow: null, everyResult: null };
      return createElement(HealthCardBody, {
        ...card,
        onAgain: null,
        problem,
        silent: asked?.silent,
      });
    };
    const { part } = await shown(createElement(FileCard));
    await act(async () => {
      for (const listener of bridge.silences)
        listener({ mindId: MIND, pairingId: claude.id, quiet: true });
    });
    expect(part("file-check-silent")?.textContent).toBe(silent);
    await claudeEnds({ problem: "service", said: "The tide is out." });
    expect(part("file-check-silent")).toBeNull();
    expect(part("file-check-said")?.textContent).toBe(said);
  });

  // protects=the Chinese words for an AI that never came; fails_when=Chinese gets English words
  test("says it in Chinese too", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      user(NO_MODEL, [codex], "zh-CN");
      expect(await askAgent(codex, MIND, { kind: "check" })).toBe(true);
      const { part } = await askedLine();
      expect(part("checks-asked")?.textContent).toBe("已为 Codex 复制：粘贴到那里并发送请求。");
      await act(async () => vi.advanceTimersByTime(QUIET_AFTER_MS));
      expect(part("checks-asked")?.textContent).toBe("Codex 还没有动静。请发送请求，或再问一次。");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("asks with no connected AI say Asking needs your AI · Connect your AI (#4255)", () => {
  test("a Note's unsent request explains when there is no AI, but keeps a declined consent quiet", async () => {
    user(NO_MODEL, []);
    useNotices.setState({ errors: [], confirmation: null });
    expect(await askNoteByLink(MIND, "Summarize this.")).toBe("none");
    expect(useNotices.getState().errors[0]?.wording).toEqual({ key: "noteAsk.noAi" });

    useNotices.setState({ errors: [], confirmation: null });
    const original = bridge.listNoteAgents;
    bridge.listNoteAgents = async () => [pairing("Codex", "codex")];
    try {
      expect(await askNoteByLink(MIND, "Summarize this.")).toBe("none");
      expect(useNotices.getState().errors).toEqual([]);
    } finally {
      bridge.listNoteAgents = original;
    }
  });

  test.each([
    ["with a model and no AI", MODEL],
    ["with neither model nor AI", NO_MODEL],
  ] as const)(
    "Folder, two Documents, one Document and Search the web all show the connect-AI notice (%s)",
    async (_label, readiness) => {
      user(readiness, []);
      const openSettings = vi.fn();
      useAppStore.setState({ openSettings } as never);
      const cases: readonly [string, () => Promise<unknown>][] = [
        ["Folder", () => askOwnAiAbout({ folderIds: ["folder-1"], documentIds: [], tagIds: [] })],
        [
          "two Documents",
          () => askOwnAiAbout({ folderIds: [], documentIds: ["doc-1", "doc-2"], tagIds: [] }),
        ],
        [
          "one Document",
          () => askOwnAiAbout({ folderIds: [], documentIds: ["doc-1"], tagIds: [] }),
        ],
        [
          "Search the web",
          () =>
            askFirstAgent(
              MIND,
              { kind: "question", text: "Search the web for this claim." },
              { reportNone: true },
            ),
        ],
      ];
      for (const [name, run] of cases) {
        useNotices.setState({ errors: [], confirmation: null });
        openSettings.mockClear();
        await run();
        const errors = useNotices.getState().errors;
        expect(errors, name).toHaveLength(1);
        expect(errors[0]?.wording, name).toEqual({ key: "noteAsk.noAi" });
        expect(
          errors[0]?.action?.label((key, params) => translate("en", key, params)),
          name,
        ).toBe("Connect your AI");
        expect(
          errors[0]?.action?.label((key, params) => translate("zh-CN", key, params)),
          name,
        ).toBe("连接你的 AI");
        await errors[0]?.action?.run();
        expect(openSettings, name).toHaveBeenCalledWith("ai");
      }
    },
  );

  test("an AI connected and given the item asks it for Folder, two Documents, one Document and Search the web", async () => {
    const claude = pairing("Claude Code", "claude-code");
    user(MODEL, [claude]);
    bridge.canRead = () => true;
    const cases: readonly [string, () => Promise<unknown>][] = [
      [
        "Folder",
        () => askOwnAiAbout({ folderIds: ["folder-ferries"], documentIds: [], tagIds: [] }),
      ],
      [
        "two Documents",
        () => askOwnAiAbout({ folderIds: [], documentIds: ["doc-1", "doc-2"], tagIds: [] }),
      ],
      ["one Document", () => askOwnAiAbout({ folderIds: [], documentIds: ["doc-1"], tagIds: [] })],
      [
        "Search the web",
        () =>
          askFirstAgent(
            MIND,
            { kind: "question", text: "Search the web for this claim." },
            { reportNone: true },
          ),
      ],
    ];
    for (const [name, run] of cases) {
      useNotices.setState({ errors: [], confirmation: null });
      bridge.asked.length = 0;
      await run();
      expect(bridge.asked, name).toHaveLength(1);
      expect(useNotices.getState().errors, name).toEqual([]);
      expect(useNotices.getState().confirmation, name).not.toBeNull();
    }
  });

  test("an AI connected and NOT given the item shows the not-given notice naming it (never Connect your AI) for all four entries", async () => {
    const claude = pairing("Claude Code", "claude-code");
    user(MODEL, [claude]);
    const openSettings = vi.fn();
    useAppStore.setState({ openSettings } as never);
    // Connected to folder-ferries only; cannot read folder-other, doc-unshared-*, or MIND.
    bridge.canRead = (_agent, mindId, documentId) => mindId === null && documentId === undefined;
    const cases: readonly [string, () => Promise<unknown>, string, string, string][] = [
      [
        "Folder",
        () => askOwnAiAbout({ folderIds: ["folder-other"], documentIds: [], tagIds: [] }),
        "noteAsk.cantReadFolder.one",
        "Claude Code wasn’t given this Folder",
        "Claude Code 无权读取这个文件夹",
      ],
      [
        "two Documents",
        () =>
          askOwnAiAbout({
            folderIds: [],
            documentIds: ["doc-unshared-1", "doc-unshared-2"],
            tagIds: [],
          }),
        "noteAsk.cantReadDocuments.one",
        "Claude Code wasn’t given these Documents",
        "Claude Code 无权读取这些文档",
      ],
      [
        "one Document",
        () => askOwnAiAbout({ folderIds: [], documentIds: ["doc-unshared-1"], tagIds: [] }),
        "noteAsk.cantReadDocument.one",
        "Claude Code wasn’t given this Document",
        "Claude Code 无权读取这个文档",
      ],
      [
        "Search the web",
        () =>
          askFirstAgent(
            MIND,
            { kind: "question", text: "Search the web for this claim." },
            { reportNone: true },
          ),
        "noteAsk.cantRead.one",
        "Claude Code can’t read this note",
        "Claude Code 无法读取这篇笔记",
      ],
    ];
    for (const [name, run, key, enLine, zhLine] of cases) {
      useNotices.setState({ errors: [], confirmation: null });
      bridge.asked.length = 0;
      openSettings.mockClear();
      await run();
      expect(bridge.asked, name).toEqual([]);
      const errors = useNotices.getState().errors;
      expect(errors, name).toHaveLength(1);
      expect(errors[0]?.wording, name).toEqual({ key, values: { agent: "Claude Code" } });
      expect(translate("en", key as never, { agent: "Claude Code" }), name).toBe(enLine);
      expect(translate("zh-CN", key as never, { agent: "Claude Code" }), name).toBe(zhLine);
      expect(
        errors[0]?.action?.label((k, p) => translate("en", k, p)),
        name,
      ).toBe("Settings › AI");
      expect(
        errors[0]?.action?.label((k, p) => translate("zh-CN", k, p)),
        name,
      ).toBe("设置 › AI");
      await errors[0]?.action?.run();
      expect(openSettings, name).toHaveBeenCalledWith("ai");
    }
  });

  test("decideNoneNotice table: eight profiles across Folder, two Documents, one Document, Search the web and Home next step (#4255, #4275)", () => {
    const claude = pairing("Claude", "claude-desktop");
    const claudeCode = pairing("Claude Code", "claude-code");
    const entries: Record<
      "folder" | "twoDocs" | "oneDoc" | "web" | "home",
      { documentId?: string; scope?: SearchScope }
    > = {
      folder: { scope: { folderIds: ["folder-b"], documentIds: [], tagIds: [] } },
      twoDocs: { scope: { folderIds: [], documentIds: ["doc-1", "doc-2"], tagIds: [] } },
      oneDoc: { documentId: "doc-1" },
      web: {},
      home: {},
    };
    const allSame = (value: string) => ({
      folder: value,
      twoDocs: value,
      oneDoc: value,
      web: value,
      home: value,
    });

    const profiles: readonly [
      string,
      Parameters<typeof decideNoneNotice>[0],
      Record<keyof typeof entries, string>,
    ][] = [
      [
        "1. no pairing of any kind",
        { pairings: [], askable: [], hosted: [], enabled: false, paused: null, tickedOnly: [] },
        allSame("connect"),
      ],
      [
        "2. outside AI askable now, not given item",
        {
          pairings: [claude],
          askable: [claude],
          hosted: [],
          enabled: true,
          paused: null,
          tickedOnly: [],
        },
        {
          folder: "cant-read:noteAsk.cantReadFolder.one:Claude",
          twoDocs: "cant-read:noteAsk.cantReadDocuments.one:Claude",
          oneDoc: "cant-read:noteAsk.cantReadDocument.one:Claude",
          web: "cant-read:noteAsk.cantRead.one:Claude",
          home: "cant-read:noteAsk.cantRead.one:Claude",
        },
      ],
      [
        "3. ticked-only Claude Code active, not given item",
        {
          pairings: [claudeCode],
          askable: [],
          hosted: [claudeCode],
          enabled: false,
          paused: null,
          tickedOnly: [claudeCode.id],
        },
        {
          folder: "cant-read:noteAsk.cantReadFolder.one:Claude Code",
          twoDocs: "cant-read:noteAsk.cantReadDocuments.one:Claude Code",
          oneDoc: "cant-read:noteAsk.cantReadDocument.one:Claude Code",
          web: "cant-read:noteAsk.cantRead.one:Claude Code",
          home: "cant-read:noteAsk.cantRead.one:Claude Code",
        },
      ],
      [
        "4. ticked-only Claude Code not found on this computer",
        {
          pairings: [claudeCode],
          askable: [],
          hosted: [],
          enabled: false,
          paused: null,
          tickedOnly: [claudeCode.id],
          listenerUnavailable: false,
        },
        allSame("paused:unavailable:noteAsk.paused.unavailable.one:Claude Code:ai"),
      ],
      [
        "4b. ticked-only Claude Code installed, local listener unavailable",
        {
          pairings: [claudeCode],
          askable: [],
          hosted: [],
          enabled: false,
          paused: null,
          tickedOnly: [claudeCode.id],
          listenerUnavailable: true,
        },
        allSame("paused:unreachable:noteAsk.paused.unreachable.one:Claude Code:ai"),
      ],
      [
        "5. outside Claude, outside access switched off",
        {
          pairings: [claude],
          askable: [],
          hosted: [],
          enabled: false,
          paused: null,
          tickedOnly: [],
        },
        allSame("paused:off:noteAsk.paused.off::ai"),
      ],
      [
        "6. connected AI, Local mode on",
        {
          pairings: [claudeCode],
          askable: [],
          hosted: [],
          enabled: false,
          paused: "local-mode",
          tickedOnly: [claudeCode.id],
        },
        allSame("paused:local-mode:noteAsk.paused.localMode::privacy"),
      ],
      [
        "7. ticked-only Claude Code, consent taken back in Privacy",
        {
          pairings: [claudeCode],
          askable: [],
          hosted: [],
          enabled: false,
          paused: null,
          tickedOnly: [claudeCode.id],
          consentTakenBack: [claudeCode.id],
        },
        allSame("paused:consent:noteAsk.paused.consent.one:Claude Code:privacy"),
      ],
      [
        "8. outside Claude, consent taken back",
        {
          pairings: [claude],
          askable: [],
          hosted: [],
          enabled: true,
          paused: null,
          tickedOnly: [],
          consentTakenBack: [claude.id],
        },
        allSame("paused:consent:noteAsk.paused.consent.one:Claude:privacy"),
      ],
      [
        "9. ticked Claude Code + outside Claude given A only (asked about B)",
        {
          pairings: [claudeCode, claude],
          askable: [claude],
          hosted: [claudeCode],
          enabled: true,
          paused: null,
          tickedOnly: [claudeCode.id],
        },
        {
          folder: "cant-read:noteAsk.cantReadFolder:",
          twoDocs: "cant-read:noteAsk.cantReadDocuments:",
          oneDoc: "cant-read:noteAsk.cantReadDocument:",
          web: "cant-read:noteAsk.cantRead:",
          home: "cant-read:noteAsk.cantRead:",
        },
      ],
    ];

    for (const [profile, state, expected] of profiles) {
      for (const [entry, target] of Object.entries(entries) as [
        keyof typeof entries,
        (typeof entries)[keyof typeof entries],
      ][]) {
        const result = decideNoneNotice(state, target);
        const actual =
          result.kind === "cant-read"
            ? `cant-read:${result.wording.key}:${String(result.wording.values?.agent ?? "")}`
            : result.kind === "paused"
              ? `paused:${result.reason}:${result.wording.key}:${String(result.wording.values?.agent ?? "")}:${result.settings}`
              : result.kind;
        expect(actual, `${profile} / ${entry}`).toBe(expected[entry]);
      }
    }
  });

  test("askOwnAiAbout routes a ticked-only AI to Home with scope set, and paused states each show their own notice with Settings link (#4275)", async () => {
    const claudeCode: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: [ALL_SHARED_ID],
    };
    const claude = pairing("Claude", "claude-desktop");
    const realGetAgents = bridge.getAgents;
    const openHome = vi.fn(async () => {});
    const openSettings = vi.fn();
    user(NO_MODEL, []);
    useAppStore.setState({
      openHome,
      openSettings,
      library: {
        groups: [
          { id: "folder-a", name: "Folder A", parentId: null, keepInside: false },
          { id: "folder-b", name: "Folder B", parentId: null, keepInside: false },
        ],
        assignments: [
          { documentId: "doc-a1", groupId: "folder-a" },
          { documentId: "doc-b1", groupId: "folder-b" },
          { documentId: "doc-b2", groupId: "folder-b" },
        ],
      },
    } as never);
    try {
      // Active ticked-only AI with all Documents: Folder, two Documents, one Document all open Home with scope.
      bridge.noteAgents = [claudeCode];
      const scopes: readonly [string, SearchScope][] = [
        ["Folder", { folderIds: ["folder-a"], documentIds: [], tagIds: [] }],
        ["two Documents", { folderIds: [], documentIds: ["doc-b1", "doc-b2"], tagIds: [] }],
        ["one Document", { folderIds: [], documentIds: ["doc-a1"], tagIds: [] }],
      ];
      for (const [label, scope] of scopes) {
        openHome.mockClear();
        useHomeView.setState({ askScope: null, askFocusSeq: 0 });
        useNotices.setState({ errors: [], confirmation: null });
        await askOwnAiAbout(scope);
        expect(openHome, label).toHaveBeenCalledTimes(1);
        expect(useHomeView.getState().askScope, label).toEqual(scope);
        expect(useHomeView.getState().askFocusSeq, label).toBe(1);
        expect(useNotices.getState().errors, label).toEqual([]);
      }

      // Partial-Folder ticked-only AI (given folder-a only) asked about folder-b: not-given notice, not Home.
      const partialCode: AgentPairing = {
        ...claudeCode,
        folderIds: ["folder-a"],
      };
      bridge.noteAgents = [partialCode];
      bridge.getAgents = async () =>
        ({
          enabled: false,
          paused: null,
          pairings: [partialCode],
          tickedOnly: [partialCode.id],
          consentTakenBack: [],
        }) as never;
      openHome.mockClear();
      openSettings.mockClear();
      useNotices.setState({ errors: [], confirmation: null });
      await askOwnAiAbout({ folderIds: ["folder-b"], documentIds: [], tagIds: [] });
      expect(openHome).not.toHaveBeenCalled();
      expect(useNotices.getState().errors).toHaveLength(1);
      expect(useNotices.getState().errors[0]?.wording).toEqual({
        key: "noteAsk.cantReadFolder.one",
        values: { agent: "Claude Code" },
      });
      await useNotices.getState().errors[0]?.action?.run();
      expect(openSettings).toHaveBeenCalledWith("ai");

      // Paused states: each shows its own plain line and opens Privacy or AI Settings (never silent, never Connect AI).
      const pausedStates: readonly [string, Record<string, unknown>, string, "ai" | "privacy"][] = [
        [
          "Local mode",
          {
            enabled: false,
            paused: "local-mode",
            pairings: [claudeCode],
            tickedOnly: [claudeCode.id],
            consentTakenBack: [],
          },
          "noteAsk.paused.localMode",
          "privacy",
        ],
        [
          "Connect AI agents off",
          {
            enabled: false,
            paused: null,
            pairings: [claude],
            tickedOnly: [],
            consentTakenBack: [],
          },
          "noteAsk.paused.off",
          "ai",
        ],
        [
          "Consent taken back",
          {
            enabled: false,
            paused: null,
            pairings: [claudeCode],
            tickedOnly: [claudeCode.id],
            consentTakenBack: [claudeCode.id],
          },
          "noteAsk.paused.consent.one",
          "privacy",
        ],
        [
          "CLI not found on this computer",
          {
            enabled: false,
            paused: null,
            pairings: [claudeCode],
            tickedOnly: [claudeCode.id],
            consentTakenBack: [],
          },
          "noteAsk.paused.unavailable.one",
          "ai",
        ],
        [
          "Local listener unavailable",
          {
            enabled: false,
            paused: null,
            pairings: [claudeCode],
            tickedOnly: [claudeCode.id],
            consentTakenBack: [],
            listenerUnavailable: true,
          },
          "noteAsk.paused.unreachable.one",
          "ai",
        ],
      ];
      bridge.noteAgents = [];
      bridge.agents = [];
      for (const [label, agentState, expectedKey, expectedTab] of pausedStates) {
        bridge.getAgents = async () => agentState as never;
        for (const [entryName, run] of [
          ["Folder", () => askOwnAiAbout({ folderIds: ["folder-a"], documentIds: [], tagIds: [] })],
          [
            "two Documents",
            () => askOwnAiAbout({ folderIds: [], documentIds: ["doc-b1", "doc-b2"], tagIds: [] }),
          ],
          [
            "one Document",
            () => askOwnAiAbout({ folderIds: [], documentIds: ["doc-a1"], tagIds: [] }),
          ],
          [
            "Search the web",
            () =>
              askFirstAgent(
                MIND,
                { kind: "question", text: "Search the web for this claim." },
                { reportNone: true },
              ),
          ],
        ] as const) {
          openSettings.mockClear();
          useNotices.setState({ errors: [], confirmation: null });
          await run();
          const errors = useNotices.getState().errors;
          expect(errors, `${label} / ${entryName}`).toHaveLength(1);
          expect(errors[0]?.wording?.key, `${label} / ${entryName}`).toBe(expectedKey);
          await errors[0]?.action?.run();
          expect(openSettings, `${label} / ${entryName}`).toHaveBeenCalledWith(expectedTab);
        }
      }
    } finally {
      bridge.getAgents = realGetAgents;
      bridge.noteAgents = null;
      useHomeView.setState({ askScope: null, askFocusSeq: 0 });
    }
  });

  test("outside-connected Claude Code with program installed runs in window; without program installed hands off by link (B2)", async () => {
    const outsideCli: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: ["folder-a"],
    };
    const openHome = vi.fn(async () => {});
    useAppStore.setState({
      openHome,
      library: {
        groups: [{ id: "folder-a", name: "Folder A", parentId: null, keepInside: false }],
        assignments: [{ documentId: "doc-a1", groupId: "folder-a" }],
        tags: [],
        documentTags: [],
        counts: {},
      } as never,
    });
    const realGetAgents = bridge.getAgents;
    try {
      bridge.agents = [outsideCli];
      bridge.getAgents = async () => ({ enabled: true, pairings: [outsideCli] });

      // Program installed: Ask about Folder opens Home with scope chip, Search the web goes into Note's conversation.
      bridge.noteAgents = [outsideCli];
      bridge.asked = [];
      bridge.noteAskStarts = [];
      bridge.nextNoteAskStart = () => ({
        kind: "started",
        pairing: outsideCli,
        conversationId: "conv-b2",
        turnId: "turn-b2",
      });
      await askOwnAiAbout({ folderIds: ["folder-a"], documentIds: [], tagIds: [] });
      expect(openHome).toHaveBeenCalledTimes(1);
      expect(useHomeView.getState().askScope).toEqual({
        folderIds: ["folder-a"],
        documentIds: [],
        tagIds: [],
      });
      expect(bridge.asked).toHaveLength(0);

      await searchWebWithOwnAi(MIND, "Spring tides peak at equinox.");
      expect(bridge.noteAskStarts).toHaveLength(1);
      expect(bridge.asked).toHaveLength(0);

      // Program NOT installed: both hand off by link via core.askAgent, never opening Home or askInNote.
      openHome.mockClear();
      useHomeView.setState({ askScope: null, askFocusSeq: 0 });
      bridge.noteAgents = [];
      bridge.asked = [];
      bridge.noteAskStarts = [];
      await askOwnAiAbout({ folderIds: ["folder-a"], documentIds: [], tagIds: [] });
      expect(openHome).not.toHaveBeenCalled();
      expect(bridge.asked).toHaveLength(1);

      await searchWebWithOwnAi(MIND, "Spring tides peak at equinox.");
      expect(bridge.noteAskStarts).toHaveLength(0);
      expect(bridge.asked).toHaveLength(2);
    } finally {
      bridge.getAgents = realGetAgents;
      bridge.noteAgents = null;
      bridge.nextNoteAskStart = null;
      useHomeView.setState({ askScope: null, askFocusSeq: 0 });
    }
  });

  test("Home reach guard counts Documents and work walls (M1g, M1h)", () => {
    const groups = [
      { id: "folder-a", name: "Folder A", parentId: null, keepInside: false },
      { id: "folder-b", name: "Folder B", parentId: null, keepInside: false },
      { id: "folder-c", name: "Walled C", parentId: null, keepInside: true },
    ];
    const folderByDoc = new Map<string, string | null>([
      ["doc-a1", "folder-a"],
      ["doc-b1", "folder-b"],
      ["doc-c1", "folder-c"],
    ]);
    const onlyA: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: ["folder-a"],
    };
    const allAi: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: [ALL_SHARED_ID],
    };
    const bothAC: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: ["folder-a", "folder-c"],
    };

    // M1g: Document in Folder B is outside an AI given Folder A only.
    expect(
      agentReachesScopeForNote(
        onlyA,
        { folderIds: [], tagIds: [], documentIds: ["doc-b1"] },
        groups,
        folderByDoc,
      ),
    ).toBe(false);
    expect(
      agentReachesScopeForNote(
        onlyA,
        { folderIds: [], tagIds: [], documentIds: ["doc-a1", "doc-b1"] },
        groups,
        folderByDoc,
      ),
    ).toBe(false);
    expect(
      agentReachesScopeForNote(
        onlyA,
        { folderIds: [], tagIds: [], documentIds: ["doc-a1"] },
        groups,
        folderByDoc,
      ),
    ).toBe(true);

    // M1h: A scope crossing a work wall is rejected even when the pairing lists both Folders.
    expect(
      agentReachesScopeForNote(
        bothAC,
        { folderIds: ["folder-a", "folder-c"], tagIds: [], documentIds: [] },
        groups,
        folderByDoc,
      ),
    ).toBe(false);
    expect(
      agentReachesScopeForNote(
        bothAC,
        { folderIds: [], tagIds: [], documentIds: ["doc-a1", "doc-c1"] },
        groups,
        folderByDoc,
      ),
    ).toBe(false);
    // Walled Folder alone is not part of ALL_SHARED_ID, but IS reachable when shared on its own.
    expect(
      agentReachesScopeForNote(
        allAi,
        { folderIds: ["folder-c"], tagIds: [], documentIds: [] },
        groups,
        folderByDoc,
      ),
    ).toBe(false);
    expect(
      agentReachesScopeForNote(
        bothAC,
        { folderIds: ["folder-c"], tagIds: [], documentIds: [] },
        groups,
        folderByDoc,
      ),
    ).toBe(true);
  });

  test("AI given only Not in a Folder opens Home on an unfiled Document with cant-read before typing; walled Folder asked of an All AI says it keeps its work inside it (#4292)", async () => {
    const unfiledAi: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: [NOT_IN_A_FOLDER_ID],
    };
    const allAi: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: [ALL_SHARED_ID],
    };
    const groups = [{ id: "folder-c", name: "Vault", parentId: null, keepInside: true }];
    const folderByDoc = new Map<string, string | null>([
      ["doc-unfiled", null],
      ["doc-walled", "folder-c"],
    ]);

    // Item 3 (#4292): Not in a Folder reaches the unfiled Document item, but CANNOT read a new
    // unfiled Note, so Home opens with the chip and shows "can't read new notes" before typing.
    expect(
      agentReachesScopeItems(
        unfiledAi,
        { folderIds: [], tagIds: [], documentIds: ["doc-unfiled"] },
        groups,
        folderByDoc,
      ),
    ).toBe(true);
    expect(
      agentReachesScopeForNote(
        unfiledAi,
        { folderIds: [], tagIds: [], documentIds: ["doc-unfiled"] },
        groups,
        folderByDoc,
      ),
    ).toBe(false);
    expect(
      agentReachesScopeForNote(
        allAi,
        { folderIds: [], tagIds: [], documentIds: ["doc-unfiled"] },
        groups,
        folderByDoc,
      ),
    ).toBe(true);

    const openHome = vi.fn(async () => {});
    const openSettings = vi.fn();
    useAppStore.setState({
      openHome,
      openSettings,
      library: {
        groups,
        assignments: [
          { documentId: "doc-unfiled", groupId: null },
          { documentId: "doc-walled", groupId: "folder-c" },
        ],
        tags: [],
        documentTags: [],
        counts: {},
      } as never,
    });
    const realGetAgents = bridge.getAgents;
    try {
      bridge.noteAgents = [unfiledAi];
      bridge.agents = [];
      bridge.getAgents = async () =>
        ({ enabled: false, pairings: [unfiledAi], tickedOnly: [unfiledAi.id] }) as never;
      useNotices.setState({ errors: [], confirmation: null });

      await askOwnAiAbout({ folderIds: [], tagIds: [], documentIds: ["doc-unfiled"] });
      expect(openHome).toHaveBeenCalledTimes(1);
      expect(useNotices.getState().errors).toHaveLength(0);

      // 4b: Walled Folder asked of an AI given ALL must not say "wasn't given this Folder".
      openHome.mockClear();
      bridge.noteAgents = [allAi];
      bridge.agents = [];
      bridge.getAgents = async () =>
        ({ enabled: false, pairings: [allAi], tickedOnly: [allAi.id] }) as never;
      useNotices.setState({ errors: [], confirmation: null });

      await askOwnAiAbout({ folderIds: ["folder-c"], tagIds: [], documentIds: [] });
      expect(openHome).not.toHaveBeenCalled();
      expect(useNotices.getState().errors).toHaveLength(1);
      expect(useNotices.getState().errors[0]?.wording).toEqual({
        key: "noteAsk.cantReadFolder.walled.one",
        values: { agent: "Claude Code" },
      });
      expect(
        translate("en", "noteAsk.cantReadFolder.walled.one", { agent: "Claude Code" }),
      ).not.toContain("wasn’t given");

      // Walled Document asked of an AI given ALL says its Folder keeps its work inside it.
      useNotices.setState({ errors: [], confirmation: null });
      await askOwnAiAbout({ folderIds: [], tagIds: [], documentIds: ["doc-walled"] });
      expect(useNotices.getState().errors).toHaveLength(1);
      expect(useNotices.getState().errors[0]?.wording).toEqual({
        key: "noteAsk.cantReadDocument.walled.one",
        values: { agent: "Claude Code" },
      });
    } finally {
      bridge.getAgents = realGetAgents;
      bridge.noteAgents = null;
      useHomeView.setState({ askScope: null, askFocusSeq: 0 });
    }
  });

  test("out-of-reach Note scope never raises the generic error toast and is reported reactively by noteScopeOutsideOf (#4292)", async () => {
    const claudeCode: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: ["folder-a"],
    };
    const allAi: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: [ALL_SHARED_ID],
    };
    const groups = [
      { id: "folder-a", name: "Harbor", parentId: null, keepInside: false },
      { id: "folder-b", name: "Desert", parentId: null, keepInside: false },
      { id: "folder-w", name: "Vault", parentId: null, keepInside: true },
    ];
    const docs = [{ id: "doc-a" }, { id: "doc-b1" }, { id: "doc-b2" }, { id: "doc-w" }];
    const assignments = [
      { documentId: "doc-a", groupId: "folder-a" },
      { documentId: "doc-b1", groupId: "folder-b" },
      { documentId: "doc-b2", groupId: "folder-b" },
      { documentId: "doc-w", groupId: "folder-w" },
    ];

    // Starting or queueing a turn with scopeOutside never surfaces a generic error toast (#4292 item 1).
    try {
      for (const kind of ["started", "sent"] as const) {
        bridge.nextNoteAskStart = () => ({
          kind,
          pairing: claudeCode,
          conversationId: `conv-out-${kind}`,
          turnId: `turn-out-${kind}`,
          scopeOutside: { target: "folder" },
        });
        useNotices.setState({ errors: [], confirmation: null });
        await askInNote(MIND, { words: "Check scope.", quote: "", selection: null });
        expect(useNotices.getState().errors).toHaveLength(0);
      }
    } finally {
      bridge.nextNoteAskStart = null;
    }

    // Reactive helper mirrors resolveNoteScopeOutside and clears as soon as cause goes.
    expect(
      noteScopeOutsideOf(
        { folderIds: ["folder-b"], tagIds: [], documentIds: [] },
        claudeCode,
        groups,
        docs,
        assignments,
      ),
    ).toEqual({ target: "folder" });
    expect(
      noteScopeOutsideOf(
        { folderIds: [], tagIds: [], documentIds: ["doc-a", "doc-b1"] },
        claudeCode,
        groups,
        docs,
        assignments,
      ),
    ).toEqual({ target: "document" });
    expect(
      noteScopeOutsideOf(
        { folderIds: [], tagIds: [], documentIds: ["doc-b1", "doc-b2"] },
        claudeCode,
        groups,
        docs,
        assignments,
      ),
    ).toEqual({ target: "documents" });
    expect(
      noteScopeOutsideOf(
        { folderIds: ["folder-w"], tagIds: [], documentIds: [] },
        allAi,
        groups,
        docs,
        assignments,
      ),
    ).toEqual({ target: "folder", walled: true });
    // Tag-only scope expanded with live tagged Documents reports out-of-reach Documents too.
    expect(
      noteScopeOutsideOf(
        { folderIds: [], tagIds: ["tag-desert"], documentIds: [] },
        claudeCode,
        groups,
        docs,
        assignments,
        ["doc-b1"],
      ),
    ).toEqual({ target: "document" });
    // Deleted items are ignored; clearing scope or sharing clears the line.
    expect(
      noteScopeOutsideOf(
        { folderIds: ["deleted-folder"], tagIds: [], documentIds: ["deleted-doc"] },
        claudeCode,
        groups,
        docs,
        assignments,
      ),
    ).toBeNull();
    expect(
      noteScopeOutsideOf(
        { folderIds: ["folder-a"], tagIds: [], documentIds: [] },
        claudeCode,
        groups,
        docs,
        assignments,
      ),
    ).toBeNull();
    expect(noteScopeOutsideOf(null, claudeCode, groups, docs, assignments)).toBeNull();

    // Quiet-line wording in en and zh-CN for walled Folder, walled Document(s), partly outside,
    // and queued turns (#4292 review point 3).
    const docsWithTwoWalled = [...docs, { id: "doc-w2" }];
    const assignmentsWithTwoWalled = [
      ...assignments,
      { documentId: "doc-w2", groupId: "folder-w" },
    ];
    const renderQuietLine = (
      lang: "en" | "zh-CN",
      scope: { folderIds: string[]; tagIds: string[]; documentIds: string[] },
      who: AgentPairing,
    ) => {
      const outside = noteScopeOutsideOf(
        scope,
        who,
        groups,
        docsWithTwoWalled,
        assignmentsWithTwoWalled,
      );
      if (!outside) return null;
      const wording = cantReadWordingFor(who.name, outside.target, outside.walled === true);
      return translate(lang, wording.key, wording.values);
    };

    // 1. Walled Folder under ALL_SHARED_ID.
    expect(
      renderQuietLine("en", { folderIds: ["folder-w"], tagIds: [], documentIds: [] }, allAi),
    ).toBe("Claude Code can’t read this Folder: it keeps its work inside it.");
    expect(
      renderQuietLine("zh-CN", { folderIds: ["folder-w"], tagIds: [], documentIds: [] }, allAi),
    ).toBe("Claude Code 无法读取这个文件夹：此文件夹只在本文件夹内工作。");

    // 2. A walled Document (and multiple walled Documents) under ALL_SHARED_ID.
    expect(
      renderQuietLine("en", { folderIds: [], tagIds: [], documentIds: ["doc-w"] }, allAi),
    ).toBe("Claude Code can’t read this Document: its Folder keeps its work inside it.");
    expect(
      renderQuietLine("zh-CN", { folderIds: [], tagIds: [], documentIds: ["doc-w"] }, allAi),
    ).toBe("Claude Code 无法读取这个文档：所在文件夹只在本文件夹内工作。");
    expect(
      renderQuietLine("en", { folderIds: [], tagIds: [], documentIds: ["doc-w", "doc-w2"] }, allAi),
    ).toBe("Claude Code can’t read these Documents: their Folder keeps its work inside it.");
    expect(
      renderQuietLine(
        "zh-CN",
        { folderIds: [], tagIds: [], documentIds: ["doc-w", "doc-w2"] },
        allAi,
      ),
    ).toBe("Claude Code 无法读取这些文档：所在文件夹只在本文件夹内工作。");

    // 3. Partly outside (1 reachable + 1 outside; 1 reachable + 2 outside; 1 reachable + 1 outside Folder).
    expect(
      renderQuietLine(
        "en",
        { folderIds: [], tagIds: [], documentIds: ["doc-a", "doc-b1"] },
        claudeCode,
      ),
    ).toBe("Claude Code wasn’t given this Document");
    expect(
      renderQuietLine(
        "zh-CN",
        { folderIds: [], tagIds: [], documentIds: ["doc-a", "doc-b1"] },
        claudeCode,
      ),
    ).toBe("Claude Code 无权读取这个文档");
    expect(
      renderQuietLine(
        "en",
        { folderIds: [], tagIds: [], documentIds: ["doc-a", "doc-b1", "doc-b2"] },
        claudeCode,
      ),
    ).toBe("Claude Code wasn’t given these Documents");
    expect(
      renderQuietLine(
        "zh-CN",
        { folderIds: [], tagIds: [], documentIds: ["doc-a", "doc-b1", "doc-b2"] },
        claudeCode,
      ),
    ).toBe("Claude Code 无权读取这些文档");
    expect(
      renderQuietLine(
        "en",
        { folderIds: ["folder-a", "folder-b"], tagIds: [], documentIds: [] },
        claudeCode,
      ),
    ).toBe("Claude Code wasn’t given this Folder");
    expect(
      renderQuietLine(
        "zh-CN",
        { folderIds: ["folder-a", "folder-b"], tagIds: [], documentIds: [] },
        claudeCode,
      ),
    ).toBe("Claude Code 无权读取这个文件夹");

    // 4. Queued turn while a previous turn runs: zero error toast, queued turn accepted, quiet line still resolves.
    try {
      let calls = 0;
      bridge.nextNoteAskStart = () => {
        calls += 1;
        return calls === 1
          ? {
              kind: "started",
              pairing: claudeCode,
              conversationId: "conv-queued",
              turnId: "turn-q1",
              scopeOutside: { target: "document" },
            }
          : {
              kind: "sent",
              pairing: claudeCode,
              conversationId: "conv-queued",
              turnId: "turn-q2",
              scopeOutside: { target: "document" },
            };
      };
      useNotices.setState({ errors: [], confirmation: null });
      const first = await askInNote(MIND, { words: "First ask.", quote: "", selection: null });
      const queued = await askInNote(MIND, { words: "Queued ask.", quote: "", selection: null });
      expect(first).toBe("started");
      expect(queued).toBe("sent");
      expect(useNotices.getState().errors).toHaveLength(0);
      expect(
        renderQuietLine(
          "en",
          { folderIds: [], tagIds: [], documentIds: ["doc-a", "doc-b1"] },
          claudeCode,
        ),
      ).toBe("Claude Code wasn’t given this Document");
    } finally {
      bridge.nextNoteAskStart = null;
    }

    // Item 7 (#4292): ruled paused wordings in en and zh-CN (short statement + fixing action link).
    expect(translate("en", "noteAsk.paused.consent.one", { agent: "Claude Code" })).toBe(
      "Claude Code is paused",
    );
    expect(translate("en", "noteAsk.paused.consent")).toBe("Your AI is paused");
    expect(translate("en", "noteAsk.allowInPrivacy")).toBe("Allow it in Privacy");
    expect(translate("zh-CN", "noteAsk.paused.consent.one", { agent: "Claude Code" })).toBe(
      "Claude Code 已暂停",
    );
    expect(translate("zh-CN", "noteAsk.paused.consent")).toBe("你的 AI 已暂停");
    expect(translate("zh-CN", "noteAsk.allowInPrivacy")).toBe("在“隐私”中允许");

    expect(translate("en", "noteAsk.paused.unavailable.one", { agent: "Claude Code" })).toBe(
      "Claude Code wasn’t found on this computer",
    );
    expect(translate("en", "noteAsk.paused.unavailable")).toBe(
      "Your AI wasn’t found on this computer",
    );
    expect(translate("zh-CN", "noteAsk.paused.unavailable.one", { agent: "Claude Code" })).toBe(
      "此电脑上未找到 Claude Code",
    );
    expect(translate("zh-CN", "noteAsk.paused.unavailable")).toBe("此电脑上未找到你的 AI");

    expect(translate("en", "noteAsk.paused.unreachable.one", { agent: "Claude Code" })).toBe(
      "Claude Code can’t be reached right now",
    );
    expect(translate("en", "noteAsk.paused.unreachable")).toBe(
      "Your AI can’t be reached right now",
    );
    expect(translate("zh-CN", "noteAsk.paused.unreachable.one", { agent: "Claude Code" })).toBe(
      "暂时无法连接 Claude Code",
    );
    expect(translate("zh-CN", "noteAsk.paused.unreachable")).toBe("暂时无法连接你的 AI");
  });

  test("targetFolderForScope keeps main's result for a single unbound Linked folder so HomeAsk lets a folder-scoped AI read it", () => {
    const groups = [{ id: "group-research", name: "Research", parentId: null, keepInside: false }];
    const emptyDocs = new Map<string, string | null>();
    const organizedScope = { folderIds: ["group-research"], tagIds: [], documentIds: [] };
    const unboundLinkedScope = { folderIds: ["disk-folder-1"], tagIds: [], documentIds: [] };
    const allAgent: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: [ALL_SHARED_ID],
    };
    const linkedAgent: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: ["disk-folder-1"],
    };

    expect(targetFolderForScope(allAgent, organizedScope, groups, emptyDocs)).toBe(
      "group-research",
    );
    expect(targetFolderForScope(allAgent, unboundLinkedScope, groups, emptyDocs)).toBe(
      "disk-folder-1",
    );
    expect(agentReachesScopeForNote(linkedAgent, unboundLinkedScope, groups, emptyDocs)).toBe(true);
  });

  // protects=#1930: Ask about this Folder never creates an empty Untitled Note, whether a hosted AI opens Home, an external AI takes the handoff, or no AI is connected; fails_when=askOwnAiAbout calls createMind and leaves an empty Note in the Folder
  test("Ask about this Folder creates no empty Note in any AI state", async () => {
    const scope: SearchScope = { folderIds: ["folder-a"], documentIds: [], tagIds: [] };
    const hosted: AgentPairing = {
      ...pairing("Claude Code", "claude-code"),
      folderIds: [ALL_SHARED_ID],
    };
    const external: AgentPairing = {
      ...pairing("Claude", "claude-desktop"),
      folderIds: ["folder-a"],
    };
    const openHome = vi.fn(async () => {});
    user(NO_MODEL, []);
    useAppStore.setState({
      openHome,
      library: {
        groups: [{ id: "folder-a", name: "Folder A", parentId: null, keepInside: false }],
        assignments: [],
      },
    } as never);
    bridge.createdMinds = 0;

    // Hosted AI: opens Home with scope, no Note created.
    bridge.noteAgents = [hosted];
    await askOwnAiAbout(scope);
    expect(openHome).toHaveBeenCalledTimes(1);
    expect(bridge.createdMinds).toBe(0);

    // External AI: hands off via askAgent, no Note created.
    bridge.noteAgents = [];
    bridge.agents = [external];
    bridge.asked = [];
    await askOwnAiAbout(scope);
    expect(bridge.asked).toHaveLength(1);
    expect(bridge.createdMinds).toBe(0);

    // No AI connected: shows notice, no Note created.
    bridge.agents = [];
    useNotices.setState({ errors: [], confirmation: null });
    await askOwnAiAbout(scope);
    expect(useNotices.getState().errors).toHaveLength(1);
    expect(bridge.createdMinds).toBe(0);
  });
});
