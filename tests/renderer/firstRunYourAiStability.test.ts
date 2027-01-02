import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  AgentClient,
  AgentSettings,
  Settings,
  TranscriptionServiceStatus,
} from "../../src/core/api";
import type { StepPlace } from "../../src/renderer/src/components/firstRun/SetupPanel";

/*
 * First run panel stability (#4316): the Your AI step is one SetupPanel from its first frame,
 * keeping Set up later and Back in the same DOM nodes as the list arrives so a press while loading
 * is never lost; Connect is not offered while loading (its place is kept), a quiet waiting line
 * appears only when loading takes longer than a moment, and the Meetings step also keeps one panel.
 */

const initialDocument = new DOMParser().parseFromString(
  "<html><head></head><body></body></html>",
  "text/html",
);
Object.assign(initialDocument, { oninput: null });
vi.stubGlobal("document", initialDocument);
vi.stubGlobal("window", initialDocument.defaultView);
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");

const CLAUDE_CODE: AgentClient = {
  id: "claude-code",
  name: "Claude Code",
  otherNames: [],
  chat: false,
  installed: true,
  setup: "file",
  skillPath: null,
  noteConversation: true,
  noteConversationReady: true,
};

const SONIOX: TranscriptionServiceStatus = {
  route: "soniox",
  name: "Soniox",
  recipient: { en: "Soniox", zh: "Soniox" },
  model: "stt-rt-v6",
  perHour: { currency: "USD", amount: 0.12 },
  perHourWithWords: null,
  region: null,
  dataUse: null,
  key: "own",
  providerId: null,
  hasKey: false,
  refused: false,
  liveSpeakers: true,
  keyUrl: "https://console.soniox.com",
  billingUrl: "https://console.soniox.com",
  server: null,
  keyOptional: false,
  keyChecked: true,
  languages: ["en", "zh"],
  missingLanguages: [],
  chooseAgain: false,
  wordsWaiting: false,
};

const EMPTY_AGENTS: AgentSettings = {
  enabled: false,
  paused: null,
  pairings: [],
  awaitingInstall: [],
  disconnectedNames: {},
  skills: [],
  skillsOutOfDate: [],
  shimsOutOfDate: [],
};

let root: Root | null = null;
let container: HTMLElement;
let YourAiStep: ComponentType<{ place: StepPlace }>;
let TranscriptionStep: ComponentType<{ place: StepPlace }>;
let useAppStore: typeof import("../../src/renderer/src/store").useAppStore;
let useServices: typeof import("../../src/renderer/src/transcriptionServices").useTranscriptionServices;

let pendingClients: Promise<AgentClient[]> | null = null;
let pendingAgents: Promise<AgentSettings> | null = null;
let pendingServices: Promise<{ revision: number; services: TranscriptionServiceStatus[] }> | null =
  null;
let servedClients: AgentClient[] = [CLAUDE_CODE];

const bridge = new Proxy(
  {
    on: () => () => undefined,
    listAgentClients: () => pendingClients ?? Promise.resolve(servedClients),
    getAgents: () => pendingAgents ?? Promise.resolve(EMPTY_AGENTS),
    getSecretStorage: () => Promise.resolve({ canSave: true, protection: "keychain" }),
    getClaudeCodeInstallAvailability: () =>
      Promise.resolve({ supported: true, installed: true, cliAgentPresent: true, directory: "" }),
    getClaudeCodeInstallState: () => Promise.resolve({ kind: "idle" }),
    listTranscriptionServices: () =>
      pendingServices ?? Promise.resolve({ revision: 1, services: [SONIOX] }),
  },
  {
    get: (each, name) =>
      name in each ? (each as Record<string, unknown>)[name as string] : () => Promise.resolve([]),
  },
);

async function loadFreshModules() {
  vi.resetModules();
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  Object.assign(document, { oninput: null });
  const window = document.defaultView;
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  Object.assign(window.HTMLElement.prototype, { scrollIntoView: () => undefined });
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLSelectElement: window.HTMLSelectElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (run: () => void) => {
      run();
      return 0;
    },
    cancelAnimationFrame: () => undefined,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
  const aiPath = "../../src/renderer/src/components/firstRun/YourAiStep.tsx";
  const meetingsPath = "../../src/renderer/src/components/firstRun/TranscriptionStep.tsx";
  ({ YourAiStep } = await import(aiPath));
  ({ TranscriptionStep } = await import(meetingsPath));
  ({ useAppStore } = await import("../../src/renderer/src/store"));
  ({ useTranscriptionServices: useServices } = await import(
    "../../src/renderer/src/transcriptionServices"
  ));
  useServices.setState({ services: null, revision: 0 });
}

beforeEach(async () => {
  servedClients = [CLAUDE_CODE];
  pendingClients = null;
  pendingAgents = null;
  pendingServices = null;
  await loadFreshModules();
});

afterEach(async () => {
  vi.useRealTimers();
  await act(() => root?.unmount());
  root = null;
  container.remove();
  vi.unstubAllGlobals();
});

function setLanguage(language: "en" | "zh-CN") {
  useAppStore.setState({
    settings: { language, device: { transcriptionRoute: null } } as unknown as Settings,
    embedding: { localOnly: false } as never,
  } as never);
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function makePlace(at = 1) {
  const next = vi.fn();
  const back = vi.fn();
  const place: StepPlace = { steps: ["work", "ai", "meetings"], at, next, back };
  return { place, next, back };
}

describe.each(["en", "zh-CN"] as const)("Your AI first-run panel stability (%s)", (language) => {
  // protects=a press on Set up later started while the Your AI list is loading is never lost when the list resolves mid-press, across 20 runs with 0, 50 and 500 ms delays (#4316); fails_when=YourAiStep unmounts its loading SetupPanel and mounts FoundList's SetupPanel so the pressed button detaches before release
  test("pressing Set up later while loading survives list resolution across 20 runs (0, 50, 500 ms)", async () => {
    const delays = [0, 50, 500] as const;
    for (let i = 0; i < 20; i++) {
      await act(() => root?.unmount());
      container.remove();
      vi.useFakeTimers();
      const delay = delays[i % delays.length] ?? 0;
      const clientsDeferred = Promise.withResolvers<AgentClient[]>();
      pendingClients = clientsDeferred.promise;
      pendingAgents = Promise.resolve(EMPTY_AGENTS);
      await loadFreshModules();
      setLanguage(language);
      const { place, next } = makePlace(1);

      await act(async () => {
        root?.render(createElement(YourAiStep, { place }));
      });
      const panelBefore = byTestId("setup-panel");
      const skipBefore = byTestId("setup-skip");
      const backBefore = byTestId("setup-back");
      expect(panelBefore).not.toBeNull();
      expect(skipBefore).not.toBeNull();
      expect(backBefore).not.toBeNull();
      // Connect is not offered while loading.
      expect(byTestId("setup-connect")).toBeNull();

      // Pointer presses down on Set up later while the list is still loading.
      await act(async () => {
        skipBefore?.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
      });
      if (delay > 0) {
        await act(async () => {
          vi.advanceTimersByTime(delay);
        });
      }
      // The list arrives mid-press (between pointerdown and release).
      await act(async () => {
        clientsDeferred.resolve(servedClients);
        await Promise.resolve();
      });

      // The exact same panel and foot button nodes stay mounted, so release fires click.
      expect(byTestId("setup-panel")).toBe(panelBefore);
      expect(byTestId("setup-skip")).toBe(skipBefore);
      expect(byTestId("setup-back")).toBe(backBefore);
      expect(skipBefore?.isConnected).toBe(true);
      if (skipBefore?.isConnected) {
        await act(async () => {
          skipBefore.dispatchEvent(new window.Event("click", { bubbles: true }));
        });
      }
      expect(next, `run ${i + 1} (${delay} ms)`).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    }
  });

  // protects=a quiet waiting line appears only after a moment while Your AI loads, Connect is absent until apps arrive, and the first found app takes focus once loaded without rebuilding the panel (#4316); fails_when=waiting text flashes on instant load, Connect appears early, or the panel rebuilds
  test("quiet waiting line appears only after a moment and Connect stays absent until loaded", async () => {
    vi.useFakeTimers();
    const clientsDeferred = Promise.withResolvers<AgentClient[]>();
    pendingClients = clientsDeferred.promise;
    setLanguage(language);
    const { place } = makePlace(1);

    await act(async () => {
      root?.render(createElement(YourAiStep, { place }));
    });
    const panelBefore = byTestId("setup-panel");
    expect(byTestId("setup-connect")).toBeNull();
    expect(byTestId("setup-ai-loading")).toBeNull();
    expect(panelBefore?.querySelector("#setup-title + p")).not.toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    const waiting = byTestId("setup-ai-loading");
    expect(waiting?.textContent).toBe(
      language === "zh-CN"
        ? "正在查找这台电脑上的 AI 应用…"
        : "Looking for AI apps on this computer…",
    );

    await act(async () => {
      clientsDeferred.resolve(servedClients);
      await Promise.resolve();
    });
    expect(byTestId("setup-panel")).toBe(panelBefore);
    expect(byTestId("setup-ai-loading")).toBeNull();
    expect(byTestId("setup-connect")).not.toBeNull();
    expect(byTestId("setup-app-tick")).not.toBeNull();
  });

  // protects=ConnectSpacer holds Connect's room only while loading, and drops once zero apps are found so Set up later sits flush at the right edge; fails_when=ConnectSpacer stays rendered after loading finishes with no found apps
  test("Set up later stands at the right edge when no apps are found, keeping ConnectSpacer only while loading", async () => {
    const clientsDeferred = Promise.withResolvers<AgentClient[]>();
    pendingClients = clientsDeferred.promise;
    servedClients = [];
    setLanguage(language);
    const { place } = makePlace(1);

    await act(async () => {
      root?.render(createElement(YourAiStep, { place }));
    });
    const foot = byTestId("setup-foot");
    expect(foot?.querySelector(".invisible")).not.toBeNull();
    expect(byTestId("setup-skip")?.className).not.toContain("-mr-2.5");

    await act(async () => {
      clientsDeferred.resolve([]);
      await Promise.resolve();
    });
    expect(byTestId("setup-connect")).toBeNull();
    expect(foot?.querySelector(".invisible")).toBeNull();
    expect(byTestId("setup-skip")?.className).toContain("-mr-2.5");
  });

  // protects=the Meetings first-run step keeps one SetupPanel and its foot buttons mounted while transcription services load (#4316); fails_when=loading to ready rebuilds SetupPanel or detaches foot buttons
  test("Meetings step keeps one SetupPanel and foot buttons while transcription services load", async () => {
    const servicesDeferred = Promise.withResolvers<{
      revision: number;
      services: TranscriptionServiceStatus[];
    }>();
    pendingServices = servicesDeferred.promise;
    setLanguage(language);
    const { place } = makePlace(2);

    await act(async () => {
      root?.render(createElement(TranscriptionStep, { place }));
    });
    const panelBefore = byTestId("setup-panel");
    const backBefore = byTestId("setup-back");
    const nextBefore = byTestId("setup-next");
    expect(byTestId("setup-cloud-slot")).not.toBeNull();

    await act(async () => {
      servicesDeferred.resolve({ revision: 1, services: [SONIOX] });
      await Promise.resolve();
    });
    expect(byTestId("setup-panel")).toBe(panelBefore);
    expect(byTestId("setup-back")).toBe(backBefore);
    expect(byTestId("setup-next")).toBe(nextBefore);
    expect(byTestId("setup-cloud")).not.toBeNull();
  });
});
