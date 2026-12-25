import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { random } from "../tests/helpers/random";
import {
  createDataFolder,
  dismissChatSetup,
  forceQuit,
  frontMind,
  launchApp,
  nameMind,
  newMind,
  noteAskBox,
  pointAndClick,
  removeDataFolder,
  setLanguage,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

/*
 * What only the window holds when the app ends at once (#5195): the last words typed in a Note, and
 * those in a box and not sent yet. What the core holds is stopped at every write in
 * tests/core/stoppedApp.test.ts.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const body = (window: Page) => frontMind(window).locator(".ProseMirror > p").first();

/** Whether the window's own store on disk holds these words, which it writes a moment after they are typed. */
async function onDisk(words: string): Promise<boolean> {
  const folder = join(dataDir, "Local Storage", "leveldb");
  const forms = [Buffer.from(words, "latin1"), Buffer.from(words, "utf16le")];
  for (const name of await readdir(folder)) {
    const bytes = await readFile(join(folder, name)).catch(() => Buffer.alloc(0));
    if (forms.some((form) => bytes.includes(form))) return true;
  }
  return false;
}

const TEXTS = {
  en: "The ferry leaves the north quay at nine and comes back before the tide turns. ",
  "zh-CN": "渡轮九点从北码头出发，退潮之前返回，乘客须提前一刻钟到达候船室。",
} as const;

for (const language of ["en", "zh-CN"] as const) {
  // protects=typing under way when the app is killed is there again, but for the last word at most, with nothing changed or doubled; fails_when=typing is held back in the window, or a stretch of it is dropped or put in twice; no_claim=the system's own power cut.
  test(`words being typed when the app is killed are there again (${language})`, async () => {
    const { next } = random(language === "en" ? 5195 : 5196);
    let kept = "";
    for (let round = 0; round < 3; round++) {
      const { app, window } = await launchApp(dataDir);
      await dismissChatSetup(window);
      if (round === 0) {
        await setLanguage(window, language);
        await newMind(window);
        await nameMind(window, "Crossing");
      }
      await pointAndClick(window, body(window));
      await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
      const words = TEXTS[language].repeat(3).match(language === "en" ? /\S+ / : /.{1,3}/gu) ?? [];
      const stopAfter = 5 + Math.floor(next() * 25);
      let typed = kept;
      for (const word of words.slice(0, stopAfter)) {
        await window.keyboard.type(word);
        typed += word;
      }
      await expect(body(window)).toHaveText(typed.trimEnd());
      const last = words[stopAfter] ?? "";
      const typing = window.keyboard.type(last).catch(() => undefined);
      await forceQuit(app);
      await typing;

      const again = await launchApp(dataDir);
      await expect(again.window.getByTestId("tab-group")).toContainText("Crossing");
      const there = (await body(again.window).innerText()).replace(/\u00a0/g, " ");
      expect((typed + last).startsWith(there.trimEnd())).toBe(true);
      expect(there.trimEnd().length).toBeGreaterThanOrEqual(typed.trimEnd().length);
      kept = there;
      await again.app.close();
    }
  });
}

// protects=words typed in a Note's box and in Home's, and not sent, are in them again after the app is killed; fails_when=a box is emptied by a crash; no_claim=the last seconds of typing, which the window's store takes a moment to write.
test("words in a box and not sent are there again after the app is killed", async () => {
  const forNote = "What does the harbour log say about March?";
  const forHome = "Which ferries were late in April?";
  const first = await launchWithOwnAi(dataDir);
  await dismissChatSetup(first.window);
  await connectOwnAiStandIn(first.window);
  await first.window.getByTestId("sidebar-home").click();
  await pointAndClick(first.window, first.window.getByTestId("home-ask-input"));
  await first.window.keyboard.type(forHome);
  await newMind(first.window);
  await nameMind(first.window, "Harbour");
  await pointAndClick(first.window, noteAskBox(first.window).getByTestId("note-ask-input"));
  await first.window.keyboard.type(forNote);
  const typedAt = Date.now();
  await expect.poll(() => onDisk(forNote), { timeout: 60_000 }).toBe(true);
  console.log(`The window's store wrote the words ${Date.now() - typedAt} ms after the last one.`);
  await forceQuit(first.app);

  const next = await launchWithOwnAi(dataDir);
  await expect(noteAskBox(next.window).getByTestId("note-ask-input")).toHaveValue(forNote);
  await next.window.getByTestId("sidebar-home").click();
  await expect(next.window.getByTestId("home-ask-input")).toHaveValue(forHome);
  await next.app.close();
});
