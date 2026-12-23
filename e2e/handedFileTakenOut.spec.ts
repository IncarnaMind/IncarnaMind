import { readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { buildPdf } from "../tests/helpers/pdf";
import { paragraph, wordFile } from "../tests/helpers/word";
import { documentInAll, openAll, openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  interceptOpenPath,
  interceptShowItemInFolder,
  launchApp,
  motionSettled,
  openDocumentMenu,
  pathsOpened,
  pathsShown,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  useOutputLocation,
} from "./app";
import { callTool, connectCanvasAgent } from "./canvases";
import { installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

/*
 * The way out of an AI's file (#5002): opened and shown where the AI keeps it, saved as a copy with
 * nothing of the check in it, and read again once the User saved it in Word: its next version waits
 * for a check, the source beside it stops marking the corrected line, and the card says what was
 * fixed. Set INCARNAMIND_SCREENSHOTS to a folder to keep pictures.
 */

let folders: string[];
test.beforeEach(async () => {
  folders = await Promise.all(
    [1, 2, 3, 4, 5, 6].map(async () => realpath(await createDataFolder())),
  );
});
test.afterEach(async () => {
  for (const folder of folders) await removeDataFolder(folder);
});

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(window: Page, name: string) {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const WRONG = "Harbours publish the times of high water every 6 months.";
const RIGHT = "Harbours publish the times of high water every 12 months.";
const SPRING = "Spring tides happen at new moon and at full moon.";
const UNKNOWN = "The harbour cafe opens in March.";
const TIDES = buildPdf([{ lines: ["Harbour times", RIGHT, SPRING] }]);
const letter = (first: string) =>
  wordFile({ body: [first, SPRING, UNKNOWN].map((line) => paragraph(line)).join("") });

test("an AI's Word file is opened, copied and corrected outside IncarnaMind", async () => {
  test.setTimeout(150_000);
  const [data, home, sources, output, bin, scenario] = folders as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  await writeOwnAiCheckConfig(scenario, {
    truth: [
      { match: RIGHT, verdict: "supported", sourceQuote: RIGHT },
      { match: SPRING, verdict: "supported", sourceQuote: SPRING },
      {
        match: WRONG,
        verdict: "contradicted",
        sourceQuote: RIGHT,
        explanation: "The harbour times say every 12 months.",
        change: { replace: "6", with: "12" },
      },
      { match: UNKNOWN, verdict: "not found", explanation: "No Document says so." },
    ],
  });
  const { app, window } = await launchApp(data, {
    home,
    ownAi: await installOwnAiDriverShim(bin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await interceptOpenPath(app);
  await interceptShowItemInFolder(app);
  await useOutputLocation(window, output);
  await writeFile(join(sources, "Harbour times.pdf"), TIDES);
  await addDocuments(window, [join(sources, "Harbour times.pdf")]);
  const agent = await connectCanvasAgent(window, "Claude Code", "claude-code");
  const path = join(sources, "Harbour letter.docx");
  await writeFile(path, letter(WRONG));
  await callTool(agent, "hand_over_file", { path });

  const menu = async () => {
    await openAll(window);
    await openDocumentMenu(documentInAll(window, "Harbour letter"));
  };
  const row = (id: string) => window.getByTestId(id);
  await menu();
  await expect(row("document.openExternally")).toHaveText(/Open in Word/);
  await shot(window, "taken-out-menu");
  await row("document.openExternally").click();
  await expect.poll(() => pathsOpened(app)).toEqual([path]);
  await menu();
  await row("document.showInFolder").click();
  await expect.poll(() => pathsShown(app)).toEqual([path]);

  await openDocumentFromAll(window, "Harbour letter");
  const check = window.getByTestId("file-check").getByTestId("note-check").last();
  await pointAndClick(window, check);
  await expect(check).toHaveAttribute("data-state", "look", { timeout: 60_000 });
  await menu();
  await row("document.saveCopy").click();
  await expect.poll(() => readdir(output)).toEqual(["Harbour letter.docx"]);
  expect((await readFile(join(output, "Harbour letter.docx"))).equals(letter(WRONG))).toBe(true);

  // The card's row leads to the line, and the line to its source.
  await openDocumentFromAll(window, "Harbour letter");
  await pointAndClick(window, check);
  const card = window.getByTestId("file-check-card");
  await expect(card.getByTestId("file-check-item")).toHaveText([WRONG, UNKNOWN]);
  await expect(card.getByTestId("file-check-fixed")).toHaveCount(0);
  await pointAndClick(window, card.getByTestId("file-check-item").first());
  await pointAndClick(window, window.getByTestId("claim-card").getByTestId("claim-open-quote"));
  const source = window.locator('[data-quote-tone="contradicted"]');
  await expect(source).toBeVisible();

  // Saved in Word, then back to IncarnaMind's window.
  await openDocumentFromAll(window, "Harbour letter");
  await writeFile(path, letter(RIGHT));
  await window.evaluate(() => globalThis.dispatchEvent(new Event("focus")));
  await expect(window.getByTestId("viewer-docx").getByText(RIGHT).last()).toBeVisible();
  await expect(source).toHaveCount(0);
  await pointAndClick(window, check);
  await expect(card).toBeVisible();
  await pointAndClick(window, card.getByTestId("file-check-again"));
  await expect(card.getByTestId("file-check-fixed")).toHaveText("1 of 2 fixed", {
    timeout: 60_000,
  });
  await shot(window, "taken-out-fixed");
  await window.keyboard.press("Escape");

  // Gone from where the AI made it, only a copy is left to take.
  await rm(path);
  await menu();
  await expect(row("document.saveCopy")).toBeVisible();
  await expect(row("document.openExternally")).toHaveCount(0);
  await expect(row("document.showInFolder")).toHaveCount(0);
  const listed = await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const file = (await core.listDocuments()).find((each) => each.handedBy !== null);
    return file ? (await core.listVersions({ kind: "document", id: file.id })).versions.length : 0;
  });
  expect(listed).toBe(2);
  await agent.close();
  await app.close();
});
