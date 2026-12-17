import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  capture,
  createDataFolder,
  dismissChatSetup,
  expectInputRows,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";

/*
 * Two connected AI programs in a Note's box (#4442): the box names the AI from the moment the Note
 * opens, switches between programs with the shared popover menu (updating conversation, model, and
 * mode), disables switching while a request runs in that Note while allowing another Note to switch,
 * and keeps the last model list, chosen model, and mode across a restart without starting a program.
 */

let dataDir: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
  await writeFile(
    join(bin, "codex"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeCodex.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "codex"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, home, bin]) await removeDataFolder(folder);
});

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);
const group = (window: Page) => window.locator('[data-testid="tab-group"][data-focused]');
const CAPTURING =
  Boolean(process.env.INCARNAMIND_SCREENSHOTS) || process.env.INCARNAMIND_KEEP_ARTIFACTS === "1";

async function setTheme(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(
    (theme) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        device: { appearance: theme },
      }),
    appearance,
  );
  await expect
    .poll(() =>
      window.evaluate(() => document.documentElement.getAttribute("data-theme") ?? "light"),
    )
    .toBe(appearance);
}

async function captureState(
  app: ElectronApplication,
  window: Page,
  state: string,
  beforeShot?: () => Promise<void>,
  afterShot?: () => Promise<void>,
): Promise<void> {
  if (!CAPTURING) return;
  for (const [sizeName, width, height] of [
    ["wide", 1440, 900],
    ["narrow", 900, 760],
  ] as const) {
    await setWindowSize(app, window, width, height);
    for (const lang of ["en", "zh-CN"] as const) {
      await setLanguage(window, lang);
      for (const theme of ["light", "dark"] as const) {
        await setTheme(window, theme);
        if (beforeShot) await beforeShot();
        await capture(window, `${state}-${sizeName}-${theme}-${lang}`);
        if (afterShot) await afterShot();
      }
    }
  }
  await setTheme(window, "light");
  await setLanguage(window, "en");
  await setWindowSize(app, window, 1440, 900);
}

async function open(window: Page, mindId: string) {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

test("the Note's box names the AI, switches between two connected programs, and keeps model and mode across restart (#4442)", async () => {
  test.setTimeout(CAPTURING ? 300_000 : 180_000);
  const launch = () =>
    launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      ownCodex: join(bin, "codex"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });

  let { app, window } = await launch();
  await acceptPlainTextKeys(window);
  let folderId = "";
  let noteAId = "";
  let noteBId = "";
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);

    // Connect Claude Code alone first.
    folderId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Harbour", description: "" });
      await bridge.setAgentsEnabled(true);
      await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      return folder.id;
    });
    noteAId = await writeNote(
      window,
      "Harbour crossings",
      [{ text: "The early ferry left ten minutes late." }],
      { folderId },
    );
    noteBId = await writeNote(
      window,
      "Pier repairs",
      [{ text: "The south jetty closed for timber work." }],
      { folderId },
    );
    await open(window, noteAId);
    const box = group(window).getByTestId("note-ask-box");

    // 1 connected program that has never run: plain text AI name alone, no model or mode.
    await expect(box.getByTestId("note-ask-agent-only")).toHaveText("Claude Code");
    await expect(box.getByTestId("note-ask-agent")).toHaveCount(0);
    await expect(box.getByTestId("note-ask-model")).toHaveCount(0);
    await expect(box.getByTestId("note-ask-mode-choice")).toHaveCount(0);
    await expectInputRows(box);
    // Sending makes room beside the text for change cards and moves the whole page with the box
    // (#4291), so the AI's name is measured from the box's edge.
    const agentInBox = async () => {
      const [agent, edge] = await Promise.all([
        box.getByTestId("note-ask-agent-only").boundingBox(),
        box.boundingBox(),
      ]);
      return agent && edge ? { x: agent.x - edge.x, width: agent.width } : null;
    };
    const agentBeforeRun = await agentInBox();
    expect(agentBeforeRun).not.toBeNull();
    await captureState(app, window, "01-one-program-never-run");

    // Run once on Claude Code: model and mode appear on the right without moving the AI chip.
    await nextRun("explain");
    await pointAndClick(window, box.getByTestId("note-ask-input"));
    await window.keyboard.type("What does this say?");
    await window.keyboard.press("Enter");
    await expect(box.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
      timeout: 20_000,
    });
    await expect(box.getByTestId("note-ask-model")).toHaveText("Sonnet 5.5");
    await expect(box.getByTestId("note-ask-mode-choice")).toHaveText("Asks first");
    const agentAfterRun = await agentInBox();
    expect(agentAfterRun).not.toBeNull();
    if (agentBeforeRun && agentAfterRun) {
      expect(Math.abs(agentAfterRun.x - agentBeforeRun.x)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(agentAfterRun.width - agentBeforeRun.width)).toBeLessThanOrEqual(0.5);
    }

    await pointAndClick(window, box.getByTestId("note-ask-model"));
    const modelsMenu = window.getByTestId("note-ask-models");
    await expect(modelsMenu).toBeVisible();
    await pointAndClick(window, modelsMenu.getByRole("menuitemradio", { name: /Haiku 5\.5/ }));
    await expect(box.getByTestId("note-ask-model")).toHaveText("Haiku 5.5");

    await pointAndClick(window, box.getByTestId("note-ask-mode-choice"));
    const modesMenu = window.getByTestId("note-ask-modes");
    await expect(modesMenu).toBeVisible();
    await pointAndClick(window, modesMenu.getByTestId("note-ask-mode-auto"));
    await expect(box.getByTestId("note-ask-mode-choice")).toHaveText("On its own");
  } finally {
    await app.close();
  }

  // Restart with one program: saved model and mode show before any request runs in this start.
  ({ app, window } = await launch());
  await acceptPlainTextKeys(window);
  try {
    await setWindowSize(app, window, 1440, 900);
    await open(window, noteAId);
    const box = group(window).getByTestId("note-ask-box");
    await expect(box.getByTestId("note-ask-agent-only")).toHaveText("Claude Code", {
      timeout: 15_000,
    });
    await expect(box.getByTestId("note-ask-model")).toHaveText("Haiku 5.5");
    await expect(box.getByTestId("note-ask-mode-choice")).toHaveText("On its own");
    await expectInputRows(box);
    const agentSingleBox = await box.getByTestId("note-ask-agent-only").boundingBox();
    expect(agentSingleBox).not.toBeNull();
    await captureState(app, window, "02-one-program-restarted");

    // Connect a second program (Codex) for the same folder: AI name becomes a switcher button
    // with the exact same position and width.
    await window.evaluate(async (fid) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.connectAgent({
        name: "ChatGPT app and Codex",
        client: "codex",
        folderIds: [fid],
        propose: true,
      });
    }, folderId);
    await expect(box.getByTestId("note-ask-agent")).toHaveText("Claude Code", { timeout: 10_000 });
    await expect(box.getByTestId("note-ask-agent-only")).toHaveCount(0);
    await expect(box.getByTestId("note-ask-model")).toHaveText("Haiku 5.5");
    await expect(box.getByTestId("note-ask-mode-choice")).toHaveText("On its own");
    await expectInputRows(box);
    const agentChoiceBox = await box.getByTestId("note-ask-agent").boundingBox();
    expect(agentChoiceBox).not.toBeNull();
    if (agentSingleBox && agentChoiceBox) {
      expect(Math.abs(agentChoiceBox.x - agentSingleBox.x)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(agentChoiceBox.width - agentSingleBox.width)).toBeLessThanOrEqual(0.5);
    }

    // Switch to Codex via the shared popover menu: Codex has never run so it shows its name alone.
    await pointAndClick(window, box.getByTestId("note-ask-agent"));
    const agentsMenu = window.getByTestId("note-ask-agents");
    await expect(agentsMenu).toBeVisible();
    await pointAndClick(window, agentsMenu.getByRole("menuitemradio", { name: "Codex" }));
    await expect(box.getByTestId("note-ask-agent")).toHaveText("Codex");
    await expect(box.getByTestId("note-ask-model")).toHaveCount(0);
    await expect(box.getByTestId("note-ask-model-only")).toHaveCount(0);
    await expect(box.getByTestId("note-ask-mode-choice")).toHaveCount(0);
    await expectInputRows(box);

    // Send on Codex: Codex asks for consent on its first request, answers, and shows its model.
    await nextRun("explain");
    await pointAndClick(window, box.getByTestId("note-ask-input"));
    await window.keyboard.type("Note what Codex sees");
    await window.keyboard.press("Enter");
    const consent = window.getByTestId("consent-dialog");
    await expect(consent).toBeVisible({ timeout: 20_000 });
    await pointAndClick(window, consent.getByTestId("consent-allow"));
    await expect(box.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
      timeout: 20_000,
    });
    await expect(box.getByTestId("note-ask-model-only")).toBeVisible();

    // Switch back to Claude Code via the shared popover menu: Claude Code's model and mode come back.
    await pointAndClick(window, box.getByTestId("note-ask-agent"));
    await expect(agentsMenu).toBeVisible();
    await pointAndClick(window, agentsMenu.getByRole("menuitemradio", { name: "Claude Code" }));
    await expect(box.getByTestId("note-ask-agent")).toHaveText("Claude Code");
    await expect(box.getByTestId("note-ask-model")).toHaveText("Haiku 5.5");
    await expect(box.getByTestId("note-ask-mode-choice")).toHaveText("On its own");
    await expectInputRows(box);
    await captureState(app, window, "03-two-programs-closed");
    await captureState(
      app,
      window,
      "04-two-programs-menu-open",
      async () => {
        await pointAndClick(
          window,
          group(window).getByTestId("note-ask-box").getByTestId("note-ask-agent"),
        );
        await expect(window.getByTestId("note-ask-agents")).toBeVisible();
      },
      async () => {
        await window.keyboard.press("Escape");
        await expect(window.getByTestId("note-ask-agents")).toBeHidden();
      },
    );

    // Start a long-running request on Claude Code in noteA: both name and model are disabled here.
    await nextRun("wait");
    await pointAndClick(window, box.getByTestId("note-ask-input"));
    await window.keyboard.type("Keep working");
    await window.keyboard.press("Enter");
    await expect(box.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "working", {
      timeout: 20_000,
    });
    await expect(box.getByTestId("note-ask-agent")).toBeDisabled();
    await expect(box.getByTestId("note-ask-agent")).toHaveAttribute("aria-disabled", "true");
    await box.getByTestId("note-ask-agent").click({ force: true });
    await expect(agentsMenu).toBeHidden();
    await expect(box.getByTestId("note-ask-model")).toBeDisabled();
    await captureState(app, window, "05-request-running");

    // Check Simplified Chinese labels while running.
    await setLanguage(window, "zh-CN");
    await expect(box.getByTestId("note-ask-agent")).toHaveAttribute(
      "title",
      "这次请求结束后可以换 AI",
    );
    await expectInputRows(box);
    await setLanguage(window, "en");

    // Switch to noteB while Claude Code runs on noteA: noteB's box is idle and can switch between
    // Claude Code and Codex freely while noteA's request keeps running.
    await open(window, noteBId);
    const boxB = group(window).getByTestId("note-ask-box");
    await expect(boxB.getByTestId("note-ask-agent")).toBeEnabled();
    const initialB = (await boxB.getByTestId("note-ask-agent").textContent())?.trim();
    if (initialB !== "Claude Code") {
      await pointAndClick(window, boxB.getByTestId("note-ask-agent"));
      await expect(agentsMenu).toBeVisible();
      await pointAndClick(window, agentsMenu.getByRole("menuitemradio", { name: "Claude Code" }));
    }
    await expect(boxB.getByTestId("note-ask-agent")).toHaveText("Claude Code");
    await expect(boxB.getByTestId("note-ask-model")).toHaveText("Haiku 5.5");
    await pointAndClick(window, boxB.getByTestId("note-ask-agent"));
    await expect(agentsMenu).toBeVisible();
    await pointAndClick(window, agentsMenu.getByRole("menuitemradio", { name: "Codex" }));
    await expect(boxB.getByTestId("note-ask-agent")).toHaveText("Codex");
    await expect(boxB.getByTestId("note-ask-note-chip")).toContainText("Pier repairs");
    await expect(boxB.getByTestId("note-ask-model-only")).toBeVisible();

    // Stop Claude Code on noteA before restarting.
    await open(window, noteAId);
    await expect(box.getByTestId("note-ask-agent")).toBeDisabled();
    await pointAndClick(window, box.getByTestId("note-ask-stop"));
    await expect(box.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 15_000 });
  } finally {
    await app.close();
  }

  // Restart the app: before any request runs, saved models and mode show immediately.
  ({ app, window } = await launch());
  await acceptPlainTextKeys(window);
  try {
    await setWindowSize(app, window, 1440, 900);
    await open(window, noteAId);
    const box = group(window).getByTestId("note-ask-box");
    await expect(box.getByTestId("note-ask-agent")).toBeVisible({ timeout: 15_000 });
    // Switch to Claude Code if Codex is first by lastUsedAt, and check persisted Haiku 5.5 + On its own.
    const currentText = (await box.getByTestId("note-ask-agent").textContent())?.trim();
    if (currentText !== "Claude Code") {
      await expect(box.getByTestId("note-ask-model-only")).toBeVisible();
      await pointAndClick(window, box.getByTestId("note-ask-agent"));
      await pointAndClick(
        window,
        window.getByTestId("note-ask-agents").getByRole("menuitemradio", { name: "Claude Code" }),
      );
    }
    await expect(box.getByTestId("note-ask-agent")).toHaveText("Claude Code");
    await expect(box.getByTestId("note-ask-model")).toHaveText("Haiku 5.5");
    await expect(box.getByTestId("note-ask-mode-choice")).toHaveText("On its own");
    await expectInputRows(box);

    // Switch to Codex: its saved model is also there before any run in this start.
    await pointAndClick(window, box.getByTestId("note-ask-agent"));
    await pointAndClick(
      window,
      window.getByTestId("note-ask-agents").getByRole("menuitemradio", { name: "Codex" }),
    );
    await expect(box.getByTestId("note-ask-agent")).toHaveText("Codex");
    await expect(box.getByTestId("note-ask-model-only")).toBeVisible();
  } finally {
    await app.close();
  }
});
