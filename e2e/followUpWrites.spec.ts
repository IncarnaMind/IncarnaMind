import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  askInNote,
  connectClaudeCode,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  openKestrelNote,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

/*
 * Requests one after another in a Note's conversation (#3917): a request that takes out most of a
 * long Note applies with nothing going wrong in the window, and the Note stays in view after it
 * and after the Undo that shortens it again. In English it is built on what the request before it
 * was told, with no read first, as a new Claude Code process often does.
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

const nextRun = (mode: "summary-long" | "shorten" | "shorten-stale") =>
  writeFile(join(bin, "mode"), mode);

async function shot(window: Page, name: string) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await window.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

async function emptyNote(window: Page, title: string, folderId: string): Promise<string> {
  return window.evaluate(
    async ([name, folder]) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: name, folderId: folder });
      await core.closeMind(mind.id);
      return mind.id;
    },
    [title, folderId] as const,
  );
}

/** Whether a block of the Note's words shows whole in its pane, not only empty page above the input. */
const noteInView = (window: Page) =>
  frontMind(window).evaluate((pane) => {
    const scroller = pane.closest('[data-testid="mind-scroller"]');
    if (!scroller) return false;
    const shown = scroller.getBoundingClientRect();
    return [...pane.querySelectorAll(".ProseMirror p, .ProseMirror h2, .ProseMirror h3")].some(
      (block) => {
        const box = block.getBoundingClientRect();
        return (
          (block.textContent ?? "").trim() !== "" &&
          box.top >= shown.top &&
          box.bottom <= shown.bottom
        );
      },
    );
  });

for (const language of ["en", "zh-CN"] as const) {
  // protects=a request that takes out most of a long Note's list items applies with no error and no warning in the window, built on a fresh read or on what the last request was told once the window applied it, and the Note's words stay in view after it and after the Undo that empties it (#3917); fails_when=the window logs an error or "can't place Block", the stale request is refused as the User's change, or the pane shows only empty page above the conversation until the User scrolls
  test(`a request that takes out most of a long Note applies cleanly and leaves the Note in view (${language})`, async () => {
    test.setTimeout(120_000);
    const copy =
      language === "en"
        ? { title: "Kiosk pilot", summary: "Summarize the interviews", shorter: "Make it shorter" }
        : { title: "点单机试点", summary: "总结一下这些访谈", shorter: "改短一点" };
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    await acceptPlainTextKeys(window);
    const problems: string[] = [];
    window.on("pageerror", (error) => problems.push(error.stack ?? error.message));
    window.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") problems.push(message.text());
    });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1280, 800);
      const { folderId } = await connectClaudeCode(window, sources);
      const mindId = await emptyNote(window, copy.title, folderId);
      await openKestrelNote(window, mindId);

      await nextRun("summary-long");
      const { box } = await askInNote(window, copy.summary);
      await expect(box.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
        timeout: 30_000,
      });
      await expect(frontMind(window).locator("li")).toHaveCount(24);
      // Read to its end, the cursor in its last words, as the User left it.
      const last = frontMind(window).locator("li p").last();
      await last.scrollIntoViewIfNeeded();
      await last.click();
      await window.keyboard.press("End");
      problems.length = 0;

      await nextRun(language === "en" ? "shorten-stale" : "shorten");
      await askInNote(window, copy.shorter);
      await expect(box.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
        timeout: 30_000,
      });
      await expect(frontMind(window).locator("li")).toHaveCount(2);
      await window.waitForTimeout(500);
      await shot(window, `follow-up-after-shorter-${language}`);
      expect.soft(problems).toEqual([]);
      await expect.poll(() => noteInView(window)).toBe(true);

      // Undo the shortening, then the summary: the Note empties, and its page shows at its top.
      await window.keyboard.press("ControlOrMeta+z");
      await expect(frontMind(window).locator("li")).toHaveCount(24);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(frontMind(window).locator("li")).toHaveCount(0);
      await window.waitForTimeout(500);
      await expect
        .poll(() =>
          frontMind(window).evaluate((pane) => {
            const shown = pane.closest('[data-testid="mind-scroller"]')?.getBoundingClientRect();
            const box = pane.querySelector(".ProseMirror")?.getBoundingClientRect();
            return !!shown && !!box && box.bottom > shown.top && box.top < shown.bottom;
          }),
        )
        .toBe(true);
      await shot(window, `follow-up-after-undo-${language}`);
      expect(problems).toEqual([]);
    } finally {
      await app.close();
    }
  });
}
