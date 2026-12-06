import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  addDocuments,
  claudeCodeInHome,
  connectClaudeCode,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openDocumentAt,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

/*
 * A file's Check with no AI model set up in IncarnaMind (#3956, #4170). Finding the file's claims
 * needs a model, so the User's own AI checks the file instead, in the background. With Claude Code
 * connected (a Node script stands in for `claude`), the file's card never asks to connect an AI:
 * not before the check, not while it runs, not after it is stopped or fails, not once its marks
 * land, and not after a restart. With no AI connected, the card says once that checking needs the
 * User's AI, and its button opens Settings › AI.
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

/** The report's id in the Library, added to the Folder given or to none. */
async function addReport(window: Page, groupId: string | null): Promise<string> {
  const path = join(sources, "Harbour report.pdf");
  await writeFile(path, REPORT);
  await window.evaluate(
    async ({ path, groupId }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.addDocuments([path], groupId === null ? undefined : { groupId });
    },
    { path, groupId },
  );
  await expect
    .poll(() =>
      window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const found = (await bridge.listDocuments()).find((each) =>
          each.name.startsWith("Harbour report"),
        );
        return found?.status === "ready" ? found.id : null;
      }),
    )
    .not.toBeNull();
  return (
    (await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.listDocuments()).find((each) => each.name.startsWith("Harbour report"))
        ?.id;
    })) ?? ""
  );
}

const fileCheck = (window: Page) => window.getByTestId("file-check").getByTestId("note-check");

/** The file's card, opened from its button when it isn't open. */
async function fileCard(window: Page) {
  const card = window.getByTestId("file-check-card");
  if (!(await card.isVisible())) await pointAndClick(window, fileCheck(window));
  await expect(card).toBeVisible();
  return card;
}

// protects=#3956: with no model set up and the User's own AI connected, a file's Check never says checking or asking needs the User's AI, before its check, after it is stopped or fails, once its marks land, or after a restart; fails_when=the card shows "Asking needs your AI · Connect your AI" or any line to connect an AI while Claude Code is connected
test("a file checked by the User's own AI with no model: the card never asks to connect an AI, before, during, after, or after a restart", async () => {
  test.setTimeout(180_000);
  await claudeCodeInHome(home);
  let running = await launch();
  let documentId = "";
  const noConnectLine = async (window: Page) => {
    await expect(window.getByTestId("checks-connect-ai")).toHaveCount(0);
    await expect(window.getByText(/needs your AI/)).toHaveCount(0);
  };
  try {
    const { app, window } = running;
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const { folderId } = await connectClaudeCode(window, sources);
    documentId = await addReport(window, folderId);
    await openDocumentAt(window, { documentId });
    const button = fileCheck(window);
    await expect(button).toHaveAttribute("data-state", "check");
    await noConnectLine(window);

    // While it runs, the button says so; stopped, it is back to Check.
    await nextRun("wait");
    await pointAndClick(window, button);
    await expect(button).toHaveAttribute("data-state", "checking");
    await noConnectLine(window);
    await pointAndClick(window, window.getByTestId("note-check-stop"));
    await expect(button).toHaveAttribute("data-state", "check");
    await noConnectLine(window);

    // Failed: the card says why, with Check again, and no line to connect an AI.
    await nextRun("signed-out");
    await pointAndClick(window, button);
    const failed = await fileCard(window);
    await expect(failed).toContainText("Claude Code isn’t signed in on this computer.");
    await noConnectLine(window);

    // Checked: the marks land beside the file's text.
    await nextRun("check");
    await pointAndClick(window, failed.getByTestId("file-check-try-again"));
    await expect(window.getByTestId("file-check-marks").getByTestId("claim-mark")).toHaveCount(2, {
      timeout: 60_000,
    });
    await noConnectLine(window);
    await setLanguage(window, "zh-CN");
    await expect(window.getByText(/需要连接你的 AI/)).toHaveCount(0);
    await setLanguage(window, "en");
  } finally {
    await running.app.close();
  }

  // After a restart, the file's marks are still there.
  running = await launch();
  try {
    const { app, window } = running;
    await setWindowSize(app, window, 1440, 900);
    await openDocumentAt(window, { documentId });
    await expect(window.getByTestId("file-check-marks").getByTestId("claim-mark")).toHaveCount(2);
    await expect(fileCheck(window)).not.toHaveAttribute("data-state", "check");
    await noConnectLine(window);
  } finally {
    await running.app.close();
  }
});

// protects=#3956: with no model set up and no AI of the User's connected, a file's Check says once, in a check's words, that checking needs the User's AI, and Connect your AI opens Settings › AI; fails_when=the line is missing, said twice, worded for Questions, or its button leads elsewhere
for (const language of ["en", "zh-CN"] as const) {
  test(`a file to check with no AI connected (${language}): one line says checking needs the User's AI, and Connect your AI opens where one is connected`, async () => {
    const t = (key: Parameters<typeof translate>[1]) => translate(language, key);
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await addDocuments(window, [join(sources, "Tides.pdf")]);
      const documentId = await addReport(window, null);
      await openDocumentAt(window, { documentId });
      await pointAndClick(window, fileCheck(window));
      const card = window.getByTestId("file-check-card");
      await expect(card.getByTestId("file-check-problem")).toContainText(
        t("checks.problem.no-provider"),
      );
      await expect(card.getByText(t("agents.install.connectYourAi"), { exact: true })).toHaveCount(
        1,
      );
      await expect(card).not.toContainText(t("providers.readiness.no-provider"));
      await pointAndClick(window, card.getByTestId("checks-connect-ai"));
      await expect(window.getByTestId("settings")).toHaveAttribute("data-page", "ai");
    } finally {
      await app.close();
    }
  });
}
