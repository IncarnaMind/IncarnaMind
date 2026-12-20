import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrivacySettings, Settings } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";

let updateSettings = vi.fn<(patch: unknown) => Promise<Settings>>();
let updatePrivacySettings = vi.fn<(patch: unknown) => Promise<PrivacySettings>>();
let setLocalOnly = vi.fn<(enabled: boolean) => Promise<void>>();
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
      tips: {},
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
      setLocalOnly: (enabled: boolean) => setLocalOnly(enabled),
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
    HTMLSelectElement: window.HTMLSelectElement,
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
  setLocalOnly = vi.fn();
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

  test("SettingsRow hides its empty footer wrapper when there is no error (B2)", async () => {
    const { SavedWebPagesSettings } = await import(
      "../../src/renderer/src/components/SavedWebPagesSettings"
    );
    await mount(createElement(SavedWebPagesSettings), "en");

    const footers = [...container.querySelectorAll(".settings-row > div")].filter(
      (each) => each.children.length === 0,
    );
    for (const footer of footers) {
      expect(footer.className).toContain("empty:hidden");
    }
  });

  test("Answers model selection routes through onSave, shows inline error, and reverts on failure (B1)", async () => {
    const { RoleSelect } = await import("../../src/renderer/src/components/ai/RoleSelect");
    const { SettingSaveProblem, useSettingSave } = await import(
      "../../src/renderer/src/components/settings/useSettingSave"
    );
    updateSettings.mockRejectedValueOnce(new Error("attempt to write a readonly database"));

    function Harness() {
      const { failed, save } = useSettingSave();
      return createElement(
        "div",
        null,
        createElement(RoleSelect, {
          id: "answers-model",
          job: "chatModel",
          providers: [{ id: "p1", name: "Anthropic", kind: "anthropic", service: null } as never],
          groups: [
            {
              provider: { id: "p1", name: "Anthropic", kind: "anthropic", service: null },
              models: ["m1", "m2"],
              cloud: [],
              about: {},
            } as never,
          ],
          roles: null,
          onSave: save,
        }),
        createElement(SettingSaveProblem, { failed }),
      );
    }

    const { useAppStore, useNotices } = await mount(createElement(Harness), "en");
    const initial = baseSettings("en");
    initial.user.chatModel = { providerId: "p1", modelId: "m1" };
    await act(async () => {
      useAppStore.setState({ settings: initial } as never);
      await Promise.resolve();
    });

    const select = container.querySelector<HTMLSelectElement>(
      '[data-testid="model-default-chatModel"]',
    );
    expect(select?.value).toBe("p1\nm1");
    const valueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLSelectElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      if (select) {
        valueSetter?.call(select, "p1\nm2");
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      translate("en", "error.system.notAllowed"),
    );
    expect(select?.value).toBe("p1\nm1");
    expect(useNotices.getState().errors).toEqual([]);
  });

  test("BackgroundSettings and MeetingOfferSettings do not fire closeTip when save fails on a fresh profile (B3)", async () => {
    const { BackgroundSettings } = await import(
      "../../src/renderer/src/components/BackgroundSettings"
    );
    const { MeetingOfferSettings } = await import(
      "../../src/renderer/src/components/MeetingOfferSettings"
    );
    updateSettings.mockRejectedValue(new Error("attempt to write a readonly database"));

    const { useNotices } = await mount(
      createElement(
        "div",
        null,
        createElement(BackgroundSettings),
        createElement(MeetingOfferSettings),
      ),
      "en",
    );

    const keepRunning = container.querySelector<HTMLButtonElement>(
      '[data-testid="keep-running-switch"]',
    );
    const callOffers = container.querySelector<HTMLButtonElement>(
      '[data-testid="call-offers-switch"]',
    );
    await act(async () => {
      keepRunning?.click();
      await Promise.resolve();
    });
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(useNotices.getState().errors).toEqual([]);

    await act(async () => {
      callOffers?.click();
      await Promise.resolve();
    });
    expect(updateSettings).toHaveBeenCalledTimes(2);
    expect(useNotices.getState().errors).toEqual([]);
  });

  test("LocalOnlyRow shows save failures in place without a corner toast (B4)", async () => {
    const { LocalOnlyRow } = await import(
      "../../src/renderer/src/components/providers/LocalOnlySetting"
    );
    setLocalOnly.mockRejectedValueOnce(new Error("attempt to write a readonly database"));

    const { useAppStore, useNotices } = await mount(createElement(LocalOnlyRow), "en");
    await act(async () => {
      useAppStore.setState({ embedding: { localOnly: false } } as never);
      await Promise.resolve();
    });

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="local-only"]');
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      translate("en", "error.system.notAllowed"),
    );
    expect(useNotices.getState().errors).toEqual([]);
  });

  test("a stale rejection never reverts a newer edit or replaces a newer save state", async () => {
    const { AuthorNameSettings } = await import(
      "../../src/renderer/src/components/AuthorNameSettings"
    );
    let rejectFirst!: (reason: Error) => void;
    updateSettings.mockImplementationOnce(
      () =>
        new Promise<Settings>((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );
    const { useNotices } = await mount(createElement(AuthorNameSettings), "en");

    const input = container.querySelector<HTMLInputElement>('[data-testid="author-name"]');
    const valueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set;
    const typeAndEnter = async (text: string) => {
      await act(async () => {
        if (input) {
          valueSetter?.call(input, text);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      await act(async () => {
        const enter = new window.Event("keydown", { bubbles: true });
        Object.assign(enter, { key: "Enter" });
        input?.dispatchEvent(enter);
        await Promise.resolve();
      });
    };

    await typeAndEnter("First Draft");
    const savedSecond = baseSettings("en");
    savedSecond.author = "Second Draft";
    savedSecond.user.authorName = "Second Draft";
    updateSettings.mockResolvedValueOnce(savedSecond);
    await typeAndEnter("Second Draft");

    await act(async () => {
      rejectFirst(new Error("attempt to write a readonly database"));
      await Promise.resolve();
    });

    expect(input?.value).toBe("Second Draft");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(useNotices.getState().errors).toEqual([]);
  });
});
