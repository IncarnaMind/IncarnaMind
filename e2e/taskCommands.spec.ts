import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  createDataFolder,
  dismissChatSetup,
  enterContent,
  launchApp,
  leaveFirstOpen,
  newMind,
  notificationsShown,
  pointAndClick,
  recordNotifications,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  startScriptedTask,
} from "./app";

/*
 * Tasks from the keyboard (#1255): Pause, Resume and Stop in ⌘K while a Task
 * runs or is paused, Stop on ⌘. (Ctrl+. elsewhere) in Stop's tooltip, Stop on
 * a Task's row in the Tasks chip's popover, "Show Tasks" always offered (saying
 * "No Tasks yet. Start Research or a comparison and it shows here." when there
 * is nothing to show, and opening in a first open), Research… with no Note
 * open planning with "Write into: New note", Plan kept on a finished Task, and
 * the General page's switch for Task notifications. Set INCARNAMIND_SCREENSHOTS
 * to a folder to also save screenshots.
 */
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function screenshot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const tasksOf = (window: Page) =>
  window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listTasks(),
  );

const mindIdOf = async (window: Page, name: string): Promise<string> => {
  let id = "";
  await expect
    .poll(async () => {
      id = await window.evaluate(
        async (wanted) =>
          (
            await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds()
          ).find((mind) => (mind.title || mind.autoTitle) === wanted)?.id ?? "",
        name,
      );
      return id;
    })
    .not.toBe("");
  return id;
};

test("Show Tasks opens the popover in a first open, and nothing opens by itself when the band comes back", async () => {
  test.setTimeout(90_000);
  const { app, window } = await launchApp(dataDir, { examples: true });
  await setWindowSize(app, window, 1440, 860);
  // The popover's owner lives in the tab strip's band, which a first open draws as any other.
  await expect(window.getByTestId("tab-list")).toBeVisible();

  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(">show tasks");
  await window.keyboard.press("Enter");
  const popover = window.getByTestId("tasks-popover");
  await expect(popover).toBeVisible();
  await expect(popover.getByTestId("tasks-popover-empty")).toBeVisible();
  await expect(window.getByTestId("tasks-anchor")).toHaveCount(1);
  await window.keyboard.press("Escape");
  await expect(popover).toBeHidden();

  // Nothing was left waiting to open once the first open is done.
  await leaveFirstOpen(window);
  await expect(window.getByTestId("tab-list")).toBeVisible();
  await expect(window.getByTestId("tasks-chip")).toHaveCount(0);
  await expect(popover).toBeHidden();
  await app.close();
});

/** One Task, as the core lists it. */
const taskById = async (window: Page, id: string) =>
  (await tasksOf(window)).find((task) => task.id === id);

test("a Task's row keeps the focus after its action, and the row fits more than one action", async () => {
  test.setTimeout(120_000);
  const folder = await createDataFolder();
  try {
    const { app, window } = await launchApp(dataDir, { scriptedTasks: true });
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 860);
    await newMind(window);
    await window.keyboard.type("Row actions");
    await window.keyboard.press("Enter");
    const mind = await mindIdOf(window, "Row actions");
    const stopping = await startScriptedTask(app, mind, { folder, files: ["a.txt"] });
    const other = await startScriptedTask(app, mind, { folder, files: ["b.txt"] });
    await expect(window.getByTestId("tasks-chip")).toHaveText("2 needs you");

    await window.keyboard.press("ControlOrMeta+k");
    await window.keyboard.type(">show tasks");
    await window.keyboard.press("Enter");
    const popover = window.getByTestId("tasks-popover");
    await expect(popover.getByTestId("tasks-popover-row")).toHaveCount(2);

    // The row's actions fit a second one beside the first, in the popover's width: Pause and Steer come next.
    const layout = await window.evaluate((id) => {
      const item = document.querySelector<HTMLElement>(
        `[data-testid="tasks-popover"] [data-task="${id}"]`,
      );
      const actions = item?.querySelector<HTMLElement>(".tasks-popover-actions");
      const pop = document.querySelector('[data-testid="tasks-popover"]')?.getBoundingClientRect();
      if (!actions || !pop) return null;
      const extra = document.createElement("button");
      extra.type = "button";
      extra.textContent = "Pause";
      actions.append(extra);
      const boxes = [...actions.querySelectorAll("button")].map((each) =>
        each.getBoundingClientRect(),
      );
      const [first] = boxes;
      const row = item?.querySelector("button")?.getBoundingClientRect();
      return {
        buttons: boxes.length,
        oneLine: first !== undefined && boxes.every((box) => Math.abs(box.top - first.top) < 1),
        inside:
          first !== undefined &&
          boxes.every((box) => box.left >= pop.left && box.right <= pop.right),
        besideTheRow: first !== undefined && row !== undefined && first.left >= row.right - 1,
      };
    }, stopping);
    expect(layout).toEqual({ buttons: 2, oneLine: true, inside: true, besideTheRow: true });

    // Stopping it from its row, by keyboard, keeps the focus on that row, now in Recent.
    const stopOf = (id: string) =>
      popover.locator(`[data-task="${id}"] [data-testid="tasks-popover-stop"]`);
    await popover.locator(`[data-task="${stopping}"] [data-testid="tasks-popover-row"]`).focus();
    await window.keyboard.press("ArrowDown");
    await expect(stopOf(stopping)).toBeFocused();
    await window.keyboard.press("Enter");
    await expect.poll(async () => (await taskById(window, stopping))?.status).toBe("stopped");
    await expect(
      popover.locator(`[data-task="${stopping}"] [data-testid="tasks-popover-row"]`),
    ).toBeFocused();
    expect((await taskById(window, other))?.finishedAt).toBeNull();
    await app.close();
  } finally {
    await removeDataFolder(folder);
  }
});

test("the General page's Task notifications switch is on by default; off, a needing Task says nothing and still lists", async () => {
  test.setTimeout(120_000);
  const folder = await createDataFolder();
  try {
    const { app, window } = await launchApp(dataDir, { scriptedTasks: true });
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 860);
    await recordNotifications(app);
    await newMind(window);
    await window.keyboard.type("Credit memo");
    await window.keyboard.press("ControlOrMeta+t");
    // Typed once the new tab's text has the focus, or the first keys land in the last Note.
    await enterContent(window);
    await window.keyboard.type("Notes");
    const memo = await mindIdOf(window, "Credit memo");

    // Settings › General: the switch is there, on, in English and Chinese.
    await window.keyboard.press("ControlOrMeta+,");
    const settings = window.getByTestId("settings");
    await expect(settings).toBeVisible();
    const toggle = window.getByTestId("task-notification-switch");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(settings).toContainText("Notifications");
    await expect(settings).toContainText("Task notifications");
    await screenshot(window, "settings-task-notifications-en-1440");
    await setLanguage(window, "zh-CN");
    await expect(settings).toContainText("任务通知");
    await setLanguage(window, "en");
    await pointAndClick(window, toggle);
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await window.keyboard.press("Escape");
    await expect(settings).toBeHidden();

    // Its Note off screen, the Task needs the User: the list shows it, and nothing else does.
    const taskId = await startScriptedTask(app, memo, { folder, files: ["a.txt"] });
    const chip = window.getByTestId("tasks-chip");
    await expect(chip).toHaveText("1 needs you");
    await window.keyboard.press("ControlOrMeta+k");
    await window.keyboard.type(">show tasks");
    await window.keyboard.press("Enter");
    const popover = window.getByTestId("tasks-popover");
    await expect(popover.getByTestId("tasks-popover-row")).toContainText(
      "Credit memo · Waiting for your approval",
    );
    await expect(popover.getByTestId("tasks-popover-stop")).toHaveText("Stop");
    const needs = (await tasksOf(window)).find((task) => task.id === taskId);
    expect(needs?.finishedAt).toBeNull();
    expect(needs?.ask).not.toBeNull();
    await window.keyboard.press("Escape");
    await expect(popover).toBeHidden();

    // Its ask answered, the Task runs to its end: both the state that would have notified and
    // the one at its finish have passed, and neither raised anything.
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const [ask] = (await bridge.listApprovalRequests()).filter((each) => each.taskId === id);
      if (!ask) throw new Error("The Task is not asking for approval.");
      await bridge.respondToApproval(ask.requestId, "allow-once");
    }, taskId);
    await expect.poll(async () => (await taskById(window, taskId))?.status).toBe("done");
    expect(await notificationsShown(app)).toEqual([]);
    await app.close();
  } finally {
    await removeDataFolder(folder);
  }
});
