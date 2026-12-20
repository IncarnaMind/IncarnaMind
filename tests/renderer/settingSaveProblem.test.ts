import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrivacySettings, Settings } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";

let updateSettings = vi.fn<(patch: unknown) => Promise<Settings>>();
let updatePrivacySettings = vi.fn<(patch: unknown) => Promise<PrivacySettings>>();
let root: { render(node: unknown): void; unmount(): void } | undefined;
let container: HTMLElement;

function baseSettings(language: "en" | "zh-CN" = "en"): Settings {
  return {
    language,
    author: "Alex Chen",
    meetingAudio: "both",
    chineseScript: "simplified",
    user: {
      language,
      authorName: "Alex Chen",
      leaveOutOwnFiles: true,
      keepWebPageLook: true,
      suggestWhileWriting: false,
      checkAssistantWrites: false,
      webSearch: false,
      monthlyCap: null,
      meetingWords: [],
      transcriptScript: "simplified",
      callHelpModel: "answers",
    },
    device: {
      appearance: "light",
      motion: "on",
      keepRunning: true,
      calendarOffers: true,
      callOffers: true,
      callOffersOff: [],
      meetingSystemAudio: true,
      meetingScreenAsk: false,
      meetingScreenPictureLimit: 0,
      keepMeetingAudio: false,
      meetingPanel: true,
      meetingPanelHidden: false,
      meetingCallHelpAgentId: null,
      meetingNotesAgentId: null,
      meetingSummaryRoute: null,
      meetingHelpKeys: {},
      modelSource: "auto",
      transcriptionRoute: "local",
    },
  } as unknown as Settings;
}

const basePrivacy: PrivacySettings = {
  crashReports: { available: false, enabled: false },
  automaticUpdateChecks: true,
  usageData: { available: true, asked: true, enabled: true, testerBuild: false, localMode: false },
};

beforeAll(() => {
  const document = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  Object.assign(document, { oninput: null });
  const window = document.defaultView;
  Object.defineProperty(window, "matchMedia", {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  const bridge = new Proxy(
    {
      updateSettings: (patch: unknown) => updateSettings(patch),
      updatePrivacySettings: (patch: unknown) => updatePrivacySettings(patch),
      getOpenAtLogin: async () => ({ supported: false, on: false, needsApproval: false }),
      getPrivacySettings: async () => basePrivacy,
      listRegisteredDataFlows: async () => [],
      listNetworkTraffic: async () => [
        {
          id: "update-check",
          enabled: true,
          service: { id: "incarnamind", name: "IncarnaMind" },
        },
        {
          id: "usage-data",
          enabled: true,
          service: { id: "posthog", name: "PostHog" },
        },
      ],
      listTranscriptionServices: async () => [],
      getAiUseStatus: async () => ({ entries: 0 }),
      on: () => () => undefined,
    },
    {
      get: (target, name) =>
        name in target ? target[name as keyof typeof target] : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  window.HTMLElement.prototype.scrollIntoView = () => undefined;
  Object.assign(window.HTMLElement.prototype, {
    showPopover: () => undefined,
    hidePopover: () => undefined,
  });
  for (const [name, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    vi.stubGlobal(name, value);
});

afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = undefined;
  container?.remove();
  updateSettings = vi.fn();
  updatePrivacySettings = vi.fn();
  vi.restoreAllMocks();
  const { useNotices } = await import("../../src/renderer/src/notices");
  useNotices.setState({ errors: [], confirmation: null });
});

async function mount(element: ReturnType<typeof createElement>, language: "en" | "zh-CN" = "en") {
  const { createRoot } = await import("react-dom/client");
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { useNotices } = await import("../../src/renderer/src/notices");
  useNotices.setState({ errors: [], confirmation: null });
  useAppStore.setState({ settings: baseSettings(language), privacy: basePrivacy } as never);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(element);
    await Promise.resolve();
  });
  return { useAppStore, useNotices };
}

describe("Settings save failures show in place (#2008)", () => {
  test("a switch setting whose save fails shows plain words in place without a corner toast, and clears on retry", async () => {
    const { SavedWebPagesSettings } = await import(
      "../../src/renderer/src/components/SavedWebPagesSettings"
    );
    updateSettings.mockRejectedValueOnce(
      new Error("SQLITE_READONLY: attempt to write a readonly database"),
    );
    const { useNotices } = await mount(createElement(SavedWebPagesSettings), "en");

    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="keep-web-page-look-switch"]',
    );
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(translate("en", "error.system.notAllowed"));
    expect(alert?.textContent).not.toMatch(/SQLITE|readonly/i);
    expect(useNotices.getState().errors).toEqual([]);

    const saved = baseSettings("en");
    saved.user.keepWebPageLook = false;
    updateSettings.mockResolvedValueOnce(saved);
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  test("Your name shows save failures in place in Chinese and reverts the unsaved draft", async () => {
    const { AuthorNameSettings } = await import(
      "../../src/renderer/src/components/AuthorNameSettings"
    );
    updateSettings.mockRejectedValueOnce(new Error("attempt to write a readonly database"));
    const { useNotices } = await mount(createElement(AuthorNameSettings), "zh-CN");

    const input = container.querySelector<HTMLInputElement>('[data-testid="author-name"]');
    expect(input?.value).toBe("Alex Chen");
    const valueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      if (input) {
        valueSetter?.call(input, "Lin Wei");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await act(async () => {
      const enter = new window.Event("keydown", { bubbles: true });
      Object.assign(enter, { key: "Enter" });
      input?.dispatchEvent(enter);
      await Promise.resolve();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(translate("zh-CN", "error.system.notAllowed"));
    expect(input?.value).toBe("Alex Chen");
    expect(useNotices.getState().errors).toEqual([]);
  });

  test("Appearance shows save failures in place and reverts the page theme", async () => {
    const { AppearanceRow } = await import("../../src/renderer/src/components/AppearanceSettings");
    updateSettings.mockRejectedValueOnce(new Error("attempt to write a readonly database"));
    const { useNotices } = await mount(createElement(AppearanceRow), "en");

    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="appearance-choice"]');
    await act(async () => {
      trigger?.click();
      await Promise.resolve();
    });
    const darkOption = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"], [role="menuitem"]'),
    ].find((each) => each.textContent === translate("en", "settings.appearance.dark"));
    expect(darkOption).toBeDefined();
    await act(async () => {
      darkOption?.click();
      await Promise.resolve();
    });

    expect(document.documentElement.dataset.theme).toBe("light");
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(translate("en", "error.system.notAllowed"));
    expect(useNotices.getState().errors).toEqual([]);
  });

  test("Privacy switches show save failures in place on the row that failed without a corner toast", async () => {
    const { PrivacySettings: PrivacySettingsView } = await import(
      "../../src/renderer/src/components/PrivacySettings"
    );
    updatePrivacySettings.mockRejectedValueOnce(new Error("attempt to write a readonly database"));
    const { useNotices } = await mount(createElement(PrivacySettingsView), "en");

    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="automatic-update-checks"]',
    );
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });

    const row = container.querySelector('[data-traffic-id="update-check"]');
    const alert = row?.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(translate("en", "error.system.notAllowed"));
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    expect(useNotices.getState().errors).toEqual([]);
  });
});
