import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  useOutputLocation as chooseOutputLocation,
  createDataFolder,
  dismissChatSetup,
  interceptShowItemInFolder,
  interceptSkillPicker,
  launchApp,
  openSettings,
  pathsShown,
  removeDataFolder,
  savedLine,
  setLanguage,
  setWindowSize,
} from "./app";

const MEETING_TEMPLATES = [
  "board",
  "client",
  "interview",
  "legal",
  "one-on-one",
  "sales",
  "team",
].map((kind) => `meeting-${kind}`);

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("Meeting templates can be created, validated, edited, exported and imported from Meetings with no built-in model", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    const outputs = test.info().outputPath("templates");
    await mkdir(outputs, { recursive: true });
    await chooseOutputLocation(window, outputs);
    await interceptShowItemInFolder(app);
    await openSettings(window, "meetings");
    await expect(window.getByTestId("settings-nav-skills")).toHaveCount(0);
    await window.getByTestId("meeting-templates-disclosure").click();
    const section = window.getByTestId("skills-meetings");
    await expect(section.getByTestId("skill-item")).toHaveCount(MEETING_TEMPLATES.length);

    // Validation: empty name, taken built-in name, non-latin name, and too-long description.
    await section.getByTestId("meeting-template-new").click();
    const editor = section.getByTestId("meeting-template-editor");
    await editor.getByTestId("meeting-template-editor-save").click();
    await expect(editor.getByTestId("meeting-template-editor-problem")).toContainText(
      "name with letters",
    );
    await editor.getByTestId("meeting-template-editor-name").fill("Meeting Board");
    await editor.getByTestId("meeting-template-editor-when").fill("Board minutes");
    await editor.getByTestId("meeting-template-editor-steps").fill("Record resolutions.");
    await editor.getByTestId("meeting-template-editor-save").click();
    await expect(editor.getByTestId("meeting-template-editor-problem")).toContainText(
      "A template named “meeting-board” already exists",
    );
    await editor.getByTestId("meeting-template-editor-name").fill("会议模板");
    await editor.getByTestId("meeting-template-editor-save").click();
    await expect(editor.getByTestId("meeting-template-editor-problem")).toContainText(
      "name with letters",
    );
    await editor.getByTestId("meeting-template-editor-name").fill("Outside call");
    await editor.getByTestId("meeting-template-editor-when").fill("x".repeat(1100));
    await editor.getByTestId("meeting-template-editor-save").click();
    await expect(editor.getByTestId("meeting-template-editor-problem")).toContainText("too long");
    await editor.getByTestId("meeting-template-editor-when").fill("Customer handovers");
    await editor.getByTestId("meeting-template-editor-steps").fill("Record handover actions.");
    await editor.getByTestId("meeting-template-editor-save").click();
    const saved = section.locator('[data-skill-name="outside-call"]');
    await expect(saved).toBeVisible();

    // Edit in place; Esc closes only the editor, not Settings.
    await saved.getByTestId("skill-menu").click();
    await saved.getByTestId("skill-edit").click();
    const edit = section.getByTestId("skill-editor");
    await expect(edit.getByTestId("skill-editor-steps")).toHaveValue("Record handover actions.");
    await edit.getByTestId("skill-editor-steps").fill("1. Record actions.\n2. List owners.");
    await edit.getByTestId("skill-editor-save").click();
    await expect(edit).toHaveCount(0);
    await saved.getByTestId("skill-menu").click();
    await saved.getByTestId("skill-edit").click();
    await expect(section.getByTestId("skill-editor-steps")).toHaveValue(
      "1. Record actions.\n2. List owners.",
    );
    await window.keyboard.press("Escape");
    await expect(section.getByTestId("skill-editor")).toHaveCount(0);
    await expect(window.getByTestId("settings")).toBeVisible();

    // Export as zip and show it in the folder.
    await saved.getByTestId("skill-menu").click();
    await saved.getByTestId("skill-export").click();
    const done = section.getByTestId("skill-export-done");
    await expect(done).toContainText(savedLine("outside-call.zip", outputs));
    const zip = join(outputs, "outside-call.zip");
    expect((await readFile(zip)).subarray(0, 2).toString()).toBe("PK");
    await done.getByTestId("skill-export-show").click();
    await expect
      .poll(async () => (await pathsShown(app)).map((path) => path.split(/[\\/]/).at(-1)))
      .toEqual(["outside-call.zip"]);

    // Re-importing shows the preview, replaces notice, and file list.
    await interceptSkillPicker(window, zip);
    await section.getByTestId("skill-import").click();
    await section.getByTestId("skill-import-zip").click();
    const preview = section.getByTestId("skill-preview");
    await expect(preview.getByTestId("skill-preview-name")).toHaveText("outside-call");
    await expect(preview.getByTestId("skill-preview-replaces")).toContainText("outside-call");
    await preview.getByText(/^1 file/).click();
    await expect(preview.getByTestId("skill-preview-file")).toHaveText([/SKILL\.md/]);
    await preview.getByTestId("skill-import-confirm").click();
    await expect(preview).toBeHidden();
    await expect(saved).toHaveCount(1);

    // A broken zip is refused with a reason and changes nothing.
    const broken = join(outputs, "broken.zip");
    await writeFile(broken, "not a zip");
    await interceptSkillPicker(window, broken);
    await section.getByTestId("skill-import").click();
    await section.getByTestId("skill-import-zip").click();
    await expect(section.getByTestId("skill-import-error")).toHaveAttribute(
      "data-kind",
      "invalid-zip",
    );

    // Narrow Chinese layout holds for meeting templates.
    await setWindowSize(app, window, 900, 700);
    await setLanguage(window, "zh-CN");
    const sales = section.locator('[data-skill-name="meeting-sales"]');
    await expect(sales).toContainText("销售通话");
    await sales.scrollIntoViewIfNeeded();
    const bounds = await sales.boundingBox();
    expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 901).toBe(true);
  } finally {
    await app.close();
  }
});
