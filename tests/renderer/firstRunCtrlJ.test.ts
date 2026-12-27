import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type AgentPairing,
  ALL_SHARED_ID,
  DEFAULT_ASSISTANT,
  type WindowLayout,
} from "../../src/core/api";
import type { StepPlace } from "../../src/renderer/src/components/firstRun/SetupPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dom = new DOMParser().parseFromString("<html><head></head><body></body></html>", "text/html");
Object.assign(dom, { oninput: null });
Object.assign(dom.defaultView as object, {
  location: { search: "" },
  matchMedia: () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }),
});
vi.stubGlobal("document", dom);
vi.stubGlobal("window", dom.defaultView);
Object.defineProperty(globalThis, "CSS", {
  value: { escape: (value: string) => value },
  configurable: true,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const CHATGPT: AgentPairing = {
  id: "pairing-chatgpt",
  name: "ChatGPT",
  client: "chatgpt",
  folderIds: [ALL_SHARED_ID],
  propose: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastUsedAt: null,
};

const workspaceGate = deferred<void>();
let workspaceMounts = 0;
let pendingAllAgents: Promise<AgentPairing[]> | null = null;
let pendingMindAgents: Promise<AgentPairing[]> | null = null;
let pendingByMind: Record<string, Promise<AgentPairing[]>> = {};
const askedCalls: unknown[] = [];

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    listAgentClients: async () => [],
    getAgents: async () => ({
      enabled: true,
      paused: null,
      pairings: [CHATGPT],
      awaitingInstall: [],
      disconnectedNames: {},
      skills: [],
      skillsOutOfDate: [],
      shimsOutOfDate: [],
    }),
    listTranscriptionServices: async () => ({ revision: 1, services: [] }),
    saveFirstRunProgress: async () => undefined,
    listAgentsToAsk: (mindId: string | null) =>
      mindId === null
        ? (pendingAllAgents ?? Promise.resolve([CHATGPT]))
        : (pendingByMind[mindId] ?? pendingMindAgents ?? Promise.resolve([CHATGPT])),
    listNoteAgents: async () => [],
    ownAiRunsHere: async () => [],
    askAgent: async (input: unknown) => {
      askedCalls.push(input);
      return {
        requestId: "req-1",
        line: "Read request req-1",
        opened: false,
        fronted: false,
        notInstalled: "ChatGPT",
      };
    },
    getClaudeCodeInstallAvailability: async () => ({
      supported: false,
      installed: false,
      cliAgentPresent: false,
      directory: "",
    }),
    getClaudeCodeInstallState: async () => ({ kind: "idle" }),
  },
  files: {
    onMenuCommand: () => () => undefined,
  },
}));

vi.mock("../../src/renderer/src/commands/app", () => ({}));
vi.mock("../../src/renderer/src/windowMemory", () => ({
  installWindowMemory: () => undefined,
}));
vi.mock("../../src/renderer/src/notesInUse", () => ({
  installNotesInUse: () => undefined,
}));
vi.mock("../../src/renderer/src/writtenChecks", () => ({
  installWrittenChecks: () => undefined,
}));
vi.mock("../../src/renderer/src/components/ErrorNotices", () => ({ ErrorNotices: () => null }));
vi.mock("../../src/renderer/src/components/LinkAddress", () => ({ LinkAddress: () => null }));
vi.mock("../../src/renderer/src/components/RequestedDialogs", () => ({
  RequestedDialogs: () => null,
}));
vi.mock("../../src/renderer/src/components/ConsentDialog", () => ({ ConsentDialog: () => null }));
vi.mock("../../src/renderer/src/components/providers/ChatGptSignIn", () => ({
  ChatGptWelcomeDialog: () => null,
}));
vi.mock("../../src/renderer/src/components/AppShell", async () => {
  const { createElement } = await import("react");
  return { AppShell: () => createElement("div", { "data-testid": "app-shell" }) };
});
vi.mock("../../src/renderer/src/components/firstRun/FocusAfterSetup", () => ({
  FocusAfterSetup: () => null,
}));
vi.mock("../../src/renderer/src/components/firstRun/YourAiStep", async () => {
  const { createElement } = await import("react");
  return {
    YourAiStep: ({ place }: { place: StepPlace }) =>
      createElement(
        "button",
        { type: "button", "data-testid": "setup-done", onClick: () => place.next() },
        "Done",
      ),
  };
});
vi.mock("../../src/renderer/src/Workspace", async () => {
  await workspaceGate.promise;
  const { createElement, useEffect } = await import("react");
  return {
    Workspace: () => {
      useEffect(() => {
        workspaceMounts++;
      }, []);
      return createElement("div", { "data-testid": "mock-workspace" }, "ready");
    },
  };
});

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const appModule = "../../src/renderer/src/App";
const { App } = (await import(appModule)) as { App: ComponentType };
const { useAskable } = await import("../../src/renderer/src/askYourAiStore");
const { assistantCommands } = await import("../../src/renderer/src/commands/assistant");
const { useAppStore } = await import("../../src/renderer/src/store");

const focusCommand = () => {
  const found = assistantCommands.find((each) => each.id === "composer.focus");
  if (!found) throw new Error("No composer.focus command.");
  return found;
};

let root: Root | null = null;
let container: HTMLElement;

beforeEach(() => {
  pendingAllAgents = null;
  pendingMindAgents = null;
  pendingByMind = {};
  askedCalls.length = 0;
  useAskable.setState({
    byMind: {},
    noteByMind: {},
    connectedByMind: {},
    fallbackNoteByMind: {},
    noteAgentsKnown: false,
    runsHere: [],
    runsHereRead: false,
  });
  container = dom.createElement("div", {});
  dom.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container.remove();
});

// protects=finishing first-run setup never unmounts SetupPage into an AppShell fallback without useKeymap while Workspace is still loading (#1741); fails_when=first-run-setup disappears before Workspace is ready
test("SetupPage waits for Workspace to load before closing so Ctrl+J is never dropped in a Suspense gap", async () => {
  const finishSetup = vi.fn(async () => {
    useAppStore.setState({ setup: null });
  });
  useAppStore.setState({
    status: { kind: "ready" },
    setup: {
      from: "work",
      workOrder: ["research"],
      picksSent: true,
      step: "ai",
      work: [],
    },
    load: async () => undefined,
    finishSetup,
  });

  await act(async () => {
    root?.render(createElement(App));
  });
  await vi.waitFor(() => {
    expect(container.querySelector('[data-testid="setup-done"]')).not.toBeNull();
  });

  const doneButton = container.querySelector<HTMLButtonElement>('[data-testid="setup-done"]');
  await act(async () => {
    doneButton?.click();
  });

  // While Workspace's lazy bundle is still loading, SetupPage must stay up rather than
  // unmounting into an empty AppShell where useKeymap isn't mounted yet.
  expect(container.querySelector('[data-testid="first-run-setup"]')).not.toBeNull();
  expect(finishSetup).not.toHaveBeenCalled();

  workspaceGate.resolve();
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    expect(container.querySelector('[data-testid="mock-workspace"]')).not.toBeNull();
  });
  expect(container.querySelector('[data-testid="first-run-setup"]')).toBeNull();

  // Re-rendering App afterwards (e.g. an appearance change) keeps Workspace mounted without remounting.
  const mountsBefore = workspaceMounts;
  await act(async () => {
    useAppStore.setState({
      settings: { device: { motion: "reduced", appearance: "dark" } } as never,
    });
  });
  expect(workspaceMounts).toBe(mountsBefore);
});

// protects=Ctrl+J pressed while the Note's askable agents are still loading waits for them and asks instead of doing nothing (#1741); fails_when=composer.focus is disabled or no-ops while byMind[mindId] is pending
test("Ctrl+J waits and asks when connected AIs exist but the open Note's list is still loading", async () => {
  const layout: WindowLayout = {
    groups: [
      {
        id: "g1",
        tabs: [
          {
            id: "tab-1",
            item: { kind: "mind", mindId: "mind-1" },
            preview: false,
            pinned: false,
            place: null,
            opened: 0,
          },
        ],
        activeTabId: "tab-1",
        width: 1,
      },
    ],
    focusedGroupId: "g1",
    reopenable: 0,
    conversationId: null,
    assistant: DEFAULT_ASSISTANT,
  };
  useAppStore.setState({
    status: { kind: "ready" },
    layout,
    openSettings: vi.fn(),
  });
  // Global connected agents are loaded, but the open Note's own list is still pending.
  useAskable.setState({
    byMind: { "": [CHATGPT] },
  });
  const mindGate = deferred<AgentPairing[]>();
  pendingMindAgents = mindGate.promise;

  const cmd = focusCommand();
  expect(cmd.when?.({ selection: [], focus: null, surface: "mind" })).toBe(true);
  cmd.run({ selection: [], focus: null, surface: "mind" });

  mindGate.resolve([CHATGPT]);
  await vi.waitFor(() => {
    expect(askedCalls).toHaveLength(1);
  });
});

// protects=Ctrl+J pressed before connected AIs have answered at all waits instead of opening Settings as if none were connected (#1741); fails_when=noAiConnect runs while byMind[""] is still undefined
test("Ctrl+J waits for connected AIs before assuming none are connected", async () => {
  const openSettings = vi.fn();
  const layout: WindowLayout = {
    groups: [
      {
        id: "g1",
        tabs: [
          {
            id: "tab-1",
            item: { kind: "mind", mindId: "mind-1" },
            preview: false,
            pinned: false,
            place: null,
            opened: 0,
          },
        ],
        activeTabId: "tab-1",
        width: 1,
      },
    ],
    focusedGroupId: "g1",
    reopenable: 0,
    conversationId: null,
    assistant: DEFAULT_ASSISTANT,
  };
  useAppStore.setState({
    status: { kind: "ready" },
    layout,
    openSettings,
  });
  const allGate = deferred<AgentPairing[]>();
  const mindGate = deferred<AgentPairing[]>();
  pendingAllAgents = allGate.promise;
  pendingMindAgents = mindGate.promise;

  const cmd = focusCommand();
  expect(cmd.when?.({ selection: [], focus: null, surface: "mind" })).toBe(true);
  cmd.run({ selection: [], focus: null, surface: "mind" });
  expect(openSettings).not.toHaveBeenCalled();

  allGate.resolve([CHATGPT]);
  mindGate.resolve([CHATGPT]);
  await vi.waitFor(() => {
    expect(askedCalls).toHaveLength(1);
  });
  expect(openSettings).not.toHaveBeenCalled();
});

const twoNotes = (): WindowLayout => ({
  groups: [
    {
      id: "g1",
      tabs: ["1", "2"].map((n) => ({
        id: `tab-${n}`,
        item: { kind: "mind", mindId: `mind-${n}` },
        preview: false,
        pinned: false,
        place: null,
        opened: 0,
      })),
      activeTabId: "tab-1",
      width: 1,
    },
  ],
  focusedGroupId: "g1",
  reopenable: 0,
  conversationId: null,
  assistant: DEFAULT_ASSISTANT,
});

const showTab = (layout: WindowLayout, tabId: string) => {
  useAppStore.setState({
    layout: {
      ...layout,
      groups: layout.groups.map((group) => ({ ...group, activeTabId: tabId })),
    },
  });
};

test.each([false, true])(
  "a delayed Ask is cancelled when the User leaves the Note, return: %s",
  async (returns) => {
    const layout = twoNotes();
    const openSettings = vi.fn();
    useAppStore.setState({ status: { kind: "ready" }, layout, openSettings });
    useAskable.setState({ byMind: { "": [CHATGPT], "mind-2": [CHATGPT] } });
    const gate = deferred<AgentPairing[]>();
    pendingByMind["mind-1"] = gate.promise;
    const cmd = focusCommand();
    cmd.run({ selection: [], focus: null, surface: "mind" });
    showTab(layout, "tab-2");
    if (returns) showTab(layout, "tab-1");
    gate.resolve([CHATGPT]);
    await vi.waitFor(() => expect(useAskable.getState().byMind["mind-1"]).toEqual([CHATGPT]));
    expect(askedCalls).toEqual([]);
    expect(openSettings).not.toHaveBeenCalled();
  },
);

test("a newer Ask waits for the new Note while the first Note is still loading", async () => {
  const layout = twoNotes();
  const openSettings = vi.fn();
  useAppStore.setState({ status: { kind: "ready" }, layout, openSettings });
  useAskable.setState({ byMind: { "": [CHATGPT] } });
  const first = deferred<AgentPairing[]>();
  const second = deferred<AgentPairing[]>();
  pendingByMind = { "mind-1": first.promise, "mind-2": second.promise };
  const cmd = focusCommand();
  cmd.run({ selection: [], focus: null, surface: "mind" });
  showTab(layout, "tab-2");
  cmd.run({ selection: [], focus: null, surface: "mind" });
  second.resolve([CHATGPT]);
  await vi.waitFor(() => expect(askedCalls).toHaveLength(1));
  expect(askedCalls[0]).toMatchObject({ pairingId: CHATGPT.id, mindId: "mind-2" });
  first.resolve([CHATGPT]);
  await vi.waitFor(() => expect(useAskable.getState().byMind["mind-1"]).toEqual([CHATGPT]));
  expect(askedCalls).toHaveLength(1);
  expect(openSettings).not.toHaveBeenCalled();
});
