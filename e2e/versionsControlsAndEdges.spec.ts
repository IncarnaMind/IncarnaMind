import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import { allItem, openAll } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  useCloudChatModel as chooseCloudChatModel,
  clickTwiceQuickly,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  runFromPalette,
  secondWindow,
  setLanguage,
  setWindowSize,
} from "./app";
import { holdModel, modelHeld } from "./heldModel";

/*
 * Versions controls not yet pressed (keyboard navigation, F2 and double-click inline rename in
 * VersionListPopover) and unhappy presses: Put back twice quickly, Put back while a Check runs,
 * and Put back / rename after the Note was deleted in a second window.
 */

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

async function makeNoteWithVersions(window: Page): Promise<string> {
  await newMind(window);
  const editor = window.getByTestId("mind-editor").first();
  await expect(editor).toBeVisible();
  await editor.click();
  await window.keyboard.type("Harbour Memo");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Initial estimate was 10 million.");
  const mindId = await (await coreOf(window)).evaluate(async (core) => {
    const [first] = await core.listMinds();
    const id = first?.id ?? "";
    await core.saveCheckpoint(id, "export");
    return id;
  });
  expect(mindId).not.toBe("");

  await editor.click();
  await window.keyboard.press("Enter");
  await window.keyboard.type("Revised estimate is 14 million.");
  await (await coreOf(window)).evaluate(async (core, id) => {
    await core.saveCheckpoint(id, "idle");
  }, mindId);
  return mindId;
}

const versionCountOf = async (window: Page, mindId: string) =>
  (await coreOf(window)).evaluate(
    async (core, id) => (await core.listVersions({ kind: "mind", id })).versions.length,
    mindId,
  );

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);

  // protects=VersionListPopover supports Arrow/Home/End navigation and F2 inline rename (with Escape cancel and clearable reset); fails_when=keyboard nav fails to move focus, F2 fails to edit, Escape keeps edits, or clearing doesn't reset the name.
  test(`Version list keyboard navigation and F2 inline rename (${language})`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1280, 800);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const mindId = await makeNoteWithVersions(window);

      await runFromPalette(window, t("versions.command"));
      const popover = window.getByTestId("version-list-popover");
      await expect(popover).toBeVisible();

      const navRows = popover.locator('[data-version-nav="true"]');
      const count = await navRows.count();
      expect(count).toBeGreaterThanOrEqual(2);
      await expect(navRows.first()).toBeFocused();

      // ArrowDown, End, Home, ArrowUp move focus through rows and wrap cleanly.
      await window.keyboard.press("ArrowDown");
      await expect(navRows.nth(1)).toBeFocused();
      await window.keyboard.press("End");
      await expect(navRows.last()).toBeFocused();
      await window.keyboard.press("Home");
      await expect(navRows.first()).toBeFocused();
      await window.keyboard.press("ArrowUp");
      await expect(navRows.last()).toBeFocused();

      // F2 on a focused row opens inline rename; Enter commits it.
      const exportRow = popover
        .getByTestId("version-row")
        .filter({ hasText: t("versions.actor.export.word") })
        .first();
      const exportId = (await exportRow.getAttribute("data-version-id")) ?? "";
      expect(exportId).not.toBe("");
      await exportRow.locator("button.version-row").focus();
      await window.keyboard.press("F2");
      const input = popover.getByTestId("version-rename-input");
      await expect(input).toBeFocused();
      await input.fill("Signed copy 签字版");
      await window.keyboard.press("Enter");
      await expect(
        popover.getByTestId("version-row").filter({ hasText: "Signed copy 签字版" }),
      ).toHaveCount(1);

      // F2 again: Escape discards edits; empty Enter clears the custom name.
      const namedRow = popover
        .getByTestId("version-row")
        .filter({ hasText: "Signed copy 签字版" })
        .locator("button.version-row");
      await namedRow.focus();
      await window.keyboard.press("F2");
      await expect(popover.getByTestId("version-rename-input")).toBeFocused();
      await popover.getByTestId("version-rename-input").fill("Should cancel");
      await window.keyboard.press("Escape");
      await expect(
        popover.getByTestId("version-row").filter({ hasText: "Signed copy 签字版" }),
      ).toHaveCount(1);

      await namedRow.focus();
      await window.keyboard.press("F2");
      await expect(popover.getByTestId("version-rename-input")).toBeFocused();
      await popover.getByTestId("version-rename-input").fill("");
      await window.keyboard.press("Enter");
      await expect
        .poll(async () =>
          (await coreOf(window)).evaluate(
            async (core, [id, vid]) =>
              (await core.listVersions({ kind: "mind", id })).versions.find((v) => v.id === vid)
                ?.name ?? null,
            [mindId, exportId] as const,
          ),
        )
        .toBeNull();
    } finally {
      await app.close();
    }
  });
}

// protects=unhappy presses on Versions (Put back twice quickly, Put back while checking, and Put back after deletion in a second window) never double-restore, corrupt the Note, or crash; fails_when=a double click creates two restore versions, checking collides with Put back, or deleting in window 2 leaves an unhandled error.
test("Versions unhappy presses: Put back twice quickly, while checking, and after deleted in a second window", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  try {
    await setWindowSize(app, window, 1280, 800);
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    await chooseCloudChatModel(window, { cap: false });
    const mindId = await makeNoteWithVersions(window);
    const beforeCount = await versionCountOf(window, mindId);

    // 1. Put back pressed twice quickly: creates only ONE restored version and returns to current.
    await runFromPalette(window, translate("en", "versions.command"));
    const popover = window.getByTestId("version-list-popover");
    const olderRow = popover
      .getByTestId("version-row")
      .filter({ hasText: translate("en", "versions.actor.export.word") })
      .first();
    await pointAndClick(window, olderRow.locator("button.version-row"));
    await expect(window.getByTestId("version-readonly-view")).toBeVisible();
    await expect(window.getByTestId("version-readonly-loading")).toHaveCount(0);

    const putBack = window.getByTestId("version-bar-put-back");
    await expect(putBack).toBeEnabled();
    await clickTwiceQuickly(window, putBack);
    await expect(window.getByTestId("version-readonly-view")).toHaveCount(0);
    await expect(window.getByTestId("mind-editor")).toContainText(
      "Initial estimate was 10 million.",
    );
    await expect(window.getByTestId("mind-editor")).not.toContainText(
      "Revised estimate is 14 million.",
    );
    // Must create at most 1 restore checkpoint, not 2.
    expect(await versionCountOf(window, mindId)).toBeLessThanOrEqual(beforeCount + 1);
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // 2. While a Check is running on the Note: opening Versions and pressing Put back stays clean.
    const factPath = join(sources, "Harbour fact.txt");
    await writeFile(factPath, "Initial estimate was 10 million.\n");
    await addDocuments(window, [factPath]);
    await holdModel(app, "hold", true);
    await pointAndClick(window, noteCheck(window));
    await expect(noteCheck(window)).toHaveAttribute("data-state", "checking", { timeout: 15_000 });
    await expect.poll(() => modelHeld(app), { timeout: 15_000 }).toBe(true);

    await runFromPalette(window, translate("en", "versions.command"));
    await expect(popover).toBeVisible();
    const revisedRow = popover.getByTestId("version-row").nth(1);
    await pointAndClick(window, revisedRow.locator("button.version-row"));
    await expect(window.getByTestId("version-readonly-view")).toBeVisible();
    await pointAndClick(window, window.getByTestId("version-bar-put-back"));
    await expect(window.getByTestId("version-readonly-view")).toHaveCount(0);
    await holdModel(app, "hold", false);
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // 3. After deleted in a second window: Window 1 views an older version; Window 2 deletes the Note.
    const second = await secondWindow(app);
    await runFromPalette(window, translate("en", "versions.command"));
    await expect(popover).toBeVisible();
    await pointAndClick(
      window,
      popover.getByTestId("version-row").nth(1).locator("button.version-row"),
    );
    await expect(window.getByTestId("version-readonly-view")).toBeVisible();

    await openAll(second);
    await allItem(second, "Harbour Memo").hover();
    await allItem(second, "Harbour Memo").getByTestId("mind-menu").click();
    await second
      .getByTestId("mind-actions")
      .filter({ visible: true })
      .getByTestId("mind.delete")
      .click();
    await expect(allItem(second, "Harbour Memo")).toHaveCount(0);

    // Window 1 either closed the deleted Note's tab or shows a plain problem when Put back is pressed.
    const barPutBack = window.getByTestId("version-bar-put-back");
    if (await barPutBack.isVisible()) {
      await barPutBack.click();
      await expect
        .poll(async () => {
          const closed = (await window.getByTestId("version-readonly-view").count()) === 0;
          const notice = await window
            .getByTestId("error-notice")
            .isVisible()
            .catch(() => false);
          return closed || notice;
        })
        .toBe(true);
    } else {
      await expect(window.getByTestId("version-readonly-view")).toHaveCount(0);
    }
    expect(
      await (await coreOf(window)).evaluate(async (core) => (await core.listMinds()).length),
    ).toBe(0);
    await second.close();
  } finally {
    await app.close();
  }
});
