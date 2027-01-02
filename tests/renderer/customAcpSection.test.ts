/**
 * Settings › AI "Another program…" UI tests (#4049, ADR-0022): verifies opening the inline
 * command editor, showing plain problems when probing fails, enabling on ready, changing/removing,
 * and English + Simplified Chinese wording.
 */
import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentClient, AgentSettings, CustomAcpSetResult } from "../../src/core/api";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;

const setOwnAiProgram = vi.fn();
const setCustomAcpCommand = vi.fn();
const bridge = {
  on: () => () => undefined,
  getAgents: async () => ({ pairings: [] }),
  setOwnAiProgram,
  setCustomAcpCommand,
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
for (const [name, value] of Object.entries(globals)) {
  vi.stubGlobal(name, value);
}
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

let roots: ReturnType<typeof createRoot>[] = [];

beforeEach(() => {
  setOwnAiProgram.mockReset();
  setCustomAcpCommand.mockReset();
  roots = [];
});

afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount());
  page.body.innerHTML = "";
});

const EMPTY_SETTINGS: AgentSettings = {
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
};

async function mount(settings: AgentSettings, language: "en" | "zh-CN" = "en") {
  useAppStore.setState({
    chatReadiness: { ready: false, reason: "no-provider" },
    connectorsOn: false,
    settings: { language, user: {}, device: {} },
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
        clients: [],
        clientsFailed: false,
        switchShown: false,
        setSettings,
        retry: () => undefined,
      }),
    );
  });
  return { container: container as unknown as HTMLElement, setSettings };
}

describe("Another program… in Settings › AI (#4049)", () => {
  test("shows Another program… even with no built-in CLIs, displays plain probe problems, and saves when ready", async () => {
    const { container, setSettings } = await mount(EMPTY_SETTINGS, "en");
    const list = container.querySelector('[data-testid="agents-list"]');
    const row = list?.querySelector('[data-testid="custom-acp-row"]');
    expect(row?.textContent).toContain("Another program…");
    expect(list?.lastElementChild).toBe(row);

    const openBtn = container.querySelector('[data-testid="custom-acp-open"]') as HTMLElement;
    await act(async () => openBtn.click());

    const input = container.querySelector('[data-testid="custom-acp-input"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(
      container.querySelector('[data-testid="custom-acp-form-consent"]')?.textContent,
    ).toContain("You chose this program.");

    // Failed probe displays a plain problem in place.
    setCustomAcpCommand.mockResolvedValueOnce({
      result: { kind: "no-session-server" },
      settings: EMPTY_SETTINGS,
    } satisfies CustomAcpSetResult);
    const form = container.querySelector('[data-testid="custom-acp-form"]') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new view.Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[data-testid="custom-acp-problem"]')?.textContent).toContain(
      "doesn’t accept IncarnaMind’s server per session",
    );

    // Successful probe updates settings and closes the form.
    const readySettings: AgentSettings = {
      ...EMPTY_SETTINGS,
      enabled: true,
      customAcpCommand: "mytool acp",
      hostedEnabled: ["custom-acp"],
      pairings: [
        {
          id: "p-custom",
          name: "MyTool",
          folderIds: ["all"],
          client: "custom-acp",
          propose: true,
          createdAt: "2026-12-07T00:00:00.000Z",
          lastUsedAt: null,
        },
      ],
      tickedOnly: ["p-custom"],
    };
    setCustomAcpCommand.mockResolvedValueOnce({
      result: {
        kind: "ready",
        command: "mytool acp",
        program: "mytool",
        args: ["acp"],
        name: "MyTool",
      },
      settings: readySettings,
    } satisfies CustomAcpSetResult);
    await act(async () => {
      form.dispatchEvent(new view.Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(setSettings).toHaveBeenLastCalledWith(readySettings);
    expect(container.querySelector('[data-testid="custom-acp-form"]')).toBeNull();

    // Configured state renders in Chinese too, as its own row under Your AI (outside the connect list).
    const zh = await mount(readySettings, "zh-CN");
    expect(zh.container.querySelector('[data-testid="agents-list"]')).toBeNull();
    expect(zh.container.querySelector('[data-testid="custom-acp-row"]')).not.toBeNull();
    expect(
      zh.container.querySelector('[data-testid="custom-acp-command-shown"]')?.textContent,
    ).toBe("mytool acp");
    expect(zh.container.querySelector('[data-testid="custom-acp-consent"]')?.textContent).toContain(
      "你选择了这个程序。",
    );
    setCustomAcpCommand.mockResolvedValueOnce({
      result: { kind: "cleared" },
      settings: EMPTY_SETTINGS,
    } satisfies CustomAcpSetResult);
    const removeBtn = zh.container.querySelector(
      '[data-testid="custom-acp-remove"]',
    ) as HTMLElement;
    await act(async () => removeBtn.click());
    expect(setCustomAcpCommand).toHaveBeenLastCalledWith(null);
  });
});
