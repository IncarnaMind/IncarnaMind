/**
 * The room for change cards beside a Note (#4291): the text makes room when the User sends a
 * request, in the same move as the conversation opening, and doesn't move when the AI's change
 * lands, on Undo, on another request, on Reject, when the last card goes or on a visit to another
 * tab. A window too narrow for cards beside the text keeps its text where it was. Each step's left edge of the text is
 * logged as a `card-room` line, and at 1440 × 900 the steps are kept as pictures.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  mindWrittenBefore,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  slideSelect,
  splitFromTabMenu,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiScenario,
} from "./ownAiStandIn";

let dataDir: string;
let homeDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  homeDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(homeDir);
  await removeDataFolder(scenarioDir);
});

const editorOf = (window: Page) => window.locator('[data-testid="mind-editor"]:visible');
const leftOf = (window: Page) =>
  editorOf(window).evaluate((editor) => Math.round(editor.getBoundingClientRect().left));
/** Long enough for a spring to come to rest and a measure to settle. */
const settle = (window: Page) => window.waitForTimeout(600);

/** Sends `words` from the Note's input, its selection kept, and waits while the AI holds at its start. */
async function sendHeld(window: Page, words: string, key = "room"): Promise<void> {
  await pointAndClick(window, window.locator('[data-testid="note-ask-input"]:visible').first());
  await window.keyboard.type(words);
  await window.keyboard.press("Enter");
  await expect
    .poll(() => readFile(join(scenarioDir, `stage.${key}`), "utf8").catch(() => ""), {
      timeout: 20_000,
    })
    .toContain("held");
}

/** Rejects the waiting change that adds `words`, from its card, or its bar once the caret is in it. */
async function rejectWaiting(window: Page, words: string): Promise<void> {
  const reject = window.getByTestId("change-reject").first();
  if (!(await reject.isVisible())) {
    await pointAndClick(window, editorOf(window).getByText(words).first());
  }
  await pointAndClick(window, reject);
  await expect(editorOf(window)).not.toContainText(words);
}

const CASES = [
  { width: 1440, height: 900, scheme: "light", stills: true },
  { width: 1440, height: 900, scheme: "dark", stills: true },
  { width: 1100, height: 800, scheme: "light", stills: false },
  { width: 900, height: 760, scheme: "light", stills: false, language: "zh-CN" },
] as const;

for (const each of CASES) {
  const name = `${each.width}-${each.scheme}${"language" in each ? `-${each.language}` : ""}`;
  test(`the text keeps its place when the AI's change lands, ${name}`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchWithOwnAi(dataDir, {
      home: homeDir,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await setWindowSize(app, window, each.width, each.height);
      await window.emulateMedia({ colorScheme: each.scheme });
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await mindWrittenBefore(window, "Q3 review", [
        { heading: "Summary" },
        { note: "The quarter was good. Sales rose and the margin held." },
      ]);
      await openFromAll(window, "Q3 review", false);
      await expect(editorOf(window)).toContainText("The quarter was good.");
      if ("language" in each) await setLanguage(window, each.language);

      const rows: [string, number][] = [];
      const step = async (label: string, still?: string) => {
        await settle(window);
        const left = await leftOf(window);
        rows.push([label, left]);
        console.log(`card-room ${name}: ${label}: ${left}`);
        if (still && each.stills) {
          await window.screenshot({
            path: test.info().outputPath(`4291-${name}-${still}.png`),
          });
        }
      };

      await step("opened", "1-before-send");
      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        key: "room",
        holdBeforeStart: 1,
        changes: [{ paragraph: "¶end+", text: "## Risks\n\nThe supplier is late." }],
      });
      await sendHeld(window, "Add a section on the risks");
      await step("sent, the AI working", "2-after-send");
      await writeFile(join(scenarioDir, "step.room"), "1");
      await expect(editorOf(window)).toContainText("The supplier is late.", { timeout: 20_000 });
      await expect(window.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 15_000 });
      await step("the change landed", "3-with-card");

      await pointAndClick(window, editorOf(window).getByText("The quarter was good."));
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editorOf(window)).not.toContainText("The supplier is late.");
      await step("Undo", "4-after-undo");

      await writeOwnAiScenario(scenarioDir, { mode: "plain-reply" });
      await askNoteOwnAi(window, "What does this note say?");
      await step("a second request, an answer only");

      // Asked with words selected, a change outside them always waits for the User's answer.
      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        changes: [{ paragraph: "¶end+", text: "The board meets in May." }],
      });
      await slideSelect(
        window,
        editorOf(window).locator("p", { hasText: "Sales rose" }),
        "Sales rose",
      );
      await askNoteOwnAi(window, "Add when the board meets");
      await expect(editorOf(window)).toContainText("The board meets in May.", { timeout: 20_000 });
      await expect(window.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 15_000 });
      await step("a third request, from a selection, a change waiting");
      await rejectWaiting(window, "The board meets in May.");
      await step("Reject");

      await pointAndClick(window, window.getByRole("tab").first());
      await expect(editorOf(window)).toHaveCount(0);
      await pointAndClick(window, window.getByRole("tab", { name: /Q3 review/ }).first());
      await expect(editorOf(window)).toContainText("The quarter was good.");
      await step("another tab and back");

      await setWindowSize(app, window, 900, each.height);
      await step("narrowed to 900");
      await setWindowSize(app, window, each.width, each.height);
      await step("widened again");

      const at = Object.fromEntries(rows);
      expect(at["the change landed"]).toBe(at["sent, the AI working"]);
      expect(at.Undo).toBe(at["the change landed"]);
      expect(at["a second request, an answer only"]).toBe(at.Undo);
      expect(at["a third request, from a selection, a change waiting"]).toBe(at.Undo);
      expect(at.Reject).toBe(at.Undo);
      expect(at["another tab and back"]).toBe(at.Undo);
      expect(at["widened again"]).toBe(at.Undo);
    } finally {
      await app.close();
    }
  });
}

test("a second window on the Note that sent nothing settles where the window that sent did", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchWithOwnAi(dataDir, {
    home: homeDir,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await mindWrittenBefore(window, "Q3 review", [
      { heading: "Summary" },
      { note: "The quarter was good. Sales rose and the margin held." },
    ]);
    await openFromAll(window, "Q3 review", false);
    // The app's own New Window: a window made outside it went back to 1200 wide after sizing.
    const created = app.waitForEvent("window");
    await runCommand(window, "window.new", "New Window");
    const other = await created;
    await other.waitForLoadState("domcontentloaded");
    await expect(other.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
    await setWindowSize(app, other, 1440, 900);
    await openFromAll(other, "Q3 review", false);
    for (const each of [window, other]) {
      await expect(editorOf(each)).toContainText("The quarter was good.");
    }
    const log = async (label: string, page: Page) => {
      await settle(page);
      const left = await leftOf(page);
      console.log(`card-room two windows: ${label}: ${left}`);
      return left;
    };
    const opened = await log("opened, the window that sends", window);
    expect(await log("opened, the other window", other)).toBe(opened);

    // Sent from words selected, in the one window.
    await writeOwnAiScenario(scenarioDir, {
      mode: "propose-existing",
      key: "selected",
      holdBeforeStart: 1,
      changes: [{ paragraph: "¶end+", text: "## Risks\n\nThe supplier is late." }],
    });
    await slideSelect(
      window,
      editorOf(window).locator("p", { hasText: "Sales rose" }),
      "Sales rose",
    );
    await sendHeld(window, "Add a section on the risks", "selected");
    const sent = await log("sent from a selection", window);
    await writeFile(join(scenarioDir, "step.selected"), "1");
    for (const each of [window, other]) {
      await expect(editorOf(each)).toContainText("The supplier is late.", { timeout: 20_000 });
    }
    await expect(window.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 15_000 });
    expect(await log("the change landed, the window that sent", window)).toBe(sent);
    await expect.poll(() => log("the change landed, the other window", other)).toBe(sent);
    // Outside the words selected, the change waits; answered, so the next can be proposed.
    await rejectWaiting(window, "The supplier is late.");

    // Sent from a split tab: too narrow for cards beside the text, which stays where it is.
    await splitFromTabMenu(window);
    const splitGroup = window.getByTestId("tab-group").nth(1);
    const split = splitGroup.getByTestId("mind-editor");
    await expect(split).toContainText("The quarter was good.");
    const splitLeft = () =>
      split.evaluate((editor) => Math.round(editor.getBoundingClientRect().left));
    await settle(window);
    const before = await splitLeft();
    console.log(`card-room two windows: split, before: ${before}`);
    await writeOwnAiScenario(scenarioDir, {
      mode: "propose-existing",
      changes: [{ paragraph: "¶end+", text: "The board meets in May." }],
    });
    await pointAndClick(window, splitGroup.getByTestId("note-ask-input"));
    await window.keyboard.type("Add when the board meets");
    await window.keyboard.press("Enter");
    await expect(split).toContainText("The board meets in May.", { timeout: 20_000 });
    await expect(splitGroup.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 15_000 });
    await settle(window);
    const after = await splitLeft();
    console.log(`card-room two windows: split, the change landed: ${after}`);
    expect(after).toBe(before);
  } finally {
    await app.close();
  }
});
