import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { allItem, openAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  enterContent,
  frontMindName,
  launchApp,
  nameMind,
  newMind,
  openPageMenu,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  launchWithOwnAi,
} from "./ownAiStandIn";

let dataDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(scenarioDir);
});

test("a Mind's page has no title field: its first line names it, live, until a name is typed in Rename, and clearing that name goes back to the first line", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 660);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);

  await window.getByTestId("plus-menu").click();
  await window.getByTestId("plus-new-mind").click();
  // The cursor is on the new Mind's first line, with nothing above it.
  await enterContent(window);
  await expect(window.getByTestId("mind-title")).toHaveCount(0);
  const tab = window.getByTestId("mind-tab");
  await expect(tab).toContainText("Untitled");

  await window.keyboard.type("Tides in Bergen");
  await expect(tab).toContainText("Tides in Bergen");
  await window.keyboard.type(" and the moon");
  await expect(tab).toContainText("Tides in Bergen and the moon");
  // All names it the same way.
  await openAll(window);
  await expect(allItem(window, "Tides in Bergen and the moon")).toBeVisible();
  await tab.click();

  // Rename from the page's ⋯ names it, and leaves its text as it is.
  const rename = async () => {
    await pointAndClick(window, (await openPageMenu(window)).getByTestId("mind.rename"));
    const field = window.getByTestId("tab-rename");
    await expect(field).toBeFocused();
    return field;
  };
  const field = await rename();
  await expect(field).toHaveAttribute("placeholder", "Tides in Bergen and the moon");
  await field.fill("My own title");
  await field.press("Enter");
  await expect(tab).toContainText("My own title");
  await expect(tab).not.toContainText("Tides");
  await expect(window.getByTestId("mind-editor")).toHaveText("Tides in Bergen and the moon");

  // Cleared, the first line names it again.
  await (await rename()).fill("");
  await window.keyboard.press("Enter");
  await expect(tab).toContainText("Tides in Bergen and the moon");
  await app.close();
});

test("a long first line is cut at a word, and a Chinese one at a character", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 660);
  await dismissChatSetup(window);

  await window.getByTestId("plus-menu").click();
  await window.getByTestId("plus-new-mind").click();
  await enterContent(window);
  await window.keyboard.type(
    "How much cooler are large irrigated parks than the surrounding built-up streets during clear windless summer nights",
  );
  const row = frontMindName(window);
  await expect(row).toContainText("irrigated parks");
  await expect(row).not.toContainText("than");

  await window.getByTestId("plus-menu").click();
  await window.getByTestId("plus-new-mind").click();
  await enterContent(window);
  await window.keyboard.type("夜间降温".repeat(20));
  await expect(row).toContainText("夜间降温".repeat(15));
  await expect(row).not.toContainText("夜间降温".repeat(16));
  await app.close();
});

test("a name the User typed is never replaced when an Answer is added to the Mind", async () => {
  await writeFile(
    join(scenarioDir, "scenario.json"),
    JSON.stringify({
      mode: "cite-script",
      target: "note",
      entries: [{ text: "Full-time employees get 20 days of paid holiday." }],
    }),
  );
  const { app, window } = await launchWithOwnAi(dataDir, {
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await setWindowSize(app, window, 1280, 700);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await assertNoBuiltInChatModel(window);
  await newMind(window);
  await nameMind(window, "My own title");

  await askNoteOwnAi(window, "How many days of paid holiday?");
  await expect(window.getByTestId("mind-editor")).toContainText("20 days of paid holiday");

  await expect(frontMindName(window)).toHaveText("My own title");
  await openAll(window);
  await expect(allItem(window, "My own title")).toBeVisible();
  await expect(allItem(window, "How many days", false)).toHaveCount(0);
  await expect(allItem(window, "Full-time employees", false)).toHaveCount(0);
  await app.close();
});
