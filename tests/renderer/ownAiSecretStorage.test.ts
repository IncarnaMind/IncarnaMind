/**
 * Settings › AI secret storage notice tests: verifies that one plain-text storage notice covers
 * found CLI programs and "Another program…", disables switching on / saving until accepted while
 * keeping switching off, Change, and Remove working, re-enables immediately upon acceptance, and
 * re-reads secret storage if switching on or saving fails because keys became unsaveable.
 */
import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  AgentClient,
  AgentSettings,
  CustomAcpSetResult,
  SecretStorageStatus,
} from "../../src/core/api";
import { SecretStorageError } from "../../src/core/errors";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;

const setOwnAiProgram = vi.fn();
const setCustomAcpCommand = vi.fn();
const getSecretStorage = vi.fn<() => Promise<SecretStorageStatus>>();
const acceptPlainTextSecretStorage = vi.fn<() => Promise<SecretStorageStatus>>();

const bridge = {
  on: () => () => undefined,
  getAgents: async () => ({
    enabled: false,
    paused: null,
    pairings: [],
    skills: [],
    skillsOutOfDate: [],
    awaitingInstall: [],
    shimsOutOfDate: [],
    hostedEnabled: [],
    tickedOnly: [],
  }),
  setOwnAiProgram,
  setCustomAcpCommand,
  getSecretStorage,
  acceptPlainTextSecretStorage,
  agentNeedsRepair: async () => false,
  previewAgentSetup: async () => null,
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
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
vi.stubGlobal("navigator", { userAgent: "node" });
Object.assign(view.HTMLElement.prototype, { scrollIntoView: () => undefined });

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useAppStore } = await import("../../src/renderer/src/store");
const yourAiPath = "../../src/renderer/src/components/agents/YourAiSection.tsx";
const { YourAiSection } = (await import(yourAiPath)) as {
  YourAiSection: ComponentType<{
    settings: AgentSettings | null;
    failed: boolean;
    clients: readonly AgentClient[] | null;
    clientsFailed: boolean;
    switchShown: boolean;
    setSettings(settings: AgentSettings): void;
    retry(): void;
  }>;
};

const CLIENTS: AgentClient[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    otherNames: [],
    chat: false,
    installed: true,
    setup: "file",
    skillPath: "~/.agents/skills/incarnamind/SKILL.md",
    noteConversation: true,
    noteConversationReady: true,
    installUrl: "https://code.claude.com/docs/en/setup",
  },
  {
    id: "opencode",
    name: "OpenCode",
    otherNames: [],
    chat: false,
    installed: true,
    setup: "command",
    skillPath: "~/.agents/skills/incarnamind/SKILL.md",
    noteConversation: true,
    noteConversationReady: true,
    installUrl: "https://opencode.ai/docs/",
  },
];

const OS_SAVEABLE: SecretStorageStatus = {
  protection: "os",
  plainTextAccepted: false,
  canSave: true,
};
const PLAIN_UNACCEPTED: SecretStorageStatus = {
  protection: "plain-text",
  plainTextAccepted: false,
  canSave: false,
};
const PLAIN_ACCEPTED: SecretStorageStatus = {
  protection: "plain-text",
  plainTextAccepted: true,
  canSave: true,
};

function makeSettings(overrides: Partial<AgentSettings> = {}): AgentSettings {
  return {
    enabled: false,
    paused: null,
    pairings: [],
    skills: [],
    skillsOutOfDate: [],
    awaitingInstall: [],
    shimsOutOfDate: [],
    hostedEnabled: [],
    tickedOnly: [],
    customAcpCommand: null,
    ...overrides,
  };
}

let roots: ReturnType<typeof createRoot>[] = [];

beforeEach(() => {
  setOwnAiProgram.mockReset();
  setCustomAcpCommand.mockReset();
  getSecretStorage.mockReset();
  acceptPlainTextSecretStorage.mockReset();
  roots = [];
});

afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount());
  page.body.innerHTML = "";
});

async function mount(settings: AgentSettings) {
  useAppStore.setState({
    chatReadiness: { ready: false, reason: "no-provider" },
    connectorsOn: false,
    settings: { language: "en", user: {}, device: {} },
  } as never);
  const container = page.createElement("div", {});
  page.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const setSettings = vi.fn();
  await act(async () => {
    root.render(
      createElement(YourAiSection, {
        settings,
        failed: false,
        clients: CLIENTS,
        clientsFailed: false,
        switchShown: false,
        setSettings,
        retry: () => undefined,
      }),
    );
  });
  return { container: container as unknown as HTMLElement, setSettings };
}

describe("Settings › AI plain-text secret storage notice", () => {
  test("saveable keyring: shows no notice and keeps toggles and custom command enabled", async () => {
    getSecretStorage.mockResolvedValue(OS_SAVEABLE);
    const { container } = await mount(makeSettings());

    expect(container.querySelectorAll('[data-testid="plain-text-secrets"]')).toHaveLength(0);
    const claudeToggle = container.querySelector(
      '[data-testid="agent-program"][data-client="claude-code"] [data-testid="agent-program-toggle"]',
    ) as HTMLButtonElement;
    expect(claudeToggle.disabled).toBe(false);

    const unfold = container.querySelector('[data-testid="agents-connect-another"]') as HTMLElement;
    await act(async () => unfold.click());
    const openCustom = container.querySelector('[data-testid="custom-acp-open"]') as HTMLElement;
    await act(async () => openCustom.click());
    const submitCustom = container.querySelector(
      '[data-testid="custom-acp-submit"]',
    ) as HTMLButtonElement;
    expect(submitCustom.disabled).toBe(false);
  });

  test("unaccepted plain-text storage: shows one notice, disables switching on and saving, keeps off/Change/Remove working, then enables on accept", async () => {
    getSecretStorage.mockResolvedValue(PLAIN_UNACCEPTED);
    acceptPlainTextSecretStorage.mockResolvedValue(PLAIN_ACCEPTED);
    const settings = makeSettings({
      enabled: true,
      hostedEnabled: ["opencode"],
      pairings: [
        {
          id: "p-opencode",
          client: "opencode",
          name: "OpenCode",
          folderIds: ["*"],
          propose: true,
          createdAt: "2026-01-01T00:00:00.000Z",
          lastUsedAt: null,
        },
      ],
      tickedOnly: ["p-opencode"],
      customAcpCommand: "mytool acp",
    });
    const { container, setSettings } = await mount(settings);

    const notices = container.querySelectorAll('[data-testid="plain-text-secrets"]');
    expect(notices).toHaveLength(1);
    const checkbox = notices[0]?.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);

    // Switching an unticked program on is disabled; switching a ticked program off still works.
    const claudeToggle = container.querySelector(
      '[data-testid="agent-program"][data-client="claude-code"] [data-testid="agent-program-toggle"]',
    ) as HTMLButtonElement;
    const opencodeToggle = container.querySelector(
      '[data-testid="agent-program"][data-client="opencode"] [data-testid="agent-program-toggle"]',
    ) as HTMLButtonElement;
    expect(claudeToggle.disabled).toBe(true);
    expect(opencodeToggle.disabled).toBe(false);
    setOwnAiProgram.mockResolvedValueOnce(makeSettings({ customAcpCommand: "mytool acp" }));
    await act(async () => opencodeToggle.click());
    expect(setOwnAiProgram).toHaveBeenCalledWith("opencode", false);

    // Custom ACP: unticked switch is disabled, while Change and Remove work, and Save stays disabled.
    const customToggle = container.querySelector(
      '[data-testid="custom-acp-toggle"]',
    ) as HTMLButtonElement;
    const changeBtn = container.querySelector(
      '[data-testid="custom-acp-edit"]',
    ) as HTMLButtonElement;
    const removeBtn = container.querySelector(
      '[data-testid="custom-acp-remove"]',
    ) as HTMLButtonElement;
    expect(customToggle.disabled).toBe(true);
    expect(changeBtn.disabled).toBe(false);
    expect(removeBtn.disabled).toBe(false);

    setCustomAcpCommand.mockResolvedValueOnce({
      result: { kind: "cleared" },
      settings: makeSettings(),
    } satisfies CustomAcpSetResult);
    await act(async () => removeBtn.click());
    expect(setCustomAcpCommand).toHaveBeenCalledWith(null);

    await act(async () => changeBtn.click());
    const submitBtn = container.querySelector(
      '[data-testid="custom-acp-submit"]',
    ) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    const form = container.querySelector('[data-testid="custom-acp-form"]') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new view.Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(setCustomAcpCommand).toHaveBeenCalledTimes(1);

    // Accepting plain-text storage hides the notice and enables both controls immediately.
    await act(async () => checkbox.click());
    expect(acceptPlainTextSecretStorage).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll('[data-testid="plain-text-secrets"]')).toHaveLength(0);
    expect(claudeToggle.disabled).toBe(false);
    expect(submitBtn.disabled).toBe(false);

    setOwnAiProgram.mockResolvedValueOnce(makeSettings({ hostedEnabled: ["claude-code"] }));
    await act(async () => claudeToggle.click());
    expect(setOwnAiProgram).toHaveBeenCalledWith("claude-code", true);

    setCustomAcpCommand.mockResolvedValueOnce({
      result: {
        kind: "ready",
        command: "mytool acp",
        program: "mytool",
        args: ["acp"],
        name: "MyTool",
      },
      settings: makeSettings({ customAcpCommand: "mytool acp", hostedEnabled: ["custom-acp"] }),
    } satisfies CustomAcpSetResult);
    await act(async () => {
      form.dispatchEvent(new view.Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(setCustomAcpCommand).toHaveBeenCalledWith("mytool acp");
    expect(setSettings).toHaveBeenCalled();
  });

  test("switching a ticked custom command off still works when plain-text storage is unaccepted", async () => {
    getSecretStorage.mockResolvedValue(PLAIN_UNACCEPTED);
    const { container } = await mount(
      makeSettings({
        enabled: true,
        hostedEnabled: ["custom-acp"],
        customAcpCommand: "mytool acp",
      }),
    );
    const customToggle = container.querySelector(
      '[data-testid="custom-acp-toggle"]',
    ) as HTMLButtonElement;
    expect(customToggle.disabled).toBe(false);
    setOwnAiProgram.mockResolvedValueOnce(makeSettings({ customAcpCommand: "mytool acp" }));
    await act(async () => customToggle.click());
    expect(setOwnAiProgram).toHaveBeenCalledWith("custom-acp", false);
  });

  test("if keys become unsaveable when switching on or saving, keeps the row error and shows the notice", async () => {
    getSecretStorage.mockResolvedValueOnce(OS_SAVEABLE).mockResolvedValue(PLAIN_UNACCEPTED);
    const { container } = await mount(makeSettings());
    expect(container.querySelectorAll('[data-testid="plain-text-secrets"]')).toHaveLength(0);

    setOwnAiProgram.mockRejectedValueOnce(new SecretStorageError("plain-text"));
    const claudeToggle = container.querySelector(
      '[data-testid="agent-program"][data-client="claude-code"] [data-testid="agent-program-toggle"]',
    ) as HTMLButtonElement;
    await act(async () => claudeToggle.click());

    expect(
      container.querySelector(
        '[data-testid="agent-program"][data-client="claude-code"] [data-testid="agent-program-problem"]',
      )?.textContent,
    ).toContain("No keyring running");
    expect(container.querySelectorAll('[data-testid="plain-text-secrets"]')).toHaveLength(1);
    expect(claudeToggle.disabled).toBe(true);
  });

  test("if keys become unsaveable when saving a custom command, keeps the row error and shows the notice", async () => {
    getSecretStorage.mockResolvedValueOnce(OS_SAVEABLE).mockResolvedValue(PLAIN_UNACCEPTED);
    const { container } = await mount(makeSettings());
    expect(container.querySelectorAll('[data-testid="plain-text-secrets"]')).toHaveLength(0);

    const unfold = container.querySelector('[data-testid="agents-connect-another"]') as HTMLElement;
    await act(async () => unfold.click());
    const openCustom = container.querySelector('[data-testid="custom-acp-open"]') as HTMLElement;
    await act(async () => openCustom.click());
    setCustomAcpCommand.mockRejectedValueOnce(new SecretStorageError("plain-text"));
    const form = container.querySelector('[data-testid="custom-acp-form"]') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new view.Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(container.querySelector('[data-testid="custom-acp-problem"]')?.textContent).toContain(
      "No keyring running",
    );
    expect(container.querySelectorAll('[data-testid="plain-text-secrets"]')).toHaveLength(1);
    const submitCustom = container.querySelector(
      '[data-testid="custom-acp-submit"]',
    ) as HTMLButtonElement;
    expect(submitCustom.disabled).toBe(true);
  });
});
