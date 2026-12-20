import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDataFolder,
  dismissChatSetup,
  interceptSkillPicker,
  launchApp,
  openSettings,
  removeDataFolder,
  useOutputLocation,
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

test("Meeting templates can be created from Meetings with no built-in model", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  const outputs = test.info().outputPath("templates");
  await mkdir(outputs, { recursive: true });
  await useOutputLocation(window, outputs);
  await openSettings(window, "meetings");
  await expect(window.getByTestId("settings-nav-skills")).toHaveCount(0);
  await window.getByTestId("meeting-templates-disclosure").click();
  const section = window.getByTestId("skills-meetings");
  await expect(section.getByTestId("skill-item")).toHaveCount(MEETING_TEMPLATES.length);
  await section.getByTestId("meeting-template-new").click();
  const editor = section.getByTestId("meeting-template-editor");
  await editor.getByTestId("meeting-template-editor-name").fill("Outside call");
  await editor.getByTestId("meeting-template-editor-when").fill("Customer handovers");
  await editor.getByTestId("meeting-template-editor-steps").fill("Record handover actions.");
  await editor.getByTestId("meeting-template-editor-save").click();
  const saved = section.locator('[data-skill-name="outside-call"]');
  await expect(saved).toBeVisible();
  await saved.getByTestId("skill-menu").click();
  await saved.getByTestId("skill-export").click();
  await expect(section.getByTestId("skill-export-done")).toBeVisible();
  await interceptSkillPicker(window, join(outputs, "outside-call.zip"));
  await section.getByTestId("skill-import").click();
  await section.getByTestId("skill-import-zip").click();
  const preview = section.getByTestId("skill-preview");
  await expect(preview.getByTestId("skill-preview-name")).toHaveText("outside-call");
  await preview.getByTestId("skill-import-confirm").click();
  await expect(preview).toBeHidden();
  await expect(saved).toHaveCount(1);
  await app.close();
});
