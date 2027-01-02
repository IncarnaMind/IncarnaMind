import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { buildPdf } from "../tests/helpers/pdf";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkCard,
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  newMind,
  noteCheck,
  noteCheckOnLine,
  openExample,
  openSettings,
  pointAndClick,
  releaseReading,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  shotsFolder,
  slideSelect,
  tokenColor,
  writeNote,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
} from "./ownAiStandIn";
import { installProgram, programAt } from "./program";

/*
 * The check on a Note is one button in the Note's row of controls (#3794): the word Check and the
 * number of sentences not checked yet, the one dark button there while they wait; one press checks,
 * with no card first; while it runs, how far it has got, with Stop; then "2 need a look" in the
 * warning colour, which opens the card of results, or "Checked", quietly. Where the User's own AI
 * has just written into the Note, the same Check stands on the line above the input, beside Undo.
 * When the row runs out of room Export gives up its word first, then Version leaves, then Export
 * leaves for ⋯; only then does Check give up its word, keeping its mark and number, and it never
 * goes into the ⋯ menu. A check that can't run yet says why from the same button, with the way to
 * fix it. The own-AI stand-in
 * (e2e/stress/noteOwnAiDriver.mjs) finds a sentence supported when it shares three words with a line
 * of a Document, and otherwise unsupported. Set INCARNAMIND_SCREENSHOTS to a folder to also save
 * full-window captures, light and dark; Run named specs keeps them with its results.
 */

const TIDES = buildPdf([
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);
const UNSUPPORTED = ["Penguins nest on the harbour cliffs.", "Whales sing in the deep bay."];
const SUPPORTED = [
  "Spring tides happen at new and full moon.",
  "Harbours publish the times of high water every 12 months.",
];

const WORDS = {
  en: {
    check: "Check",
    running: /^Checking… \d of 2$/,
    checking: "Checking… 0 of 9",
    look: "2 need a look",
    checked: "Checked",
    stop: "Stop",
    needsAi: "Checking needs your AI",
    connect: "Connect your AI",
    summary: "Write a summary of the ferry interviews",
    reading: "Waiting for the Documents to be read…",
    readingShort: "Reading…",
    noDocuments: "Nothing to check against: add Documents first.",
  },
  "zh-CN": {
    check: "核对",
    running: /^正在核对 \d\/2…$/,
    checking: "正在核对 0/9…",
    look: "2 处需要留意",
    checked: "已核对",
    stop: "停止",
    needsAi: "核对需要连接你的 AI",
    connect: "连接你的 AI",
    summary: "写一份渡轮访谈的总结",
    reading: "正在等待文档读取完成…",
    readingShort: "正在读取…",
    noDocuments: "没有可核对的文档：请先添加文档。",
  },
} as const;

let dataDir: string;
let sources: string;
let ownBin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  ownBin = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(ownBin);
  await removeDataFolder(scenarioDir);
});

async function holdNextCheck() {
  const holdFile = join(scenarioDir, "hold");
  const readyFile = join(scenarioDir, "ready");
  await rm(readyFile, { force: true });
  await writeFile(holdFile, "1");
  await writeOwnAiCheckConfig(scenarioDir, { holdFile, readyFile });
  return {
    waitHeld: () => expect.poll(() => existsSync(readyFile), { timeout: 30_000 }).toBe(true),
    release: async () => {
      await rm(holdFile, { force: true });
      await writeOwnAiCheckConfig(scenarioDir, null);
    },
  };
}

const SIZES = [
  [1440, 900],
  [900, 900],
] as const;

/** Saves the whole window, light and dark, where there is a folder for it (`shotsFolder`). */
async function shot(window: Page, name: string) {
  const folder = shotsFolder();
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  // The pointer off the controls, so no hover is captured as their look.
  const size = window.viewportSize();
  if (size) await window.mouse.move(size.width / 2, size.height - 120);
  for (const appearance of ["light", "dark"] as const) {
    await window.evaluate(
      (theme) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
          device: { appearance: theme },
        }),
      appearance,
    );
    await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
    await motionSettled(window);
    await window.screenshot({
      path: join(folder, `${name}-${appearance}.png`),
      animations: "disabled",
    });
  }
}

/** Each size in turn, with `check` and a capture at each, then back to the first. */
async function atEachSize(
  app: ElectronApplication,
  window: Page,
  name: string,
  check: () => Promise<void>,
) {
  for (const [width, height] of SIZES) {
    await setWindowSize(app, window, width, height);
    await motionSettled(window);
    await check();
    await shot(window, `${name}-${width}`);
  }
  await setWindowSize(app, window, SIZES[0][0], SIZES[0][1]);
}

/** The tab strip of the group in front. */
const frontStrip = (window: Page) =>
  window.locator('[data-testid="tab-group"][data-focused] [data-testid="tab-strip"]');

/** The buttons of the strip in front drawn in the app's primary ink: the dark ones. */
const darkButtons = (window: Page) =>
  frontStrip(window).evaluate((strip) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--color-ink)";
    document.body.append(probe);
    const ink = getComputedStyle(probe).color;
    probe.remove();
    return [...strip.querySelectorAll("button")]
      .filter((button) => button.getClientRects().length > 0)
      .filter((button) => getComputedStyle(button).backgroundColor === ink)
      .map((button) => button.getAttribute("data-testid") ?? "");
  });

/** Whether a press at the middle of `target` reaches it, with nothing over it. */
const hittable = (target: Locator) =>
  target.evaluate((element) => {
    const at = element.getBoundingClientRect();
    return element.contains(
      document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2),
    );
  });

/** A new Note with these sentences, typed as a person types them. */
async function noteOf(window: Page, sentences: readonly string[]) {
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await pointAndClick(window, editor);
  await window.keyboard.type(sentences.join(" "));
  await expect(editor).toContainText(sentences.at(-1) ?? "");
  await expect(noteCheck(window)).toHaveAttribute("data-state", "check");
}

async function launchWithTides(language: "en" | "zh-CN") {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const claude = await installOwnAiDriverShim(ownBin);
  const running = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await acceptPlainTextKeys(running.window);
  await dismissChatSetup(running.window);
  await connectOwnAiStandIn(running.window);
  await setLanguage(running.window, language);
  await addDocuments(running.window, [join(sources, "Tides.pdf")]);
  await setWindowSize(running.app, running.window, SIZES[0][0], SIZES[0][1]);
  return running;
}

for (const language of ["en", "zh-CN"] as const) {
  const words = WORDS[language];

  // protects=#3794: a Note's check is one labelled button that checks in one press, the one dark button of its row while sentences wait, with its run's progress and Stop, then what it found; fails_when=the control has no word, a press opens a card first, another control in the row is as dark, or the result isn't said on the button
  test(`Check 2 is the one dark button; one press checks with no card, says how far it has got with Stop, then 2 need a look opens the results; a Note the Documents hold reads Checked (${language})`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchWithTides(language);
    try {
      await noteOf(window, UNSUPPORTED);
      const button = noteCheck(window);
      const card = window.getByTestId("check-card");
      await atEachSize(app, window, `check-${language}`, async () => {
        await expect(button).toHaveAttribute("data-state", "check");
        await expect(button.locator(".note-check-words")).toHaveText(words.check);
        await expect(button.locator(".note-check-count")).toHaveCount(0);
        await expect(button).toHaveAccessibleName(words.check);
        expect(await darkButtons(window)).toEqual(["note-check"]);
        expect(await hittable(button)).toBe(true);
      });

      // One press: no card first, the run's progress on the button, and Stop beside it.
      const held = await holdNextCheck();
      await pointAndClick(window, button);
      await held.waitHeld();
      await expect(button).toHaveAttribute("data-state", "checking");
      await expect(card).toHaveCount(0);
      const stop = frontStrip(window).getByTestId("note-check-stop");
      await expect(stop).toHaveAccessibleName(words.stop);
      await atEachSize(app, window, `checking-${language}`, async () => {
        await expect(button.locator(".note-check-words")).toHaveText(words.running);
        await expect(card).toHaveCount(0);
        expect(await hittable(stop)).toBe(true);
      });

      // Stop stops it; the button is Check again, its sentences still waiting.
      await pointAndClick(window, stop);
      await expect(stop).toHaveCount(0);
      await held.release();
      await expect(button).toHaveAttribute("data-state", "check");
      await expect(
        window.getByTestId("claim-mark").and(window.locator('[data-check="checking"]')),
      ).toHaveCount(0);

      // A whole run: what needs a look, in the warning colour, opening the card of results.
      await pointAndClick(window, button);
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 30_000 });
      await expect(card).toHaveCount(0);
      const warning = await tokenColor(window, "--color-warning");
      await atEachSize(app, window, `look-${language}`, async () => {
        await expect(button.locator(".note-check-words")).toHaveText(words.look);
        expect(await button.evaluate((element) => getComputedStyle(element).color)).toBe(warning);
        expect(await darkButtons(window)).toEqual([]);
      });
      await pointAndClick(window, button);
      await expect(card).toBeVisible();
      await expect(button).toHaveAttribute("aria-expanded", "true");
      await expect(card.getByTestId("health-look")).toHaveAttribute("data-count", "2");
      // The card has no Check of its own: the button is the one way in.
      await expect(card.getByRole("button", { name: words.check, exact: true })).toHaveCount(0);
      await atEachSize(app, window, `look-card-${language}`, async () => {
        await expect(card).toBeVisible();
      });
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);

      // Sentences the Document holds: Checked, quietly, its press opening the card too.
      await noteOf(window, SUPPORTED);
      await expect(button).toHaveAttribute("data-state", "check");
      await expect(button.locator(".note-check-count")).toHaveCount(0);
      await pointAndClick(window, button);
      await expect(button).toHaveAttribute("data-state", "checked", { timeout: 30_000 });
      await atEachSize(app, window, `checked-${language}`, async () => {
        await expect(button.locator(".note-check-words")).toHaveText(words.checked);
        expect(await darkButtons(window)).toEqual([]);
      });
      await pointAndClick(window, button);
      await expect(card).toBeVisible();
      await expect(card.getByTestId("check-card-head")).toHaveAttribute("data-stage", "clean");
    } finally {
      await app.close();
    }
  });

  // protects=#3794: at 900 wide a full strip keeps the front tab at or above its least width with both Export and Check worded; in a narrow group Export loses its word before Check loses its, and Check never leaves the row for the ⋯ menu; fails_when=the front tab is cut below its least width, Check loses its word while Export keeps its, Check is clipped or covered, or it can only be reached from ⋯
  test(`at 900 wide a full strip keeps Export and Check worded, and in a narrow group Export gives way before Check keeps its mark and number, never in the ⋯ (${language})`, async () => {
    test.setTimeout(300_000);
    const { app, window } = await launchWithTides(language);
    try {
      // The narrowest window the app has: other Notes in the group first, so its strip is full.
      await setWindowSize(app, window, 900, 900);
      for (let other = 0; other < 5; other++) await newMind(window);
      await noteOf(window, UNSUPPORTED);
      const button = noteCheck(window);
      const exportWord = frontStrip(window).locator('[data-testid="export-mind"] > span');
      const frontTab = frontStrip(window).locator('[role="tab"][aria-selected="true"]');
      await expect(button).toHaveAttribute("data-state", "check");
      // On Linux/macOS a 900px window leaves room for both Export and Check worded; on Windows
      // the 138px window-control buttons share the top strip, so Export yields its word first
      // while Check stays worded and both stay hittable.
      if (process.platform === "win32") await expect(exportWord).toBeHidden();
      else await expect(exportWord).toBeVisible();
      await expect(button.locator(".note-check-words")).toHaveText(words.check);
      await expect.poll(() => wordDrawn(button)).toBe(true);
      expect(await hittable(button)).toBe(true);
      expect(await hittable(frontStrip(window).getByTestId("export-mind"))).toBe(true);
      expect((await frontTab.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(132);
      await shot(window, `tight-full-strip-${language}-900`);

      // A comment on the Note puts a control in its row that never leaves it; its author is named
      // first, in Settings as the helper finds it in English.
      await setLanguage(window, "en");
      const settings = await openSettings(window, "general");
      const author = settings.getByTestId("author-name");
      await author.fill("Mira Okafor");
      await author.press("Enter");
      await closeSettings(window);
      await setLanguage(window, language);
      await slideSelect(
        window,
        window.getByTestId("mind-editor").locator("p").first(),
        "Penguins nest",
      );
      await pointAndClick(window, window.getByTestId("selection-comment"));
      await window.keyboard.type("Ask the ranger.");
      await pointAndClick(window, window.getByTestId("comment-save"));
      await expect(frontStrip(window).getByTestId("comments-count")).toBeVisible();

      // The Note's group at its least width beside another, in a wide window: short still,
      // Check gives up its word, kept for a screen reader, and keeps its mark and number.
      await setWindowSize(app, window, 1440, 900);
      await window.keyboard.press("Escape");
      await window.keyboard.press("ControlOrMeta+Alt+Backslash");
      const groups = window.getByTestId("tab-group");
      await expect(groups).toHaveCount(2);
      const divider = window.getByTestId("group-divider").first();
      await divider.focus();
      for (let press = 0; press < 60; press++) await window.keyboard.press("Shift+ArrowRight");
      await expect
        .poll(() => divider.getAttribute("aria-valuenow"))
        .toBe(await divider.getAttribute("aria-valuemax"));
      // A second Note in the narrow group, back behind the Note: its tab folds into the strip's ⌄,
      // so the row is short of room whichever language names the Check.
      const strip = groups.last().getByTestId("tab-strip");
      await pointAndClick(window, strip.getByTestId("new-tab"));
      await expect(noteCheck(groups.last())).toHaveAttribute("data-state", "unavailable");
      await motionSettled(window);
      await window.keyboard.press("Control+Shift+Tab");
      await motionSettled(window);
      const narrow = noteCheck(groups.last());
      await expect(narrow).toHaveAttribute("data-state", "check");
      const holds = async () => {
        await expect(strip).toHaveAttribute("data-check-compact", "");
        // Export lost its word first; the Check is still in the row, never in the ⋯ menu.
        await expect(strip.locator('[data-testid="export-mind"] > span')).toBeHidden();
        expect(await wordDrawn(narrow)).toBe(false);
        expect(await hittable(narrow)).toBe(true);
        expect(await insideOf(narrow, strip)).toBe(true);
        expect(await hittable(strip.getByTestId("page-menu"))).toBe(true);
      };
      await holds();
      await expect(narrow.locator(".note-check-count")).toHaveCount(0);
      await expect(narrow).toHaveAccessibleName(words.check);
      await shot(window, `tight-least-${language}-1440`);
      // While it runs: its mark and Stop stay in the row.
      const held = await holdNextCheck();
      await pointAndClick(window, narrow);
      await held.waitHeld();
      await expect(narrow).toHaveAttribute("data-state", "checking");
      await holds();
      const stop = strip.getByTestId("note-check-stop");
      expect(await hittable(stop)).toBe(true);
      expect(await insideOf(stop, strip)).toBe(true);
      await shot(window, `tight-running-${language}-1440`);
      await held.release();
      await expect(narrow).toHaveAttribute("data-state", "look", { timeout: 30_000 });
      await holds();
      await expect(narrow.locator(".note-check-short")).toHaveText("2");
    } finally {
      await app.close();
    }
  });

  // protects=#3794: with no AI connected, the same button says why the check can't run, in plain words, with the way to fix it, from the button itself; fails_when=the press does nothing, says nothing, or the line has no action
  test(`with no AI connected, Check says from the same button that checking needs the User's AI, with Connect your AI (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await writeFile(join(sources, "Tides.pdf"), TIDES);
      await addDocuments(window, [join(sources, "Tides.pdf")]);
      await setWindowSize(app, window, SIZES[0][0], SIZES[0][1]);
      await noteOf(window, UNSUPPORTED);
      const button = noteCheck(window);
      await expect(button).toHaveAttribute("data-state", "check");
      await pointAndClick(window, button);
      const card = window.getByTestId("check-card");
      const problem = card.getByTestId("checks-problem");
      await expect(problem).toContainText(words.needsAi);
      await expect(problem.getByTestId("checks-connect-ai")).toHaveText(words.connect);
      await atEachSize(app, window, `no-ai-${language}`, async () => {
        await expect(problem).toBeVisible();
        // It hangs from the button that was pressed.
        const from = await button.boundingBox();
        const box = await card.boundingBox();
        if (!from || !box) throw new Error("The button or its card isn't drawn.");
        expect(box.y).toBeGreaterThanOrEqual(from.y + from.height);
        expect(Math.abs(box.x + box.width - (from.x + from.width))).toBeLessThan(40);
      });
      // Pressed again, it checks again and says the same: nothing runs without an AI.
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await pointAndClick(window, button);
      await expect(problem).toContainText(words.needsAi);
      await pointAndClick(window, problem.getByTestId("checks-connect-ai"));
      await expect(window.getByTestId("settings")).toHaveAttribute("data-page", "ai");
    } finally {
      await app.close();
    }
  });

  // protects=#3794: a check held back because the User hasn't allowed sending outside says why from the same button, with the way to allow it; fails_when=the press sends the Note's text unasked, or ends with no line
  test(`a check the User hasn't allowed to send says why from the same button, with the way to allow it (${language})`, async () => {
    const { app, window } = await launchWithTides(language);
    try {
      await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(true),
      );
      await noteOf(window, UNSUPPORTED);
      const button = noteCheck(window);
      await pointAndClick(window, button);
      const card = window.getByTestId("check-card");
      const problem = card.getByTestId("checks-problem");
      await expect(problem).toBeVisible({ timeout: 15_000 });
      await expect(problem.getByRole("button").first()).toBeVisible();
      await atEachSize(app, window, `declined-${language}`, async () => {
        await expect(problem).toBeVisible();
      });
      await expect(window.getByTestId("claim-mark")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  // protects=#3794 on the example a new User lands in with no AI app and no model: the labelled Check is in the Note's row from the moment the example opens, and its one press says why it can't check, with the way to connect an AI; fails_when=the example opens with no Check, or its press does nothing or says nothing
  test(`on the example with no AI, the Check is in the Note's row from the start, and its press says checking needs the User's AI (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { examples: true });
    try {
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, SIZES[0][0], SIZES[0][1]);
      await openExample(window);
      await expect(window.getByTestId("claim-mark")).toHaveCount(1, { timeout: 30_000 });
      const button = noteCheck(window);
      await atEachSize(app, window, `example-no-ai-${language}`, async () => {
        await expect(button).toHaveAttribute("data-state", "check");
        await expect(button.locator(".note-check-words")).toHaveText(words.check);
        expect(await wordDrawn(button)).toBe(true);
        expect(await darkButtons(window)).toEqual(["note-check"]);
        // The example's foot says how to ask, with no input to show.
        await expect(window.getByTestId("example-line")).toBeVisible();
        await expect(window.getByTestId("note-ask-no-ai")).toBeVisible();
      });
      await pointAndClick(window, button);
      const problem = window.getByTestId("check-card").getByTestId("checks-problem");
      await expect(problem).toContainText(words.needsAi);
      await expect(problem.getByTestId("checks-connect-ai")).toHaveText(words.connect);
      await expect(window.getByTestId("claim-mark")).toHaveCount(1);
      // Connecting an AI is the card's lead: the correction it offers beside it is not filled.
      const correct = window.getByTestId("check-card").getByTestId("badge-correct-contradictions");
      await expect(correct).toBeVisible();
      expect(
        await correct.evaluate((element) => getComputedStyle(element).backgroundColor),
      ).not.toBe(await tokenColor(window, "--color-ink"));
      await shot(window, `example-no-ai-card-${language}-1440`);
    } finally {
      await app.close();
    }
  });
}

/** Whether the button's word is drawn, not only kept for a screen reader. */
const wordDrawn = (button: Locator) =>
  button
    .locator(".note-check-words")
    .evaluate((element) => element.getBoundingClientRect().width > 1);

/** Whether `inner` lies whole inside `outer`. */
const insideOf = async (inner: Locator, outer: Locator) => {
  const a = await inner.boundingBox();
  const b = await outer.boundingBox();
  if (!a || !b) return false;
  return a.x >= b.x - 0.5 && a.x + a.width <= b.x + b.width + 0.5;
};

/** "Kestrel Bay" with its interviews, and Claude Code connected to it, allowed to propose changes. */
async function connected(window: Page, home: string): Promise<string> {
  const report = join(home, "Ferry interviews.md");
  await writeFile(
    report,
    "# Ferry interviews\n\nRiders say the 07:40 crossing from Kestrel Bay leaves late most weeks.\n",
  );
  const folderId = await window.evaluate(async (path) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
    await bridge.addDocuments([path], { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    return folder.id;
  }, report);
  await expectReadyDocuments(window, 1);
  return folderId;
}

test.describe("with the User's own AI", () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  let home: string;
  let bin: string;
  test.beforeEach(async () => {
    home = await realpath(await createDataFolder());
    bin = await realpath(await createDataFolder());
    await installProgram(
      programAt(bin, "claude"),
      join(__dirname, "fixtures", "fakeClaudeCode.mjs"),
    );
  });
  test.afterEach(async () => {
    for (const folder of [home, bin]) await removeDataFolder(folder);
  });

  test("a factual heading gets its own check result", async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: programAt(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    try {
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      const folderId = await connected(window, home);
      const mindId = await writeNote(
        window,
        "Crossing report",
        [
          { heading: "The ferry sails in 2099.", level: 2 },
          { text: "The harbour opened in 2020." },
        ],
        { folderId },
      );
      await openFromAllByKey(window, `mind:${mindId}`);
      await writeFile(join(bin, "mode"), "check");
      await pointAndClick(window, noteCheck(window));
      await expect(noteCheck(window)).toHaveAttribute("data-state", "look", { timeout: 30_000 });
      const heading = frontMind(window).getByTestId("mind-editor").locator("h2");
      await expect(heading.locator("[data-claim-check]")).toHaveCount(1);
    } finally {
      await app.close();
    }
  });

  for (const language of ["en", "zh-CN"] as const) {
    const words = WORDS[language];

    // protects=#3794: where the User's own AI just wrote into the Note, the same dark Check stands on the line above the input, beside Undo, checks in one press there, says how far it has got with Stop, and then what it found, whose card opens from there; fails_when=the line has no Check, it is not the strip's own, a press there does nothing, or its card opens elsewhere
    test(`after the User's AI writes into the Note, the same Check stands beside Undo above the input, checks there, and its card opens from there (${language})`, async () => {
      test.setTimeout(180_000);
      const nextRun = (mode: "summary" | "wait" | "check") => writeFile(join(bin, "mode"), mode);
      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: programAt(bin, "claude"),
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await assertNoBuiltInChatModel(window);
        await setLanguage(window, language);
        await setWindowSize(app, window, SIZES[0][0], SIZES[0][1]);
        const folderId = await connected(window, home);
        const mindId = await writeNote(
          window,
          "Ferry notes",
          [{ heading: "Ferry notes", level: 1 }],
          { folderId },
        );
        await openFromAllByKey(window, `mind:${mindId}`);
        await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
        // Nothing to check yet: stays in place as unavailable.
        await expect(noteCheck(window)).toHaveAttribute("data-state", "unavailable");

        // The AI writes two sentences into the Note.
        await nextRun("summary");
        const input = window.getByTestId("note-ask-input");
        await pointAndClick(window, input);
        await window.keyboard.insertText(words.summary);
        await window.keyboard.press("Enter");
        const pill = window.getByTestId("note-ask-pill");
        await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 30_000 });
        const undo = pill.getByTestId("note-ask-undo");
        await expect(undo).toBeVisible();
        const onLine = noteCheckOnLine(window);
        const inStrip = noteCheck(window);
        // Only the header strip carries the Note's Check button; the bottom pill never competes.
        await expect(onLine).toHaveCount(0);
        await expect(inStrip).toHaveAttribute("data-state", "check");
        await atEachSize(app, window, `line-check-${language}`, async () => {
          await expect(onLine).toHaveCount(0);
          await expect(inStrip).toHaveAttribute("data-state", "check");
          await expect(inStrip.locator(".note-check-count")).toHaveCount(0);
          await expect(inStrip.locator(".note-check-words")).toHaveText(words.check);
          const ink = await tokenColor(window, "--color-ink");
          expect(
            await inStrip.evaluate((element) => getComputedStyle(element).backgroundColor),
          ).toBe(ink);
          expect(await hittable(inStrip)).toBe(true);
        });

        // One press on the header Check checks with no card first, showing Stop while running.
        await nextRun("wait");
        await pointAndClick(window, inStrip);
        await expect(inStrip).toHaveAttribute("data-state", "checking");
        await expect(window.getByTestId("check-card")).toHaveCount(0);
        const stripStop = window.getByTestId("note-controls").getByTestId("note-check-stop");
        await expect(stripStop).toHaveAccessibleName(words.stop);
        await atEachSize(app, window, `line-checking-${language}`, async () => {
          expect(await hittable(stripStop)).toBe(true);
        });
        await pointAndClick(window, stripStop);
        await expect(inStrip).toHaveAttribute("data-state", "check");

        // Checked: what it found shows on the header Check button, and its card opens below it.
        await nextRun("check");
        await pointAndClick(window, inStrip);
        await expect(inStrip).toHaveAttribute("data-state", "look", { timeout: 30_000 });
        await expect(inStrip.locator(".note-check-words")).toHaveText(words.look);
        await expect(undo).toBeVisible();
        await pointAndClick(window, inStrip);
        const card = window.getByTestId("check-card");
        await expect(card).toBeVisible();
        const top = await card.boundingBox();
        const above = await inStrip.boundingBox();
        if (!top || !above) throw new Error("The strip's Check or its card isn't drawn.");
        expect(top.y).toBeGreaterThanOrEqual(above.y + above.height);
        await expect(checkCard(window)).resolves.toBeTruthy();
      } finally {
        await app.close();
      }
    });

    // protects=#3794 on the example a new User lands in: with their own AI connected and nothing asked or added yet, the example's Check is the labelled one dark button of the Note's row from the moment it opens, over the example's line and its input; one press checks with no card first, and while it runs the button says so in words, with Stop; fails_when=the example's Check waits for a first request, has no word, another control in the row is as dark, its press opens a card instead of checking, or a run shows no words
    test(`on the example, the Check is the one dark labelled button of the Note's row from the start, over the example's line and its input, and checks in one press (${language})`, async () => {
      test.setTimeout(180_000);
      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: programAt(bin, "claude"),
        examples: true,
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await assertNoBuiltInChatModel(window);
        await setLanguage(window, language);
        await setWindowSize(app, window, SIZES[0][0], SIZES[0][1]);
        // Claude Code connected to everything, with no file of the User's own and nothing asked.
        await window.evaluate(async (all) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.setAgentsEnabled(true);
          await bridge.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [all],
          });
        }, ALL_SHARED_ID);
        await openExample(window);
        const button = noteCheck(window);
        await atEachSize(app, window, `example-${language}`, async () => {
          await expect(button).toHaveAttribute("data-state", "check");
          await expect(button.locator(".note-check-words")).toHaveText(words.check);
          await expect(button.locator(".note-check-count")).toHaveCount(0);
          expect(await wordDrawn(button)).toBe(true);
          expect(await hittable(button)).toBe(true);
          expect(await darkButtons(window)).toEqual(["note-check"]);
          await expect(window.getByTestId("example-line")).toBeVisible();
          await expect(window.getByTestId("note-ask-input")).toBeVisible();
        });
        await writeFile(join(bin, "mode"), "wait");
        await pointAndClick(window, button);
        await expect(button).toHaveAttribute("data-state", "checking");
        await expect(window.getByTestId("check-card")).toHaveCount(0);
        await atEachSize(app, window, `example-checking-${language}`, async () => {
          await expect(button.locator(".note-check-words")).toHaveText(words.checking);
          expect(await wordDrawn(button)).toBe(true);
          expect(await hittable(window.getByTestId("note-check-stop"))).toBe(true);
          await expect(window.getByTestId("check-card")).toHaveCount(0);
        });
        await pointAndClick(window, window.getByTestId("note-check-stop"));
        await expect(button).toHaveAttribute("data-state", "check");
      } finally {
        await app.close();
      }
    });

    // protects=#3906 a new User who presses Check on the example before its Documents are read: one press shows the Note's usual running state with Stop and a line saying the Documents are still being read, Stop ends it with nothing asked, and pressed again it starts the check by itself once they are read; a Library with no Documents at all keeps its words; fails_when=the press says "add Documents first", needs a second press after the Documents are read, asks the User's AI before they are read, or Stop leaves anything running
    test(`on the example before its Documents are read, one press waits for them with Stop, then starts the check by itself (${language})`, async () => {
      test.setTimeout(180_000);
      const mode = join(bin, "mode");
      const runs = async () =>
        (await readFile(`${mode}.starts`, "utf8").catch(() => ""))
          .split("\n")
          .filter((line) => line.startsWith("run")).length;
      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: programAt(bin, "claude"),
        examples: true,
        holdReading: true,
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: mode },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await assertNoBuiltInChatModel(window);
        await setLanguage(window, language);
        await setWindowSize(app, window, SIZES[0][0], SIZES[0][1]);
        await window.evaluate(async (all) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.setAgentsEnabled(true);
          await bridge.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [all],
          });
        }, ALL_SHARED_ID);
        await openExample(window);
        // Whether the words for a Library with no Documents were ever drawn, however briefly.
        await window.evaluate((said) => {
          const seen = { said: false };
          (globalThis as { noDocumentsSaid?: typeof seen }).noDocumentsSaid = seen;
          new MutationObserver(() => {
            if (document.body.textContent?.includes(said)) seen.said = true;
          }).observe(document.body, { childList: true, subtree: true, characterData: true });
        }, words.noDocuments);
        const noDocumentsSaid = () =>
          window.evaluate(
            () => (globalThis as { noDocumentsSaid?: { said: boolean } }).noDocumentsSaid?.said,
          );
        const button = noteCheck(window);
        const stop = window.getByTestId("note-check-stop");
        await expect(button).toHaveAttribute("data-state", "check");

        // Pressed while the Documents wait to be read: the running state, with Stop and the line.
        const place = window.getByTestId("note-check-place");
        const room = await place.boundingBox();
        await writeFile(mode, "wait");
        await pointAndClick(window, button);
        await expect(button).toHaveAttribute("title", words.reading);
        await motionSettled(window);
        const waiting = await place.boundingBox();
        if (!room || !waiting) throw new Error("The Note's Check isn't drawn.");
        // It grows into the room the strip keeps for a run, from its end: the controls after it stay.
        expect(waiting.x + waiting.width).toBeCloseTo(room.x + room.width, 0);
        await atEachSize(app, window, `example-reading-${language}`, async () => {
          await expect(button).toHaveAttribute("data-state", "checking");
          await expect(button).toHaveAttribute("title", words.reading);
          await expect(button.locator(".note-check-words")).toHaveText(words.readingShort);
          expect(await wordDrawn(button)).toBe(true);
          expect(await hittable(stop)).toBe(true);
          await expect(window.getByTestId("check-card")).toHaveCount(0);
        });
        expect(await runs()).toBe(0);
        // Stop ends the wait: nothing was asked, and nothing is said.
        await pointAndClick(window, stop);
        await expect(button).toHaveAttribute("data-state", "check");
        await expect(window.getByTestId("check-card")).toHaveCount(0);
        expect(await runs()).toBe(0);

        // Pressed again, it waits again, then starts by itself once the Documents are read.
        await pointAndClick(window, button);
        await expect(button).toHaveAttribute("title", words.reading);
        await releaseReading(app);
        await expect.poll(runs, { timeout: 60_000 }).toBe(1);
        await expect(button).not.toHaveAttribute("title", words.reading);
        await atEachSize(app, window, `example-read-checking-${language}`, async () => {
          await expect(button).toHaveAttribute("data-state", "checking");
          expect(await hittable(stop)).toBe(true);
          await expect(window.getByTestId("check-card")).toHaveCount(0);
        });
        await pointAndClick(window, stop);
        await expect(button).toHaveAttribute("data-state", "check");
        // The Documents read, a check marks the example's sentences against them.
        await writeFile(mode, "check");
        await pointAndClick(window, button);
        await expect(button).toHaveAttribute("data-state", "look", { timeout: 30_000 });
        expect(await noDocumentsSaid()).toBe(false);
      } finally {
        await app.close();
      }
    });

    // protects=#3906 a Library with no Documents at all keeps its words, with the User's own AI connected, and waits for nothing; fails_when=the press waits, asks the AI, or the words change
    test(`with no Documents at all, Check still says to add them first (${language})`, async () => {
      test.setTimeout(120_000);
      const mode = join(bin, "mode");
      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: programAt(bin, "claude"),
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: mode },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await assertNoBuiltInChatModel(window);
        await setLanguage(window, language);
        await setWindowSize(app, window, SIZES[0][0], SIZES[0][1]);
        await window.evaluate(async (all) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.setAgentsEnabled(true);
          await bridge.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [all],
          });
        }, ALL_SHARED_ID);
        await noteOf(window, UNSUPPORTED);
        await pointAndClick(window, noteCheck(window));
        const problem = window.getByTestId("check-card").getByTestId("checks-problem");
        await atEachSize(app, window, `empty-library-${language}`, async () => {
          await expect(problem).toContainText(words.noDocuments);
          await expect(noteCheck(window)).not.toHaveAttribute("data-state", "checking");
        });
        expect(await readFile(`${mode}.starts`, "utf8").catch(() => "")).not.toMatch(/^run/m);
      } finally {
        await app.close();
      }
    });
  }
});
