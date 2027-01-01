import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { settingsPageLabels } from "../src/renderer/src/settingsPages";
import { translate } from "../src/shared/i18n";
import { createFakeOpenAI } from "../tests/helpers/fakeOpenAI";
import {
  closeSettings,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  openSettings,
  removeDataFolder,
  runCommandNamed,
  runCommandWorded,
  setLanguage,
  setWindowSize,
  signInWithChatGpt,
} from "./app";

/*
 * Settings has its pages (General, AI, Meetings, Connectors, Skills, Agents, Privacy), and every
 * setting there was before is on one of them. Set INCARNAMIND_SCREENSHOTS to a folder to also save a
 * screenshot of each page.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

/** Each page, its name in the list, and the sections on it. */
const PAGES = [
  {
    page: "general",
    name: "General",
    sections: [
      "language-settings",
      "appearance-settings",
      "spending-cap-moved",
      "motion-settings",
      "saved-web-pages-settings",
      "evidence-settings",
      "output-location-settings",
      "data-folder-settings",
      "about-settings",
    ],
  },
  {
    page: "ai",
    name: "AI",
    sections: [
      "agents-settings",
      "ai-jobs",
      "ai-document-search",
      "rerank-settings",
      "your-providers",
      "built-in-row",
      "ai-limits",
      "local-only-setting",
      "spending-cap-settings",
    ],
  },
  { page: "meetings", name: "Meetings", sections: ["meetings-settings"] },
  {
    page: "privacy",
    name: "Privacy",
    sections: ["consent-settings", "network-traffic"],
  },
] as const;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

async function shot(window: Page, name: string) {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

test("Settings lists its pages, and each holds its settings", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await connectLocalChatModel(window);
    await window.getByRole("button", { name: "Settings" }).click();
    const settings = window.getByTestId("settings");
    const nav = settings.getByTestId("settings-nav");
    await expect(nav.getByRole("button")).toHaveText(PAGES.map((each) => each.name));
    await expect(settings.getByTestId("settings-nav-connectors")).toHaveCount(0);
    await expect(settings.getByTestId("settings-nav-skills")).toHaveCount(0);

    for (const { page, name, sections } of PAGES) {
      await nav.getByRole("button", { name, exact: true }).click();
      await expect(settings).toHaveAttribute("data-page", page);
      await expect(settings.getByTestId("settings-page-title")).toHaveText(name);
      const content = settings.getByTestId(`settings-page-${page}`);
      for (const section of sections) {
        await expect(content.getByTestId(section), `${name}: ${section}`).toBeAttached();
      }
      await shot(window, `settings-${page}`);
    }
  } finally {
    await app.close();
  }
});

// protects=⌘K opens Settings at each part it names, by typing its words and pressing Enter, in English and Chinese; fails_when=a row opens another page, or opens the page with the part it names out of view
test("⌘K opens Settings at the part it names", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1024, 720);
    const settings = window.getByTestId("settings");
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      for (const page of ["meetings", "privacy"] as const) {
        const label = translate(language, "command.settings.page", {
          page: translate(language, settingsPageLabels[page]),
        });
        await runCommandWorded(window, `settings.${page}`, label);
        await expect(settings).toHaveAttribute("data-page", page);
        await closeSettings(window);
      }
      for (const { id, name, part } of [
        {
          id: "settings.outputLocation",
          name: "outputLocation.linked.title",
          part: "output-location-settings",
        },
        { id: "settings.background", name: "settings.background", part: "background-settings" },
        { id: "settings.callOffers", name: "settings.callOffers", part: "call-offers" },
      ] as const) {
        await runCommandNamed(window, id, name);
        await expect(settings).toHaveAttribute("data-page", "general");
        await expect(settings.getByTestId(part), `${language}: ${id}`).toBeInViewport();
        await closeSettings(window);
      }
    }
  } finally {
    await app.close();
  }
});

test("a press on the dimmed area closes Settings, and one inside it doesn't", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 800);
    await window.getByRole("button", { name: "Settings" }).click();
    const settings = window.getByTestId("settings");
    await expect(settings).toBeVisible();

    // Inside: a page's name switches the page and leaves Settings open.
    await settings.getByTestId("settings-nav-ai").click();
    await expect(settings).toHaveAttribute("data-page", "ai");
    await expect(settings).toBeVisible();

    // Outside: the press lands on the dimmed area, clear of Settings, and closes it.
    const box = await settings.boundingBox();
    if (!box) throw new Error("Settings isn't on the page.");
    expect(box.x).toBeGreaterThan(24);
    await window.mouse.click(box.x - 24, box.y + box.height / 2);
    await expect(settings).toBeHidden();
  } finally {
    await app.close();
  }
});

test("the list of pages works by keyboard, with a focus ring", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await window.getByRole("button", { name: "Settings" }).click();
    const settings = window.getByTestId("settings");
    const models = settings.getByTestId("settings-nav-ai");
    // Tab reaches the list the way a keyboard user would (a focus() call shows no ring).
    for (let step = 0; step < 12; step += 1) {
      if (await models.evaluate((each) => each === document.activeElement)) break;
      await window.keyboard.press("Tab");
    }
    await expect(models).toBeFocused();
    expect(await models.evaluate((each) => getComputedStyle(each).outlineStyle)).not.toBe("none");
    await window.keyboard.press("Enter");
    await expect(settings).toHaveAttribute("data-page", "ai");
    await window.keyboard.press("Tab");
    await expect(settings.getByTestId("settings-nav-meetings")).toBeFocused();
    await window.keyboard.press("Space");
    await expect(settings).toHaveAttribute("data-page", "meetings");
  } finally {
    await app.close();
  }
});

test("the pages are named in Chinese too", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await connectLocalChatModel(window);
    await window.evaluate(async () =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: "zh-CN" },
      }),
    );
    await window.getByRole("button", { name: "设置" }).click();
    const nav = window.getByTestId("settings-nav");
    const chinese = [
      ["general", "通用"],
      ["ai", "AI"],
      ["meetings", "会议"],
      ["privacy", "隐私"],
    ] as const;
    await expect(nav.getByRole("button")).toHaveText(chinese.map(([, name]) => name));
    for (const [page] of chinese) {
      await window.getByTestId(`settings-nav-${page}`).click();
      await expect(window.getByTestId("settings")).toHaveAttribute("data-page", page);
      if (page === "ai") await expect(window.getByTestId("settings-page-title")).toHaveText("AI");
      await shot(window, `settings-${page}-zh`);
    }
  } finally {
    await app.close();
  }
});

test("signed in with ChatGPT, the plan's model is chosen in one place: the Answers default", async () => {
  // A local stand-in for OpenAI: the sign-in and the account's models, with no network or account.
  const openai = await createFakeOpenAI();
  const { app, window } = await launchApp(dataDir, { chatGpt: openai.endpoints.issuer });
  try {
    await dismissChatSetup(window);
    // No plan is added in IncarnaMind (#3767): this one is saved and signed in through the bridge.
    await signInWithChatGpt(app, window, openai);
    const settings = await openSettings(window, "ai");
    await settings.getByTestId("provider-row").click();
    const plan = settings.getByTestId("chatgpt-settings");
    await expect(plan.getByTestId("chatgpt-account")).toHaveText(
      "Signed in as reader@example.com.",
    );

    // The plan's own page keeps the account, its usage, a test and Sign out: no second model choice.
    await expect(plan.getByTestId("chatgpt-in-use")).toContainText("Using ChatGPT plan");
    await expect(plan.getByTestId("chatgpt-manage-usage")).toBeVisible();
    await expect(plan.getByRole("combobox")).toHaveCount(0);
    await expect(plan.getByTestId("chatgpt-use")).toHaveCount(0);
    await expect(plan.getByTestId("chatgpt-test")).toBeVisible();
    await expect(plan.getByTestId("chatgpt-sign-out")).toBeVisible();

    // With no model before, the plan became the default: Answers offers the account's models,
    // under the plan that includes them, and the plan is one row that says it is signed in.
    await settings.getByTestId("models-back").click();
    await expect(settings.getByTestId("provider-row")).toHaveText([/^ChatGPT plan/]);
    await expect(settings.getByTestId("provider-row").getByTestId("account-state")).toHaveText(
      "Signed in",
    );
    const model = settings.getByRole("combobox", { name: "Checks, edits and meetings" });
    await expect(model.locator("optgroup")).toHaveAttribute(
      "label",
      "Included in your ChatGPT plan",
    );
    await expect(model.locator("option")).toHaveText([
      "GPT-6.1 Sol · ChatGPT plan",
      "GPT-6 Luna · ChatGPT plan",
    ]);
    await expect(model).toHaveValue(/\ngpt-6\.1-sol$/);

    // Another of the plan's models, chosen there, becomes the default.
    await model.selectOption({ label: "GPT-6 Luna · ChatGPT plan" });
    await expect
      .poll(async () =>
        window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await bridge.getSettings()).user.chatModel?.modelId;
        }),
      )
      .toBe("gpt-6-luna");
    await expect(model).toHaveValue(/\ngpt-6-luna$/);
  } finally {
    await app.close();
    await openai.close();
  }
});

test("a setting whose save fails says which setting and where in place, in English and Chinese, with no corner notice", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 800);
    const dbPath = join(dataDir, "incarnamind.db");
    const failNextSettingsSave = async (withPath: boolean) => {
      await app.evaluate(
        ({ ipcMain }, file: string | null) => {
          const channel = "core:updateSettings";
          const handlers = (
            ipcMain as unknown as {
              _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
            }
          )._invokeHandlers;
          const original = handlers.get(channel);
          if (!original) throw new Error("core:updateSettings must be registered.");
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, async () => {
            ipcMain.removeHandler(channel);
            ipcMain.handle(channel, original);
            const suffix = file ? `\n\u2063path:${JSON.stringify(file)}` : "";
            throw new Error(`attempt to write a readonly database${suffix}`);
          });
        },
        withPath ? dbPath : null,
      );
    };

    const settings = await openSettings(window, "general");
    const section = settings.getByTestId("saved-web-pages-settings");
    const toggle = section.getByTestId("keep-web-page-look-switch");
    await section.scrollIntoViewIfNeeded();
    const wasChecked = await toggle.isChecked();

    await failNextSettingsSave(true);
    await toggle.click();
    const problem = section.getByTestId("setting-save-problem");
    await expect(problem).toHaveText(
      `Couldn’t save “Keep pages as they look”: IncarnaMind isn’t allowed to change ${dbPath}.`,
    );
    expect(await toggle.isChecked()).toBe(wasChecked);
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await problem.scrollIntoViewIfNeeded();
    await motionSettled(window);
    await test.info().attach("setting-save-problem-en", {
      body: await window.screenshot(),
      contentType: "image/png",
    });

    // When an error has no path, only the setting is named (no path is guessed).
    await failNextSettingsSave(false);
    await toggle.click();
    await expect(problem).toHaveText(
      "Couldn’t save “Keep pages as they look”. IncarnaMind isn’t allowed to change that file or folder.",
    );
    expect(await toggle.isChecked()).toBe(wasChecked);

    // Retrying once writable clears the in-place error and saves.
    await toggle.click();
    await expect(problem).toHaveCount(0);
    expect(await toggle.isChecked()).toBe(!wasChecked);

    // Same in-place error in Simplified Chinese.
    await setLanguage(window, "zh-CN");
    await failNextSettingsSave(true);
    await toggle.click();
    await expect(problem).toHaveText(
      `未能保存“保留网页原貌”：IncarnaMind 没有权限修改 ${dbPath}。`,
    );
    expect(await toggle.isChecked()).toBe(!wasChecked);
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await problem.scrollIntoViewIfNeeded();
    await motionSettled(window);
    await test.info().attach("setting-save-problem-zh-CN", {
      body: await window.screenshot(),
      contentType: "image/png",
    });
  } finally {
    await app.close();
  }
});
