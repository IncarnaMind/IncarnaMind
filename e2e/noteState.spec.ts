import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { lockedPdf } from "../tests/helpers/lockedPdf";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkCard,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
  tokenColor,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * A note says when it is done (#1915, #3794): the Note's Check button, the note's row in Home and
 * the Export menu say the same state — "Not checked", "1 needs a look", "Checked 14:25" —
 * in English and Chinese. The scripted model finds a sentence contradicted when it shares
 * three words with a Document line and has a number the line doesn't (#96). Set
 * INCARNAMIND_SCREENSHOTS to a folder to also save the screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const TIDES = buildPdf([
  { lines: ["Spring and neap tides", "Spring tides happened 12 times in 2026."] },
]);
const CONTRADICTED = "Spring tides happened 14 times in 2026.";
const SUPPORTED = "Spring tides happened 12 times in 2026.";

const WORDS = {
  en: {
    initiallyNotChecked: "2 sentences not checked yet",
    notChecked: "1 sentence not checked yet",
    look: "1 needs a look",
    checked: "Checked ",
    checkFirst: "1 sentence not checked yet · Check first",
    see: "Show",
    running: "A check is running",
    checkingHead: "Checking…",
  },
  "zh-CN": {
    initiallyNotChecked: "2 句未核对",
    notChecked: "1 句未核对",
    look: "需要留意 1 处",
    checked: "已核对 ",
    checkFirst: "1 句未核对 · 先核对",
    see: "查看",
    running: "正在核对",
    checkingHead: "正在核对…",
  },
} as const;

let dataDir: string;
let sources: string;
let bin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(bin);
  await removeDataFolder(scenarioDir);
});

async function launchWithTides() {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const claude = await installOwnAiDriverShim(bin);
  const running = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await acceptPlainTextKeys(running.window);
  await dismissChatSetup(running.window);
  await connectOwnAiStandIn(running.window);
  await addDocuments(running.window, [join(sources, "Tides.pdf")]);
  return running;
}

const button = (window: Page) => noteCheck(window);
const stateWords = (window: Page) => button(window).locator(".note-check-words");

/** Runs the Note's one Check from its button in one press, and waits for it to end. */
async function checkWholeMind(window: Page, from: string | null) {
  await checkNote(window);
  await expect(async () => {
    if (await window.getByTestId("note-check-stop").isVisible()) return;
    const marks = window.getByTestId("claim-mark");
    const mark =
      (await marks.count()) === 0 ? null : await marks.first().getAttribute("data-check");
    if (mark !== from) return;
    throw new Error("The check hasn't started.");
  }).toPass({ timeout: 30_000 });
  await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
}

async function goHome(window: Page) {
  await window.getByTestId("sidebar-home").click();
  await expect(window.getByTestId("home")).toBeVisible();
}

const recentRow = (window: Page, title: string) =>
  window
    .getByTestId("home-recent-row")
    .filter({ has: window.getByTestId("row-text").getByText(title, { exact: true }) });

const rowState = (window: Page, title: string): Locator =>
  recentRow(window, title).getByTestId("home-recent-state");

for (const language of ["en", "zh-CN"] as const) {
  test(`the Check button, Home's row and the Export menu say the same state through a check, a fix and an edit (${language})`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const { app, window } = await launchWithTides();
    await setLanguage(window, language);
    await setWindowSize(app, window, 900, 900);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.type("Tides");
    await window.keyboard.press("Enter");
    await window.keyboard.type(CONTRADICTED);
    await expect(editor).toContainText(CONTRADICTED);

    // Nothing has checked it since the last edit: the button checks it, and says so, whatever its Citation.
    await expect(button(window)).toHaveAttribute("data-state", "check");
    await expect(button(window).locator(".note-check-count")).toHaveCount(0);
    await expect(button(window)).toHaveAttribute("title", words.initiallyNotChecked);
    await screenshot(window, `note-state-${language}-900-not-checked`);

    // The Home row says the same.
    await goHome(window);
    await expect(rowState(window, "Tides")).toHaveText(words.initiallyNotChecked);
    await expect(rowState(window, "Tides")).toHaveAttribute("data-state", "not-checked");
    await screenshot(window, `note-state-home-${language}-900-not-checked`);
    await recentRow(window, "Tides").getByTestId("home-recent-open").click();
    await expect(window.getByTestId("mind-pane")).toBeVisible();

    // One contradiction: the button says it needs a look, and Home says the same.
    await checkWholeMind(window, null);
    await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "contradicted", {
      timeout: 60_000,
    });
    await expect(button(window)).toHaveAttribute("data-state", "look", {
      timeout: 60_000,
    });
    await expect(stateWords(window)).toHaveText(words.look);
    await expect(button(window)).toHaveAttribute("title", words.look);
    // Screen readers hear the state by name.
    await expect(button(window)).toHaveAccessibleName(new RegExp(words.look));
    // What needs a look, a contradiction too, is in the warning colour, as the margin marks it (#3794).
    expect(await stateWords(window).evaluate((element) => getComputedStyle(element).color)).toBe(
      await tokenColor(window, "--color-warning"),
    );
    await goHome(window);
    await expect(rowState(window, "Tides")).toHaveText(words.look);
    await expect(rowState(window, "Tides")).toHaveAttribute("data-state", "needs-look");
    await screenshot(window, `note-state-home-${language}-900-needs-look`);
    await recentRow(window, "Tides").getByTestId("home-recent-open").click();

    // The Export menu says the same state under Word, and one click opens the card at its marks.
    await pointAndClick(window, window.getByTestId("export-mind"));
    const exportMenu = window.getByTestId("export-menu");
    const stateLine = exportMenu.getByTestId("export-note-state");
    await expect(stateLine).toHaveAttribute("data-state", "needs-look");
    await expect(stateLine).toHaveText(`${words.look} · ${words.see}`);
    await screenshot(window, `note-state-export-${language}-needs-look`);
    await pointAndClick(window, stateLine);
    const marks = window.getByTestId("check-card");
    await expect(marks).toBeVisible();
    await expect(marks.getByTestId("health-look")).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(marks).toHaveCount(0);

    // Fixing the number and checking again: every claim holds, so the state is green, with its time.
    const line = editor.locator("p").filter({ hasText: "Spring tides happened" }).first();
    await slideSelect(window, line, "14");
    await window.keyboard.type("12");
    await expect(editor).toContainText(SUPPORTED);
    // Its one sentence edited, no result of the whole check holds, so the Note's button is its
    // Check again, not a verdict it no longer has (#3840).
    await checkWholeMind(window, "needs-recheck");
    await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "supported", {
      timeout: 60_000,
    });
    await expect(button(window)).toHaveAttribute("data-state", "checked", {
      timeout: 60_000,
    });
    await expect(stateWords(window)).toHaveText(words.checked.trim());
    // The time is the card's to say, once: the button and its tooltip leave it out (#3840).
    await expect(button(window)).toHaveAttribute("title", words.checked.trim());
    const checkedCard = await checkCard(window);
    const time = (await checkedCard.getByTestId("check-card-head-aside").textContent()) ?? "";
    expect(time).not.toBe("");
    await window.keyboard.press("Escape");
    await expect(checkedCard).toHaveCount(0);
    // The green is the success token, on the button's mark.
    expect(
      await button(window)
        .locator(".note-check-mark")
        .evaluate((element) => getComputedStyle(element).color),
    ).toBe(await tokenColor(window, "--color-success"));
    await screenshot(window, `note-state-${language}-900-checked`);

    await goHome(window);
    await expect(rowState(window, "Tides")).toHaveAttribute("data-state", "checked");
    await expect(rowState(window, "Tides")).toContainText(`${words.checked}${time}`);
    await screenshot(window, `note-state-home-${language}-900-checked`);
    await recentRow(window, "Tides").getByTestId("home-recent-open").click();

    // A checked note gets no line at Export.
    await pointAndClick(window, window.getByTestId("export-mind"));
    await expect(window.getByTestId("export-menu")).toBeVisible();
    await expect(window.getByTestId("export-note-state")).toHaveCount(0);
    await screenshot(window, `note-state-export-${language}-checked`);
    await window.keyboard.press("Escape");

    // Editing the checked sentence leaves nothing checked since: back to Not checked, in all three
    // places, for no result of the whole check holds (#3840).
    const edited = editor.locator("p").filter({ hasText: "Spring tides happened" }).first();
    await slideSelect(window, edited, "2026");
    await window.keyboard.type("2025");
    await expect(button(window)).toHaveAttribute("data-state", "check");
    await expect(button(window)).toHaveAttribute("title", words.notChecked);
    await goHome(window);
    await expect(rowState(window, "Tides")).toHaveText(words.notChecked);
    await recentRow(window, "Tides").getByTestId("home-recent-open").click();
    // The edited sentence counts in the Checks card, which stays Checked (never Not checked yet) and names what changed since (#4853).
    const card = await checkCard(window);
    await expect(card.getByTestId("check-card-head")).toHaveAttribute(
      "data-stage",
      "partly-checked",
    );
    await expect(card.getByTestId("health-toCheck")).toContainText("1");
    await window.keyboard.press("Escape");
    await pointAndClick(window, window.getByTestId("export-mind"));
    await expect(window.getByTestId("export-note-state")).toHaveText(words.checkFirst);
    await window.keyboard.press("Escape");

    // The Check button holds its place at the widest window too, in both languages.
    await setWindowSize(app, window, 1600, 900);
    const pane = await window.getByTestId("mind-pane").boundingBox();
    const box = await button(window).boundingBox();
    if (!pane || !box) throw new Error("The Check button isn't drawn.");
    expect(box.x).toBeGreaterThanOrEqual(pane.x);
    expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width + 1);
    await screenshot(window, `note-state-${language}-1600-not-checked`);
    await goHome(window);
    await expect(rowState(window, "Tides")).toHaveText(words.notChecked);
    await screenshot(window, `note-state-home-${language}-1600-not-checked`);
    await app.close();
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`Export says a check is running while it runs, and nothing once green (${language})`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const { app, window } = await launchWithTides();
    await setLanguage(window, language);
    await setWindowSize(app, window, 900, 900);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.type("Tides");
    await window.keyboard.press("Enter");
    // Each check of a sentence that says "slowly" reports slowly (#96): the run holds while Export opens.
    await window.keyboard.type(
      "Spring tides happened 12 times in 2026 slowly. Spring and neap tides happen slowly. Spring tides happen in 2026 slowly. Spring and neap tides happened in 2026 slowly.",
    );
    await expect(editor).toContainText("slowly");

    const holdFile = join(scenarioDir, "hold");
    const readyFile = join(scenarioDir, "ready");
    await writeFile(holdFile, "1");
    await writeOwnAiCheckConfig(scenarioDir, { holdFile, readyFile });
    await checkNote(window);
    await expect.poll(() => existsSync(readyFile), { timeout: 30_000 }).toBe(true);
    await expect(window.getByTestId("note-check-stop")).toBeVisible({ timeout: 30_000 });
    await expect(button(window)).toHaveAttribute("data-state", "checking");

    // While it runs, Export says so; clicking opens the card at its progress, never a second Check.
    await pointAndClick(window, window.getByTestId("export-mind"));
    const runningLine = window.getByTestId("export-menu").getByTestId("export-note-state");
    await expect(runningLine).toHaveAttribute("data-state", "running");
    await expect(runningLine).toHaveText(`${words.running} · ${words.see}`);
    await screenshot(window, `note-state-export-${language}-running`);
    await pointAndClick(window, runningLine);
    const cardAgain = window.getByTestId("check-card");
    // Its head says it is checking, once: no row and no second Stop repeat the Note's button (#3840).
    await expect(cardAgain.getByTestId("check-card-head")).toContainText(words.checkingHead);
    await expect(cardAgain.getByTestId("health-checking")).toHaveCount(0);
    for (const name of language === "en" ? ["Check", "Stop"] : ["核对", "停止"]) {
      await expect(cardAgain.getByRole("button", { name, exact: true })).toHaveCount(0);
    }

    // Every sentence holds when the run ends, so the line is gone.
    await rm(holdFile, { force: true });
    await writeOwnAiCheckConfig(scenarioDir, null);
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
    await expect(button(window)).toHaveAttribute("data-state", "checked", { timeout: 60_000 });
    await window.keyboard.press("Escape");
    await pointAndClick(window, window.getByTestId("export-mind"));
    await expect(window.getByTestId("export-note-state")).toHaveCount(0);
    await screenshot(window, `note-state-export-${language}-running-done`);
    await app.close();
  });
}

const READABLE = "Spring tides happen at new moon and at full moon.";

/**
 * Cites the Files Folder's Tides after the typed sentence, as its card's Add as Citation leaves it:
 * the Citation sits in the sentence, and the check's own mark stays on it.
 */
async function citeTides(window: Page, quote: string) {
  const documents = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  const tides = documents.find((each) => each.name === "Tides");
  await window.getByTestId("mind-editor").evaluate(
    (dom, attrs) => {
      const { editor } = dom as unknown as { editor: Editor };
      const first = editor.state.doc.firstChild;
      if (first) {
        editor.commands.insertContentAt(1 + first.content.size, { type: "citation", attrs });
      }
    },
    {
      passageId: "passage-1",
      documentId: tides?.id,
      documentName: "Tides",
      contentHash: tides?.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote,
      check: "found",
      checkReason: null,
    },
  );
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a checked note's green names the files its checks couldn't read (${language})`, async () => {
    test.setTimeout(120_000);
    const library = await createDataFolder();
    try {
      await writeFile(join(library, "Tides.txt"), `${READABLE}\n`);
      await writeFile(join(library, "Contract.doc"), "binary");
      await writeFile(
        join(library, "Locked.pdf"),
        lockedPdf(["Harbour fees rise in May."], "harbour"),
      );
      await writeFile(join(library, "Scan.pdf"), buildPdf([{ image: true }]));
      const claude = await installOwnAiDriverShim(bin);
      const { app, window } = await launchApp(dataDir, {
        home: library,
        ownAi: claude,
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
      });
      await setWindowSize(app, window, 1440, 900);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await window.evaluate(async (path) => {
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addLinkedFolder(
          path,
        );
      }, library);
      // Found and read to the end: the scan has no text, the .doc isn't read, the PDF wants a password.
      await expect
        .poll(() =>
          window.evaluate(async () => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const [linked] = await bridge.listLinkedFolders();
            const documents = await bridge.listDocuments();
            return (
              linked?.status === "watching" &&
              documents.length > 0 &&
              documents.every((each) => each.status !== "queued" && each.status !== "extracting")
            );
          }),
        )
        .toBe(true);

      await newMind(window);
      await window.getByTestId("mind-editor").click();
      await window.keyboard.type(READABLE);
      await expect(window.getByTestId("mind-editor")).toContainText(READABLE);
      await checkWholeMind(window, null);
      await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "supported", {
        timeout: 60_000,
      });
      // Every claim holds, so the state is green, and its words name what the check couldn't read.
      await expect(button(window)).toHaveAttribute("data-state", "checked", {
        timeout: 60_000,
      });
      await expect(stateWords(window)).toHaveText(language === "en" ? "Checked" : "已核对");
      await expect(button(window)).toHaveAttribute(
        "title",
        language === "en" ? /^Checked / : /^已核对 /,
      );
      await expect(button(window)).toHaveAttribute(
        "title",
        language === "en" ? /3 files couldn’t be read/ : /3 个文件未能读取/,
      );
      // Its card counts the sentence once (#2831), as one that can be cited (#3358): with no
      // Citation yet the check is done, the files still named.
      const done = await checkCard(window);
      await expect(done.getByTestId("health-notYetCited")).toContainText(
        language === "en" ? "1 can be cited" : "1 句可添加引用",
      );
      await expect(done.getByTestId("health-noCitation")).toHaveCount(0);
      await expect(done.getByTestId("check-card-head")).toHaveAttribute("data-stage", "done");
      await expect(done.getByTestId("checks-unread")).toContainText(
        language === "en" ? "3 files couldn’t be read" : "3 个文件未能读取",
      );

      // An all-Documents check that couldn't read files leaves the Note checked: with the
      // Citation added nothing is left, and the files stay named under the summary.
      await citeTides(window, READABLE);
      await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "supported");
      const allDone = await checkCard(window);
      // The card's head says Check done and when, never All supported, which isn't true of this
      // Note (#3212, #3840); the files are named once, by the card's own line below (#3756).
      const allHead = allDone.getByTestId("check-card-head");
      await expect(allHead).toHaveAttribute("data-stage", "done");
      await expect(allHead).toHaveText(language === "en" ? /^Check done.+$/ : /^核对完成.+$/);
      await expect(allHead).not.toContainText(language === "en" ? "couldn’t be read" : "未能读取");
      await expect(allDone.getByTestId("health-supported")).toContainText(
        language === "en" ? "1 supported" : "1 句有依据",
      );
      await expect(allDone.getByTestId("checks-unread")).toContainText(
        language === "en" ? "3 files couldn’t be read" : "3 个文件未能读取",
      );
      await screenshot(window, `note-state-${language}-checked-unread`);
      await app.close();
    } finally {
      await removeDataFolder(library);
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a check in a Folder that couldn't read files keeps the Note amber, and its card never says everything is checked (${language})`, async () => {
    test.setTimeout(180_000);
    const library = await createDataFolder();
    try {
      await writeFile(join(library, "Tides.txt"), `${READABLE}\n`);
      await writeFile(join(library, "Contract.doc"), "binary");
      await writeFile(
        join(library, "Locked.pdf"),
        lockedPdf(["Harbour fees rise in May."], "harbour"),
      );
      await writeFile(join(library, "Scan.pdf"), buildPdf([{ image: true }]));
      const claude = await installOwnAiDriverShim(bin);
      const { app, window } = await launchApp(dataDir, {
        home: library,
        ownAi: claude,
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
      });
      await setWindowSize(app, window, 1440, 900);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await window.evaluate(async (path) => {
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addLinkedFolder(
          path,
        );
      }, library);
      await expect
        .poll(() =>
          window.evaluate(async () => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const [linked] = await bridge.listLinkedFolders();
            const documents = await bridge.listDocuments();
            return (
              linked?.status === "watching" &&
              documents.length > 0 &&
              documents.every((each) => each.status !== "queued" && each.status !== "extracting")
            );
          }),
        )
        .toBe(true);

      await newMind(window);
      await window.getByTestId("mind-editor").click();
      await window.keyboard.type(READABLE);
      await expect(window.getByTestId("mind-editor")).toContainText(READABLE);
      // The Mind and the files in one Folder: its check searches the Folder, a scope narrower
      // than all Documents, so a file it couldn't read could hold the evidence it looked for.
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
        await core.moveToFolder({
          documentIds: (await core.listDocuments()).map((each) => each.id),
          mindIds: (await core.listMinds()).map((each) => each.id),
          folderId: folder.id,
        });
      });
      await checkWholeMind(window, null);
      await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "supported", {
        timeout: 60_000,
      });
      // Amber, naming the file its check couldn't read.
      await expect(button(window)).toHaveAttribute("data-state", "said", {
        timeout: 60_000,
      });
      await expect(button(window)).toHaveAttribute("data-tone", "warning");
      await expect(stateWords(window)).toHaveText(
        language === "en" ? "3 files couldn’t be read" : "3 个文件未能读取",
      );
      // The card counts the sentence once, as one that can be cited: it still has no Citation.
      const narrow = await checkCard(window);
      await expect(narrow.getByTestId("health-notYetCited")).toContainText(
        language === "en" ? "1 can be cited" : "1 句可添加引用",
      );
      await expect(narrow.getByTestId("health-noCitation")).toHaveCount(0);
      await expect(narrow.getByTestId("check-card-head")).toHaveAttribute("data-stage", "done");

      // With the Citation added nothing is left; the narrower check still keeps the Note amber,
      // so the card says nothing there rather than that everything is checked (#1941).
      await citeTides(window, READABLE);
      await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "supported");
      const still = await checkCard(window);
      await expect(still.getByTestId("health-supported")).toContainText(
        language === "en" ? "1 supported" : "1 句有依据",
      );
      await expect(still.getByTestId("check-card-head")).toHaveAttribute("data-stage", "done");
      await expect(still.getByTestId("checks-unread")).toContainText(
        language === "en" ? "3 files couldn’t be read" : "3 个文件未能读取",
      );
      await expect(button(window)).toHaveAttribute("data-state", "said");
      await expect(button(window)).toHaveAttribute("data-tone", "warning");
      await screenshot(window, `note-state-${language}-narrow-unread`);
      await app.close();
    } finally {
      await removeDataFolder(library);
    }
  });
}
