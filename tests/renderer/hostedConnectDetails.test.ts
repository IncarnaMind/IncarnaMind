import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentClient, AgentSettings } from "../../src/core/api";

let savedGlobals: Record<string, unknown> = {};
let root: Root | null = null;
let container: HTMLElement | null = null;

function restoreGlobals() {
  for (const [key, value] of Object.entries(savedGlobals)) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  savedGlobals = {};
}

function installDom(settings: AgentSettings) {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const view = document.defaultView;
  Object.assign(view, {
    incarnamind: {
      getAgents: async () => settings,
      on: () => () => undefined,
    },
    reportError: () => undefined,
  });
  const nextGlobals: Record<string, unknown> = {
    document,
    window: view,
    HTMLElement: view.HTMLElement,
    Element: view.Element,
    Node: view.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  restoreGlobals();
  for (const [key, value] of Object.entries(nextGlobals)) {
    savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  restoreGlobals();
});

const makeClient = (id: AgentClient["id"], name: string): AgentClient => ({
  id,
  name,
  otherNames: [],
  chat: true,
  setup: "file",
  installed: true,
  skillPath: null,
  noteConversation: true,
  noteConversationReady: true,
});

const makeSettings = (overrides: Partial<AgentSettings> = {}): AgentSettings => ({
  enabled: true,
  paused: null,
  pairings: [],
  skills: [],
  skillsOutOfDate: [],
  awaitingInstall: [],
  shimsOutOfDate: [],
  hostedEnabled: [],
  checksOnly: [],
  tickedOnly: [],
  customAcpCommand: null,
  ...overrides,
});

async function renderDetails(
  clients: readonly AgentClient[],
  testIdPrefix: string,
  language: "en" | "zh-CN",
  agents: AgentSettings,
) {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
  container?.remove();
  vi.resetModules();
  installDom(agents);
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { HostedConnectDetails } = await import(
    "../../src/renderer/src/components/agents/HostedConnectDetails"
  );
  useAppStore.setState({ settings: { language } } as never);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(HostedConnectDetails, { clients, testIdPrefix }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  return container;
}

describe("HostedConnectDetails wording for notes vs outside-only (#4887)", () => {
  // protects=#4887: when a program stays switched off for notes (tickedOnly + consentTakenBack), the connect dialog does not claim it runs when asking in a note or in background checks, and instead says it connects outside only (en and zh-CN); fails_when=noteRun or background-check lines appear for an unticked-for-notes program
  it("shows outside-only wording for a program kept switched off for notes and splits mixed connect-many lists", async () => {
    const claude = makeClient("claude-code", "Claude Code");
    const codex = makeClient("codex", "Codex");
    const untickedClaude = makeSettings({
      pairings: [
        {
          id: "p-claude",
          name: "Claude Code",
          client: "claude-code",
          folderIds: [],
          propose: true,
          createdAt: "2026-12-21T10:00:00.000Z",
          lastUsedAt: null,
        },
      ],
      tickedOnly: ["p-claude"],
      consentTakenBack: ["p-claude"],
    });

    // 1. Single client kept off for notes (EN): outside-only line, no noteRun or background check.
    const singleEn = await renderDetails([claude], "connect-agent", "en", untickedClaude);
    expect(singleEn.querySelector('[data-testid="connect-agent-note-run"]')).toBeNull();
    expect(singleEn.querySelector('[data-testid="connect-agent-background"]')).toBeNull();
    expect(singleEn.querySelector('[data-testid="connect-agent-outside-only"]')?.textContent).toBe(
      "This connects Claude Code outside IncarnaMind only; it stays switched off for notes.",
    );

    // 2. Single client kept off for notes (zh-CN).
    const singleZh = await renderDetails([claude], "connect-agent", "zh-CN", untickedClaude);
    expect(singleZh.querySelector('[data-testid="connect-agent-note-run"]')).toBeNull();
    expect(singleZh.querySelector('[data-testid="connect-agent-outside-only"]')?.textContent).toBe(
      "这仅在 IncarnaMind 外部连接 Claude Code，不会在笔记中开启。",
    );

    // 3. Normal single client (will enable notes): shows noteRun and background check, no outside-only.
    const normalEn = await renderDetails([claude], "connect-agent", "en", makeSettings());
    expect(normalEn.querySelector('[data-testid="connect-agent-note-run"]')?.textContent).toBe(
      "When you ask in a note, Claude Code runs on this computer with its own settings and tools.",
    );
    expect(normalEn.querySelector('[data-testid="connect-agent-background"]')).not.toBeNull();
    expect(normalEn.querySelector('[data-testid="connect-agent-outside-only"]')).toBeNull();

    // 4. Mixed ConnectMany: Claude Code stays off for notes, Codex connects with notes.
    const mixedEn = await renderDetails([claude, codex], "connect-many", "en", untickedClaude);
    expect(mixedEn.querySelector('[data-testid="connect-many-note-run"]')?.textContent).toBe(
      "When you ask in a note, Codex runs on this computer with its own settings and tools.",
    );
    expect(mixedEn.querySelector('[data-testid="connect-many-background"]')).toBeNull();
    expect(mixedEn.querySelector('[data-testid="connect-many-background-codex"]')).not.toBeNull();
    expect(mixedEn.querySelector('[data-testid="connect-many-outside-only"]')?.textContent).toBe(
      "This connects Claude Code outside IncarnaMind only; it stays switched off for notes.",
    );
  });
});
