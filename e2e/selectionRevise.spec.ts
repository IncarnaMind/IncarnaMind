/**
 * Selecting words inside a waiting rewrite and sending a follow-up from the Note's own input
 * revises that waiting change while keeping it waiting: Undo returns to the first suggestion,
 * Accept applies the newest words, and Reject restores the User's original words.
 */
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  slideSelect,
  writeNote,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";
import { installProgram, programAt } from "./program";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const writeMode = (mode: string) => writeFile(join(bin, "mode"), mode);
const writeStep = (step: number) => writeFile(join(bin, "mode.step"), String(step));
const writeRevised = (text: string) => writeFile(join(bin, "mode.revised"), text);

async function setupClaudeNote(window: Page, title: string, paragraphs: string[]) {
  await acceptPlainTextKeys(window);
  await assertNoBuiltInChatModel(window);
  const report = join(sources, "Harbour report.md");
  await writeFile(
    report,
    "# Harbour report\n\nTides rise twice a day along the estuary. Spring tides peak at full moon.\n",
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

  const mindId = await writeNote(
    window,
    title,
    paragraphs.map((text) => ({ text })),
    { folderId },
  );
  await openFromAllByKey(window, `mind:${mindId}`);
  const editor = window.getByTestId("mind-editor");
  await expect(editor.locator(":scope > p")).toHaveCount(paragraphs.length);
  return { mindId, editor };
}

for (const outcome of ["accept", "reject"] as const) {
  test(`selecting a waiting rewrite and sending a follow-up revises it in place, then ${outcome}`, async () => {
    test.setTimeout(120_000);
    await writeMode("outside");
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: programAt(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      const P1 = "Tides rise twice a day along the pier.";
      const P2 = "Harbour staff post the weekly schedule each Monday.";
      const REVISED = "Tides rise and fall twice daily at the pier.";
      const { editor } = await setupClaudeNote(window, `Tide notes (${outcome})`, [P1, P2]);

      // Produce a waiting rewrite on paragraph 1.
      await slideSelect(window, editor.locator(":scope > p").first(), "twice");
      const askInput = window.getByTestId("note-ask-input");
      await askInput.fill("Rewrite this sentence");
      await askInput.press("Enter");

      const card = window.getByTestId("change-card");
      await expect(card).toHaveCount(1, { timeout: 30_000 });
      const firstInsert = editor
        .locator(":scope > p")
        .first()
        .locator("ins.proposal-insert")
        .first();
      await expect(firstInsert).toContainText("TWICE A DAY", { timeout: 15_000 });

      // Select words inside the waiting rewrite and ask the Note's own input to shorten it.
      await writeMode("revise");
      await writeStep(1);
      await writeRevised(REVISED);
      await slideSelect(window, firstInsert, "TWICE A DAY");
      await askInput.fill("Make this shorter");
      await askInput.press("Enter");

      // The revised change stays waiting on the same paragraph (1 Change Card, never auto-applied).
      await expect(editor.locator("ins.proposal-insert").first()).toContainText(
        "twice daily at the pier",
        { timeout: 30_000 },
      );
      await expect(card).toHaveCount(1);

      // Undo restores the first waiting suggestion; Redo restores the revised suggestion.
      await editor.focus();
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator("ins.proposal-insert").first()).toContainText("TWICE A DAY", {
        timeout: 10_000,
      });
      await expect(card).toHaveCount(1);
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(editor.locator("ins.proposal-insert").first()).toContainText(
        "twice daily at the pier",
        { timeout: 10_000 },
      );

      if (outcome === "accept") {
        await pointAndClick(window, card.getByTestId("change-accept"));
        await expect(card).toHaveCount(0);
        await expect(editor.locator("ins.proposal-insert, del.proposal-delete")).toHaveCount(0);
        await expect(editor.locator(":scope > p").first()).toHaveText(REVISED);
      } else {
        await pointAndClick(window, card.getByTestId("change-reject"));
        await expect(card).toHaveCount(0);
        await expect(editor.locator("ins.proposal-insert, del.proposal-delete")).toHaveCount(0);
        await expect(editor.locator(":scope > p").first()).toHaveText(P1);
      }
    } finally {
      await app.close();
    }
  });
}
