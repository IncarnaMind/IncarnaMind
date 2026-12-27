import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentClient, AgentSettings, ItemVersionList } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";

const mocks = vi.hoisted(() => ({
  openMind: vi.fn(),
  closeMind: vi.fn(),
  listVersions: vi.fn(),
  reportError: vi.fn(),
  logError: vi.fn(),
}));

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><body></body></html>",
  "text/html",
);
const win = dom.defaultView as unknown as Window & typeof globalThis;
const bridge = new Proxy(
  {
    on: () => () => undefined,
    openMind: (...args: unknown[]) => mocks.openMind(...args),
    closeMind: (...args: unknown[]) => mocks.closeMind(...args),
    listVersions: (...args: unknown[]) => mocks.listVersions(...args),
    getAgents: async () => null,
    listAgentClients: async () => [],
    getSecretStorage: async () => ({ available: true, backend: "keychain" }),
    getClaudeCodeInstallAvailability: async () => ({ available: false }),
    listChatProviders: async () => [],
    listChatModels: async () => [],
    getSettings: async () => null,
  },
  {
    get: (target, name: string) =>
      name in target ? target[name as keyof typeof target] : () => Promise.resolve(undefined),
  },
);
Object.assign(win, {
  incarnamind: bridge,
  incarnamindFiles: { logError: (...args: unknown[]) => mocks.logError(...args) },
});
for (const [name, value] of Object.entries({
  window: win,
  document: dom,
  HTMLElement: win.HTMLElement,
  Element: win.Element,
  Node: win.Node,
  Event: win.Event,
  MouseEvent: win.MouseEvent,
  KeyboardEvent: win.KeyboardEvent,
  navigator: { languages: ["en-US"], userAgent: "node", platform: "MacIntel" },
  requestAnimationFrame: (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  },
  cancelAnimationFrame: () => {},
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  getComputedStyle: () => ({ opacity: "1", visibility: "visible" }),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  vi.stubGlobal(name, value);
}
Object.assign(win, { reportError: () => {} });
const origMatches = win.HTMLElement.prototype.matches;
Object.assign(win.HTMLElement.prototype, {
  showPopover() {},
  hidePopover() {},
  matches(this: HTMLElement, selector: string) {
    if (selector === ":popover-open") return false;
    return origMatches.call(this, selector);
  },
});

vi.mock("../../src/renderer/src/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/renderer/src/i18n")>();
  return {
    ...actual,
    useLanguage: () => "en",
    languageNow: () => "en",
    useT: () => (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params),
  };
});

const { MindNotice } = await import("../../src/renderer/src/components/MindNotice");
const { MindOpenProblem, useMindDocument } = await import(
  "../../src/renderer/src/components/MindOpenState"
);
const { VersionListPopover } = await import(
  "../../src/renderer/src/components/versions/VersionListPopover"
);
const { VersionChip } = await import("../../src/renderer/src/components/versions/VersionChip");
const { YourAiSection } = await import("../../src/renderer/src/components/agents/YourAiSection");
const { useNotices } = await import("../../src/renderer/src/notices");
const { useAppStore } = await import("../../src/renderer/src/store");

describe("UI refusal fixes (Items 5, 6, 7)", () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    vi.clearAllMocks();
    useNotices.setState({ errors: [], confirmation: null });
    mocks.closeMind.mockResolvedValue(undefined);
    container = dom.createElement("div", {});
    dom.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  test("Item 5: MindEditor shows a ViewerMessage problem with Try again when openMind fails", async () => {
    const noop = () => undefined;
    function Host({ mindId }: { mindId: string }) {
      const { opened, openError, retry } = useMindDocument(mindId, undefined, noop);
      if (openError !== null) return createElement(MindOpenProblem, { error: openError, retry });
      if (!opened) return null;
      if (!opened.copy.doc) return createElement(MindNotice, { kind: "update" });
      return createElement("div", { "data-testid": "opened-doc" });
    }
    mocks.openMind.mockRejectedValueOnce(new Error("database is locked"));
    await act(async () => {
      root.render(createElement(Host, { mindId: "mind-fail-open" }));
    });
    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="viewer-problem"]')).not.toBeNull();
    });
    const retry = container.querySelector<HTMLButtonElement>('[data-testid="viewer-retry"]');
    expect(retry).not.toBeNull();
    expect(container.textContent).not.toContain("database is locked");

    mocks.openMind.mockResolvedValueOnce({ state: new Uint8Array(), access: "update-required" });
    await act(async () => {
      retry?.click();
    });
    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="mind-notice-update"]')).not.toBeNull();
    });
  });

  test("Item 6: VersionChip shows a problem with Try again inside the popover when reload fails", async () => {
    const list: ItemVersionList = {
      target: { kind: "mind", id: "mind-ver" },
      storeKind: "mind",
      numbered: true,
      readOnlyHistory: false,
      versions: [
        {
          id: "v-1",
          number: 1,
          name: null,
          createdAt: "2026-12-06T12:00:00.000Z",
          current: true,
          autosave: false,
          canPutBack: false,
          canCompare: false,
          canRename: false,
          actor: { kind: "user" },
          check: null,
        },
      ],
    };
    mocks.listVersions.mockResolvedValueOnce(list);
    await act(async () => {
      root.render(
        createElement(VersionChip, { tabId: "tab-v", target: { kind: "mind", id: "mind-ver" } }),
      );
    });
    const chip = container.querySelector<HTMLButtonElement>('[data-testid="version-chip"]');
    expect(chip).not.toBeNull();

    mocks.listVersions.mockRejectedValueOnce(new Error("database or disk is full"));
    await act(async () => {
      chip?.click();
    });
    await vi.waitFor(() => {
      expect(dom.querySelector('[data-testid="version-list-problem"]')).not.toBeNull();
    });
    expect(dom.querySelector('[data-testid="version-list-problem"]')?.textContent).not.toContain(
      "database or disk is full",
    );
    expect(VersionListPopover).toBeDefined();
  });

  test("Item 7: YourAiSection shows agents-list-failed on Refresh failure even when a local program was already found", async () => {
    useAppStore.setState({ chatReadiness: { ready: false, reason: "no-provider" } } as never);
    const settings: AgentSettings = {
      enabled: true,
      paused: null,
      pairings: [],
      skills: [],
      skillsOutOfDate: [],
      awaitingInstall: [],
      shimsOutOfDate: [],
    };
    const foundClient: AgentClient = {
      id: "claude-code",
      name: "Claude Code",
      otherNames: [],
      chat: false,
      installed: true,
      setup: "command",
      skillPath: null,
      noteConversation: true,
      noteConversationReady: true,
    };
    const retry = vi.fn();
    await act(async () => {
      root.render(
        createElement(YourAiSection, {
          settings,
          failed: false,
          clients: [foundClient],
          clientsFailed: true,
          switchShown: false,
          setSettings: vi.fn(),
          retry,
          refreshClients: vi.fn(),
        }),
      );
    });
    expect(container.querySelector('[data-testid="agents-list-failed"]')).not.toBeNull();
  });
});
