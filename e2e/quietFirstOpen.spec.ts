import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { allItem, allItems, notesInAll, openAll } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  expectHomeInFront,
  launchApp,
  leaveFirstOpen,
  newMind,
  noteCheck,
  openExample,
  openPageMenu,
  pointAndClick,
  removeDataFolder,
  savedPath,
  setLanguage,
  setWindowSize,
  useOutputLocation,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

let dataDir: string;
let sources: string;
let binDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

test("a first open shows Home with no assistant and a slim sidebar, and the example page opens from its row (#123)", async () => {
  const shim = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await setWindowSize(app, window, 1440, 900);
  await assertNoBuiltInChatModel(window);
  const sidebar = window.getByTestId("sidebar");
  await expectHomeInFront(window);
  await expect(window.getByTestId("mind-pane")).toHaveCount(0);
  await expect(window.getByRole("tab")).toHaveCount(1);
  await expect(window.getByTestId("assistant")).toBeHidden();

  await expect(sidebar.getByTestId("sidebar-all")).toBeVisible();
  await expect(sidebar.getByTestId("sidebar-status")).toHaveCount(0);
  await expect(window.getByTestId("mind-count-button")).toHaveCount(0);
  // All lists the example's Note and its two Documents, and nothing else.
  await openAll(window);
  await expect(allItems(window)).toHaveCount(3);
  await expect(await notesInAll(window)).toHaveCount(1);

  await openExample(window);
  await expect(window.getByTestId("mind-pane")).toBeVisible();
  await expect(window.getByTestId("mind-tab")).toHaveCount(1);
  await expect(window.getByTestId("mind-tab")).toHaveText("Draft: credit committee paper");
  await expect(window.getByTestId("assistant")).toBeHidden();
  // With no AI app connected, the example's foot says how to ask, and no pill floats (#3791).
  await expect(window.getByTestId("note-ask-no-ai")).toBeVisible();
  await expect(window.getByTestId("ask-pill")).toHaveCount(0);

  // Connecting the User's own AI enables the Note input in place, with no floating pill or old assistant.
  await connectOwnAiStandIn(window);
  await expect(window.getByTestId("note-ask-input")).toBeVisible();
  await expect(window.getByTestId("note-ask-no-ai")).toHaveCount(0);
  await expect(window.getByTestId("ask-pill")).toHaveCount(0);
  await expect(window.getByTestId("assistant")).toBeHidden();
  await app.close();
});

// protects=#3794: the quiet first open keeps the example's text and marks alone, but not its Check, the app's centre: the labelled button is in the Note's row from the moment the example opens, and with no AI its one press says why; fails_when=the example opens with no Check until a first request, or its press with no AI does nothing
test("the quiet first open keeps the example's marks to its margin, and its Check is in the Note's row from the start (#909, #3794)", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await setWindowSize(app, window, 1440, 900);
  await assertNoBuiltInChatModel(window);
  await expect(window.getByTestId("claim-mark")).toHaveCount(1, { timeout: 30_000 });
  await expect(window.getByTestId("mind-count-button")).toHaveCount(0);
  const button = noteCheck(window);
  await expect(button).toHaveAttribute("data-state", "check");
  await expect(button.locator(".note-check-words")).toHaveText("Check");

  // No AI app yet: Check can't run, and says so from the button that was pressed.
  await pointAndClick(window, button);
  const card = window.getByTestId("check-card");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("checks-problem")).toContainText("Checking needs your AI");
  await app.close();
});

// protects=the first open ends with the first file of the User's own, as it does with their first ask of any AI: the shell comes out of its quiet; fails_when=the quiet first open goes on for good for a User who only adds files and asks their own AI
test("the first file of the User's own ends the quiet first open (#3791)", async () => {
  await writeFile(join(sources, "Harbour notes.md"), "# Harbour notes\n\nTide tables.\n");
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await setWindowSize(app, window, 1440, 900);
  await assertNoBuiltInChatModel(window);
  await expect(window.getByTestId("claim-mark")).toHaveCount(1, { timeout: 30_000 });
  await expect(window.getByTestId("sidebar").getByTestId("sidebar-all")).toBeVisible();
  await window
    .getByTestId("add-documents-input")
    .setInputFiles([join(sources, "Harbour notes.md")]);
  await openAll(window);
  await expect(allItem(window, "Harbour notes")).toBeVisible();
  await app.close();
});

test("the tab strip shows its one tab from the start, and the Library comes with the User's first Note or Document (#123, #2376)", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await assertNoBuiltInChatModel(window);
  await expect(window.getByTestId("tab-list")).toBeVisible();
  await expect(window.getByRole("tab")).toHaveCount(1);
  await openExample(window);
  await expect(window.getByTestId("tab-list")).toBeVisible();
  await expect(window.getByTestId("mind-tab").getByTestId("tab-title")).toHaveCount(1);
  await newMind(window);
  await expect(window.getByTestId("tab-list")).toBeVisible();
  await expect(window.getByTestId("mind-tab").getByTestId("tab-title")).toHaveCount(2);

  // A Note of the User's own brings the Library too, even while the steps still show.
  const sidebar = window.getByTestId("sidebar");
  await expect(sidebar.getByTestId("sidebar-all")).toBeVisible();
  await writeFile(join(sources, "Harbour notes.md"), "# Harbour notes\n\nTide tables.\n");
  await window
    .getByTestId("add-documents-input")
    .setInputFiles([join(sources, "Harbour notes.md")]);
  await openAll(window);
  await expect(allItem(window, "Harbour notes")).toBeVisible();
  await expect(sidebar.getByTestId("sidebar-all")).toBeVisible();
  // It stays once the first open's steps are put away.
  await leaveFirstOpen(window);
  await expect(sidebar.getByTestId("sidebar-all")).toBeVisible();
  await app.close();
});

test("the tab strip stays when a second tab is closed again", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await assertNoBuiltInChatModel(window);
  await openExample(window);
  await newMind(window);
  await expect(window.getByTestId("mind-tab").getByTestId("tab-title")).toHaveCount(2);
  await window
    .locator('[role="tab"][aria-selected="true"]')
    .locator("..")
    .getByTestId("tab-close")
    .click();
  await expect(window.getByTestId("mind-tab").getByTestId("tab-title")).toHaveCount(1);
  await expect(window.getByTestId("tab-list")).toBeVisible();
  await app.close();
});

test("the page menu's Rename names the example in its tab in the quiet first open", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await assertNoBuiltInChatModel(window);
  await openExample(window);
  await expect(window.getByTestId("example-line")).toBeVisible();
  await pointAndClick(window, (await openPageMenu(window)).getByTestId("mind.rename"));
  const field = window.getByTestId("tab-rename");
  await expect(field).toBeFocused();
  await field.fill("Credit paper");
  await field.press("Enter");
  await expect(window.getByTestId("mind-tab").getByTestId("tab-title")).toHaveText("Credit paper");
  await app.close();
});

test("a file the first open can't take still says so in the footer, though its other news waits (#123)", async () => {
  await writeFile(join(sources, "Archive.zip"), "not a document");
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await assertNoBuiltInChatModel(window);
  const sidebar = window.getByTestId("sidebar");
  await expect(window.getByTestId("mind-pane")).toBeVisible();
  await expect(sidebar.getByTestId("sidebar-status")).toHaveCount(0);
  await window.getByTestId("add-documents-input").setInputFiles([join(sources, "Archive.zip")]);
  const skipped = sidebar.getByTestId("skipped-files");
  await expect(skipped).toBeVisible();
  await expect(skipped).toHaveAttribute("title", /Archive\.zip/);
  await expect(sidebar.getByTestId("tagging-waiting")).toHaveCount(0);
  await app.close();
});

test("the first Question lands in the Note's own-AI conversation and stays after a restart (#123)", async () => {
  const shim = await installOwnAiDriverShim(binDir);
  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "reply",
    entries: [{ text: "Northwind is inside its 3.5x leverage covenant at 3.1x." }],
    reply: "Northwind is inside its 3.5x leverage covenant at 3.1x.",
  });
  const first = await launchApp(dataDir, {
    examples: true,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await acceptPlainTextKeys(first.window);
  await openExample(first.window);
  await connectOwnAiStandIn(first.window);
  await askNoteOwnAi(first.window, "Is Northwind inside its leverage covenant?", {
    openReply: true,
  });
  await expect(first.window.getByTestId("note-column-reply").last()).toContainText(
    "inside its 3.5x leverage covenant",
  );
  await expect(first.window.getByTestId("assistant")).toBeHidden();
  await first.app.close();

  const again = await launchApp(dataDir, {
    examples: true,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await assertNoBuiltInChatModel(again.window);
  await expect(again.window.getByTestId("assistant")).toBeHidden();
  await expect(again.window.getByTestId("ask-pill")).toHaveCount(0);
  await expect(again.window.getByTestId("note-ask-input")).toBeVisible();
  const opener = again.window
    .getByTestId("note-ask-pill-open")
    .or(again.window.getByTestId("note-ask-handle-toggle"))
    .first();
  await opener.click();
  await expect(again.window.getByTestId("note-column-reply").last()).toContainText(
    "inside its 3.5x leverage covenant",
    { timeout: 15_000 },
  );
  await again.app.close();
});

test("the quiet first open holds at 1,100 px in Chinese (#123)", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1100, 720);
  await setLanguage(window, "zh-CN");
  const foot = window.getByTestId("note-ask-no-ai");
  await expect(foot).toBeVisible();
  const box = await foot.boundingBox();
  const card = await window.getByTestId("card").boundingBox();
  expect(box && card && box.x >= card.x && box.x + box.width <= card.x + card.width).toBe(true);
  await expect(window.getByTestId("sidebar-all")).toContainText("全部");
  await app.close();
});

test("File > Export names the Mind in front and exports it from the first open (#123)", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await assertNoBuiltInChatModel(window);
  await expect(window.getByTestId("tab-list")).toBeVisible();
  await useOutputLocation(window, sources);
  const item = () =>
    app.evaluate(({ Menu }) => {
      const found = Menu.getApplicationMenu()
        ?.items.flatMap((menu) => menu.submenu?.items ?? [])
        .find((each) => each.id === "mind.export");
      return found ? { label: found.label, enabled: found.enabled } : null;
    });
  await expect
    .poll(item)
    .toEqual({ label: "Export “Draft: credit committee paper”", enabled: true });

  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()
      ?.items.flatMap((menu) => menu.submenu?.items ?? [])
      .find((each) => each.id === "mind.export")
      ?.click();
  });
  await savedPath(window, "Draft credit committee paper.docx");
  await app.close();
});

test("File > Export is disabled with no Mind open (#123)", async () => {
  const { app, window } = await launchApp(dataDir);
  await assertNoBuiltInChatModel(window);
  await expect(window.getByTestId("mind-none-open")).toBeVisible();
  await expect
    .poll(() =>
      app.evaluate(({ Menu }) => {
        const found = Menu.getApplicationMenu()
          ?.items.flatMap((menu) => menu.submenu?.items ?? [])
          .find((each) => each.id === "mind.export");
        return found ? { label: found.label, enabled: found.enabled } : null;
      }),
    )
    .toEqual({ label: "Export", enabled: false });
  await app.close();
});
