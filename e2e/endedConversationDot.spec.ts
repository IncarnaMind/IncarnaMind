/**
 * A request that ends while its Note isn't in front leaves a quiet sign on its conversation in the
 * sidebar until the Note is opened (#4603), after the app is opened again too.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openFromAll } from "./all";
import {
  capture,
  createDataFolder,
  dismissChatSetup,
  mindWrittenBefore,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi, writeOwnAiScenario } from "./ownAiStandIn";

let dataDir: string;
let homeDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  homeDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(homeDir);
  await removeDataFolder(scenarioDir);
});

const TITLE = "Plan";
const launch = () =>
  launchWithOwnAi(dataDir, {
    home: homeDir,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
const row = (window: Page) =>
  window.getByTestId("sidebar-conversation").filter({ hasText: TITLE }).first();
const endedDot = (window: Page) => row(window).getByTestId("conversation-ended-dot");
const stage = (key: string) => readFile(join(scenarioDir, `stage.${key}`), "utf8").catch(() => "");

/** Sends a request held before it starts, closes the Note's tab, then lets it run to its end. */
async function endWithTabClosed(window: Page, scenario: Record<string, unknown>): Promise<void> {
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  const mindId = await mindWrittenBefore(window, TITLE, [{ note: "The budget holds." }]);
  await openFromAll(window, TITLE, false);
  await writeOwnAiScenario(scenarioDir, { key: "a", holdBeforeStart: 1, ...scenario });
  await pointAndClick(window, window.locator('[data-testid="note-ask-input"]:visible').first());
  await window.keyboard.type("Make the budget line firmer");
  await window.keyboard.press("Enter");
  await expect.poll(() => stage("a"), { timeout: 20_000 }).toContain("held");
  await expect(row(window).getByTestId("conversation-live-dot")).toBeVisible();
  const tab = window.locator(`[role="tab"][data-mind-id="${mindId}"]`).first();
  await tab.hover();
  await pointAndClick(window, tab.locator("..").getByTestId("tab-close"));
  await expect(window.locator(`[role="tab"][data-mind-id="${mindId}"]`)).toHaveCount(0);
  await writeFile(join(scenarioDir, "step.a"), "1");
}

// protects=a request that finishes while its Note's tab is closed leaves a quiet sign on its conversation, in words for a screen reader, that stays after the app is opened again and goes when the Note is opened, with nothing in the sidebar moving (#4603); fails_when=the conversation shows nothing once the request ends, the sign is gone after a restart, or it stays once the Note is opened
test("a request that finishes with its Note closed leaves a sign until the Note is opened", async () => {
  test.setTimeout(240_000);
  const first = await launch();
  try {
    await setWindowSize(first.app, first.window, 1440, 900);
    await endWithTabClosed(first.window, {
      mode: "propose-existing",
      changes: [{ matchText: "The budget holds.", text: "The budget holds firm." }],
    });
    await expect(endedDot(first.window)).toHaveAttribute("data-state", "landed", {
      timeout: 30_000,
    });
    await expect(row(first.window).getByTestId("conversation-live-dot")).toHaveCount(0);
    await expect(row(first.window)).toContainText("Finished");
    for (const scheme of ["light", "dark"] as const) {
      await first.window.emulateMedia({ colorScheme: scheme });
      await capture(first.window, `ended-dot-en-${scheme}-1440`);
    }
  } finally {
    await first.app.close();
  }

  const again = await launch();
  try {
    await setWindowSize(again.app, again.window, 1440, 900);
    await setLanguage(again.window, "zh-CN");
    await expect(endedDot(again.window)).toHaveAttribute("data-state", "landed", {
      timeout: 30_000,
    });
    await expect(row(again.window)).toContainText("已完成");
    for (const scheme of ["light", "dark"] as const) {
      await again.window.emulateMedia({ colorScheme: scheme });
      await capture(again.window, `ended-dot-zh-CN-${scheme}-1440`);
    }
    const before = await row(again.window).boundingBox();
    await pointAndClick(again.window, row(again.window).getByTestId("sidebar-conversation-open"));
    await expect(again.window.locator('[data-testid="mind-editor"]:visible')).toContainText(
      "The budget holds firm.",
    );
    await expect(endedDot(again.window)).toHaveCount(0);
    expect(await row(again.window).boundingBox()).toEqual(before);
  } finally {
    await again.app.close();
  }
});

// protects=a request that fails while its Note's tab is closed leaves the sign too, saying it didn't finish (#4603); fails_when=a failed request leaves no sign, or the same words as a finished one
test("a request that fails with its Note closed leaves a sign that says it didn't finish", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launch();
  try {
    await setWindowSize(app, window, 1440, 900);
    await endWithTabClosed(window, { mode: "service-error" });
    await expect(endedDot(window)).toHaveAttribute("data-state", "failed", { timeout: 30_000 });
    await expect(row(window)).toContainText("Didn’t finish");
    await capture(window, "ended-dot-failed-en-1440");
  } finally {
    await app.close();
  }
});
