import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import { installAgent } from "../tests/helpers/agentInstalls";
import { buildPdf } from "../tests/helpers/pdf";
import { allItem, openAll, openDocumentFromAll } from "./all";
import {
  addDocuments,
  closeSettings,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  interceptOpenExternal,
  launchApp,
  openSettings,
  pointAndClick,
  removeDataFolder,
  secondWindow,
  setLanguage,
  setWindowSize,
  urlsOpened,
} from "./app";

/*
 * Remaining uncovered controls in Document Viewer and Settings (PDF outline expand/collapse,
 * Settings → Meetings screen picture limit, Deepgram custom server URL, Data folder / Privacy /
 * Connect all help links) plus unhappy presses (Document deleted in a second window while open,
 * Settings Words to know Add pressed twice quickly).
 */

const OUTLINE_PDF = buildPdf(
  [
    { lines: ["Annual Report", "Page one overview."] },
    { lines: ["Section 1.2 Details", "Page two financial breakdown."] },
    { lines: ["Appendix", "Page three notes."] },
  ],
  {
    outline: [
      {
        title: "Chapter 1",
        page: 1,
        open: false,
        items: [{ title: "Section 1.2", page: 2 }],
      },
      { title: "Appendix", page: 3 },
    ],
  },
);

let dataDir: string;
let sources: string;
let home: string;
let apps: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  apps = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  for (const dir of [dataDir, sources, home, apps]) await removeDataFolder(dir);
});

async function clickTwiceQuickly(window: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("Target has no bounding box.");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await window.mouse.click(x, y);
  await window.mouse.click(x, y);
}

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);

  // protects=PDF nested outline expands and collapses via pdf-outline-expand and jumps to a child page, and Settings controls (screen picture limit, Deepgram server URL, Data folder & Privacy help links) work in English and Chinese; fails_when=nested outline doesn't expand/collapse, picture limit fails to persist or revert, Deepgram server URL doesn't update consent, or help links open nothing.
  test(`PDF outline expand/collapse and Settings uncovered controls (${language})`, async () => {
    test.setTimeout(150_000);
    await writeFile(join(sources, "Annual Report.pdf"), OUTLINE_PDF);
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1280, 800);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await interceptOpenExternal(app);

      // 1. PDF outline expand/collapse & jump to nested child page.
      await addDocuments(window, [join(sources, "Annual Report.pdf")]);
      await openDocumentFromAll(window, "Annual Report");
      const viewer = window.getByTestId("viewer");
      const outlineBtn = viewer.getByTestId("pdf-outline-button");
      await expect(outlineBtn).toBeVisible();
      await pointAndClick(window, outlineBtn);

      const childItem = viewer.getByTestId("pdf-outline-item").filter({ hasText: "Section 1.2" });
      const expandBtn = viewer.getByTestId("pdf-outline-expand").first();
      await expect(expandBtn).toHaveAttribute("aria-expanded", "false");
      await expect(childItem).toHaveCount(0);

      await pointAndClick(window, expandBtn);
      await expect(expandBtn).toHaveAttribute("aria-expanded", "true");
      await expect(childItem).toBeVisible();
      await pointAndClick(window, childItem);
      await expect(viewer.getByTestId("pdf-page-number")).toHaveValue("2");

      await pointAndClick(window, expandBtn);
      await expect(expandBtn).toHaveAttribute("aria-expanded", "false");
      await expect(childItem).toHaveCount(0);

      // 2. Settings → Meetings: screen picture limit input (valid saves, invalid reverts).
      const meetingsSettings = await openSettings(window, "meetings");
      const limitInput = meetingsSettings.getByLabel(t("meetings.settings.pictureLimit"), {
        exact: true,
      });
      await expect(limitInput).toBeVisible();
      await limitInput.fill("12");
      await limitInput.blur();
      await expect
        .poll(async () =>
          (await coreOf(window)).evaluate(
            async (core) => (await core.getSettings()).device.meetingScreenPictureLimit,
          ),
        )
        .toBe(12);

      await limitInput.fill("-3");
      await limitInput.blur();
      await expect(limitInput).toHaveValue("12");

      // 3. Settings → AI → Transcription: Deepgram custom server URL input updates consent wording.
      await closeSettings(window);
      const aiSettings = await openSettings(window, "ai");
      const transPicker = aiSettings.getByTestId("transcription-route-choice");
      if (await transPicker.isVisible()) {
        await transPicker.selectOption("set-up:deepgram");
        const serverInput = aiSettings.getByTestId("transcription-key-server");
        await expect(serverInput).toBeVisible();
        await serverInput.fill("https://speech.example.test");
        await expect(aiSettings.getByTestId("transcription-key-form-deepgram")).toContainText(
          "speech.example.test",
        );
        await window.keyboard.press("Escape");
      }

      // 4. Settings → General (Data folder): Moving to a new computer help link.
      await closeSettings(window);
      const general = await openSettings(window, "general");
      const newComputer = general.getByTestId("new-computer-help");
      await expect(newComputer).toBeVisible();
      await pointAndClick(window, newComputer);
      await expect.poll(async () => (await urlsOpened(app)).length).toBeGreaterThanOrEqual(1);
      const urlsAfterGeneral = await urlsOpened(app);
      expect(urlsAfterGeneral.at(-1)).toMatch(/^https:\/\//);

      // 5. Settings → Privacy: Usage data details link ("Every event and field").
      await closeSettings(window);
      const privacy = await openSettings(window, "privacy");
      const usageLink = privacy.getByRole("link", { name: t("privacy.usageData.details") });
      await expect(usageLink).toBeVisible();
      await pointAndClick(window, usageLink);
      await expect
        .poll(async () => (await urlsOpened(app)).length)
        .toBeGreaterThan(urlsAfterGeneral.length);
      expect((await urlsOpened(app)).at(-1)).toMatch(/^https:\/\//);
    } finally {
      await app.close();
    }
  });
}

// protects=Connect all help link opens docs URL, Words to know Add pressed twice quickly doesn't duplicate, and deleting an open PDF in a second window leaves window 1 clean; fails_when=help link doesn't open, rapid Add duplicates a word, or deleting an open Document crashes window 1.
test("Connect all help link and Viewer/Settings unhappy presses (twice quickly and deleted in a second window)", async () => {
  test.setTimeout(150_000);
  await writeFile(join(sources, "Annual Report.pdf"), OUTLINE_PDF);
  await mkdir(join(home, ".codex"), { recursive: true });
  await writeFile(join(home, ".codex", "config.toml"), 'model = "gpt-6-luna"\n');
  const folders = { applications: apps, commands: apps, home };
  await installAgent("codex", folders, "command");
  await installAgent("zed", folders, "app");

  const { app, window } = await launchApp(dataDir, {
    home,
    extraEnv: {
      INCARNAMIND_AGENT_APPLICATIONS: apps,
      INCARNAMIND_AGENT_COMMANDS: apps,
    },
  });
  try {
    await setWindowSize(app, window, 1280, 800);
    await dismissChatSetup(window);
    await interceptOpenExternal(app);

    // 1. Connect all result help link (for paste client Zed).
    if (SHOW_AGENT_CONNECTION) {
      const ai = await openSettings(window, "ai");
      const connectAll = ai.getByTestId("agents-connect-all");
      if (await connectAll.isVisible()) {
        await pointAndClick(window, connectAll);
        const dialog = window.getByTestId("connect-many-dialog");
        await expect(dialog).toBeVisible();
        await pointAndClick(window, dialog.getByTestId("connect-many-allow"));
        const paste = dialog.getByTestId("connect-many-paste");
        await expect(paste).toBeVisible();
        const helpLink = dialog.getByRole("link", {
          name: translate("en", "agents.settings.help"),
        });
        await expect(helpLink.first()).toBeVisible();
        await pointAndClick(window, helpLink.first());
        await expect.poll(async () => (await urlsOpened(app)).length).toBeGreaterThanOrEqual(1);
        await window.keyboard.press("Escape");
      }
      await closeSettings(window);
    }

    // 2. Settings → Meetings → Words to know: pressing Add twice quickly adds the word once.
    const meetings = await openSettings(window, "meetings");
    const words = meetings.getByTestId("meeting-words");
    const field = words.getByTestId("meeting-words-field");
    await field.fill("Kestrel");
    const addBtn = words.getByTestId("meeting-words-add");
    await clickTwiceQuickly(window, addBtn);
    await expect(words.getByTestId("meeting-word-name")).toHaveText(["Kestrel"]);
    await closeSettings(window);

    // 3. Viewer unhappy press: open PDF in window 1, delete it in window 2 -> window 1 closes it cleanly.
    await addDocuments(window, [join(sources, "Annual Report.pdf")]);
    await openDocumentFromAll(window, "Annual Report");
    await expect(window.getByTestId("viewer")).toBeVisible();

    const second = await secondWindow(app);
    await openAll(second);
    const row = allItem(second, "Annual Report").first();
    await row.hover();
    await row.getByTestId("document-file-menu").click();
    await second
      .getByTestId("document-file-actions")
      .filter({ visible: true })
      .getByTestId("document.delete")
      .click();
    await expect(allItem(second, "Annual Report")).toHaveCount(0);

    await expect(window.getByTestId("viewer")).toHaveCount(0);
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await second.close();
  } finally {
    await app.close();
  }
});
