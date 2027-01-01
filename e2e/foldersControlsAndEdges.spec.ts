import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import { contractFile, resumeFile } from "../tests/helpers/wordLookFiles";
import { allItem, allItems, openAll, openFolderInAll, sidebarFolder } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  useCloudChatModel as chooseCloudChatModel,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  editFolderInLibrary,
  launchApp,
  linkFolderFromSidebar,
  openLinkedFolder,
  openLinkedFolderMenu,
  pointAndClick,
  releaseReading,
  removeDataFolder,
  runCommand,
  secondWindow,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";

/*
 * Folders, Linked folders, All and Search controls that had no end-to-end press yet, plus their
 * unhappy presses: twice quickly, with nothing selected, while files are being read, and after a
 * second window deleted or unlinked the target.
 */

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  for (const dir of [dataDir, sources]) await removeDataFolder(dir);
});

const folderRecord = async (window: Page, name: string) =>
  (await coreOf(window)).evaluate(async (core, wanted) => {
    const found = (await core.getLibrary()).groups.find((each) => each.name === wanted);
    return found ? { id: found.id, name: found.name, description: found.description } : null;
  }, name);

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

  // protects=Folder description saves and cancels cleanly, Check a file… picks a draft from multiple Word files, and Find Sources… opens from ⌘K; fails_when=description is lost or kept on Cancel, picking an added file fails to open/check it, or ⌘K doesn't open Find Sources.
  test(`Folder description, Check a file… from multiple drafts, and Find Sources… via ⌘K (${language})`, async () => {
    test.setTimeout(150_000);
    await writeFile(join(sources, "Draft A.docx"), contractFile());
    await writeFile(join(sources, "Draft B.docx"), resumeFile());
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1280, 800);
      await dismissChatSetup(window);
      await acceptPlainTextKeys(window);
      await chooseCloudChatModel(window);
      await setLanguage(window, language);
      await (await coreOf(window)).evaluate((core) =>
        core.createLibraryGroup({ name: "Contracts", description: "" }),
      );

      // FolderForm description: Save keeps the typed description; Cancel discards an edit.
      let form = await editFolderInLibrary(window, "Contracts");
      const desc = form.getByLabel(t("library.description"), { exact: true });
      const savedText = "Supplier contracts and renewals. 供应商合同。";
      await desc.fill(savedText);
      await pointAndClick(window, form.getByRole("button", { name: t("library.save") }));
      await expect(form).toHaveCount(0);
      await expect(window.getByTestId("all-folder-line")).toContainText("Contracts");
      await expect
        .poll(() => folderRecord(window, "Contracts"))
        .toMatchObject({
          description: savedText,
        });

      form = await editFolderInLibrary(window, "Contracts");
      await expect(form.getByLabel(t("library.description"), { exact: true })).toHaveValue(
        savedText,
      );
      await form.getByLabel(t("library.description"), { exact: true }).fill("Discarded note");
      await pointAndClick(window, form.getByRole("button", { name: t("library.cancel") }));
      await expect(form).toHaveCount(0);
      expect((await folderRecord(window, "Contracts"))?.description).toBe(savedText);

      // Adding two Word files offers "Check a file…" in the undo bar; choosing one opens and checks it.
      await addDocuments(window, [join(sources, "Draft A.docx"), join(sources, "Draft B.docx")]);
      const pick = window.getByTestId("pick-added-to-check");
      await expect(pick).toBeVisible();
      await pointAndClick(window, pick);
      const menu = window.getByRole("menu", { name: t("undo.checkOneAdded") });
      await expect(menu).toBeVisible();
      const draftB = menu.getByRole("menuitem").filter({ hasText: "Draft B" });
      await expect(draftB).toBeVisible();
      await pointAndClick(window, draftB);
      await expect(menu).toBeHidden();
      await expect(window.getByTestId("viewer")).toBeVisible();
      await expect(window.getByTestId("file-check").getByTestId("note-check")).toBeVisible();

      // ⌘K "Find Sources…" opens the Find Sources panel with the query focused.
      await runCommand(window, "sources.find", t("command.sources.find"));
      const panel = window.getByTestId("find-sources");
      await expect(panel).toBeVisible();
      await expect(panel.getByTestId("find-sources-query")).toBeFocused();
    } finally {
      await app.close();
    }
  });
}

// protects=unhappy presses on Folders, Linked folders and All (nothing selected, twice quickly, while reading, and after a second window deleted/unlinked them) end cleanly or explain why; fails_when=a control crashes, duplicates work, hangs while reading, or silently drops a second-window conflict.
test("Folders and Linked folders unhappy presses: nothing selected, twice quickly, while reading, and deleted in a second window", async () => {
  test.setTimeout(180_000);
  const linkedDir = join(sources, "FieldNotes");
  await mkdir(linkedDir);
  await writeFile(join(linkedDir, "Log.txt"), "Sea wall inspection passed.\n");
  await writeFile(join(sources, "Invoice.txt"), "Total due: 1200 USD.\n");
  const { app, window } = await launchApp(dataDir, { holdReading: true });
  try {
    await setWindowSize(app, window, 1280, 800);
    await dismissChatSetup(window);
    await (await coreOf(window)).evaluate(async (core) => {
      await core.createLibraryGroup({ name: "Finance", description: "Initial" });
      await core.createLibraryGroup({ name: "Archive", description: "" });
    });
    await writeNote(window, "Budget note", [{ text: "Q4 forecast." }]);

    // 1. Nothing selected in All: selection commands aren't offered in ⌘K, and Escape leaves All calm.
    await openAll(window);
    await expect(window.getByTestId("all-selection")).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("all-page")).toBeVisible();
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type(">");
    const palette = window.getByTestId("palette");
    await expect(palette.locator('[data-key="command:selection.moveTo"]')).toHaveCount(0);
    await expect(palette.locator('[data-key="command:selection.delete"]')).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(palette).toBeHidden();

    // 2. While files are being read: editing a Folder and pausing/unlinking a Linked folder still work cleanly.
    await linkFolderFromSidebar(app, window, linkedDir);
    await (await coreOf(window)).evaluate(
      (core, path) => core.addDocuments([path]),
      join(sources, "Invoice.txt"),
    );
    await expect
      .poll(async () =>
        (await coreOf(window)).evaluate(async (core) =>
          (await core.listDocuments()).some(
            (doc) =>
              doc.name === "Invoice" && (doc.status === "queued" || doc.status === "extracting"),
          ),
        ),
      )
      .toBe(true);
    const form = await editFolderInLibrary(window, "Finance");
    await form.getByLabel("Description", { exact: true }).fill("Updated while reading");
    // Twice quickly on Save: saves once with no error alert.
    const save = form.getByRole("button", { name: "Save" });
    await clickTwiceQuickly(window, save);
    await expect(form).toHaveCount(0);
    await expect
      .poll(() => folderRecord(window, "Finance"))
      .toMatchObject({
        description: "Updated while reading",
      });

    await openLinkedFolder(window, "FieldNotes");
    const line = window.getByTestId("all-folder-line");
    await (await openLinkedFolderMenu(line)).getByTestId("linkedFolder.pause").click();
    await expect(line).toContainText(/paused/i);
    await (await openLinkedFolderMenu(line)).getByTestId("linkedFolder.resume").click();
    await expect(line).not.toContainText(/paused/i);

    await releaseReading(app);
    await expect
      .poll(async () =>
        (await coreOf(window)).evaluate(async (core) =>
          (await core.listDocuments()).every((doc) => doc.status === "ready"),
        ),
      )
      .toBe(true);

    // 3. Twice quickly on Unlink confirm: unlinks cleanly once without a second error.
    await (await openLinkedFolderMenu(line)).getByTestId("linkedFolder.unlink").click();
    const unlinkDialog = window.getByTestId("unlink-folder-dialog");
    await expect(unlinkDialog).toBeVisible();
    const confirmUnlink = unlinkDialog.getByTestId("confirm-unlink-folder");
    await clickTwiceQuickly(window, confirmUnlink);
    await expect(unlinkDialog).toBeHidden();
    await expect(sidebarFolder(window, "FieldNotes")).toHaveCount(0);
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // 4. After deleted in a second window:
    // Window 1 opens FolderForm for "Archive"; Window 2 deletes "Archive"; Window 1 presses Save.
    const second = await secondWindow(app);
    const editArchive = await editFolderInLibrary(window, "Archive");
    await editArchive.getByLabel("Description", { exact: true }).fill("Edited after delete");
    const archiveId = (await folderRecord(window, "Archive"))?.id ?? "";
    expect(archiveId).not.toBe("");
    await openFolderInAll(second, "Archive");
    await second.getByTestId("all-folder-line").getByTestId("folder-menu").click();
    await second
      .getByTestId("folder-actions")
      .filter({ visible: true })
      .getByTestId("folder.delete")
      .click();
    await expect(sidebarFolder(second, "Archive")).toHaveCount(0);

    await pointAndClick(window, editArchive.getByRole("button", { name: "Save" }));
    // Either the form explains why it couldn't save in place or closes because the folder is gone, never silently recreating it.
    await expect
      .poll(async () => {
        const alertShown = await editArchive
          .getByRole("alert")
          .isVisible()
          .catch(() => false);
        const closed = (await editArchive.count()) === 0;
        return alertShown || closed;
      })
      .toBe(true);
    expect(await folderRecord(window, "Archive")).toBeNull();
    if (await editArchive.isVisible()) {
      await pointAndClick(window, editArchive.getByRole("button", { name: "Cancel" }));
      await expect(editArchive).toHaveCount(0);
    }

    // Window 1 selects "Budget note" in All; Window 2 deletes it; Window 1 presses Delete in the selection bar.
    await openAll(window);
    const clearLine = window.getByTestId("all-folder-clear");
    if (await clearLine.isVisible()) await clearLine.click();
    await pointAndClick(window, allItem(window, "Budget note").getByTestId("all-open"), {
      modifiers: ["ControlOrMeta"],
    });
    await expect(window.getByTestId("all-selection")).toBeVisible();

    await openAll(second);
    const secondClear = second.getByTestId("all-folder-clear");
    if (await secondClear.isVisible()) await secondClear.click();
    await second.getByTestId("all-open").filter({ hasText: "Budget note" }).first().hover();
    await allItem(second, "Budget note").getByTestId("mind-menu").click();
    await second
      .getByTestId("mind-actions")
      .filter({ visible: true })
      .getByTestId("mind.delete")
      .click();
    await expect(allItem(second, "Budget note")).toHaveCount(0);

    // Window 1 must stay responsive and never leave a stuck selection or error crash.
    await expect(allItem(window, "Budget note")).toHaveCount(0);
    await expect(window.getByTestId("all-selection")).toHaveCount(0);
    await expect(allItems(window)).toHaveCount(1);
    await second.close();
  } finally {
    await app.close();
  }
});
