import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkCard,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  newMind,
  noteCheck,
  openSettings,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * Check counts and fresh-profile write checks on the User's own AI (#4670, replacing
 * checkAfterReply and checkCounts):
 * - On a fresh profile "Check what your own AI writes" is off by default, so a write triggered
 *   from the Note's own box leaves the Note unchecked until the User presses Check.
 * - Checking a Note that holds 22 table-cell claims written by the AI alongside 1 User sentence
 *   checks every cell past the old 12-sentence cap, counts each sentence once at 1,440 and 900 px
 *   with no separate table-cells or found-citations row, and closes cleanly on a single uncited
 *   supported sentence ("All supported" + "1 can be cited"), in English and Simplified Chinese.
 */

const REPORT = [
  "# Annual report",
  "",
  ...Array.from(
    { length: 22 },
    (_, index) => `Revenue in Q${index + 1} was €${index + 1} million.`,
  ),
].join("\n\n");

const WORDS = {
  en: {
    request: "Add a revenue table for checking",
    afterWords: "1 needs a look",
    supported: "22 supported",
    look: "1 needs a look",
    uncited: "1 can be cited",
  },
  "zh-CN": {
    request: "添加核对用的收入表格",
    afterWords: "需要留意 1 处",
    supported: "22 句有依据",
    look: "1 句需要留意",
    uncited: "1 句可添加引用",
  },
} as const;

let dataDir: string;
let sources: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  scenarioDir = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(scenarioDir);
});

async function launch() {
  const { app, window } = await launchWithOwnAi(dataDir, {
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(window);
  await acceptPlainTextKeys(window);
  await connectOwnAiStandIn(window);
  await setWindowSize(app, window, 1440, 900);
  return { app, window };
}

async function expectCheckWritesOff(window: Page, language: "en" | "zh-CN") {
  const settings = await openSettings(window, "ai");
  await setLanguage(window, language);
  const row = settings.getByTestId("check-writes-settings");
  await expect(row).toContainText(translate(language, "ai.jobs.checkWrites.ownAi"));
  await expect(row.getByTestId("check-writes-switch")).not.toBeChecked();
  await window.keyboard.press("Escape");
  await expect(settings).toBeHidden();
}

for (const language of ["en", "zh-CN"] as const) {
  const words = WORDS[language];

  test(`on a fresh profile no check follows an own-AI write of 22 table cells, Check checks every cell and counts each sentence once at 1,440 and 900 px (${language})`, async () => {
    test.setTimeout(240_000);
    await writeFile(join(sources, "Annual report.md"), REPORT);
    const { app, window } = await launch();
    try {
      await expectCheckWritesOff(window, language);
      await addDocuments(window, [join(sources, "Annual report.md")]);

      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await editor.click();
      await window.keyboard.type("The harbour is quiet in winter.");
      await expect(editor).toContainText("The harbour is quiet in winter.");

      // Write a 22-row revenue table into the Note via a typed request in the Note's own box.
      const tableEntries = [
        { text: "| Quarter | Revenue |\n| --- | --- |\n" },
        ...Array.from({ length: 22 }, (_, index) => {
          const quarter = index + 1;
          const end = quarter < 22 ? "\n" : "";
          return {
            text: `| Q${quarter} | Revenue in Q${quarter} was €${quarter} million. |${end}`,
          };
        }),
      ];
      await writeOwnAiScenario(scenarioDir, {
        mode: "cite-script",
        target: "note",
        via: "files",
        join: "inline",
        entries: tableEntries,
      });
      await writeOwnAiCheckConfig(scenarioDir, { mode: "wait" });
      await askNoteOwnAi(window, words.request);
      await expect(editor.locator("table tr")).toHaveCount(23, { timeout: 30_000 });

      // On a fresh profile no check ran automatically after the write: the button waits to check.
      const button = noteCheck(window);
      await expect(button).toHaveAttribute("data-state", "check");
      await expect(window.getByTestId("note-check-stop")).toHaveCount(0);
      await expect(button.locator(".note-check-count")).toHaveCount(0);

      // Run Check across all 22 table-cell claims plus the User's own sentence.
      await writeOwnAiCheckConfig(scenarioDir, { mode: "normal" });
      await checkNote(window);
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 120_000 });
      await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });

      const done = await checkCard(window);
      await expect(done.getByTestId("health-toCheck")).toHaveCount(0);
      await expect(done.getByTestId("health-table-cells")).toHaveCount(0);
      await expect(done.getByTestId("health-found")).toHaveCount(0);
      await expect(done.getByTestId("health-look")).toContainText(words.look);
      await expect(done.getByTestId("found-passages-add")).toBeVisible({ timeout: 30_000 });
      await done.getByTestId("found-passages-add").click();
      await expect(done.getByTestId("health-notYetCited")).toHaveCount(0, { timeout: 15_000 });
      await expect(done.getByTestId("health-supported")).toContainText(words.supported);
      await expect(done.getByTestId("check-card-head")).toHaveAttribute("data-stage", "done");
      await expect(button).toHaveAttribute("title", new RegExp(`^${words.afterWords}(?: · |$)`));
      await expect(button.locator(".note-check-words")).toHaveText(words.afterWords);

      // The card holds at a narrow window too.
      await setWindowSize(app, window, 900, 720);
      await expect(done.getByTestId("health-supported")).toContainText(words.supported);
      await expect(done.getByTestId("health-look")).toContainText(words.look);
      await setWindowSize(app, window, 1440, 900);
      await window.keyboard.press("Escape");
      await expect(done).toHaveCount(0);

      // A clean check: one sentence the Documents support, still to cite: supported, and done.
      await newMind(window);
      const clean = window.getByTestId("mind-editor");
      await clean.click();
      await window.keyboard.type("Revenue in Q1 was €1 million.");
      await expect(clean).toContainText("Revenue in Q1");
      await checkNote(window);
      await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "supported", {
        timeout: 120_000,
      });
      await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
      const allDone = await checkCard(window);
      await expect(allDone.getByTestId("health-toCheck")).toHaveCount(0);
      await expect(allDone.getByTestId("health-look")).toHaveCount(0);
      await expect(allDone.getByTestId("check-card-head")).toHaveAttribute("data-stage", "clean");
      await expect(allDone.getByTestId("health-notYetCited")).toContainText(words.uncited);
      await expect(allDone.getByTestId("health-noCitation")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
