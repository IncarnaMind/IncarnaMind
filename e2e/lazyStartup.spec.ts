import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { catalogModels, catalogProvider } from "../src/core/providers/catalog";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  openSettings,
  removeDataFolder,
  setLanguage,
} from "./app";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

async function parsedScripts(window: Page): Promise<string[]> {
  const client = await window.context().newCDPSession(window);
  const urls: string[] = [];
  client.on("Debugger.scriptParsed", (event) => {
    if (event.url) urls.push(event.url.split("/").pop() ?? event.url);
  });
  await client.send("Debugger.enable");
  await client.detach();
  return urls;
}

async function loadedStylesheets(window: Page): Promise<string[]> {
  return window.evaluate(() =>
    Array.from(document.styleSheets)
      .map((sheet) => sheet.href?.split("/").pop() ?? "")
      .filter(Boolean),
  );
}

test("defers the second dictionary, model catalog, Settings, KaTeX and code highlighting until used (#2006)", async () => {
  const first = await launchApp(dataDir);
  try {
    const { window } = first;
    await dismissChatSetup(window);

    // First window in English parses none of the deferred chunks.
    const initialScripts = await parsedScripts(window);
    const initialCss = await loadedStylesheets(window);
    expect(initialScripts.some((name) => /^en-.*\.js$/.test(name))).toBe(true);
    expect(initialScripts.some((name) => /^zh-CN-.*\.js$/.test(name))).toBe(false);
    expect(initialScripts.some((name) => /^models-.*\.js$/.test(name))).toBe(false);
    expect(initialScripts.some((name) => /^SettingsDialog-.*\.js$/.test(name))).toBe(false);
    expect(initialScripts.some((name) => /^katex-.*\.js$/.test(name))).toBe(false);
    expect(initialCss.some((name) => /^katex-.*\.css$/.test(name))).toBe(false);
    expect(initialScripts.some((name) => /^codeLanguageGrammars-.*\.js$/.test(name))).toBe(false);

    // Opening Settings loads SettingsDialog and the model catalog on demand.
    const settingsButton = window
      .getByTestId("sidebar-footer")
      .getByRole("button", { name: "Settings", exact: true });
    await settingsButton.click();
    const settings = window.getByTestId("settings");
    await expect(settings).toBeVisible();
    await settings.getByTestId("settings-nav-general").click();
    const afterSettings = await parsedScripts(window);
    expect(afterSettings.some((name) => /^SettingsDialog-.*\.js$/.test(name))).toBe(true);
    expect(afterSettings.some((name) => /^models-.*\.js$/.test(name))).toBe(true);

    // Switching language loads the Chinese dictionary on demand with no untranslated flash.
    await settings.getByTestId("language-choice").click();
    const chineseOption = window.getByRole("menuitemradio", { name: "简体中文" });
    await expect(chineseOption).toBeVisible();
    await chineseOption.click();
    await expect(settings.getByTestId("settings-nav-general")).toHaveText("通用");
    const afterChinese = await parsedScripts(window);
    expect(afterChinese.some((name) => /^zh-CN-.*\.js$/.test(name))).toBe(true);

    await window.keyboard.press("Escape");
    await expect(settings).toBeHidden();

    // Switch back to English and insert a formula and a code block.
    await setLanguage(window, "en");
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.type("Check lazy blocks");
    await window.keyboard.press("Enter");

    await window.keyboard.type("/math");
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("math-editor")).toBeFocused();
    await window.keyboard.type("E = mc^2");
    await window.keyboard.press("Enter");
    await expect(editor.locator('[data-type="block-math"] .katex')).toBeVisible();

    const afterMathScripts = await parsedScripts(window);
    const afterMathCss = await loadedStylesheets(window);
    expect(afterMathScripts.some((name) => /^katex-.*\.js$/.test(name))).toBe(true);
    expect(afterMathCss.some((name) => /^katex-.*\.css$/.test(name))).toBe(true);
    expect(afterMathScripts.some((name) => /^codeLanguageGrammars-.*\.js$/.test(name))).toBe(false);

    await window.keyboard.press("Enter");
    await window.keyboard.type("```javascript ");
    await window.keyboard.type("const total = 42;");
    await expect(editor.locator("pre code .hljs-keyword")).toHaveText("const");

    const afterCode = await parsedScripts(window);
    expect(afterCode.some((name) => /^codeLanguageGrammars-.*\.js$/.test(name))).toBe(true);

    // Remember Chinese for the next launch so it loads zh-CN without en.
    await setLanguage(window, "zh-CN");
  } finally {
    await first.app.close();
  }

  const second = await launchApp(dataDir);
  try {
    const { window } = second;
    await expect(
      window.getByTestId("sidebar-footer").getByRole("button", { name: "设置", exact: true }),
    ).toBeVisible();
    const chineseLaunch = await parsedScripts(window);
    expect(chineseLaunch.some((name) => /^zh-CN-.*\.js$/.test(name))).toBe(true);
    expect(chineseLaunch.some((name) => /^en-.*\.js$/.test(name))).toBe(false);
  } finally {
    await second.app.close();
  }
});

test("first Settings open waits for the model catalog before mounting a refused provider's models (#2006)", async () => {
  const launched = await launchApp(dataDir, { fakeChat: true, ollama: "http://127.0.0.1:9" });
  try {
    const { window } = launched;
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    // Only the catalog names a model that isn't one of the default role models. It is read from the
    // catalog, whose weekly update drops the models a provider withdraws.
    const defaults = Object.values(catalogProvider("anthropic")?.roles ?? {});
    const model = catalogModels("anthropic").find(
      ({ id, name }) => !defaults.includes(id) && !name.includes("("),
    );
    if (!model) throw new Error("The catalog has no Anthropic model outside the default roles.");
    // Save a refused Anthropic key without ever opening Settings first.
    await window.evaluate(async (modelId) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-ant-refused-0000",
        modelId,
      });
    }, model.id);

    const beforeSettings = await parsedScripts(window);
    expect(beforeSettings.some((name) => /^SettingsDialog-.*\.js$/.test(name))).toBe(false);

    // Opening Settings › AI for the first time loads SettingsDialog and models.json together so
    // the catalog-backed model list and name are ready on the very first mount.
    const settings = await openSettings(window, "ai");
    const afterSettings = await parsedScripts(window);
    expect(afterSettings.some((name) => /^SettingsDialog-.*\.js$/.test(name))).toBe(true);
    expect(afterSettings.some((name) => /^models-.*\.js$/.test(name))).toBe(true);
    const answers = settings.getByTestId("model-default-chatModel");
    await expect(answers).toContainText(model.name);
  } finally {
    await launched.app.close();
  }
});
