import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPairing, Meeting, MeetingSummary } from "../../src/core/api";
import { agentsAdapter } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const storeState = vi.hoisted(() => ({
  chatReadiness: { ready: false, reason: "no-provider" } as
    | { ready: true }
    | { ready: false; reason: "no-provider" },
  meetingSummaryRoute: null as string | null,
  meetingNotesAgentId: null as string | null,
  meetingCallHelpAgentId: null as string | null,
  minds: [] as { id: string; title: string; folderId: string | null }[],
}));

let activeCore: ReturnType<typeof startCore> | null = null;
const coreProxy = new Proxy(
  {},
  {
    get: (_target, prop: string) => {
      if (prop === "on") return () => () => undefined;
      if (prop === "listConversations") return async () => [];
      if (prop === "listChatProviders") return async () => [];
      if (prop === "ownAiRunsHere") return async () => ["claude-code", "codex"];
      if (prop === "claudeCodeInstallAvailability")
        return async () => ({ supported: false, cliAgentPresent: false });
      if (prop === "getAgents")
        return async () =>
          activeCore ? activeCore.getAgents() : { enabled: false, pairings: [], tickedOnly: [] };
      if (prop === "listAgentsToAsk")
        return async (mindId: string | null, documentId?: string) =>
          activeCore ? activeCore.listAgentsToAsk(mindId, documentId) : [];
      if (prop === "listNoteAgents")
        return async (mindId: string | null) =>
          activeCore ? activeCore.listNoteAgents(mindId) : [];
      return async () => undefined;
    },
  },
);

const dom = new DOMParser().parseFromString("<html><head></head><body></body></html>", "text/html");
Object.assign(globalThis, {
  document: dom,
  window: Object.assign(dom.defaultView, {
    incarnamind: coreProxy,
    incarnamindFiles: coreProxy,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  }),
  HTMLElement: dom.defaultView.HTMLElement,
  HTMLSelectElement: dom.defaultView.HTMLSelectElement,
  Element: dom.defaultView.Element,
  Event: dom.defaultView.Event,
  Node: dom.defaultView.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
});

vi.mock("../../src/renderer/src/store", async () => {
  const actual = await vi.importActual<typeof import("../../src/renderer/src/store")>(
    "../../src/renderer/src/store",
  );
  const useAppStore = Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({
        language: "en",
        examples: { mindId: "example-1" },
        settings: {
          device: {
            language: "en",
            meetingPanel: true,
            meetingPanelHidden: false,
            meetingHelpKeys: {},
            meetingSummaryRoute: storeState.meetingSummaryRoute,
            meetingNotesAgentId: storeState.meetingNotesAgentId,
            meetingCallHelpAgentId: storeState.meetingCallHelpAgentId,
            gettingStarted: {
              started: true,
              hidden: false,
              seen: false,
              askedOwn: false,
              exported: false,
            },
          },
          user: { chatModel: null, callHelpModel: "answers" },
        },
        chatReadiness: storeState.chatReadiness,
        minds: storeState.minds,
        library: { groups: [] },
        layout: {
          groups: [],
          focusedGroupId: "",
          assistant: { open: false, size: 320, revealed: false },
        },
        updateSettings: vi.fn(async () => undefined),
        openSettings: vi.fn(),
        reportError: vi.fn(),
      }),
    {
      getState: () => ({
        language: "en",
        chatReadiness: storeState.chatReadiness,
        minds: storeState.minds,
        reportError: vi.fn(),
        openSettings: vi.fn(),
        updateSettings: vi.fn(async () => undefined),
      }),
      subscribe: actual.useAppStore.subscribe,
    },
  );
  return { ...actual, useAppStore };
});

vi.mock("../../src/renderer/src/claudeCodeInstall", () => ({
  installClaudeCodeFromEntry: vi.fn(),
  useClaudeCodeInstallAvailability: () => ({ supported: false, cliAgentPresent: false }),
}));

vi.mock("../../src/renderer/src/agentNote", () => ({
  useAgentPairings: () => [],
  useDisconnectedAgentNames: () => ({}),
}));

vi.mock("../../src/renderer/src/modelNames", () => ({
  useModelNames: () => (modelId: string) => ({ name: modelId, id: modelId }),
}));

vi.mock("../../src/renderer/src/callHelpOffer", () => ({
  loadCallHelpOffer: () => undefined,
  useCallHelpOffer: () => null,
}));

vi.mock("../../src/renderer/src/modelInUse", () => ({
  useModelInUse: () => null,
}));

let askYourAi: typeof import("../../src/renderer/src/askYourAi");
let askYourAiStore: typeof import("../../src/renderer/src/askYourAiStore");
let useAskPillShown: () => boolean;
let ChatReadinessNotice: ComponentType<{ mindId: string }>;
let CheckNotReady: ComponentType<{
  mindId: string;
  readiness: { ready: false; reason: "no-provider" };
}>;
let HelpSettings: ComponentType;
let MeetingSummarySetting: ComponentType;
let MeetingAgentNotes: ComponentType<{ meeting: Meeting; agentId: string }>;
let MeetingSummaryProblem: ComponentType<{ meeting: Meeting; summary: MeetingSummary }>;
let root: Root | null = null;
let container: HTMLElement;

beforeAll(async () => {
  askYourAi = await import("../../src/renderer/src/askYourAi");
  askYourAiStore = await import("../../src/renderer/src/askYourAiStore");
  useAskPillShown = (await import("../../src/renderer/src/quietAssistant")).useAskPillShown;
  ChatReadinessNotice = (
    await import("../../src/renderer/src/components/providers/ChatReadinessNotice")
  ).ChatReadinessNotice;
  CheckNotReady = (await import("../../src/renderer/src/editor/CheckNotReady")).CheckNotReady;
  HelpSettings = (await import("../../src/renderer/src/components/meetings/HelpSettings"))
    .HelpSettings;
  MeetingSummarySetting = (
    await import("../../src/renderer/src/components/meetings/MeetingSummarySetting")
  ).MeetingSummarySetting;
  MeetingAgentNotes = (await import("../../src/renderer/src/components/meetings/MeetingAgentNotes"))
    .MeetingAgentNotes;
  MeetingSummaryProblem = (
    await import("../../src/renderer/src/components/meetings/MeetingSummaryProblem")
  ).MeetingSummaryProblem;
});

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  storeState.chatReadiness = { ready: false, reason: "no-provider" };
  storeState.meetingSummaryRoute = null;
  storeState.meetingNotesAgentId = null;
  storeState.meetingCallHelpAgentId = null;
  storeState.minds = [];
  askYourAiStore.useAskable.setState({
    byMind: {},
    noteByMind: {},
    connectedByMind: {},
    fallbackNoteByMind: {},
    noteAgentsKnown: false,
    runsHere: ["claude-code", "codex"],
    runsHereRead: true,
  });
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container.remove();
  activeCore?.close();
  activeCore = null;
});

function pairing(id: string, client: string): AgentPairing {
  return {
    id,
    name: client,
    client,
    folderIds: ["all"],
    propose: true,
    createdAt: "2026-12-08T00:00:00.000Z",
    lastUsedAt: null,
  };
}

function render(node: ReturnType<typeof createElement>) {
  act(() => {
    root?.render(node);
  });
}

async function seedCoreState(
  kind: "none" | "ticked-only" | "outside-only" | "both" | "outside-off",
) {
  const dataDir = await createTempDataFolder();
  const ownAi = {
    choosesModes: (c: string) => c === "claude-code",
    installed: async () => true,
    preflightFresh: async () => true,
    status: async () => ({ kind: "ready" as const }),
    run: async () => ({ kind: "finished" as const, reply: "ok" }),
    purge: async () => true,
  };
  const core = startCore(dataDir, { agents: await agentsAdapter(dataDir), ownAi: ownAi as never });
  activeCore = core;
  const mind = await core.createMind({ title: "Board call" });
  storeState.minds = [{ id: mind.id, title: mind.title, folderId: mind.folderId }];
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "transcript.md", "Speaker 1: Launch is Friday.\n"),
  ]);
  const docId = doc?.id ?? "";

  let tickedId: string | null = null;
  let outsideId: string | null = null;
  if (kind === "none") {
    await core.setAgentsEnabled(false);
  } else if (kind === "ticked-only") {
    await core.setAgentsEnabled(false);
    await core.setOwnAiProgram("claude-code", true);
    tickedId = (await core.listNoteAgents(null))[0]?.id ?? null;
  } else if (kind === "outside-only") {
    await core.setAgentsEnabled(true);
    outsideId = (await core.connectAgent({ name: "Codex", client: "codex", folderIds: ["all"] }))
      .pairing.id;
  } else if (kind === "both") {
    await core.setAgentsEnabled(true);
    outsideId = (await core.connectAgent({ name: "Codex", client: "codex", folderIds: ["all"] }))
      .pairing.id;
    await core.setOwnAiProgram("claude-code", true);
    tickedId = (await core.listNoteAgents(null))[0]?.id ?? null;
  } else {
    await core.setAgentsEnabled(true);
    outsideId = (
      await core.connectAgent({ name: "Claude Code", client: "claude-code", folderIds: ["all"] })
    ).pairing.id;
    await core.setAgentsEnabled(false);
  }

  const allExt = await core.listAgentsToAsk(null);
  const mindExt = await core.listAgentsToAsk(mind.id);
  const docExt = await core.listAgentsToAsk(mind.id, docId);
  const allHosted = await core.listNoteAgents(null);
  const mindHosted = await core.listNoteAgents(mind.id);

  askYourAiStore.putAgents("", allExt);
  askYourAiStore.putAgents(mind.id, mindExt);
  askYourAiStore.putAgents(`${mind.id}/${docId}`, docExt);
  askYourAiStore.putNoteAgents("", allHosted);
  askYourAiStore.putNoteAgents(mind.id, mindHosted);

  const meeting: Meeting = {
    id: "meeting-1",
    mindId: mind.id,
    kind: "meeting",
    status: "stopped",
    pausedBy: null,
    systemAudio: true,
    sources: { system: "off", microphone: "off" },
    recordedMs: 60_000,
    recordingSince: null,
    gaps: [],
    startedAt: "2026-12-08T10:00:00.000Z",
    stoppedAt: "2026-12-08T10:30:00.000Z",
    audio: { kept: false, expiresAt: null, deletedAt: null, keptUntilDeleted: false },
    saveError: null,
    transcript: {
      state: "saved",
      documentId: docId,
      lines: 4,
      partials: [],
      model: null,
      cloud: null,
      fellBack: null,
      savedPath: null,
      separating: false,
      problem: null,
    },
    health: { realTimeFactor: null, measuredMs: 0, keepsUp: null, events: [] },
    microphonePausedAtMs: null,
    help: null,
    helps: [],
    helpTemplate: null,
    fill: null,
    createdAt: "2026-12-08T10:00:00.000Z",
    updatedAt: "2026-12-08T10:30:00.000Z",
  };
  return { mindId: mind.id, docId, meeting, tickedId, outsideId, allExt, allHosted };
}

describe("mergeConnectedAgents", () => {
  it("includes hosted-only pairings turned on from Settings › AI when no external MCP pairing exists", () => {
    const hosted = [pairing("hosted-1", "claude-code")];
    expect(askYourAi.mergeConnectedAgents([], hosted)).toEqual(hosted);
  });

  it("keeps external pairings when no hosted pairing exists", () => {
    const external = [pairing("ext-1", "cursor")];
    expect(askYourAi.mergeConnectedAgents(external, [])).toEqual(external);
  });

  it("puts hosted pairings first and deduplicates shared pairing ids", () => {
    const shared = pairing("p-1", "claude-code");
    const externalOnly = pairing("p-2", "cursor");
    expect(askYourAi.mergeConnectedAgents([shared, externalOnly], [shared])).toEqual([
      shared,
      externalOnly,
    ]);
  });
});

describe("seven AI readers: merged read for non-meeting surfaces, outside-only for meetings (#4239)", () => {
  it("baseline with no AI connected: non-meeting readers show Ask pill, readiness notice, and Connect your AI", async () => {
    const { mindId } = await seedCoreState("none");
    storeState.chatReadiness = { ready: true };
    let pillShown: boolean | null = null;
    const PillProbe = () => {
      pillShown = useAskPillShown();
      return null;
    };
    Object.assign(window, { location: { search: "?testAssistantPanel=1" } });
    try {
      render(createElement(PillProbe));
      expect(pillShown).toBe(true);
    } finally {
      Object.assign(window, { location: { search: "" } });
    }

    storeState.chatReadiness = { ready: false, reason: "no-provider" };
    render(createElement(ChatReadinessNotice, { mindId }));
    expect(container.querySelector('[data-testid="chat-readiness"]')).not.toBeNull();

    render(
      createElement(CheckNotReady, {
        mindId,
        readiness: { ready: false, reason: "no-provider" },
      }),
    );
    expect(container.querySelector('[data-testid="checks-connect-ai"]')).not.toBeNull();
  });

  const cases = [
    { kind: "ticked-only" as const, nonMeetingSeesAi: true, meetingOffersCodex: false },
    { kind: "outside-only" as const, nonMeetingSeesAi: true, meetingOffersCodex: true },
    { kind: "both" as const, nonMeetingSeesAi: true, meetingOffersCodex: true },
    { kind: "outside-off" as const, nonMeetingSeesAi: true, meetingOffersCodex: false },
  ];

  for (const scenario of cases) {
    it(`state=${scenario.kind}: non-meeting readers follow merged list; meeting readers stay outside-only`, async () => {
      const { mindId, meeting, tickedId, outsideId } = await seedCoreState(scenario.kind);

      // 1. quietAssistant (useAskPillShown): with a chat model ready and the test panel switch on,
      // hides floating Ask pill when any merged AI exists.
      storeState.chatReadiness = { ready: true };
      let pillShown: boolean | null = null;
      const PillProbe = () => {
        pillShown = useAskPillShown();
        return null;
      };
      Object.assign(window, { location: { search: "?testAssistantPanel=1" } });
      try {
        render(createElement(PillProbe));
        expect(pillShown).toBe(!scenario.nonMeetingSeesAi);
      } finally {
        Object.assign(window, { location: { search: "" } });
      }

      // 2. ChatReadinessNotice: hides stale setup notice when any merged AI exists.
      storeState.chatReadiness = { ready: false, reason: "no-provider" };
      render(createElement(ChatReadinessNotice, { mindId }));
      expect(container.querySelector('[data-testid="chat-readiness"]')).toBeNull();

      // 3. CheckNotReady: offers Ask agent (merged list) instead of Connect your AI.
      render(
        createElement(CheckNotReady, {
          mindId,
          readiness: { ready: false, reason: "no-provider" },
        }),
      );
      expect(container.querySelector('[data-testid="checks-ask-agent"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="checks-connect-ai"]')).toBeNull();

      // 4. HelpSettings: outside-only — ticked-only and outside-off show no-AI, outside/both offer only Codex.
      render(createElement(HelpSettings));
      if (scenario.meetingOffersCodex) {
        const route = container.querySelector('[data-testid="call-help-agent-route"]');
        expect(route).not.toBeNull();
        expect(route?.textContent).toContain("Codex");
        expect(route?.textContent).not.toContain("Claude Code");
      } else {
        expect(container.querySelector('[data-testid="call-help-agent-no-ai"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="call-help-agent-route"]')).toBeNull();
      }

      // 5. MeetingSummarySetting: outside-only — ticked-only and outside-off show connect-ai, outside/both offer only Codex.
      render(createElement(MeetingSummarySetting));
      if (scenario.meetingOffersCodex) {
        const route = container.querySelector('[data-testid="meeting-summary-route"]');
        expect(route).not.toBeNull();
        expect(route?.textContent).toContain("Codex");
        expect(route?.textContent).not.toContain("Claude Code");
      } else {
        expect(
          container.querySelector('[data-testid="meeting-summary-connect-ai"]'),
        ).not.toBeNull();
        expect(container.querySelector('[data-testid="meeting-summary-route"]')).toBeNull();
      }

      // 6. MeetingAgentNotes: outside-only — ticked/outside-off AI is unavailable; outside Codex is ready.
      const checkAgentId = scenario.meetingOffersCodex ? outsideId : (tickedId ?? outsideId);
      expect(checkAgentId).toBeTruthy();
      render(createElement(MeetingAgentNotes, { meeting, agentId: checkAgentId as string }));
      if (scenario.meetingOffersCodex) {
        expect(container.querySelector('[data-testid="meeting-agent-notes"]')).not.toBeNull();
      } else {
        expect(container.querySelector('[data-testid="meeting-agent-unavailable"]')).not.toBeNull();
      }
      if (scenario.kind === "both" && tickedId) {
        render(createElement(MeetingAgentNotes, { meeting, agentId: tickedId }));
        expect(container.querySelector('[data-testid="meeting-agent-unavailable"]')).not.toBeNull();
      }

      // 7. MeetingSummaryProblem: outside-only — ticked/outside-off shows share-folder fix; outside Codex offers Try again.
      storeState.meetingNotesAgentId = checkAgentId;
      storeState.meetingSummaryRoute = checkAgentId;
      const failedSummary: MeetingSummary = {
        state: "failed",
        text: "",
        throughMs: 60_000,
        retryAgentId: checkAgentId as string,
      };
      render(createElement(MeetingSummaryProblem, { meeting, summary: failedSummary }));
      const problem = container.querySelector('[data-testid="meeting-summary-problem"]');
      expect(problem).not.toBeNull();
      if (scenario.meetingOffersCodex) {
        expect(problem?.textContent).toContain("Try again");
      } else {
        expect(problem?.textContent).not.toContain("Try again");
      }
    });
  }
});
