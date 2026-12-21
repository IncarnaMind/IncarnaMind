import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  askInNote,
  connectClaudeCode,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  openKestrelNote,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  writeNote,
} from "./app";

/*
 * A block restored by Undo after an AI's changes were applied keeps its Accept and Reject (#4894):
 * AI writes two blocks while its turn still runs, the User deletes the first changed block before
 * the turn ends, the turn finishes applying the second, and Undo twice restores the first block
 * waiting for a decision with working Accept and Reject controls.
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

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);
const setStep = (step: number) => writeFile(join(bin, "mode.step"), String(step));

test.describe("Undo restores Accept and Reject for block deleted mid-turn (#4894)", () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  test.skip(
    process.platform === "win32",
    "The stand-in for Claude Code starts from a shell script.",
  );

  test("restored block shows working Accept and Reject after Undo twice", async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      const { folderId } = await connectClaudeCode(window, sources);
      const mindId = await writeNote(
        window,
        "Harbour notes",
        [{ text: "The harbour handled 1,240 ship calls in 2025." }],
        { folderId },
      );
      await openKestrelNote(window, mindId);

      await nextRun("two-writes-gated");
      const { box } = await askInNote(window, "Add two blocks");

      const editor = frontMind(window).locator(".ProseMirror");
      const firstBlock = editor
        .locator(":scope > p")
        .filter({ hasText: "First AI block to delete while running." });
      await expect(firstBlock).toBeVisible({ timeout: 30_000 });
      await expect(editor).toContainText("Second AI block kept until turn end.", {
        timeout: 30_000,
      });
      await expect(box.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "working");

      // User deletes the first changed block while the turn still runs.
      await pointAndClick(window, firstBlock);
      await window.keyboard.press("End");
      await window.keyboard.press("Shift+Home");
      await window.keyboard.press("Backspace");
      await window.keyboard.press("Backspace");
      await expect(editor).not.toContainText("First AI block to delete while running.");

      // Turn ends and applies the remaining second block.
      await setStep(1);
      await expect(box.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
        timeout: 30_000,
      });
      await expect(editor).toContainText("Second AI block kept until turn end.");

      // Undo 1: undoes applying the second block.
      await pointAndClick(window, editor.locator(":scope > p").first());
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor).not.toContainText("Second AI block kept until turn end.");

      // Undo 2: undoes deleting the first block; it returns waiting for a decision.
      await window.keyboard.press("ControlOrMeta+z");
      const restored = editor
        .locator("p.proposal-node--insert")
        .filter({ hasText: "First AI block to delete while running." });
      await expect(restored).toBeVisible({ timeout: 10_000 });

      // Accept and Reject are visible and both work.
      await pointAndClick(window, restored);
      const bar = window.getByTestId("change-bar");
      await expect(bar.getByTestId("change-accept")).toBeVisible();
      await expect(bar.getByTestId("change-reject")).toBeVisible();

      await pointAndClick(window, bar.getByTestId("change-reject"));
      await expect(editor).not.toContainText("First AI block to delete while running.");

      // Undo Reject -> Accept keeps the block as ordinary text.
      await window.keyboard.press("ControlOrMeta+z");
      await expect(restored).toBeVisible({ timeout: 10_000 });
      await pointAndClick(window, restored);
      await pointAndClick(window, bar.getByTestId("change-accept"));
      await expect(editor).toContainText("First AI block to delete while running.");
      await expect(editor.locator("p.proposal-node--insert")).toHaveCount(0);
      await expect(bar).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
});
