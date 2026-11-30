import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkCard,
  checkNote,
  claudeCodeInHome,
  connectClaudeCode,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  frontMindName,
  interceptOpenDialog,
  launchApp,
  noteCheck,
  openKestrelNote,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

/*
 * "Check someone else's file…" with no AI model set up in IncarnaMind (#3956). Finding the file's
 * claims needs a model, so with none it ends at once; the User's own AI checks the file instead.
 * With Claude Code connected (a Node script stands in for `claude`), the card offers Check and
 * never asks to connect an AI: not before the check, not while it runs, not after it is stopped
 * or fails, not once its marks land, and not after a restart. With no AI connected, the card says
 * once that checking needs the User's AI, and its button opens Settings › AI.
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

const TIDES = buildPdf([
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);

/** The report someone else wrote: two sentences that make claims. */
const REPORT = buildPdf([
  {
    lines: [
      "The harbour handled 1,240 ship calls in 2025.",
      "Harbour pilots went on strike in July.",
    ],
  },
]);

/** What the stand-in for Claude Code does at its next start. */
const nextRun = (mode: "check" | "wait" | "signed-out") => writeFile(join(bin, "mode"), mode);

const launch = () =>
  launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });

/** "Check someone else's file…" from the + menu, on the report: the Note made of it, in front. */
async function checkTheReport(window: Page): Promise<string> {
  await pointAndClick(window, window.getByTestId("plus-menu"));
  await pointAndClick(window, window.getByTestId("plus-more"));
  await pointAndClick(window, window.getByTestId("plus-verify-document"));
  await expect(frontMindName(window)).toHaveText(/Harbour report/);
  const mindId = await frontMind(window).getAttribute("data-mind-id");
  if (!mindId) throw new Error("The Note made of the report has no id.");
  return mindId;
}

// protects=#3956: with no model set up and the User's own AI connected, a Note from "Check someone else's file…" never says checking or asking needs the User's AI, before its check, after it is stopped or fails, once its marks land, or after a restart; fails_when=the card shows "Asking needs your AI · Connect your AI" or any line to connect an AI while Claude Code is connected
test("a file checked by the User's own AI with no model: the card never asks to connect an AI, before, during, after, or after a restart", async () => {
  test.setTimeout(180_000);
  await claudeCodeInHome(home);
  await writeFile(join(sources, "Harbour report.pdf"), REPORT);
  let running = await launch();
  let mindId = "";
  try {
    const { app, window } = running;
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    // Made from a Note in the Folder Claude Code reads, the new Note is filed there.
    const { folderId } = await connectClaudeCode(window, sources);
    const notes = await writeNote(window, "Harbour notes", [{ text: "Notes on the harbour." }], {
      folderId,
    });
    await openKestrelNote(window, notes);
    await interceptOpenDialog(app, join(sources, "Harbour report.pdf"));
    mindId = await checkTheReport(window);

    const card = await checkCard(window);
    const button = noteCheck(window);
    const noConnectLine = async () => {
      await expect(card).toBeVisible();
      await expect(card.getByTestId("verify-problem")).toHaveCount(0);
      await expect(card.getByTestId("checks-connect-ai")).toHaveCount(0);
      await expect(card).not.toContainText("needs your AI");
    };
    await expect(card.getByTestId("verify-to-check")).toHaveText("2 sentences not checked yet");
    await expect(card.getByTestId("verify-check-own-ai")).toHaveText("Check");
    await noConnectLine();

    // While it runs, the card opened from the button says so; stopped, it is back to Check.
    await nextRun("wait");
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await checkNote(window);
    await expect(button).toHaveAttribute("data-state", "checking");
    await pointAndClick(window, button);
    await expect(card.getByTestId("checks-asked")).toHaveText("Checking this note in Claude Code.");
    await noConnectLine();
    await pointAndClick(window, window.getByTestId("note-check-stop"));
    await expect(button).toHaveAttribute("data-state", "check");
    const stopped = await checkCard(window);
    await expect(stopped.getByTestId("verify-check-own-ai")).toBeVisible();
    await noConnectLine();

    // Failed: the card says why, with Check again.
    await nextRun("signed-out");
    await checkNote(window);
    const failed = await checkCard(window);
    const asked = failed.getByTestId("checks-asked");
    await expect(asked).toHaveText("Claude Code isn’t signed in on this computer.");
    await noConnectLine();

    // Checked: the card says what the check found, and nothing else.
    await nextRun("check");
    await pointAndClick(window, failed.getByTestId("checks-asked-line-ask"));
    await expect(window.getByTestId("claim-mark")).toHaveCount(2);
    const checked = await checkCard(window);
    await expect(checked.getByTestId("verify-done")).toContainText("Checked 2 claims");
    await noConnectLine();
    await setLanguage(window, "zh-CN");
    await expect(checked.getByTestId("verify-done")).toContainText(
      translate("zh-CN", "verify.checked", { count: 2 }),
    );
    await expect(checked).not.toContainText("需要连接你的 AI");
    await setLanguage(window, "en");
  } finally {
    await running.app.close();
  }

  // After a restart, the Note's card still shows the check's result.
  running = await launch();
  try {
    const { app, window } = running;
    await setWindowSize(app, window, 1440, 900);
    if ((await frontMind(window).getAttribute("data-mind-id")) !== mindId) {
      await openKestrelNote(window, mindId);
    }
    const card = await checkCard(window);
    await expect(card.getByTestId("verify-done")).toContainText("Checked 2 claims");
    await expect(card.getByTestId("verify-problem")).toHaveCount(0);
    await expect(card).not.toContainText("needs your AI");
  } finally {
    await running.app.close();
  }
});

// protects=#3956: with no model set up and no AI of the User's connected, a Note from "Check someone else's file…" says once, in a check's words, that checking needs the User's AI, and Connect your AI opens Settings › AI; fails_when=the line is missing, said twice, worded for Questions, or its button leads elsewhere
for (const language of ["en", "zh-CN"] as const) {
  test(`a file to check with no AI connected (${language}): one line says checking needs the User's AI, and Connect your AI opens where one is connected`, async () => {
    const t = (key: Parameters<typeof translate>[1]) => translate(language, key);
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    await writeFile(join(sources, "Harbour report.pdf"), REPORT);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await addDocuments(window, [join(sources, "Tides.pdf")]);
      await interceptOpenDialog(app, join(sources, "Harbour report.pdf"));
      await checkTheReport(window);
      const card = await checkCard(window);
      const problem = card.getByTestId("checks-problem");
      await expect(problem).toContainText(t("checks.problem.no-provider"));
      await expect(card.getByText(t("agents.install.connectYourAi"), { exact: true })).toHaveCount(
        1,
      );
      await expect(card.getByTestId("verify-problem")).toHaveCount(0);
      await expect(card).not.toContainText(t("providers.readiness.no-provider"));
      await pointAndClick(window, problem.getByTestId("checks-connect-ai"));
      await expect(window.getByTestId("settings")).toHaveAttribute("data-page", "ai");
    } finally {
      await app.close();
    }
  });
}
