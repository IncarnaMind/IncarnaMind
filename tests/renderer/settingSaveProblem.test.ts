import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { OpenAtLogin, OutputSettings, PrivacySettings, Settings } from "../../src/core/api";
import { SecretsFileDamagedError, TranslatableError } from "../../src/core/errors";
import { errorForWindow } from "../../src/shared/errorWording";
import { translate } from "../../src/shared/i18n";

const DB_PATH = "/tmp/incarnamind-test/incarnamind.db";
const SECRETS_PATH = "/tmp/incarnamind-test/secrets.json.tmp";

const readonlyWithPath = (path = DB_PATH) => {
  const raw = Object.assign(new Error("attempt to write a readonly database"), { path });
  return new Error(
    `Error invoking remote method 'core:updateSettings': ${String(errorForWindow(raw))}`,
  );
};

let updateSettings = vi.fn<(patch: unknown) => Promise<Settings>>();
let updatePrivacySettings = vi.fn<(patch: unknown) => Promise<PrivacySettings>>();
let resetUsageInstallId = vi.fn<() => Promise<void>>();
let getPrivacySettings = vi.fn<() => Promise<PrivacySettings>>();
let setLocalOnly = vi.fn<(enabled: boolean) => Promise<void>>();
let getOpenAtLogin = vi.fn<() => Promise<OpenAtLogin>>();
let setOpenAtLogin = vi.fn<(on: boolean) => Promise<OpenAtLogin>>();
let getOutputSettings = vi.fn<() => Promise<OutputSettings>>();
let setLinkedFolderWriting = vi.fn<(id: string, allowed: boolean) => Promise<OutputSettings>>();
let setTranscriptionKey = vi.fn<(...args: unknown[]) => Promise<unknown>>();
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
      resetUsageInstallId: () => resetUsageInstallId(),
      setLocalOnly: (enabled: boolean) => setLocalOnly(enabled),
      getOpenAtLogin: () => getOpenAtLogin(),
      setOpenAtLogin: (on: boolean) => setOpenAtLogin(on),
      getPrivacySettings: () => getPrivacySettings(),
      getOutputSettings: () => getOutputSettings(),
      setLinkedFolderWriting: (id: string, allowed: boolean) => setLinkedFolderWriting(id, allowed),
      setTranscriptionKey: (...args: unknown[]) => setTranscriptionKey(...args),
      getSecretStorage: async () => ({ protection: "os", plainTextAccepted: false, canSave: true }),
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
  resetUsageInstallId = vi.fn();
  getPrivacySettings = vi.fn(async () => basePrivacy);
  setLocalOnly = vi.fn();
  getOpenAtLogin = vi.fn(async () => ({ supported: false, on: false, needsApproval: false }));
  setOpenAtLogin = vi.fn();
  getOutputSettings = vi.fn();
  setLinkedFolderWriting = vi.fn();
  setTranscriptionKey = vi.fn(async () => []);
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
  test("a switch setting whose save fails names the setting and failing path without a corner toast, keeps its old state, and clears on retry", async () => {
    const { SavedWebPagesSettings } = await import(
      "../../src/renderer/src/components/SavedWebPagesSettings"
    );
    updateSettings.mockRejectedValueOnce(readonlyWithPath());
    const { useNotices } = await mount(createElement(SavedWebPagesSettings), "en");

    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="keep-web-page-look-switch"]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(
      `Couldn’t save “Keep pages as they look”: IncarnaMind isn’t allowed to change ${DB_PATH}.`,
    );
    expect(alert?.textContent).not.toMatch(/SQLITE|readonly/i);
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    expect(useNotices.getState().errors).toEqual([]);

    // Without a path on the error, the line names the setting only and never guesses a folder.
    updateSettings.mockRejectedValueOnce(
      new Error("SQLITE_READONLY: attempt to write a readonly database"),
    );
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn’t save “Keep pages as they look”. IncarnaMind isn’t allowed to change that file or folder.",
    );

    const saved = baseSettings("en");
    saved.user.keepWebPageLook = false;
    updateSettings.mockResolvedValueOnce(saved);
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  test("Your name shows save failures in place in Chinese and keeps the unsaved draft", async () => {
    const { AuthorNameSettings } = await import(
      "../../src/renderer/src/components/AuthorNameSettings"
    );
    updateSettings.mockRejectedValueOnce(readonlyWithPath());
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
    expect(alert?.textContent).toBe(`未能保存“你的名字”：IncarnaMind 没有权限修改 ${DB_PATH}。`);
    expect(input?.value).toBe("Lin Wei");
    expect(useNotices.getState().errors).toEqual([]);
  });

  test("Appearance shows save failures in place naming Appearance and the path, and reverts the page theme", async () => {
    const { AppearanceRow } = await import("../../src/renderer/src/components/AppearanceSettings");
    updateSettings.mockRejectedValueOnce(readonlyWithPath());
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
    expect(alert?.textContent).toBe(
      `Couldn’t save “Appearance”: IncarnaMind isn’t allowed to change ${DB_PATH}.`,
    );
    expect(useNotices.getState().errors).toEqual([]);
  });

  test("Privacy switches and Reset install ID show save failures naming the setting and path, and revert the switch", async () => {
    const { PrivacySettings: PrivacySettingsView } = await import(
      "../../src/renderer/src/components/PrivacySettings"
    );
    getPrivacySettings = vi.fn(async () => basePrivacy);
    updatePrivacySettings.mockRejectedValueOnce(readonlyWithPath());
    const { useNotices } = await mount(createElement(PrivacySettingsView), "en");

    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="automatic-update-checks"]',
    );
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });

    const updateRow = container.querySelector('[data-traffic-id="update-check"]');
    expect(updateRow?.querySelector('[role="alert"]')?.textContent).toBe(
      `Couldn’t save “Update checks”: IncarnaMind isn’t allowed to change ${DB_PATH}.`,
    );
    expect(toggle?.getAttribute("aria-checked")).toBe("true");

    resetUsageInstallId.mockRejectedValueOnce(readonlyWithPath());
    const resetButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="usage-data-reset-id"]',
    );
    expect(resetButton).not.toBeNull();
    await act(async () => {
      resetButton?.click();
      await Promise.resolve();
    });

    const usageRow = container.querySelector('[data-traffic-id="usage-data"]');
    expect(usageRow?.querySelector('[role="alert"]')?.textContent).toBe(
      `Couldn’t save “Usage data”: IncarnaMind isn’t allowed to change ${DB_PATH}.`,
    );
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
          providers: [{ id: "p1", name: "Anthropic", kind: "anthropic", service: null } as never],
          groups: [
            {
              provider: { id: "p1", name: "Anthropic", kind: "anthropic", service: null },
              models: ["m1", "m2"],
              cloud: [],
              about: {},
            } as never,
          ],
          onSave: save,
        }),
        createElement(SettingSaveProblem, { failed, setting: "Answers" }),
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
      "Couldn’t save “Answers”. IncarnaMind isn’t allowed to change that file or folder.",
    );
    expect(select?.value).toBe("p1\nm1");
    expect(useNotices.getState().errors).toEqual([]);
  });

  test("the Answers picker outside Settings restores its choice after a refused save", async () => {
    const { RoleSelect } = await import("../../src/renderer/src/components/ai/RoleSelect");
    updateSettings.mockRejectedValueOnce(new Error("attempt to write a readonly database"));
    const provider = { id: "p1", name: "Anthropic", kind: "anthropic", service: null };
    const { useAppStore, useNotices } = await mount(
      createElement(RoleSelect, {
        id: "answers-model",
        providers: [provider as never],
        groups: [{ provider, models: ["m1", "m2"], cloud: [], about: {} } as never],
      }),
      "en",
    );
    const initial = baseSettings("en");
    initial.user.chatModel = { providerId: "p1", modelId: "m1" };
    await act(async () => {
      useAppStore.setState({ settings: initial } as never);
    });
    const select = container.querySelector<HTMLSelectElement>(
      '[data-testid="model-default-chatModel"]',
    );
    if (!select) throw new Error("Missing model picker");
    const key = Object.keys(select).find((name) => name.startsWith("__reactProps$"));
    if (!key) throw new Error("Missing picker props");
    const props = () =>
      (select as unknown as Record<string, { value: string; onChange(event: unknown): void }>)[key];
    await act(async () => {
      props()?.onChange({ target: { value: "p1\nm2" } });
      await Promise.resolve();
    });
    expect(updateSettings).toHaveBeenCalledWith({
      user: { chatModel: { providerId: "p1", modelId: "m2" } },
    });
    expect(props()?.value).toBe("p1\nm1");
    expect(useNotices.getState().errors).toHaveLength(0);
    expect(
      container.querySelector('[data-testid="model-default-chatModel-problem"]')?.textContent,
    ).toContain("Checks, edits and meetings");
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

  test("LocalOnlyRow names the setting and real secrets path on failure, and keeps its old state (B4)", async () => {
    const { LocalOnlyRow } = await import(
      "../../src/renderer/src/components/providers/LocalOnlySetting"
    );
    setLocalOnly.mockRejectedValueOnce(
      new Error(`EACCES: permission denied, open '${SECRETS_PATH}'`),
    );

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
      `Couldn’t save “Keep everything on this computer”: IncarnaMind isn’t allowed to change ${SECRETS_PATH}.`,
    );
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    expect(useNotices.getState().errors).toEqual([]);

    setLocalOnly.mockRejectedValueOnce(
      new SecretsFileDamagedError("/tmp/incarnamind-test/secrets.json"),
    );
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn’t save “Keep everything on this computer”: /tmp/incarnamind-test/secrets.json is damaged.",
    );
  });

  test("Open at login keeps its own file-specific wording and names the setting on an unworded failure", async () => {
    const { BackgroundSettings } = await import(
      "../../src/renderer/src/components/BackgroundSettings"
    );
    getOpenAtLogin = vi.fn(async () => ({ supported: true, on: false, needsApproval: false }));
    setOpenAtLogin.mockRejectedValueOnce(
      new TranslatableError({
        key: "error.openAtLogin.notWritten",
        values: { path: "/tmp/incarnamind-test/login-item.json" },
      }),
    );

    await mount(createElement(BackgroundSettings), "en");
    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="open-at-login-switch"]',
    );
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="open-at-login-problem"]')?.textContent).toBe(
      "Couldn’t change /tmp/incarnamind-test/login-item.json, which opens IncarnaMind at login. Check its permissions or remove it.",
    );
    expect(toggle?.getAttribute("aria-checked")).toBe("false");

    setOpenAtLogin.mockRejectedValueOnce(
      new Error("EACCES: permission denied, open '/tmp/autostart.desktop'"),
    );
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="open-at-login-problem"]')?.textContent).toBe(
      "Couldn’t save “Open at login”: IncarnaMind isn’t allowed to change /tmp/autostart.desktop.",
    );
  });

  test("TranscriptionSetUp names Meeting transcription and the real path when saving the chosen route fails", async () => {
    const { TranscriptionSetUp } = await import(
      "../../src/renderer/src/components/meetings/TranscriptionSetUp"
    );
    updateSettings.mockRejectedValueOnce(readonlyWithPath());
    const service = {
      route: "soniox",
      key: "own",
      hasKey: false,
      keyChecked: false,
      keyUrl: null,
      liveSpeakers: true,
      recipient: "Soniox",
      dataUse: null,
      perHour: { amount: 0, currency: "USD" },
      wordsCost: null,
      missingLanguages: [],
      languages: [],
    } as never;

    await mount(createElement(TranscriptionSetUp, { service, onDone: () => undefined }), "en");
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="transcription-key-input"]',
    );
    const valueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      if (input) {
        valueSetter?.call(input, "soniox-valid-key");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const form = container.querySelector("form");
    await act(async () => {
      form?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="transcription-key-problem"]')?.textContent).toBe(
      `Couldn’t save “Meeting transcription”: IncarnaMind isn’t allowed to change ${DB_PATH}.`,
    );
  });

  test("OutputLocationSettings names the setting and failing path when Linked folder writing fails to save", async () => {
    const { OutputLocationSettings } = await import(
      "../../src/renderer/src/components/OutputLocationSettings"
    );
    getOutputSettings = vi.fn(async () => ({
      location: "/tmp/exports",
      suggested: "/tmp/exports",
      linkedFolders: [
        {
          linkedFolderId: "lf-1",
          path: "/tmp/Cases",
          allowed: false,
          decidedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    }));
    setLinkedFolderWriting.mockRejectedValueOnce(readonlyWithPath());

    await mount(createElement(OutputLocationSettings), "en");
    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="linked-folder-writing-switch"]',
    );
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });

    const row = container.querySelector('[data-testid="linked-folder-writing-row"]');
    expect(row?.querySelector('[role="alert"]')?.textContent).toBe(
      `Couldn’t save “New files in Linked folders”: IncarnaMind isn’t allowed to change ${DB_PATH}.`,
    );
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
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

// #5068: no AI model can be set up any more, so the switch could only say it is paused.
describe("Settings › General › Writing", () => {
  test("shows only while an AI model is set up, with its switch as it was", async () => {
    const { SuggestionSettings } = await import(
      "../../src/renderer/src/components/SuggestionSettings"
    );
    const { useAppStore } = await mount(createElement(SuggestionSettings), "en");
    const { chatReadiness: before } = useAppStore.getState();
    const settings = baseSettings("en");
    settings.user.suggestWhileWriting = true;
    const given = (chatReadiness: unknown) =>
      act(async () => useAppStore.setState({ settings, chatReadiness } as never));
    const checked = () =>
      container.querySelector('[data-testid="suggestion-switch"]')?.getAttribute("aria-checked");
    try {
      await given({ ready: false, reason: "no-provider" });
      expect(container.innerHTML).toBe("");
      await given({ ready: false, reason: "local-mode", modelId: "sonnet" });
      expect(checked()).toBe("true");
      await given({ ready: true, modelId: "sonnet" });
      expect(checked()).toBe("true");
    } finally {
      useAppStore.setState({ chatReadiness: before });
    }
  });
});
