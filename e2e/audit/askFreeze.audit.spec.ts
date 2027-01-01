import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { docxOf } from "../../tests/helpers/office";
import { openAll, openFromAllByKey, searchAll } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  openDocumentAt,
  removeDataFolder,
  setWindowSize,
  writeNote,
} from "../app";
import { installProgram, programAt } from "../program";

async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

for (const level of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
for (const split of ["equal", "narrow"] as const) {
test(`ask probe level ${level} ${split}`, async () => {
  test.setTimeout(120_000);
  const folders = await Promise.all(Array.from({ length: 4 }, () => createDataFolder()));
  const [data = "", home = "", bin = "", files = ""] = folders;
  await installProgram(
    programAt(bin, "claude"),
    join(process.cwd(), "e2e/fixtures/fakeClaudeCode.mjs"),
  );
  const word = join(files, "Harbour Word.docx");
  await writeFile(word, docxOf([{ text: "The harbour carried 412 passengers in June." }]));
  await writeFile(join(bin, "mode"), "ask-twenty");
  const { app, window } = await launchApp(data, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    switches: ["--force-device-scale-factor=1"],
  });
  try {
    await setWindowSize(app, window, 1280, 800);
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    await addDocuments(window, [word]);
    const folderId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      return folder.id;
    });
    const note = await writeNote(
      window,
      "Ferry plans",
      [{ text: "The ferry is late most days." }],
      { folderId },
    );
    await openAll(window);
    await searchAll(window, "Ferry plans");
    await openFromAllByKey(window, `mind:${note}`);
    await openDocumentAt(window, { documentId: await documentIdOf(window, "Harbour Word") });
    await openFromAllByKey(window, `mind:${note}`);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const card = window.getByTestId("own-ask-card").filter({ visible: true });
    const ask = async () => {
      await group.getByTestId("note-ask-input").click();
      await window.keyboard.type("Check the ferry plans");
      await window.keyboard.press("Enter");
      await card.waitFor({ state: "visible", timeout: 30_000 });
    };
    await ask();
    await card.getByTestId("own-ask-deny").click();
    await card.waitFor({ state: "hidden" });
    await ask();
    if (split === "narrow") {
      const divider = window.getByTestId("group-divider").first();
      const activeIndex = await window.locator('[data-testid="tab-group"]').evaluateAll(
        (groups) => groups.findIndex((group) => group.hasAttribute("data-focused")),
      );
      for (let index = 0; index < 20; index++)
        await divider.press(activeIndex === 0 ? "Shift+ArrowLeft" : "Shift+ArrowRight");
    }
    const before = await within(window.evaluate(() => ({
      width: innerWidth,
      groups: [...document.querySelectorAll('[data-testid="tab-group"]')].map((group) => ({
        width: group.getBoundingClientRect().width,
        focused: group.hasAttribute("data-focused"),
      })),
    })), 8_000);
    console.log(`ASK_PROBE ${JSON.stringify({level, split, before})}`);
    expect(before, "The split became unresponsive before zoom.").not.toBeNull();
    const browserWindow = await app.browserWindow(window);
    const id = await browserWindow.evaluate((win) => win.id);
    await app.evaluate(({ BrowserWindow, Menu }, { windowId, level }) => {
      const win = BrowserWindow.fromId(windowId);
      const increase = Menu.getApplicationMenu()?.getMenuItemById("view.zoomIn");
      if (!win || !increase) throw new Error("The app's zoom menu is unavailable.");
      for (let step = 0; step < level * 2; step++) increase.click(undefined, win, win.webContents);
    }, { windowId: id, level });
    const responsive = await within(
      window.evaluate(() => ({ width: innerWidth, height: innerHeight })),
      8_000,
    );
    expect(
      responsive,
      "The Note stops responding after the ask is opened and the app is zoomed.",
    ).not.toBeNull();
  } finally {
    await within(app.close(), 5_000);
    await Promise.all(folders.map(removeDataFolder));
  }
});
}
}
