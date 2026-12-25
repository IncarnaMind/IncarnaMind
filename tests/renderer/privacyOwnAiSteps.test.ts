/**
 * Settings -> Privacy renders the own-AI steps note in both English and Simplified Chinese,
 * including its expandable details explaining which steps don't count and standing settings (#4050).
 */
import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { RegisteredDataFlow } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { en } from "../../src/shared/i18n/en";
import { zhCN } from "../../src/shared/i18n/zh-CN";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;

const listeners = new Map<string, () => void>();
let flows: RegisteredDataFlow[] = [];
const bridge = {
  on: (event: string, listener: () => void) => {
    listeners.set(event, listener);
    return () => undefined;
  },
  getAiUseStatus: async () => ({ entries: [] }),
  listRegisteredDataFlows: async () => flows,
  listNetworkTraffic: async () => [],
  getPrivacySettings: async () => ({
    crashReports: { enabled: false, available: false },
    automaticUpdateChecks: false,
    usageData: { enabled: false, available: false },
  }),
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
const privacyPath = "../../src/renderer/src/components/PrivacySettings.tsx";
const { PrivacySettings }: { PrivacySettings: ComponentType } = await import(privacyPath);

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

describe("PrivacySettings own-AI steps note (#4050)", () => {
  test.each([
    { language: "en" as Language, dict: en },
    { language: "zh-CN" as Language, dict: zhCN },
  ])("renders the own-AI steps note and its details in $language", async ({ language, dict }) => {
    const prev = useAppStore.getState().settings;
    useAppStore.setState({
      settings: { ...(prev ?? ({} as NonNullable<typeof prev>)), language },
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(PrivacySettings));
    });

    const noteEl = host.querySelector('[data-testid="own-ai-steps-note"]');
    expect(noteEl).not.toBeNull();
    expect(host.textContent).toContain(dict["privacy.ownAiSteps.title"]);
    expect(noteEl?.textContent).toContain(dict["privacy.ownAiSteps.body"]);

    const detailsToggle = noteEl?.querySelector("button");
    expect(detailsToggle).not.toBeNull();
    await act(async () => {
      detailsToggle?.click();
    });
    expect(noteEl?.textContent).toContain(dict["privacy.ownAiSteps.body.details"]);
  });
});

// protects=an AI disconnected while Privacy opens leaves its list (#5175); fails_when=its row stays, and Allow on it fails
test("Privacy lets go of an AI disconnected while it is open", async () => {
  const service = { id: "agent:1", name: "OpenClaw", agentClient: "openclaw" };
  const sends = ["passages" as const];
  flows = [
    {
      id: "agents",
      sends,
      services: [
        {
          flow: { id: "agents", service, sends },
          consent: "not-asked",
          decidedAt: null,
          chosen: false,
        },
      ],
    },
  ];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root?.render(createElement(PrivacySettings)));
  expect(host.querySelector('[data-service-id="agent:1"]')).not.toBeNull();

  flows = [];
  await act(async () => listeners.get("agents.changed")?.());
  expect(host.querySelector('[data-service-id="agent:1"]')).toBeNull();
});
