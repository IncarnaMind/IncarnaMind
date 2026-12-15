import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openAll, openFolderInAll } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

for (const language of ["en", "zh-CN"] as const) {
  test(`New note button on AllFolderLine and AllLinkedLine opens a scoped Note with focus in the ask box (${language})`, async () => {
    test.setTimeout(180_000);
    const linkedDir = join(sources, "Field Archive");
    await mkdir(linkedDir, { recursive: true });
    await writeFile(
      join(linkedDir, "Archive Log.md"),
      "# Archive Log\n\nEight river gauges recorded water levels through 2025.\n",
    );
    const folderDoc = join(sources, "Harbour Brief.md");
    await writeFile(folderDoc, "# Harbour Brief\n\nTwelve tide gauges operated in the basin.\n");

    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
    });
    await setWindowSize(app, window, 1280, 800);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setLanguage(window, language);

    const seeded = await window.evaluate(
      async ({ docPath, linkedPath }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({
          name: "Harbour Research",
          description: "",
        });
        await bridge.addDocuments([docPath], { groupId: folder.id });
        const linked = await bridge.addLinkedFolder(linkedPath);
        if (linked.bound) {
          await bridge.unbindFolder(linked.bound.folder.id, linked.bound.filed);
        }
        await bridge.setOwnAiProgram("claude-code", true);
        return { folderId: folder.id, linkedFolderId: linked.folderId };
      },
      { docPath: folderDoc, linkedPath: linkedDir },
    );
    await expectReadyDocuments(window, 2);

    const expectedLabel = language === "en" ? "New note" : "新建笔记";

    // 1. Organized Folder (AllFolderLine) at wide and narrow widths.
    await openAll(window);
    await openFolderInAll(window, "Harbour Research");
    const folderLine = window.getByTestId("all-folder-line");
    await expect(folderLine).toBeVisible();

    const folderNewBtn = folderLine.getByTestId("all-folder-new-note");
    await expect(folderNewBtn).toBeVisible();
    await expect(folderNewBtn).toHaveText(expectedLabel);
    expect(await folderNewBtn.evaluate((el) => el.tagName)).toBe("BUTTON");

    // Placed after the name/state and before the ⋯ menu button, and fits cleanly at the narrowest window width.
    await setWindowSize(app, window, 900, 700);
    const layoutCheck = await folderLine.evaluate((line) => {
      const btn = line.querySelector<HTMLElement>('[data-testid="all-folder-new-note"]');
      const more = line.querySelector<HTMLElement>("[data-object-menu]");
      if (!btn || !more) return null;
      const lineRect = line.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      const moreRect = more.getBoundingClientRect();
      return {
        beforeMore: btnRect.right <= moreRect.left + 1,
        fitsLine: btnRect.right <= lineRect.right + 1 && btnRect.height <= 32,
      };
    });
    expect(layoutCheck).toEqual({ beforeMore: true, fitsLine: true });
    await setWindowSize(app, window, 1280, 800);

    // One press opens a new Note filed in that Folder with focus in its ask box and the Folder chip.
    await folderNewBtn.click();
    const askInput = window.locator('[data-testid="note-ask-input"]:visible').first();
    await expect(askInput).toBeVisible({ timeout: 15_000 });
    await expect(askInput).toBeFocused({ timeout: 10_000 });

    const folderChip = window.locator('[data-testid="note-ask-scope-chip"]:visible').first();
    await expect(folderChip).toBeVisible({ timeout: 10_000 });
    await expect(folderChip).toContainText("Harbour Research");

    const noteMindId = await askInput.getAttribute("data-note-ask-input");
    const filedFolderId = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.listMinds()).find((each) => each.id === id)?.folderId ?? null;
    }, noteMindId);
    expect(filedFolderId).toBe(seeded.folderId);

    // Verify send button has no transition delay and flips cleanly between empty (disabled) and typed (enabled).
    const sendBtn = window.locator('[data-testid="note-ask-send"]:visible').first();
    await expect(sendBtn).toBeDisabled();
    const emptyStyle = await sendBtn.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, transition: cs.transitionDuration };
    });
    expect(emptyStyle.transition).toBe("0s");
    await askInput.fill("Summarize the tide gauges.");
    await expect(sendBtn).toBeEnabled();
    const typedBg = await sendBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(typedBg).not.toBe(emptyStyle.bg);

    // 2. Unbound Linked folder (AllLinkedLine): opens an unfiled Note with the Linked folder chip.
    await openAll(window);
    await openFolderInAll(window, "Field Archive");
    const linkedLine = window.getByTestId("all-linked-line");
    await expect(linkedLine).toBeVisible();

    const linkedNewBtn = linkedLine.getByTestId("all-folder-new-note");
    await expect(linkedNewBtn).toBeVisible();
    await expect(linkedNewBtn).toHaveText(expectedLabel);
    await linkedNewBtn.click();

    const linkedAskInput = window
      .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]:visible')
      .or(window.locator('[data-testid="note-ask-input"]:visible'))
      .first();
    await expect(linkedAskInput).toBeVisible({ timeout: 15_000 });
    await expect(linkedAskInput).toBeFocused({ timeout: 10_000 });

    const linkedChip = window
      .locator(
        '[data-testid="tab-group"][data-focused] [data-testid="note-ask-scope-chip"]:visible',
      )
      .or(window.locator('[data-testid="note-ask-scope-chip"]:visible'))
      .first();
    await expect(linkedChip).toBeVisible({ timeout: 10_000 });
    await expect(linkedChip).toContainText("Field Archive");
    await expect(linkedChip).not.toHaveAttribute("data-deleted", "");

    const linkedMindId = await linkedAskInput.getAttribute("data-note-ask-input");
    const unfiledFolderId = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.listMinds()).find((each) => each.id === id)?.folderId ?? null;
    }, linkedMindId);
    expect(unfiledFolderId).toBeNull();

    // 3. New menu closes immediately on a choice with no fading exit copy left over the Note.
    await window.getByTestId("plus-menu").click();
    await expect(window.getByTestId("plus-new-mind")).toBeVisible();
    await window.getByTestId("plus-new-mind").click();
    const fadingMenus = await window.evaluate(
      () =>
        new Promise<number>((resolve) => {
          requestAnimationFrame(() => {
            const open = document.querySelectorAll(
              '[data-testid="plus-menu-items"]:popover-open',
            ).length;
            let clones = 0;
            for (const host of document.querySelectorAll<HTMLElement>('div[popover="manual"]')) {
              if (host.shadowRoot?.querySelector('[role="menu"]')) clones++;
            }
            resolve(open + clones);
          });
        }),
    );
    expect(fadingMenus).toBe(0);

    await app.close();
  });
}
