/**
 * Renderer tests for the short hosted-agents ConsentDialog and unified connect wording (#4850).
 */
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type AgentPairing,
  ALL_SHARED_ID,
  type ConsentRequest,
  type FileWriteRequest,
} from "../../src/core/api";

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;
let mockPairings: AgentPairing[] = [];
let mockRequests: ConsentRequest[] = [];
const responded: { id: string; accepted: boolean }[] = [];
let mockFileWrites: FileWriteRequest[] = [];
let rejectConsent = false;
const consentListeners: { requested?: (request: ConsentRequest) => void } = {};

beforeAll(async () => {
  const document = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  const bridge = new Proxy(
    {
      on: (name: string, listener: (request: ConsentRequest) => void) => {
        if (name === "consent.requested") consentListeners.requested = listener;
        return () => undefined;
      },
      listConsentRequests: async () => mockRequests,
      getAgents: async () => ({
        enabled: true,
        pairings: mockPairings,
        hostedEnabled: [],
        checksOnly: [],
      }),
      respondToConsent: async (id: string, accepted: boolean) => {
        if (rejectConsent) throw new Error("ENOSPC: disk full");
        responded.push({ id, accepted });
      },
      listFileWriteRequests: async () => mockFileWrites,
      respondToFileWrite: async (id: string, accepted: boolean) => {
        responded.push({ id, accepted });
      },
    },
    {
      get: (target, name) =>
        name in target
          ? (target as Record<string, unknown>)[name as string]
          : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  window.Element.prototype.getBoundingClientRect = () =>
    ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }) as DOMRect;
  Object.assign(window.HTMLElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    },
    cancelAnimationFrame: () => undefined,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: () => ({}),
    CSS: { escape: (value: string) => value },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language: "en" }, consentQueue: [] } as never);
});

afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  mockPairings = [];
  mockRequests = [];
  mockFileWrites = [];
  rejectConsent = false;
  responded.length = 0;
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language: "en" }, consentQueue: [] } as never);
});

async function renderConsent(request: ConsentRequest, language: "en" | "zh-CN" = "en") {
  mockRequests = [request];
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { ConsentDialog } = await import("../../src/renderer/src/components/ConsentDialog");
  useAppStore.setState({ settings: { language } } as never);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(ConsentDialog));
  });
  await act(async () => {
    await Promise.resolve();
  });
  return container;
}

/** The `detail`th click of a multi-click, as a browser counts them. */
async function clickOn(el: HTMLElement, testId: string, detail: number) {
  const event = Object.assign(new window.Event("click", { bubbles: true, cancelable: true }), {
    detail,
  });
  await act(async () => {
    el.querySelector(`[data-testid="${testId}"]`)?.dispatchEvent(event);
  });
}

describe("short hosted-agents ConsentDialog (#4850)", () => {
  it("shows one sentence with Details closed by default for hosted-agents, keeping full list under Details", async () => {
    mockPairings = [
      {
        id: "p-agy",
        name: "Antigravity",
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
        propose: true,
        lastUsedAt: null,
        createdAt: "2026-12-21T00:00:00.000Z",
      },
    ];
    const request: ConsentRequest = {
      requestId: "req-1",
      flow: {
        id: "hosted-agents",
        service: { id: "agent:p-agy", name: "Antigravity", agentClient: "antigravity" },
        sends: ["scoped-passages", "scoped-minds", "note-requests", "selection", "own-ai-context"],
      },
      newKinds: ["scoped-passages", "scoped-minds", "note-requests", "selection", "own-ai-context"],
    };

    const el = await renderConsent(request, "en");
    const line = el.querySelector('[data-testid="consent-hosted-line"]');
    expect(line?.textContent).toContain(
      "What you ask and what it reads go to the AI model Antigravity uses.",
    );
    const details = el.querySelector(
      '[data-testid="consent-details"]',
    ) as HTMLDetailsElement | null;
    expect(details).not.toBeNull();
    expect(details?.hasAttribute("open")).toBe(false);
    expect(details?.textContent).toContain("~/.gemini");
    expect(el.querySelector('[data-testid="consent-decline"]')?.textContent).toBe("Don’t allow");
    expect(el.querySelector('[data-testid="consent-allow"]')?.textContent).toBe("Allow");
  });

  it("puts the focus back on Don’t allow when another service asks in the same dialog (#5175)", async () => {
    const asks = (requestId: string, name: string): ConsentRequest => ({
      requestId,
      flow: { id: "find-sources", service: { id: name, name }, sends: ["queries"] },
      newKinds: ["queries"],
    });
    const el = await renderConsent(asks("req-arxiv", "arXiv"));
    const focused: (string | undefined)[] = [];
    const focus = vi.spyOn(window.HTMLElement.prototype, "focus").mockImplementation(function (
      this: HTMLElement,
    ) {
      focused.push(this.dataset.testid);
    });
    await act(async () => consentListeners.requested?.(asks("req-pubmed", "PubMed")));
    expect(focused).toEqual([]);
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-testid="consent-allow"]')?.click();
    });
    expect(el.textContent).toContain("PubMed");
    expect(focused).toEqual(["consent-decline"]);
    focus.mockRestore();
  });

  it("allows one service with a double click on Allow, not the next one that asks (#5175)", async () => {
    const asks = (requestId: string, name: string): ConsentRequest => ({
      requestId,
      flow: { id: "find-sources", service: { id: name, name }, sends: ["queries"] },
      newKinds: ["queries"],
    });
    const el = await renderConsent(asks("req-arxiv", "arXiv"));
    await act(async () => consentListeners.requested?.(asks("req-pubmed", "PubMed")));
    await clickOn(el, "consent-allow", 1);
    await clickOn(el, "consent-allow", 2);
    expect(responded).toEqual([{ id: "req-arxiv", accepted: true }]);
    expect(el.textContent).toContain("PubMed");
    await clickOn(el, "consent-allow", 1);
    expect(responded.at(-1)).toEqual({ id: "req-pubmed", accepted: true });
  });

  it("allows files in one Linked folder with a double click, not in the next one asked about (#5175)", async () => {
    const asks = (requestId: string, folder: string): FileWriteRequest => ({
      requestId,
      kind: "linked-folder",
      fileName: "Lease.docx",
      linkedFolderId: folder,
      linkedFolderPath: `/work/${folder}`,
    });
    mockFileWrites = [asks("req-leases", "Leases"), asks("req-bids", "Bids")];
    const { FileWriteDialog } = await import("../../src/renderer/src/components/FileWriteDialog");
    const el = document.createElement("div");
    container = el;
    document.body.append(el);
    root = createRoot(el);
    await act(async () => root?.render(createElement(FileWriteDialog)));
    const focused: (string | undefined)[] = [];
    const focus = vi.spyOn(window.HTMLElement.prototype, "focus").mockImplementation(function (
      this: HTMLElement,
    ) {
      focused.push(this.dataset.testid);
    });
    await clickOn(el, "file-write-allow", 1);
    await clickOn(el, "file-write-allow", 2);
    focus.mockRestore();
    expect(responded).toEqual([{ id: "req-leases", accepted: true }]);
    expect(el.textContent).toContain("Bids");
    expect(focused).toEqual(["file-write-deny"]);
  });

  it("renders the short hosted-agents dialog in Simplified Chinese as well", async () => {
    mockPairings = [
      {
        id: "p-codex",
        name: "Codex",
        client: "codex",
        folderIds: [ALL_SHARED_ID],
        propose: false,
        lastUsedAt: null,
        createdAt: "2026-12-21T00:00:00.000Z",
      },
    ];
    const request: ConsentRequest = {
      requestId: "req-zh",
      flow: {
        id: "hosted-agents",
        service: { id: "agent:p-codex", name: "Codex", agentClient: "codex" },
        sends: ["note-requests", "selection", "own-ai-context"],
      },
      newKinds: ["note-requests", "selection", "own-ai-context"],
    };

    const el = await renderConsent(request, "zh-CN");
    expect(el.querySelector('[data-testid="consent-hosted-line"]')?.textContent).toContain(
      "你提的问题和它读取的内容会发给",
    );
    const details = el.querySelector(
      '[data-testid="consent-details"]',
    ) as HTMLDetailsElement | null;
    expect(details?.hasAttribute("open")).toBe(false);
    expect(el.querySelector('[data-testid="consent-codex-note"]')).not.toBeNull();
  });

  it("shows OpenCode's opencode.ai line at once outside closed Details and reflects Folder scope in the sentence", async () => {
    mockPairings = [
      {
        id: "p-oc",
        name: "OpenCode",
        client: "opencode",
        folderIds: ["folder-1"],
        propose: false,
        lastUsedAt: null,
        createdAt: "2026-12-21T00:00:00.000Z",
      },
    ];
    const request: ConsentRequest = {
      requestId: "req-oc",
      flow: {
        id: "hosted-agents",
        service: { id: "agent:p-oc", name: "OpenCode", agentClient: "opencode" },
        sends: ["scoped-passages", "scoped-minds", "note-requests", "selection", "own-ai-context"],
      },
      newKinds: ["scoped-passages", "scoped-minds", "note-requests", "selection", "own-ai-context"],
    };

    const el = await renderConsent(request, "en");
    const line = el.querySelector('[data-testid="consent-hosted-line"]');
    expect(line?.textContent).toBe(
      "It can read the Folders you share. What you ask and what it reads go to the AI model OpenCode uses.",
    );
    const details = el.querySelector(
      '[data-testid="consent-details"]',
    ) as HTMLDetailsElement | null;
    expect(details?.hasAttribute("open")).toBe(false);
    const openCodeNote = el.querySelector('[data-testid="consent-opencode-note"]');
    expect(openCodeNote).not.toBeNull();
    expect(openCodeNote?.textContent).toContain("opencode.ai");
    expect(details?.contains(openCodeNote)).toBe(false);
  });

  it("leaves non-hosted-agents ConsentDialog flows unchanged without collapsing into Details", async () => {
    const request: ConsentRequest = {
      requestId: "req-chat",
      flow: {
        id: "chat",
        service: { id: "anthropic", name: "Anthropic" },
        sends: ["blocks", "passages"],
      },
      newKinds: ["blocks", "passages"],
    };

    const el = await renderConsent(request, "en");
    expect(el.querySelector('[data-testid="consent-hosted-line"]')).toBeNull();
    expect(el.querySelector('[data-testid="consent-details"]')).toBeNull();
    expect(el.querySelector('[data-testid="consent-allow"]')).not.toBeNull();
  });
});

describe("unified connect wording across first run and Settings > AI (#4850)", () => {
  it("renders the shared Details line and only genuine program differences in HostedConnectDetails", async () => {
    const { HostedConnectDetails } = await import(
      "../../src/renderer/src/components/agents/HostedConnectDetails"
    );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          HostedConnectDetails as ComponentType<{
            clients: readonly { id: string; name: string }[];
          }>,
          {
            clients: [
              { id: "antigravity", name: "Antigravity" },
              { id: "opencode", name: "OpenCode" },
            ],
          },
        ),
      );
    });
    expect(container.textContent).toContain("on this computer with their own settings and tools");
    expect(container.textContent).toContain("opencode.ai");
    expect(container.textContent).toContain(
      "Ask Antigravity for a check in the note’s conversation.",
    );
    expect(container.textContent).not.toContain("AGENTS.md");
  });
});

describe("a refused answer", () => {
  it.each(["en", "zh-CN"] as const)(
    "keeps the question on a failed answer in %s",
    async (language) => {
      rejectConsent = true;
      const request: ConsentRequest = {
        requestId: "req",
        flow: { id: "find-sources", service: { id: "arxiv", name: "arXiv" }, sends: ["queries"] },
        newKinds: ["queries"],
      };
      const el = await renderConsent(request, language);
      await clickOn(el, "consent-decline", 1);
      expect(el.querySelector('[data-testid="consent-decline"]')).not.toBeNull();
      expect(el.querySelector('[data-testid="consent-problem"]')?.textContent).toBeTruthy();
      expect(responded).toEqual([]);
    },
  );
});
