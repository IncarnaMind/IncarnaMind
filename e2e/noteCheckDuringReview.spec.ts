import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openFromAll } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  enterContent,
  forceQuit,
  frontMindName,
  nameMind,
  newMind,
  noteCheck,
  pointAndClick,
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
 * Reviewing waiting changes while a Check runs, background Checks across Notes, and force-quitting
 * mid-Check on the User's own AI (#4670, replacing reviewDuringCheck):
 * - While a held Check runs on a Note that also holds waiting changes from a typed request in the
 *   Note's own box, the User can step through and review those waiting changes without interrupting
 *   the Check, and releasing the Check finishes cleanly while keeping waiting changes intact.
 * - Switching to another Note with waiting changes while a Check runs on the first Note lets the
 *   User review them immediately, and when the background Check finishes the first Note stays
 *   behind without stealing focus (#2572).
 * - Force-quitting while a Check runs on a Note the AI wrote leaves the written text intact on
 *   restart, with zero marks stuck in "checking" and no waiting changes left behind.
 */

const TIDES = [
  "# Tide notes",
  "",
  "Spring tides happen at new moon and at full moon, when the Sun and Moon pull together.",
  "",
  "Neap tides come at the first and third quarter moons.",
].join("\n");

const NOTES = [
  "Tides rise twice a day along this rocky northern coast in winter.",
  "The harbour office posts the high water times each week on the quay.",
  "Light buoys mark the narrow eastern channel past the breakwater.",
  "Spring tides happen at new moon and at full moon.",
];

const REWRITE_CHANGES = [
  { matchText: "Tides rise twice a day", text: "Gulls wheel over the quay at dawn." },
  { matchText: "The harbour office posts", text: "Boats rest on the mud at low water." },
  { matchText: "Light buoys mark", text: "Lanterns blink along the stone pier at dusk." },
];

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

async function launch(language: "en" | "zh-CN") {
  await writeFile(join(sources, "Tides.md"), TIDES);
  const { app, window } = await launchWithOwnAi(dataDir, {
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await acceptPlainTextKeys(window);
  await connectOwnAiStandIn(window);
  await setLanguage(window, language);
  await addDocuments(window, [join(sources, "Tides.md")]);
  return { app, window };
}

async function writeNote(window: Page, title: string, lines: readonly string[]): Promise<void> {
  await newMind(window);
  await nameMind(window, title);
  await enterContent(window);
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press("Enter");
    await window.keyboard.type(line);
  }
  await expect(
    window.locator('[data-testid="mind-editor"]:visible').locator(":scope > p"),
  ).toHaveText([...lines]);
}

for (const language of ["en", "zh-CN"] as const) {
  test(`reviewing waiting changes in the Note works while a Check is running, and finishing the Check leaves waiting changes intact (${language})`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launch(language);
    try {
      await writeNote(window, "Harbour notes", NOTES);
      const editor = window.locator('[data-testid="mind-editor"]:visible');

      // Type a request in the Note's own box that rewrites three of the four paragraphs (>50% of
      // the Note's words), so three changes wait for the User while paragraph 4 stays untouched.
      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        changes: REWRITE_CHANGES,
        lang: language === "zh-CN" ? "zh" : "en",
      });
      await askNoteOwnAi(
        window,
        language === "en" ? "Rewrite the intro to be clearer" : "把开头改写得更清楚",
      );
      const footBar = window.getByTestId("changes-foot-bar");
      await expect(footBar).toBeVisible({ timeout: 30_000 });
      await expect(editor.locator("ins.proposal-insert")).toHaveCount(3);

      // Start a held Check on the untouched sentence in the same Note.
      const stepFile = join(scenarioDir, "step-review");
      const readyFile = join(scenarioDir, "ready-review");
      await writeFile(stepFile, "0");
      try {
        await writeOwnAiCheckConfig(scenarioDir, { stepFile, readyFile });
        await checkNote(window);
        await expect.poll(() => existsSync(readyFile), { timeout: 45_000 }).toBe(true);
        await expect(noteCheck(window)).toHaveAttribute("data-state", "checking");

        // Review the waiting changes while the Check is actively running: stepping through the bar
        // moves across the changes and keeps the Check running.
        await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
        await expect(footBar).toBeVisible();
        await pointAndClick(window, editor.locator("ins.proposal-insert").first());
        await expect(editor).toBeFocused();
        await expect(noteCheck(window)).toHaveAttribute("data-state", "checking");

        // Release the Check: it finishes on paragraph 4 while all three waiting changes stay intact.
        await writeFile(stepFile, "99");
        await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
        await expect(window.getByTestId("claim-mark").first()).toHaveAttribute(
          "data-check",
          "supported",
          { timeout: 30_000 },
        );
        await expect(editor.locator("ins.proposal-insert")).toHaveCount(3);
        await expect(footBar).toBeVisible();
      } finally {
        await writeFile(stepFile, "99").catch(() => undefined);
      }
    } finally {
      await app.close();
    }
  });

  test(`switching to another Note's waiting changes while a Check runs keeps the checked Note behind once it finishes (${language})`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launch(language);
    try {
      await writeNote(window, "Harbour notes", NOTES.slice(0, 3));
      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        changes: REWRITE_CHANGES,
        lang: language === "zh-CN" ? "zh" : "en",
      });
      await askNoteOwnAi(
        window,
        language === "en" ? "Rewrite the intro to be clearer" : "把开头改写得更清楚",
      );
      await expect(window.getByTestId("changes-foot-bar")).toBeVisible({ timeout: 30_000 });

      // Open a second Note and start a held Check on it.
      await writeNote(window, "Tide summary", [NOTES[3] ?? ""]);
      await expect(frontMindName(window)).toHaveText("Tide summary");
      const stepFile = join(scenarioDir, "step-bg");
      const readyFile = join(scenarioDir, "ready-bg");
      await writeFile(stepFile, "0");
      try {
        await writeOwnAiCheckConfig(scenarioDir, { stepFile, readyFile });
        await checkNote(window);
        await expect.poll(() => existsSync(readyFile), { timeout: 45_000 }).toBe(true);
        await expect(noteCheck(window)).toHaveAttribute("data-state", "checking");

        // Switch back to Harbour notes while Tide summary's Check runs, and review its changes.
        await pointAndClick(
          window,
          window.getByTestId("mind-tab").filter({ hasText: "Harbour notes" }),
        );
        await expect(frontMindName(window)).toHaveText("Harbour notes");
        await expect(window.getByTestId("changes-foot-bar")).toBeVisible();
        const editor = window.locator('[data-testid="mind-editor"]:visible');
        await pointAndClick(window, editor.locator("ins.proposal-insert").first());
        await expect(editor).toBeFocused();

        // Release Tide summary's Check: once done, Tide summary stays behind Harbour notes (#2572).
        await writeFile(stepFile, "99");
        await expect
          .poll(
            async () =>
              window.evaluate(async () => {
                const running = await (
                  globalThis as unknown as {
                    incarnamind: { listRunningChecks(): Promise<{ ownAi: unknown[] }> };
                  }
                ).incarnamind.listRunningChecks();
                return running.ownAi.length;
              }),
            { timeout: 60_000 },
          )
          .toBe(0);
        await expect(frontMindName(window)).toHaveText("Harbour notes");
        await expect(
          window.getByTestId("mind-tab").filter({ hasText: "Tide summary" }),
        ).toHaveCount(1);
      } finally {
        await writeFile(stepFile, "99").catch(() => undefined);
      }
    } finally {
      await app.close();
    }
  });
}

test("force-quitting while a Check runs on an AI-written Note keeps the text, leaves no checking mark stuck, and leaves nothing waiting", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launch("en");
  const tidesId = await documentIdOf(window, "Tides");
  await newMind(window);
  await nameMind(window, "Tide summary");

  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    entries: [
      {
        docId: tidesId,
        quoteMatch: "Spring tides happen",
        text: "Spring tides happen at new moon and at full moon, when the Sun and Moon pull together {{H}}.",
      },
      {
        docId: tidesId,
        quoteMatch: "Neap tides come",
        text: "Neap tides come at the first and third quarter moons {{H}}.",
      },
    ],
  });
  await askNoteOwnAi(window, "Summarise the tide notes into this note");
  const editor = window.locator('[data-testid="mind-editor"]:visible');
  await expect(editor).toContainText("Spring tides happen at new moon", { timeout: 30_000 });

  const stepFile = join(scenarioDir, "step-quit");
  const readyFile = join(scenarioDir, "ready-quit");
  await writeFile(stepFile, "0");
  await writeOwnAiCheckConfig(scenarioDir, { stepFile, readyFile });
  await checkNote(window);
  await expect.poll(() => existsSync(readyFile), { timeout: 45_000 }).toBe(true);
  await expect(noteCheck(window)).toHaveAttribute("data-state", "checking");
  // forceQuit sends SIGKILL synchronously before awaiting Electron's close; releasing the held
  // stand-in child immediately afterward lets its inherited pipes close cleanly.
  const quitting = forceQuit(app);
  await writeFile(stepFile, "99");
  await quitting;

  // Relaunch cleanly: the Note keeps the written text, no sentence is stuck in "checking", and
  // nothing of the applied write waits.
  const restarted = await launchWithOwnAi(dataDir, {
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await setWindowSize(restarted.app, restarted.window, 1440, 900);
    await openFromAll(restarted.window, "Tide summary");
    const reopenedEditor = restarted.window.locator('[data-testid="mind-editor"]:visible');
    await expect(reopenedEditor).toContainText("Spring tides happen at new moon");
    await expect(reopenedEditor).toContainText("Neap tides come at the first and third quarter");
    await expect(
      restarted.window.locator('[data-testid="claim-mark"][data-check="checking"]'),
    ).toHaveCount(0);
    await expect(restarted.window.getByTestId("changes-foot-bar")).toHaveCount(0);
  } finally {
    await restarted.app.close();
  }
});
