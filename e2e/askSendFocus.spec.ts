/**
 * Keyboard focus on Send -> Stop in the Note's ask box and the Deck's ask box (#822, PR #4402):
 * Tab to Send, press Enter: the same button stays focused as Stop, so a second Enter stops the
 * request. Clicking Send with the mouse keeps focus in the Note's text box, and the round button
 * flips color without a mid-grey transition delay.
 */
import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { para, pptxOf, sp, txBody, xfrm } from "../tests/helpers/pptx";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  agentsToConnect,
  catchCopies,
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  openDocumentAt,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  writeNote,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`;
const run = (text: string) => `<a:r><a:rPr lang="en-GB" sz="2000"/><a:t>${text}</a:t></a:r>`;
const DECK = pptxOf({
  slides: [
    {
      shapes: sp({
        id: 2,
        name: "Title",
        spPr: xfrm(457200, 300000, 8000000, 700000),
        body: txBody(para([run("Harbour plan 2027")])),
      }),
    },
  ],
  parts: [{ name: "_rels/.rels", data: ROOT_RELS }],
});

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

test("Note ask box: Tab to Send then Enter keeps focus on Stop, a second Enter stops, and mouse Send keeps focus in input", async () => {
  test.setTimeout(120_000);
  await writeFile(join(bin, "mode.step"), "0");
  await writeFile(join(bin, "mode"), "queue-step");
  const report = join(sources, "Harbour.md");
  await writeFile(report, "# Harbour\n\nIn 2025 the harbour handled 1,240 ship calls.\n");

  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 800);
    const { folderId } = await window.evaluate(async (path) => {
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
      return { folderId: folder.id };
    }, report);
    await expectReadyDocuments(window, 1);

    const mindId = await writeNote(window, "Focus Note", [{ text: "Initial line." }], { folderId });
    await openFromAllByKey(window, `mind:${mindId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const send = group.getByTestId("note-ask-send");
    const stop = group.getByTestId("note-ask-stop");

    await expect(send).toBeDisabled();
    const emptyStyle = await send.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, transition: cs.transitionDuration };
    });
    expect(emptyStyle.transition).toBe("0s");

    // Keyboard path: fill input, Tab to Send, Enter sends and leaves focus on Stop, Enter stops.
    await input.focus();
    await input.fill("Summarize the harbour figures");
    await expect(send).toBeEnabled();
    const activeBg = await send.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(activeBg).not.toBe(emptyStyle.bg);

    await window.keyboard.press("Tab");
    await expect(send).toBeFocused();
    await window.keyboard.press("Enter");

    await expect(stop).toBeVisible({ timeout: 15_000 });
    await expect(stop).toBeFocused();

    await window.keyboard.press("Enter");
    await expect(stop).toHaveCount(0, { timeout: 15_000 });
    await expect(send).toBeVisible();

    // Mouse path: clicking Send keeps focus in the text box.
    await input.focus();
    await input.fill("Another check on harbour calls");
    await expect(send).toBeEnabled();
    await pointAndClick(window, send);
    await expect(stop).toBeVisible({ timeout: 15_000 });
    await expect(input).toBeFocused();
    await pointAndClick(window, stop);
    await expect(stop).toHaveCount(0, { timeout: 15_000 });
  } finally {
    await app.close();
  }
});

test("Deck ask box: Tab to Send then Enter keeps focus on Stop and a second Enter stops", async () => {
  test.setTimeout(120_000);
  const deckPath = join(sources, "Harbour plan.pptx");
  await writeFile(deckPath, DECK);

  const { app, window } = await launchApp(dataDir, { home });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 800);
    await catchCopies(window);

    const { documentId } = await window.evaluate(async (path) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Coast", description: "" });
      const added = await bridge.addDocuments([path], { groupId: folder.id });
      return { documentId: added.documents[0]?.id ?? "" };
    }, deckPath);
    await expectReadyDocuments(window, 1);

    const page = await openSettings(window, "ai");
    await (await agentsToConnect(page))
      .locator('[data-client="other"]')
      .getByTestId("agent-connect")
      .click();
    const dialog = window.getByTestId("connect-agent-dialog");
    await dialog.getByTestId("connect-agent-name").fill("Deck AI");
    await dialog.getByTestId("agent-share-folders").check();
    await dialog.getByTestId("agent-folder").check();
    await dialog.getByTestId("agent-propose").check();
    await dialog.getByTestId("connect-agent-allow").click();
    await expect(page.locator('[data-testid="agent-pairing"][data-name="Deck AI"]')).toBeVisible();
    await closeSettings(window);

    await openDocumentAt(window, { documentId });
    const askInput = window.getByTestId("viewer-deck-ask-input");
    const send = window.getByTestId("viewer-deck-ask-send");
    const stop = window.getByTestId("viewer-deck-ask-stop-round");
    await expect(askInput).toBeVisible();

    await askInput.focus();
    await askInput.fill("Update the title year to 2028");
    await expect(send).toBeEnabled();

    await window.keyboard.press("Tab");
    await expect(send).toBeFocused();
    await window.keyboard.press("Enter");

    await expect(stop).toBeVisible({ timeout: 10_000 });
    await expect(stop).toBeFocused();

    await window.keyboard.press("Enter");
    await expect(stop).toHaveCount(0, { timeout: 10_000 });
    await expect(window.getByTestId("viewer-deck-ask-status")).toHaveCount(0);
    await expect(send).toBeVisible();
  } finally {
    await app.close();
  }
});
