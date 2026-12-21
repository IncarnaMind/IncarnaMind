import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { allItem, allPage, openAll } from "./all";
import {
  addDocuments,
  controlReads,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Notices by kind (#157). An error from the core where the action has no line of its own is said
 * in plain words in the corner, with the technical text one click away under Details, and stays
 * until the User dismisses it. What worked ("Copied") goes by itself after a few seconds. Esc
 * closes either, the newest first. Set INCARNAMIND_SCREENSHOTS to a folder to also save
 * screenshots of the notices there.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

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

async function screenshot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

/** A Document, shown in All. */
async function aDocumentInAll(window: Page): Promise<Locator> {
  const path = join(sources, "Tides.txt");
  await writeFile(path, "Spring tides happen at new moon and at full moon.\n");
  await addDocuments(window, [path]);
  await openAll(window);
  return allItem(window, "Tides");
}

/** Creates a Folder with a name the core refuses as too long (through Move to… › New folder). */
async function createFolderTooLong(
  window: Page,
  row: Locator,
  length = 101,
  letter = "x",
): Promise<void> {
  await row.getByTestId("all-open").focus();
  await window.keyboard.press("Shift+ControlOrMeta+m");
  const picker = window.getByTestId("move-to-picker");
  await expect(picker).toBeVisible();
  await picker.getByTestId("move-to-search").fill(letter.repeat(length));
  await window.keyboard.press("Enter");
}

/** The words the core gives for a Folder name over 100 characters. */
const TOO_LONG = "Use a name of 1–100 characters and a description of at most 500 characters.";

/** Stands in for the clipboard, so Copy path works in a window nobody is looking at. */
async function stubClipboard(window: Page): Promise<void> {
  await window.evaluate(() => {
    navigator.clipboard.writeText = async () => undefined;
  });
}

/** Copy path on the Document in All, by its key, as a person would. */
async function copyPath(window: Page): Promise<void> {
  await openAll(window);
  const clear = allPage(window).getByTestId("all-folder-clear");
  if (await clear.isVisible()) await clear.click();
  await allItem(window, "Tides").getByTestId("all-open").focus();
  await window.keyboard.press("ControlOrMeta+Alt+c");
}

test("an error from the core says it in plain words, with what was tried and what to do under Details, and stays", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await stubClipboard(window);
    const row = await aDocumentInAll(window);
    await createFolderTooLong(window, row);

    const notice = window.getByTestId("error-notice");
    await expect(notice).toHaveCount(1);
    await expect(notice.getByTestId("error-notice-message")).toHaveText(
      `That didn’t work: ${TOO_LONG}`,
    );
    await expect(notice).toHaveAttribute("role", "alert");

    // Behind Details, in plain words: what was said, what was being done and what to do. Never the
    // method that failed, the error's class, Electron's wrapping or a stack.
    const details = notice.getByTestId("error-notice-details");
    await expect(details).not.toHaveJSProperty("open", true);
    await details.getByText("Details").click();
    await expect(details).toHaveJSProperty("open", true);
    await expect(details).toContainText(TOO_LONG);
    await expect(details).toContainText("IncarnaMind was creating Folders when this happened.");
    await expect(details).toContainText("Try again. If it keeps happening, restart IncarnaMind.");
    await expect(details).not.toContainText("core:");
    await expect(details).not.toContainText("createLibraryGroup");
    await expect(details).not.toContainText("InvalidInputError");
    await screenshot(window, "notice-details-open");
    const said = (await notice.textContent()) ?? "";
    expect(said).not.toContain("Error invoking remote method");
    expect(said).not.toMatch(/\n\s+at /);

    // It never goes by itself: a confirmation that comes after it has gone while it is still here.
    await copyPath(window);
    const copied = window.getByTestId("copied-line");
    await expect(copied).toHaveText("Copied");
    await expect(copied).toHaveText("", { timeout: 10_000 });
    await expect(notice).toHaveCount(1);
    await expect(details).toHaveJSProperty("open", true);

    // Its button dismisses it.
    await notice.getByTestId("error-notice-dismiss").click();
    await expect(notice).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("Esc closes the newest notice, an error or a confirmation, one at a time; two errors stay together", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await stubClipboard(window);
    const row = await aDocumentInAll(window);

    // Two different failures: both stay, the older above.
    await createFolderTooLong(window, row);
    const notices = window.getByTestId("error-notice");
    await expect(notices).toHaveCount(1);
    await controlReads(app, "core:createMind", { failNext: 1 });
    await window.keyboard.press("ControlOrMeta+n");
    await expect(notices).toHaveCount(2);
    await expect(notices.first().getByTestId("error-notice-message")).toContainText(TOO_LONG);
    await expect(notices.last().getByTestId("error-notice-message")).toContainText("unavailable");
    await screenshot(window, "notices-two-errors");

    // A confirmation is the newest: Esc closes it, and both errors stay.
    await copyPath(window);
    const copied = window.getByTestId("copied-line");
    await expect(copied).toHaveText("Copied");
    await window.keyboard.press("Escape");
    await expect(copied).toHaveText("", { timeout: 1000 });
    await expect(notices).toHaveCount(2);

    // Then the errors, the newest first.
    await window.keyboard.press("Escape");
    await expect(notices).toHaveCount(1);
    await expect(notices.first().getByTestId("error-notice-message")).toContainText(TOO_LONG);
    await window.keyboard.press("Escape");
    await expect(notices).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("Esc closes a menu before it closes a notice", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    const row = await aDocumentInAll(window);
    await createFolderTooLong(window, row);
    const notice = window.getByTestId("error-notice");
    await expect(notice).toHaveCount(1);

    // An error while a menu is open: the menu is the innermost thing, so Esc closes it first.
    await window.getByTestId("plus-menu").focus();
    await window.keyboard.press("Enter");
    const menu = window.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(notice).toHaveCount(1);
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(notice).toHaveCount(1);
    await window.keyboard.press("Escape");
    await expect(notice).toHaveCount(0);
  } finally {
    await app.close();
  }
});

for (const { width, label } of [
  { width: 900, label: "narrowest" },
  { width: 1600, label: "wide" },
]) {
  test(`in Chinese the notice's words are Chinese, and a long name in a message stays inside it at the ${label} window`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, width, 700);
      await setLanguage(window, "zh-CN");
      await dismissChatSetup(window);
      // A name of 101 characters with no space: the core refuses it.
      const row = await aDocumentInAll(window);
      await createFolderTooLong(window, row, 101, "月");

      const notice = window.getByTestId("error-notice");
      const message = notice.getByTestId("error-notice-message");
      await expect(message).toContainText("无法完成操作：");
      await expect(notice.getByTestId("error-notice-dismiss")).toHaveText("关闭");
      const details = notice.getByTestId("error-notice-details");
      await details.getByText("详情").click();
      await expect(details).toContainText("1–100");
      await screenshot(window, `notice-zh-long-${width}`);

      // It sits inside the window and its words stay inside it.
      const box = await notice.boundingBox();
      const size = await window.evaluate(() => ({ w: innerWidth, h: innerHeight }));
      if (!box) throw new Error("The notice isn't visible.");
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.w);
      expect(box.y + box.height).toBeLessThanOrEqual(size.h);
      expect(await notice.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
    } finally {
      await app.close();
    }
  });
}

for (const width of [900, 1600]) {
  test(`in Chinese, a Folder's name that is too long is refused in Chinese, and its Details say what was tried and what to do in Chinese, at ${width}px`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, width, 700);
      await setLanguage(window, "zh-CN");
      await dismissChatSetup(window);
      const row = await aDocumentInAll(window);
      await createFolderTooLong(window, row, 120);

      // The core's own sentence in the interface language (#627): nothing it says is English.
      const notice = window.getByTestId("error-notice");
      await expect(notice.getByTestId("error-notice-message")).toHaveText(
        "无法完成操作：名称需为 1–100 个字符，描述最多 500 个字符。",
      );
      await expect(notice.getByTestId("error-notice-dismiss")).toHaveText("关闭");
      const details = notice.getByTestId("error-notice-details");
      await expect(details.locator("summary")).toHaveText("详情");

      // Details say it in Chinese too: nothing of the method, the class or the English sentence.
      await details.getByText("详情").click();
      await expect(details).toContainText("名称需为 1–100 个字符，描述最多 500 个字符。");
      await expect(details).toContainText("出错时，IncarnaMind 正在新建文件夹。");
      await expect(details).toContainText("请重试；如果仍然出错，请重启 IncarnaMind。");
      await expect(details).not.toContainText("core:");
      await expect(details).not.toContainText("InvalidInputError");
      await expect(details).not.toContainText(TOO_LONG);
      await expect(details).not.toContainText("wording");
      await screenshot(window, `notice-zh-document-name-${width}`);
    } finally {
      await app.close();
    }
  });
}

test("Esc closes All's empty search field first, then the error notice behind it", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    const row = await aDocumentInAll(window);
    await createFolderTooLong(window, row);
    const notice = window.getByTestId("error-notice");
    await expect(notice).toHaveCount(1);

    // The empty field is the innermost thing, so the first Esc closes it and the next the notice.
    await window.getByTestId("all-search-button").click();
    const search = window.getByTestId("all-search");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await window.keyboard.press("Escape");
    await expect(search).toHaveCount(0);
    await expect(notice).toHaveCount(1);
    await window.keyboard.press("Escape");
    await expect(notice).toHaveCount(0);
  } finally {
    await app.close();
  }
});
