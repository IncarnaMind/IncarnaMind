import { expect, type Page, test } from "@playwright/test";
import { openFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  mindWrittenBefore,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";
import { endFeel, startFeel } from "./feel";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const LONG = Array.from({ length: 60 }, (_, index) => ({
  note: `Paragraph ${index + 1}: the harbour log for the week lists arrivals, tides, cargo and the weather at the pier, in the order they came.`,
}));

const tabNamed = (window: Page, title: string) =>
  window.locator(`[data-testid="mind-tab"][title=${JSON.stringify(title)}]`);

async function openMind(window: Page, title: string) {
  await openFromAll(window, title, false);
  await expect(tabNamed(window, title)).toHaveAttribute("aria-selected", "true");
}

test("switching tabs back and forth", async () => {
  const run = await startFeel(dataDir, "tabs");
  const { app, window, feel } = run;
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  for (const title of ["Harbour log", "Cargo", "Weather"]) {
    await mindWrittenBefore(window, title, LONG);
  }
  await openMind(window, "Weather");
  await openMind(window, "Cargo");
  await openMind(window, "Harbour log");
  for (const id of ["home-tab", "library-tab"]) {
    const tab = window.getByTestId(id);
    if ((await tab.count()) > 0) await tab.locator("..").getByTestId("tab-close").click();
  }
  await pointAndClick(window, tabNamed(window, "Weather"));
  await expect(tabNamed(window, "Weather")).toHaveAttribute("aria-selected", "true");

  const scroller = window.locator('[data-testid="mind-scroller"]:visible');
  const readScrollTop = () => scroller.evaluate((element) => element.scrollTop);

  await feel.step("scroll the Mind", async () => {
    const editor = window.locator('[data-testid="mind-editor"]:visible');
    const box = await editor.boundingBox();
    if (!box) throw new Error("The Mind isn't showing.");
    await window.mouse.move(box.x + box.width / 2, box.y + 200);
    await window.mouse.wheel(0, 1500);
    await expect(editor.getByText("Paragraph 30:")).toBeInViewport();
  });
  const savedScrollTop = await readScrollTop();
  expect(savedScrollTop).toBeGreaterThan(200);

  for (const [step, title] of [
    ["to the first tab", "Harbour log"],
    ["to the second tab", "Cargo"],
    ["back to the third tab", "Weather"],
  ] as const) {
    await feel.step(step, async () => {
      await pointAndClick(window, tabNamed(window, title));
      await expect(tabNamed(window, title)).toHaveAttribute("aria-selected", "true");
    });
  }
  await expect(
    window.locator('[data-testid="mind-editor"]:visible').getByText("Paragraph 30:"),
  ).toBeInViewport();
  expect(Math.abs((await readScrollTop()) - savedScrollTop)).toBeLessThanOrEqual(2);

  await feel.step("next tab by keyboard", async () => {
    await window.keyboard.press("Control+Tab");
    await expect(tabNamed(window, "Harbour log")).toHaveAttribute("aria-selected", "true");
  });
  await feel.step("back by keyboard", async () => {
    await window.keyboard.press("Control+Shift+Tab");
    await expect(tabNamed(window, "Weather")).toHaveAttribute("aria-selected", "true");
  });
  await expect(
    window.locator('[data-testid="mind-editor"]:visible').getByText("Paragraph 30:"),
  ).toBeInViewport();
  expect(Math.abs((await readScrollTop()) - savedScrollTop)).toBeLessThanOrEqual(2);

  await endFeel(run);
});
