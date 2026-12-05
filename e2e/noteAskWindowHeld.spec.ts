import { chmod, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import {
  acceptPlainTextKeys,
  askInNote,
  connectClaudeCode,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  noteAskBox,
  openKestrelNote,
  pointAndClick,
  removeDataFolder,
  secondWindow,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";

/*
 * A change the User's own AI makes in a Note waits for the User "because the window closed or
 * reloaded" only when the window that asked really did (#3947): a link the window doesn't follow
 * leaves it as it was, a reload that ends on an error page holds as a reload does, and a reload of
 * another window holds nothing of this one's.
 */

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

/** Starts the stand-in's two changes, the second held until `letSecondGo`. */
async function twoChanges(window: Page, ask: string) {
  await rm(join(bin, "mode.told"), { force: true });
  await writeFile(join(bin, "mode.step"), "0");
  await writeFile(join(bin, "mode"), "summary-two");
  const { box } = await askInNote(window, ask);
  return {
    box,
    letSecondGo: () => writeFile(join(bin, "mode.step"), "1"),
    /** What each change was told, once both were sent. */
    told: async () => {
      let told: { status?: string; why?: string }[] = [];
      await expect
        .poll(async () => {
          told = JSON.parse(await readFile(join(bin, "mode.told"), "utf8").catch(() => "[]"));
          return told.length;
        })
        .toBe(2);
      return told;
    },
  };
}

const HELD_WHY = (["en", "zh-CN"] as const).flatMap((each) => [
  translate(each, "agents.propose.windowGone"),
  translate(each, "agents.propose.windowGoneWithEarlier"),
]);

const COPY = {
  en: {
    title: "Harbour notes",
    seed: "The harbour handled 1,240 ship calls in 2025.",
    ask: "Add a summary of the ferry interviews",
    first: "The 07:40 crossing from Kestrel Bay leaves late most weeks",
    second: "Commuters miss the 08:15 train when it does.",
  },
  "zh-CN": {
    title: "港口笔记",
    seed: "2025 年港口接待了 1,240 次靠港。",
    ask: "加一段渡轮访谈的总结",
    first: "红隼湾工作日 07:40 的班次大多晚点",
    second: "晚点时，通勤者会错过 08:15 的火车。",
  },
};

/**
 * What the front Note and its input show, read in the page: after a link the app cancels,
 * Playwright waits on a navigation that never ends before any locator, so these read without one.
 */
const shown = (window: Page) =>
  window.evaluate(() => {
    const group = document.querySelector('[data-testid="tab-group"][data-focused]');
    const pane = [
      ...(group?.querySelectorAll<HTMLElement>('[data-testid="mind-pane"]') ?? []),
    ].find((each) => each.offsetParent !== null);
    return {
      state: group?.querySelector('[data-testid="note-ask-pill"]')?.getAttribute("data-state"),
      text: pane?.innerText ?? "",
      review:
        (pane?.querySelectorAll("ins, del, .proposal-node").length ?? 0) +
        document.querySelectorAll(
          '[data-testid="proposals-bar"], [data-testid="note-ask-accept-all"]',
        ).length,
      waiting:
        (pane?.querySelectorAll(
          "ins:not(:has(.proposal-applying)), del:not(:has(.proposal-applying)), .proposal-node:not(.proposal-applying)",
        ).length ?? 0) +
        document.querySelectorAll(
          '[data-testid="proposals-bar"], [data-testid="note-ask-accept-all"]',
        ).length,
    };
  });

/** Opens the app with the stand-in Claude Code, and a Note of `copy`'s in front. */
async function opened(language: "en" | "zh-CN") {
  const copy = COPY[language];
  const launched = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  const { app, window } = launched;
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1440, 900);
    const { folderId } = await connectClaudeCode(window, sources);
    const mindId = await writeNote(window, copy.title, [{ text: copy.seed }], { folderId });
    await openKestrelNote(window, mindId);
    return { ...launched, copy, mindId };
  } catch (error) {
    await app.close();
    throw error;
  }
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=a link the window doesn't follow (a page link the app cancels) between two changes of one request leaves the window as it was: the second change is written at once like the first, nothing to review, and what the AI is told names no window (#3947); fails_when=clicking a link mid-request makes every later change of it wait under Accept / Reject, the AI told the window closed or reloaded
  test(`a link the window doesn't follow holds nothing of the request (${language})`, async () => {
    test.setTimeout(150_000);
    const { app, window, copy } = await opened(language);
    try {
      const run = await twoChanges(window, copy.ask);
      await expect(frontMind(window)).toContainText(copy.first, { timeout: 30_000 });
      await expect(run.box.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "working");
      const page = window.url();
      await window.evaluate(() => {
        const link = document.createElement("a");
        link.href = "https://example.invalid/ferry-timetable";
        link.textContent = "Ferry timetable";
        link.dataset.testid = "e2e-page-link";
        link.style.cssText = "position:fixed;left:24px;bottom:24px;z-index:2147483647;padding:4px;";
        document.body.append(link);
      });
      await pointAndClick(window, window.getByTestId("e2e-page-link"));
      await window.evaluate(() =>
        document.querySelector('[data-testid="e2e-page-link"]')?.remove(),
      );

      await run.letSecondGo();
      await expect
        .poll(async () => (await shown(window)).state, { timeout: 30_000 })
        .toBe("landed");
      // The pill turns landed while applyEnded is still clearing the three proposal-applying
      // blocks; nothing ever shows as waiting for review, and the applying marks clear right after.
      expect((await shown(window)).waiting).toBe(0);
      await expect.poll(async () => (await shown(window)).review, { timeout: 30_000 }).toBe(0);
      const after = await shown(window);
      expect(after.text).toContain(copy.first);
      expect(after.text).toContain(copy.second);
      expect(after.review).toBe(0);
      expect(window.url()).toBe(page);
      const [, second] = await run.told();
      expect(second).toMatchObject({ status: "applied" });
      expect(second?.why).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  // protects=a real reload of the window that asked, between two changes of one request (as the error screen's reload does), still holds the second for the User to accept or reject in the Note, and the AI is told why (#3947); fails_when=a reload loses the window's hold, so a change applies where nobody watches it land
  test(`a reload of the window that asked holds the rest of the request (${language})`, async () => {
    test.setTimeout(150_000);
    const { app, window, copy, mindId } = await opened(language);
    try {
      const run = await twoChanges(window, copy.ask);
      await expect(frontMind(window)).toContainText(copy.first, { timeout: 30_000 });
      const loaded = window.waitForEvent("load");
      await window.evaluate(() => {
        setTimeout(() => location.reload(), 0);
      });
      await loaded;
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId, { timeout: 30_000 });
      await run.letSecondGo();
      const [, held] = await run.told();
      expect(held).toMatchObject({ status: "waiting" });
      expect(HELD_WHY).toContain(held?.why);
      const heldMark = frontMind(window).locator("ins, del, .proposal-node").first();
      await expect(heldMark).toBeVisible({ timeout: 30_000 });
      await pointAndClick(window, heldMark);
      const changeBar = window.getByTestId("change-bar");
      await expect(changeBar.getByTestId("change-accept")).toBeVisible();
      await expect(changeBar.getByTestId("change-reject")).toBeVisible();
      await expect(noteAskBox(window).getByTestId("note-ask-accept-all")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  // protects=a reload of the window that asked that ends on an error page (its page can't load) holds the rest of the request as a reload does, the AI told why, and once the page loads again the change waits in the Note under Accept all (#3947); fails_when=a reload that fails is never seen, so a change applies while the window shows only an error
  test(`a reload that ends on an error page holds the rest of the request (${language})`, async () => {
    test.setTimeout(150_000);
    const { app, window, copy, mindId } = await opened(language);
    try {
      const run = await twoChanges(window, copy.ask);
      await expect(frontMind(window)).toContainText(copy.first, { timeout: 30_000 });
      const reloaded = (fail: boolean) =>
        app.evaluate(({ BrowserWindow, protocol }, fail) => {
          if (fail) protocol.handle("file", () => Response.error());
          else protocol.unhandle("file");
          const contents = BrowserWindow.getAllWindows()
            .map((each) => each.webContents)
            .find((each) => each.getURL().includes("window=main"));
          return new Promise<number | null>((resolve) => {
            contents?.once("did-finish-load", () => resolve(null));
            contents?.on("did-fail-load", (_event, code, _description, _url, mainFrame) => {
              if (mainFrame) resolve(code);
            });
            contents?.reload();
          });
        }, fail);
      const code = await reloaded(true);
      expect(code).not.toBeNull();
      expect(code).not.toBe(-3);
      await run.letSecondGo();
      const [, held] = await run.told();
      expect(held).toMatchObject({ status: "waiting" });
      expect(HELD_WHY).toContain(held?.why);
      expect(await reloaded(false)).toBeNull();
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId, { timeout: 30_000 });
      const heldMark = frontMind(window).locator("ins, del, .proposal-node").first();
      await expect(heldMark).toBeVisible({ timeout: 30_000 });
      await pointAndClick(window, heldMark);
      const changeBar = window.getByTestId("change-bar");
      await expect(changeBar.getByTestId("change-accept")).toBeVisible();
      await expect(changeBar.getByTestId("change-reject")).toBeVisible();
      await expect(window.getByTestId("proposals-bar")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  // protects=with two windows on the same Note, a reload of the window that didn't ask holds nothing of the request: the asking window's second change is written at once, nothing to review, the AI told no window (#3947); fails_when=reloading any window makes another window's running request wait under Accept / Reject
  test(`a reload of another window holds nothing of this one's request (${language})`, async () => {
    test.setTimeout(150_000);
    const { app, window, copy, mindId } = await opened(language);
    try {
      const other = await secondWindow(app);
      await setWindowSize(app, other, 1440, 900);
      await openKestrelNote(other, mindId);

      const run = await twoChanges(window, copy.ask);
      await expect(frontMind(other)).toContainText(copy.first, { timeout: 30_000 });
      await other.reload();
      await expect(frontMind(other)).toHaveAttribute("data-mind-id", mindId, { timeout: 30_000 });
      await run.letSecondGo();
      await expect(noteAskBox(window).getByTestId("note-ask-pill")).toHaveAttribute(
        "data-state",
        "landed",
        { timeout: 30_000 },
      );
      for (const each of [window, other]) {
        await expect(frontMind(each)).toContainText(copy.second);
        await expect(frontMind(each).locator("ins, del, .proposal-node")).toHaveCount(0);
        await expect(each.getByTestId("note-ask-accept-all")).toHaveCount(0);
      }
      const [, second] = await run.told();
      expect(second).toMatchObject({ status: "applied" });
      expect(second?.why).toBeUndefined();
    } finally {
      await app.close();
    }
  });
}
