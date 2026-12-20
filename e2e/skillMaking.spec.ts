import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { allItems, openAll, openAllItemMenu } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  interceptShowItemInFolder,
  interceptSkillPicker,
  launchApp,
  newMind,
  openMoreMenu,
  openSettings,
  pathsShown,
  removeDataFolder,
  savedLine,
  setWindowSize,
  useLocalChatModel,
  useOutputLocation,
} from "./app";

/**
 * Skills the User makes (#152): "Make this a Skill" drafts one from a Mind
 * with the scripted chat model, the User edits it in place and saves it, and
 * "/" in the composer uses it. Settings → Skills writes, edits, exports and
 * imports them. Set INCARNAMIND_SCREENSHOTS to a folder to also save pictures.
 */
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(window: Page, name: string): Promise<void> {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

let dataDir: string;
let outputs: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  outputs = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(outputs);
});

/** ⌘K, "Make this a Skill", Enter: as the User types it. */
async function makeSkillFromPalette(window: Page) {
  await window.keyboard.press("ControlOrMeta+k");
  await window.keyboard.type("Make this a Skill");
  await window.keyboard.press("Enter");
}

test("Make this a Skill from ⌘K; an empty Mind says there is nothing to learn from", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);

  await newMind(window);
  await makeSkillFromPalette(window);
  const empty = window.getByTestId("make-skill-empty");
  await expect(empty).toContainText("Nothing in this note to make a Skill from");
  await empty.getByRole("button", { name: "Close" }).click();
  await expect(window.getByTestId("make-skill")).toHaveCount(0);

  await window.getByTestId("mind-editor").click();
  await window.keyboard.type("Notes on the Halvard contract.");
  await makeSkillFromPalette(window);
  const editor = window.getByTestId("make-skill-editor");
  await expect(editor.getByTestId("make-skill-editor-name")).toHaveValue("scripted-review");

  // Esc cancels and leaves nothing behind.
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("make-skill")).toHaveCount(0);
  await app.close();
});

test("a Skill name that is taken, an empty field and a too-long description are said under the field; Settings makes, edits and exports a Skill", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await useOutputLocation(window, outputs);
  await interceptShowItemInFolder(app);

  const settings = await openSettings(window, "skills");
  const section = settings.getByTestId("skills-settings");
  await expect(section.getByTestId("skills-yours")).toContainText("No Skills yet.");
  await expect(section.getByTestId("skills-built-in").getByTestId("skill-item")).toHaveCount(9);

  // New Skill…: a Built-in Skill's name is taken, and each field says what is wrong.
  await section.getByTestId("skill-new").click();
  const editor = section.getByTestId("skill-editor");
  await editor.getByTestId("skill-editor-save").click();
  await expect(editor.getByTestId("skill-editor-problem")).toContainText("name with letters");
  await editor.getByTestId("skill-editor-name").fill("Summarise Document");
  await editor.getByTestId("skill-editor-when").fill("When I ask for a summary.");
  await editor.getByTestId("skill-editor-steps").fill("1. Summarise it.");
  await editor.getByTestId("skill-editor-save").click();
  await expect(editor.getByTestId("skill-editor-problem")).toContainText(
    "A Skill named “summarise-document” already exists",
  );
  await editor.getByTestId("skill-editor-name").fill("合同审查");
  await editor.getByTestId("skill-editor-save").click();
  await expect(editor.getByTestId("skill-editor-problem")).toContainText("name with letters");
  await editor.getByTestId("skill-editor-name").fill("Harbour Notes");
  await editor.getByTestId("skill-editor-when").fill("x".repeat(1100));
  await editor.getByTestId("skill-editor-save").click();
  await expect(editor.getByTestId("skill-editor-problem")).toContainText("too long");
  await editor.getByTestId("skill-editor-when").fill("When I ask about harbour notes.");
  await editor.getByTestId("skill-editor-save").click();
  await expect(section.getByTestId("skill-editor")).toHaveCount(0);
  const item = section.locator('[data-testid="skill-item"][data-skill-name="harbour-notes"]');
  await expect(section.getByTestId("skills-yours").getByTestId("skill-item")).toHaveCount(1);

  // Edit: in place, in the row; the name can change.
  await item.getByTestId("skill-menu").click();
  await item.getByTestId("skill-edit").click();
  const edit = section.getByTestId("skill-editor");
  await expect(edit.getByTestId("skill-editor-steps")).toHaveValue("1. Summarise it.");
  await edit.getByTestId("skill-editor-steps").fill("1. Read the notes.\n2. Say what they hold.");
  await edit.getByTestId("skill-editor-save").click();
  await expect(item).toBeVisible();
  await item.getByTestId("skill-menu").click();
  await item.getByTestId("skill-edit").click();
  await expect(section.getByTestId("skill-editor-steps")).toHaveValue(
    "1. Read the notes.\n2. Say what they hold.",
  );
  await window.keyboard.press("Escape");

  // Export as zip: saved in the Output location, with a way to show it.
  await item.getByTestId("skill-menu").click();
  await item.getByTestId("skill-export").click();
  const done = section.getByTestId("skill-export-done");
  await expect(done).toContainText(savedLine("harbour-notes.zip", outputs));
  await shot(window, "skill-export-saved");
  const zip = join(outputs, "harbour-notes.zip");
  expect((await readFile(zip)).subarray(0, 2).toString()).toBe("PK");
  await done.getByTestId("skill-export-show").click();
  await expect
    .poll(async () => (await pathsShown(app)).map((path) => path.split(/[\\/]/).at(-1)))
    .toEqual(["harbour-notes.zip"]);

  // The zip imports again with the same preview: its name, what it is for and its one file.
  await interceptSkillPicker(window, zip);
  await section.getByTestId("skill-import").click();
  await section.getByTestId("skill-import-zip").click();
  const preview = section.getByTestId("skill-preview");
  await expect(preview.getByTestId("skill-preview-name")).toHaveText("harbour-notes");
  await expect(preview.getByTestId("skill-preview-description")).toHaveText(
    "When I ask about harbour notes.",
  );
  await expect(preview.getByTestId("skill-preview-replaces")).toContainText("harbour-notes");
  await preview.getByText(/^1 file/).click();
  await expect(preview.getByTestId("skill-preview-file")).toHaveText([/SKILL\.md/]);
  await preview.getByTestId("skill-import-confirm").click();
  await expect(section.getByTestId("skills-yours").getByTestId("skill-item")).toHaveCount(1);
  await setWindowSize(app, window, 900, 700);
  await shot(window, "skills-page-en-narrow");
  await app.close();
});

test("a zip that isn't a Skill, or is broken, is refused with a reason, and nothing changes", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  const settings = await openSettings(window, "skills");
  const section = settings.getByTestId("skills-settings");

  const broken = join(outputs, "broken.zip");
  await writeFile(broken, "not a zip");
  await interceptSkillPicker(window, broken);
  await section.getByTestId("skill-import").click();
  await section.getByTestId("skill-import-zip").click();
  await expect(section.getByTestId("skill-import-error")).toHaveAttribute(
    "data-kind",
    "invalid-zip",
  );
  await expect(section.getByTestId("skills-yours").getByTestId("skill-item")).toHaveCount(0);
  await app.close();
});

test("in Chinese and in a narrow window: the Skills page and the draft hold their layout", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await useOutputLocation(window, outputs);
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: import("../src/core/api").CoreBridge })
      .incarnamind;
    await bridge.updateSettings({ user: { language: "zh-CN" } });
  });
  await setWindowSize(app, window, 900, 700);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type("Their supply agreement came in on Monday.");

  await openAll(window);
  const more = await openMoreMenu(window, await openAllItemMenu(window, allItems(window).first()));
  await more.getByTestId("skill.fromMind").click();
  const card = window.getByTestId("make-skill-editor");
  await expect(card).toBeVisible();
  await expect(card).toContainText("根据这篇笔记生成的草稿");
  const box = await card.boundingBox();
  const mind = await editor.boundingBox();
  expect(box && mind && box.x + box.width <= mind.x + mind.width + 1).toBe(true);
  await shot(window, "make-skill-draft-zh-narrow");
  await card.getByTestId("make-skill-editor-save").click();

  await window.getByRole("button", { name: "设置" }).click();
  await window.getByTestId("settings-nav-skills").click();
  await expect(window.getByTestId("skills-yours")).toContainText("scripted-review");
  const templates = window.getByTestId("skills-meetings");
  await expect(templates.getByRole("heading", { name: "会议", exact: true })).toBeVisible();
  const sales = templates.locator('[data-skill-name="meeting-sales"]');
  await expect(sales).toContainText("销售通话");
  await sales.scrollIntoViewIfNeeded();
  const bounds = await sales.boundingBox();
  expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 901).toBe(true);
  await shot(window, "meeting-templates-zh-narrow");
  const saved = window.getByTestId("skills-yours").getByTestId("skill-item").first();
  await saved.getByTestId("skill-menu").click();
  await saved.getByTestId("skill-export").click();
  await expect(window.getByTestId("skill-export-done")).toContainText(
    savedLine("scripted-review.zip", outputs, "zh-CN"),
  );
  await shot(window, "skills-page-zh-narrow");
  await app.close();
});
