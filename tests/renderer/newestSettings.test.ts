/** The window keeps the newest settings while a language's words are still loading (#2006). */
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Settings, SettingsPatch } from "../../src/core/api";
import type { Language } from "../../src/core/language";

const words = vi.hoisted(() => ({ waiting: [] as (() => void)[] }));
vi.mock("../../src/shared/i18n", async (original) => ({
  ...(await original<typeof import("../../src/shared/i18n")>()),
  ensureLanguage: (language: string) =>
    language === "en"
      ? Promise.resolve()
      : new Promise<void>((loaded) => words.waiting.push(loaded)),
}));

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const inLanguage = (language: Language) => ({ language }) as Settings;
const core = {
  changed: [] as ((settings: Settings) => void)[],
  on: (event: string, listener: (settings: Settings) => void) => {
    if (event === "settings.changed") core.changed.push(listener);
    return () => undefined;
  },
  updateSettings: async ({ user }: SettingsPatch) => inLanguage(user?.language as Language),
};
const bridge = new Proxy(core, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(page.defaultView, { incarnamind: bridge, incarnamindFiles: bridge });
vi.stubGlobal("window", page.defaultView);
vi.stubGlobal("document", page);
vi.stubGlobal("navigator", { userAgent: "node", languages: ["en"] });

const { useAppStore } = await import("../../src/renderer/src/store");

const shown = () => useAppStore.getState().settings?.language;
const change = (language: Language) => {
  for (const tell of core.changed) tell(inLanguage(language));
};
const chineseLoaded = async () => {
  for (const loaded of words.waiting.splice(0)) loaded();
  await new Promise((resolve) => setImmediate(resolve));
};

beforeEach(() => {
  words.waiting.length = 0;
  useAppStore.setState({ settings: null });
});

describe("settings that change while a language loads", () => {
  // protects=a window whose language was changed to Chinese and back stays in English, whenever the Chinese words arrive; fails_when=the older settings land last and the window turns Chinese while the setting says English
  test("the newer ones stay, when both come from another window", async () => {
    change("zh-CN");
    change("en");
    await vi.waitFor(() => expect(shown()).toBe("en"));
    await chineseLoaded();
    expect(shown()).toBe("en");
  });

  // protects=the same for a change made in this window; fails_when=the answer to the earlier change lands last
  test("the newer ones stay, when both are saved here", async () => {
    const { saveSettings } = useAppStore.getState();
    const first = saveSettings({ user: { language: "zh-CN" } });
    await saveSettings({ user: { language: "en" } });
    await vi.waitFor(() => expect(words.waiting).toHaveLength(1));
    await chineseLoaded();
    await first;
    expect(shown()).toBe("en");
  });

  // protects=choosing a language not loaded yet still changes the window once its words are there; fails_when=the change is dropped, or shown before its words
  test("a new language shows once its words are there", async () => {
    change("en");
    await vi.waitFor(() => expect(shown()).toBe("en"));
    change("zh-CN");
    expect(shown()).toBe("en");
    await chineseLoaded();
    expect(shown()).toBe("zh-CN");
  });
});
