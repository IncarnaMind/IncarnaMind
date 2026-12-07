import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  allPage,
  documentInAll,
  fromAllItemMenu,
  fromFolderMenu,
  openAll,
  openFolderInAll,
  openRecentlyDeleted,
  searchAll,
  showAllAs,
} from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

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

const makeFolders = async (
  window: Page,
  folders: readonly { name: string; description: string }[],
) =>
  (await coreOf(window)).evaluate(async (core, input) => {
    for (const folder of input) await core.createLibraryGroup(folder);
  }, folders);

/** Chooses a Folder in an item's Move to…, from its ⋯ in All. */
async function moveRow(window: Page, row: Locator, folder: string) {
  await fromAllItemMenu(window, row, "document.moveTo");
  const picker = window.getByTestId("move-to-picker");
  await expect(picker.getByTestId("move-to-search")).toBeFocused();
  await pointAndClick(window, picker.getByTestId("move-to-option").filter({ hasText: folder }));
  await expect(picker).toBeHidden();
}

/** Get info on a row, as ⌘I: its panel. Esc closes it. */
async function infoOf(window: Page, row: Locator): Promise<Locator> {
  await row.locator("[data-row-main]").focus();
  await window.keyboard.press("ControlOrMeta+i");
  const panel = window.getByTestId("info-panel");
  await expect(panel).toBeVisible();
  return panel;
}

test("Folders, search, edits and removal in All update the index while originals stay in place", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    const path = join(sources, "Quarterly report.txt");
    const text = "Quarterly financial report. Revenue increased this year.";
    await writeFile(path, text);
    await addDocuments(window, [path]);
    await makeFolders(window, [
      { name: "Client work", description: "Reports for my clients" },
      { name: "Research", description: "Papers" },
    ]);
    await openAll(window);
    await showAllAs(window, "list");

    // Into a Folder with Move to…, from its ⋯.
    const row = documentInAll(window, "Quarterly report");
    await moveRow(window, row, "Client work");
    await expect(row.getByTestId("all-folder")).toHaveText("Client work");

    // The Folder's name edits from its line in All, from its menu.
    await openFolderInAll(window, "Client work");
    await fromFolderMenu(window, "folder.rename");
    await window.getByTestId("folder-rename-field").fill("Client reports");
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("all-folder-name")).toHaveText("Client reports");
    await expect(row).toHaveCount(1);

    // Search finds the Document by its name.
    await window.getByTestId("all-folder-clear").click();
    await searchAll(window, "nonsense");
    await expect(row).toHaveCount(0);
    await searchAll(window, "Report");
    await expect(row).toHaveCount(1);
    await searchAll(window, "");

    // Deleting asks nothing: the Folder goes to Recently deleted, and its Document stays, in none.
    await openFolderInAll(window, "Client reports");
    await fromFolderMenu(window, "folder.delete");
    await expect(window.getByTestId("all-folder-line")).toHaveCount(0);
    await expect(row.getByTestId("all-folder")).not.toHaveText("Client reports");
    await expect(
      (await openRecentlyDeleted(window))
        .getByTestId("deleted-item")
        .filter({ hasText: "Client reports" }),
    ).toHaveCount(1);
    expect(await readFile(path, "utf8")).toBe(text);

    // At 1,000px All fits with nothing scrolled sideways, and the Document opens from it.
    await window.setViewportSize({ width: 1000, height: 760 });
    await expect
      .poll(() => allPage(window).evaluate((element) => element.scrollWidth <= element.clientWidth))
      .toBe(true);
    await row.getByTestId("all-open").click();
    await expect(window.getByTestId("viewer")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("a Document waiting for Ollama says why in the interface language, in its info", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await makeFolders(window, [{ name: "Papers", description: "Scientific papers" }]);
    // A port nothing listens on: Auto finds no Ollama, and the Document waits.
    await (await coreOf(window)).evaluate((core) =>
      core.saveLibrarySettings({
        classifier: { kind: "auto", baseUrl: "http://127.0.0.1:9" },
        automatic: true,
        turnOn: true,
      }),
    );
    await window.evaluate(async () =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: "zh-CN" },
      }),
    );
    const path = join(sources, "Tides.txt");
    await writeFile(path, "Spring tides happen at new moon and at full moon.");
    await addDocuments(window, [path]);
    await (await coreOf(window)).evaluate((core) => core.classifyDocuments());
    await openAll(window);
    const info = await infoOf(window, documentInAll(window, "Tides"));
    const organized = info.getByTestId("info-organize");
    await expect(organized).toContainText("启动 Ollama 后，才能使用本地自动分类。");
    await expect(organized).not.toContainText("Start Ollama");
  } finally {
    await app.close();
  }
});

test("a scan with no text waits for its page images to be allowed with a cloud model, and the Info panel's button allows them", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  try {
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await (await coreOf(window)).evaluate(async (core) => {
      const provider = await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-ant-not-a-real-key",
        modelId: "claude-sonnet-5-5",
      });
      await core.createLibraryGroup({ name: "Receipts", description: "Receipts and invoices" });
      await core.saveLibrarySettings({
        classifier: {
          kind: "chat",
          choice: { providerId: provider.id, modelId: "claude-sonnet-5-5" },
        },
        automatic: true,
        turnOn: true,
      });
    });
    const scan = join(sources, "Scanned receipt.pdf");
    await writeFile(scan, buildPdf([{ image: true }]));
    await window.getByTestId("add-documents-input").setInputFiles([scan]);
    await expect
      .poll(() =>
        window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await core.listDocuments()).find((each) => each.name === "Scanned receipt")
            ?.status;
        }),
      )
      .toBe("no-text");
    await (await coreOf(window)).evaluate((core) => core.classifyDocuments());
    await openAll(window);
    const info = await infoOf(window, documentInAll(window, "Scanned receipt"));
    const organize = info.getByTestId("info-organize");
    await expect(organize).toContainText("its page images aren’t sent to Anthropic");
    const allow = info.getByTestId("info-allow-page-images");
    await expect(allow).toHaveText("Allow page images");
    await setLanguage(window, "zh-CN");
    await expect(allow).toHaveText("允许发送页面图片");
    await setLanguage(window, "en");
    await allow.click();
    await expect(allow).toHaveCount(0);
    await expect(organize).toBeFocused();
    await expect(organize).not.toContainText("aren’t sent");
    expect(
      await (await coreOf(window)).evaluate(async (core) => {
        return (await core.listDataFlows()).find((each) => each.flow.id === "scan-images")?.consent;
      }),
    ).toBe("accepted");
  } finally {
    await app.close();
  }
});
