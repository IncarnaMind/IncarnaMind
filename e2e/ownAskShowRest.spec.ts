import { chmod, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";

/*
 * "Show the rest" button on unread command ask cards (#3942):
 * - A 4-line command overflowing its box at 1280 × 860 shows ordinary-style "Show the rest" in
 *   Allow's place while Deny stays put; double-clicking it reveals Allow and leaves the request
 *   unanswered during the 500 ms lock, and one more click allows.
 * - The same flow by keyboard: Shift+Tab to Deny, ArrowRight to "Show the rest", Enter reveals
 *   Allow with focus staying on Allow, held/early Enter does not answer, and a fresh Enter after
 *   500 ms allows.
 * - At 900 × 560 in both English and Simplified Chinese, the buttons do not wrap or get cut, and
 *   Deny does not move before or after pressing "Show the rest".
 */

test.skip(process.platform === "win32", "POSIX shell fixture");

const STILLS_DIR = process.env.INCARNAMIND_STILLS_DIR;

let dataDir: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, home, bin]) await removeDataFolder(folder);
});

const group = (window: Page) => window.locator('[data-testid="tab-group"][data-focused]');
const inNote = (window: Page, id: string) => group(window).getByTestId(id);

async function setTheme(window: Page, appearance: "light" | "dark") {
  await window.evaluate(async (mode) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: mode } });
  }, appearance);
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

async function saveStill(window: Page, name: string) {
  if (!STILLS_DIR) return;
  await mkdir(STILLS_DIR, { recursive: true });
  await window.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await window.screenshot({ path: join(STILLS_DIR, `${name}.png`) });
}

async function setupHarbourNote(window: Page): Promise<string> {
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  const path = join(bin, "Harbour.md");
  await writeFile(path, "# Harbour\n\nThe south berth upgrade cost £2.4 million.\n");
  const folderId = await window.evaluate(async (file) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Harbour", description: "" });
    await bridge.addDocuments([file], { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    return folder.id;
  }, path);
  await expectReadyDocuments(window, 1);
  const mindId = await writeNote(
    window,
    "Harbour review",
    [
      {
        text: "The south berth upgrade cost £2.4 million and closed three months ahead of schedule.",
      },
      {
        text: "A third passenger terminal at Ardmore Point has already received full planning permission.",
      },
    ],
    { folderId },
  );
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
  return mindId;
}

const outcomesOf = (window: Page, mindId: string) =>
  window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.noteTurnsForMind(id)).map((turn) => turn.outcome);
  }, mindId);

async function ended(window: Page, mindId: string, before: number) {
  await expect
    .poll(
      async () => {
        const outcomes = await outcomesOf(window, mindId);
        return outcomes.length > before && outcomes.at(-1) !== "working";
      },
      { timeout: 30_000 },
    )
    .toBe(true);
}

async function ask(window: Page, mode: string, words: string): Promise<Locator> {
  await writeFile(join(bin, "mode"), mode);
  await pointAndClick(window, inNote(window, "note-ask-input"));
  await window.keyboard.type(words);
  await window.keyboard.press("Enter");
  const card = inNote(window, "own-ask-card");
  await expect(card).toBeVisible({ timeout: 20_000 });
  return card;
}

async function lastAnswer(): Promise<string | undefined> {
  const raw = (await readFile(join(bin, "mode.answers"), "utf8")).trim().split("\n").at(-1) ?? "{}";
  return (JSON.parse(raw) as { behavior?: string }).behavior;
}

/** Verifies every visible toolbar button is single-line, uncut, and inside the card. */
async function expectButtonsFit(card: Locator) {
  const report = await card.evaluate((node) => {
    const cardRect = node.getBoundingClientRect();
    const visible = [
      ...node.querySelectorAll<HTMLButtonElement>('[data-testid="own-ask-answers"] button'),
    ].filter((btn) => {
      const style = getComputedStyle(btn);
      return !btn.hidden && style.visibility !== "hidden" && style.display !== "none";
    });
    return visible.map((btn) => {
      const rect = btn.getBoundingClientRect();
      return {
        id: btn.getAttribute("data-testid"),
        text: btn.textContent ?? "",
        cut: btn.scrollWidth > btn.clientWidth + 1,
        wrapped: rect.height > 36,
        insideCard: rect.left >= cardRect.left - 1 && rect.right <= cardRect.right + 1,
      };
    });
  });
  expect(report.length).toBeGreaterThanOrEqual(2);
  for (const btn of report) {
    expect(btn, `${btn.id} (${btn.text})`).toMatchObject({
      cut: false,
      wrapped: false,
      insideCard: true,
    });
  }
}

/** Records `data-answers-wait` becoming active on `card` so slow runners cannot miss the 500 ms lock. */
async function watchRevealWait(card: Locator) {
  await card.evaluate((node) => {
    const store = node as unknown as {
      __waitWatch?: { sawWait: boolean; observer: MutationObserver };
    };
    store.__waitWatch?.observer.disconnect();
    const state = { sawWait: false, observer: null as unknown as MutationObserver };
    state.observer = new MutationObserver(() => {
      if (node.getAttribute("data-answers-wait") === "true") state.sawWait = true;
    });
    state.observer.observe(node, { attributes: true, attributeFilter: ["data-answers-wait"] });
    store.__waitWatch = state;
  });
}

async function sawRevealWait(card: Locator): Promise<boolean> {
  return card.evaluate((node) => {
    const store = node as unknown as {
      __waitWatch?: { sawWait: boolean; observer: MutationObserver };
    };
    const saw = store.__waitWatch?.sawWait ?? false;
    store.__waitWatch?.observer.disconnect();
    delete store.__waitWatch;
    return saw;
  });
}

test("Show the rest on a 4-line command: double click, keyboard flow, Deny fixed, and 900x560 fit in EN and zh-CN (#3942)", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await setWindowSize(app, window, 1280, 860);
    const mindId = await setupHarbourNote(window);

    // 1. 1280 × 860 mouse flow: 4-line command shows "Show the rest" (ordinary style) and Deny.
    let before = (await outcomesOf(window, mindId)).length;
    let card = await ask(window, "ask-four-lines", "Check the harbour documents");
    const actions = card.locator(".own-ask-actions");
    await expect(actions).toHaveAttribute("data-unseen", "true");
    await expect(card.getByTestId("own-ask-lines")).toHaveText("4 lines");

    const showRest = card.getByTestId("own-ask-show-rest");
    const deny = card.getByTestId("own-ask-deny");
    const once = card.getByTestId("own-ask-once");
    await expect(showRest).toBeVisible();
    await expect(showRest).toHaveText("Show the rest");
    await expect(showRest).not.toHaveClass(/approval-button--primary/);
    await expect(deny).toBeVisible();
    await expect(once).toHaveAttribute("aria-hidden", "true");
    await expect(once).toHaveAttribute("tabindex", "-1");
    await expect(card).not.toHaveAttribute("data-answers-wait");

    const denyBefore = await deny.boundingBox();
    expect(denyBefore).not.toBeNull();
    await saveStill(window, "1280x860-en-light-before");

    // Double click on "Show the rest": reveals Allow, leaves request unanswered, Deny never moves,
    // and focus stays in the Note's input rather than falling to the page.
    await expect(inNote(window, "note-ask-input")).toBeFocused();
    const showBox = await showRest.boundingBox();
    expect(showBox).not.toBeNull();
    if (!showBox || !denyBefore) throw new Error("Missing button bounds");
    await watchRevealWait(card);
    await window.mouse.dblclick(showBox.x + showBox.width / 2, showBox.y + showBox.height / 2, {
      delay: 60,
    });
    await expect(actions).not.toHaveAttribute("data-unseen");
    await expect(showRest).toHaveCount(0);
    await expect(once).toBeVisible();
    await expect(inNote(window, "note-ask-input")).toBeFocused();
    const denyAfter = await deny.boundingBox();
    expect(denyAfter).not.toBeNull();
    if (!denyAfter) throw new Error("Missing Deny box after");
    expect(Math.abs(denyAfter.x - denyBefore.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(denyAfter.y - denyBefore.y)).toBeLessThanOrEqual(1);

    // Still unanswered during/after the double click; mouse press never focuses Allow, and Space
    // does not run the command. Allow unlocks and announces after 500 ms.
    await expect(card).not.toHaveAttribute("data-answers-wait");
    expect(await sawRevealWait(card)).toBe(true);
    await expect(once).not.toBeFocused();
    await window.keyboard.press("Space");
    expect((await outcomesOf(window, mindId)).at(-1)).toBe("working");
    await expect(inNote(window, "note-ask-input")).toHaveValue(" ");
    await window.keyboard.press("Backspace");
    await expect(card.getByTestId("own-ask-allow-ready")).toHaveText(
      "Allow once is now available.",
    );
    await saveStill(window, "1280x860-en-light-after");

    // One more click allows.
    await pointAndClick(window, once);
    await ended(window, mindId, before);
    expect(await lastAnswer()).toBe("allow");

    // 1b. In the open conversation column: focus in the Note's input, one mouse click on Show the
    // rest keeps focus in the input so Escape still stops the run and closes the column.
    await pointAndClick(window, inNote(window, "note-ask-handle-toggle"));
    const upwardPanel = inNote(window, "note-ask-panel");
    await expect(upwardPanel).toBeVisible();
    await fromConversationMenu(window, upwardPanel, "conversation-move-left");
    const column = window.getByTestId("note-column");
    await expect(column).toBeVisible();
    const columnInput = column.getByTestId("note-ask-input");

    before = (await outcomesOf(window, mindId)).length;
    await writeFile(join(bin, "mode"), "ask-four-lines");
    await pointAndClick(window, columnInput);
    await window.keyboard.type("Check inside the conversation column");
    await window.keyboard.press("Enter");
    const colCard = column.getByTestId("own-ask-card");
    await expect(colCard).toBeVisible({ timeout: 20_000 });
    const colShowRest = colCard.getByTestId("own-ask-show-rest");
    await expect(colShowRest).toBeVisible();
    await expect(colCard).not.toHaveAttribute("data-answers-wait");
    await expect(columnInput).toBeFocused();

    await pointAndClick(window, colShowRest);
    await expect(colCard.locator(".own-ask-actions")).not.toHaveAttribute("data-unseen");
    await expect(colShowRest).toHaveCount(0);
    await expect(columnInput).toBeFocused();
    await window.keyboard.press("Escape");
    await ended(window, mindId, before);
    await expect(columnInput).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(column).toHaveCount(0);

    // 1c. Button focused by keyboard, then command read to the end by mouse wheel: focus moves to
    // the command box without falling to the page.
    before = (await outcomesOf(window, mindId)).length;
    card = await ask(window, "ask-four-lines", "Check wheel scroll while focused");
    await expect(card.getByTestId("own-ask-show-rest")).toBeVisible();
    await expect(card).not.toHaveAttribute("data-answers-wait");
    await inNote(window, "note-ask-input").focus();
    await window.keyboard.press("Shift+Tab");
    await expect(card.getByTestId("own-ask-deny")).toBeFocused();
    await window.keyboard.press("ArrowRight");
    await expect(card.getByTestId("own-ask-show-rest")).toBeFocused();
    const shownBox = await card.locator(".own-ask-shown").boundingBox();
    expect(shownBox).not.toBeNull();
    if (!shownBox) throw new Error("Missing command box bounds");
    await window.mouse.move(shownBox.x + shownBox.width / 2, shownBox.y + shownBox.height / 2);
    await window.mouse.wheel(0, 400);
    await expect(card.locator(".own-ask-actions")).not.toHaveAttribute("data-unseen");
    await expect(card.getByTestId("own-ask-show-rest")).toHaveCount(0);
    await expect(card.locator(".own-ask-shown")).toBeFocused();
    await expect(card).not.toHaveAttribute("data-answers-wait");
    await pointAndClick(window, card.getByTestId("own-ask-deny"));
    await ended(window, mindId, before);

    // 2. 1280 × 860 keyboard flow: Shift+Tab -> Deny, ArrowRight -> Show the rest, Enter reveals
    // Allow and moves focus to the command box without scrolling (Space scrolls instead of running
    // the command); Tab reaches answers, and a fresh Enter after 500 ms allows.
    before = (await outcomesOf(window, mindId)).length;
    card = await ask(window, "ask-four-lines-kept", "Check again with keyboard");
    await expect(card.locator(".own-ask-actions")).toHaveAttribute("data-unseen", "true");
    await expect(card.getByTestId("own-ask-show-rest")).toBeVisible();
    await expect(card.getByTestId("own-ask-covers")).toHaveAttribute("aria-hidden", "true");
    await expect(card).not.toHaveAttribute("data-answers-wait");

    await inNote(window, "note-ask-input").focus();
    await window.keyboard.press("Shift+Tab");
    await expect(card.getByTestId("own-ask-deny")).toBeFocused();
    await window.keyboard.press("ArrowRight");
    await expect(card.getByTestId("own-ask-show-rest")).toBeFocused();

    await watchRevealWait(card);
    await window.keyboard.press("Enter");
    await expect(card.locator(".own-ask-actions")).not.toHaveAttribute("data-unseen");
    await expect(card.locator(".own-ask-shown")).toBeFocused();
    await expect(card.getByTestId("own-ask-covers")).not.toHaveAttribute("aria-hidden");
    // Space on the command box does not run the command.
    await window.keyboard.press("Space");
    expect((await outcomesOf(window, mindId)).at(-1)).toBe("working");

    await expect(card).not.toHaveAttribute("data-answers-wait");
    expect(await sawRevealWait(card)).toBe(true);
    await expect(card.getByTestId("own-ask-allow-ready")).toHaveText(
      "Allow once is now available.",
    );
    // Tab reaches the answers (past Details if present), ArrowRight moves to Allow once, Enter allows.
    await window.keyboard.press("Tab");
    if (await card.getByTestId("own-ask-covers-more").isVisible()) {
      await window.keyboard.press("Tab");
    }
    await expect(card.getByTestId("own-ask-deny")).toBeFocused();
    await window.keyboard.press("ArrowLeft");
    await expect(card.getByTestId("own-ask-once")).toBeFocused();
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);
    expect(await lastAnswer()).toBe("allow");

    // Dark theme stills at 1280 × 860 (English) when capturing stills.
    if (STILLS_DIR) {
      await setTheme(window, "dark");
      before = (await outcomesOf(window, mindId)).length;
      card = await ask(window, "ask-four-lines", "Check in dark mode");
      await expect(card.getByTestId("own-ask-show-rest")).toBeVisible();
      await expect(card).not.toHaveAttribute("data-answers-wait");
      await saveStill(window, "1280x860-en-dark-before");
      await pointAndClick(window, card.getByTestId("own-ask-show-rest"));
      await expect(card.locator(".own-ask-actions")).not.toHaveAttribute("data-unseen");
      await expect(card).not.toHaveAttribute("data-answers-wait");
      await saveStill(window, "1280x860-en-dark-after");
      await pointAndClick(window, card.getByTestId("own-ask-deny"));
      await ended(window, mindId, before);
      await setTheme(window, "light");
    }

    // 3. 1280 × 860 Chinese stills when requested, plus 900 × 560 EN and ZH fit checks.
    if (STILLS_DIR) {
      await setLanguage(window, "zh-CN");
      before = (await outcomesOf(window, mindId)).length;
      card = await ask(window, "ask-four-lines", "核对港口文件");
      await expect(card.getByTestId("own-ask-show-rest")).toHaveText("显示其余内容");
      await expect(card).not.toHaveAttribute("data-answers-wait");
      await saveStill(window, "1280x860-zh-light-before");
      await pointAndClick(window, card.getByTestId("own-ask-show-rest"));
      await expect(card.locator(".own-ask-actions")).not.toHaveAttribute("data-unseen");
      await expect(card).not.toHaveAttribute("data-answers-wait");
      await saveStill(window, "1280x860-zh-light-after");
      await pointAndClick(window, card.getByTestId("own-ask-deny"));
      await ended(window, mindId, before);
    }

    // 4. 900 × 560 in both English and Simplified Chinese: buttons do not wrap or get cut.
    await setWindowSize(app, window, 900, 560);
    for (const [language, label, ready] of [
      ["en", "Show the rest", "Allow once is now available."],
      ["zh-CN", "显示其余内容", "现在可以选择“允许一次”。"],
    ] as const) {
      await setLanguage(window, language);
      before = (await outcomesOf(window, mindId)).length;
      card = await ask(window, "ask-four-lines", `Check at 900x560 (${language})`);
      const btn = card.getByTestId("own-ask-show-rest");
      const denyBtn = card.getByTestId("own-ask-deny");
      await expect(btn).toBeVisible();
      await expect(btn).toHaveText(label);
      await expect(card).not.toHaveAttribute("data-answers-wait");
      await expectButtonsFit(card);
      const beforeBox = await denyBtn.boundingBox();
      await saveStill(window, `900x560-${language === "en" ? "en" : "zh"}-light-before`);

      await pointAndClick(window, btn);
      await expect(card.locator(".own-ask-actions")).not.toHaveAttribute("data-unseen");
      await expect(card).not.toHaveAttribute("data-answers-wait");
      await expect(card.getByTestId("own-ask-allow-ready")).toHaveText(ready);
      await expectButtonsFit(card);
      const afterBox = await denyBtn.boundingBox();
      expect(beforeBox && afterBox).toBeTruthy();
      if (beforeBox && afterBox) {
        expect(Math.abs(afterBox.x - beforeBox.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(afterBox.y - beforeBox.y)).toBeLessThanOrEqual(1);
      }
      await saveStill(window, `900x560-${language === "en" ? "en" : "zh"}-light-after`);

      await pointAndClick(window, denyBtn);
      await ended(window, mindId, before);

      // Same Deny stability check with a 3-button card (lasting answer offered) at 900 × 560.
      before = (await outcomesOf(window, mindId)).length;
      card = await ask(window, "ask-four-lines-kept", `Check 3-button at 900x560 (${language})`);
      const keptBtn = card.getByTestId("own-ask-show-rest");
      const keptDeny = card.getByTestId("own-ask-deny");
      await expect(keptBtn).toBeVisible();
      await expect(card).not.toHaveAttribute("data-answers-wait");
      const keptBefore = await keptDeny.boundingBox();
      await pointAndClick(window, keptBtn);
      await expect(card.locator(".own-ask-actions")).not.toHaveAttribute("data-unseen");
      await expect(card).not.toHaveAttribute("data-answers-wait");
      const keptAfter = await keptDeny.boundingBox();
      expect(keptBefore && keptAfter).toBeTruthy();
      if (keptBefore && keptAfter) {
        expect(Math.abs(keptAfter.x - keptBefore.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(keptAfter.y - keptBefore.y)).toBeLessThanOrEqual(1);
      }
      await pointAndClick(window, keptDeny);
      await ended(window, mindId, before);
    }
  } finally {
    await app.close();
  }
});
