import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import type { ChatModelChoice, CoreBridge } from "../src/core/api";
import { DATABASE_FILE } from "../src/core/core/types";
import { openDatabase } from "../src/core/storage";
import { setMindModel } from "../src/shared/mindModel";
import {
  acceptPlainTextKeys,
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openSettings,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

const STILLS_DIR = process.env.INCARNAMIND_STILLS_DIR;

/** Writes a Note's own model pick directly into `mind_updates`, as an earlier version did. */
function seedOldPick(dataDir: string, mindId: string, pick: ChatModelChoice): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const doc = new Y.Doc();
    try {
      const existing = db.all<{ data: Uint8Array }>(
        "SELECT data FROM mind_updates WHERE mind_id = ? AND deleted_at IS NULL ORDER BY rowid",
        [mindId],
      );
      for (const row of existing) Y.applyUpdate(doc, row.data);
      const before = Y.encodeStateVector(doc);
      setMindModel(doc, pick);
      const update = Y.encodeStateAsUpdate(doc, before);
      const at = new Date().toISOString();
      db.run(
        "INSERT INTO mind_updates (id, mind_id, data, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)",
        [randomUUID(), mindId, update, at, at],
      );
    } finally {
      doc.destroy();
    }
  } finally {
    db.close();
  }
}

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(async (theme) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: theme } });
  }, appearance);
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

async function captureRowStill(window: Page, name: string): Promise<void> {
  if (!STILLS_DIR) return;
  await mkdir(STILLS_DIR, { recursive: true });
  const row = window.getByTestId("model-default-row-chatModel");
  await row.scrollIntoViewIfNeeded();
  const box = await row.boundingBox();
  if (!box) throw new Error("Row bounding box unavailable");
  const pad = 12;
  await window.screenshot({
    path: join(STILLS_DIR, `${name}.png`),
    clip: {
      x: Math.max(0, box.x - pad),
      y: Math.max(0, box.y - pad),
      width: box.width + pad * 2,
      height: box.height + pad * 2,
    },
  });
}

let dataDir: string;
let app: ElectronApplication | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
});

async function launch() {
  const launched = await launchApp(dataDir);
  app = launched.app;
  await setWindowSize(launched.app, launched.window, 1280, 860);
  await dismissChatSetup(launched.window);
  await acceptPlainTextKeys(launched.window);
  return launched.window;
}

async function closeApp() {
  const running = app;
  app = null;
  await running?.close();
}

async function restart() {
  await closeApp();
  return launch();
}

test("older per-Note model picks show under Checks, edits and meetings, switch with Undo in English and Chinese, and show nothing when there are none (#4902)", async () => {
  let window = await launch();

  // Create providers and three plain Notes with no per-Note picks.
  const seeded = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const openai = await bridge.saveChatProvider({
      kind: "openai",
      apiKey: "sk-test",
      modelId: "gpt-5.4-mini",
    });
    const ollama = await bridge.saveChatProvider({
      kind: "ollama",
      modelId: "qwen3.5:4b",
      keepDefault: true,
    });
    const anthropic = await bridge.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    const notes = await Promise.all([
      bridge.createMind({ title: "Older note 1" }),
      bridge.createMind({ title: "Older note 2" }),
      bridge.createMind({ title: "Older note 3" }),
    ]);
    return {
      openaiId: openai.id,
      ollamaId: ollama.id,
      anthropicId: anthropic.id,
      mindIds: notes.map((each) => each.id),
    };
  });

  // 1. With no older per-Note picks, nothing new shows under the row.
  let settings = await openSettings(window, "ai");
  await expect(settings.getByTestId("model-default-row-chatModel")).toBeVisible();
  await expect(settings.getByTestId("older-note-models")).toHaveCount(0);
  await closeSettings(window);

  // 2. Close the app and seed older picks directly in mind_updates (as an earlier version wrote).
  await closeApp();
  const oldPick: ChatModelChoice = { providerId: seeded.openaiId, modelId: "gpt-5.4-mini" };
  for (const mindId of seeded.mindIds) seedOldPick(dataDir, mindId, oldPick);

  window = await launch();
  settings = await openSettings(window, "ai");

  // English: single model line, light & dark stills, switch, Undo returns the line.
  const line = settings.getByTestId("older-note-models");
  await expect(line).toBeVisible();
  await expect(line).toContainText("3 notes still use GPT-5.4 mini.");
  const switchButton = settings.getByTestId("older-note-models-switch");
  await expect(switchButton).toHaveText("Use this model for them too");

  if (STILLS_DIR) {
    await expect(settings.getByTestId("model-default-chatModel")).toContainText(
      "Claude Haiku 5.5 · Anthropic",
    );
    await setAppearance(window, "light");
    await captureRowStill(window, "older-models-light-en");
    await setAppearance(window, "dark");
    await captureRowStill(window, "older-models-dark-en");
    await setAppearance(window, "light");
  }

  await switchButton.click();
  await expect(line).toHaveCount(0);
  const undoHere = settings.locator('[data-undo-place="settings:models"]');
  await expect(undoHere).toContainText("Switched 3 notes to Claude Haiku 5.5");
  await expect(undoHere.getByTestId("undo-action")).toHaveText("Undo");

  await undoHere.getByTestId("undo-action").click();
  await expect(line).toBeVisible();
  await expect(line).toContainText("3 notes still use GPT-5.4 mini.");

  // Simplified Chinese: line, light & dark stills, switch, Undo returns the line.
  await setLanguage(window, "zh-CN");
  await expect(line).toContainText("还有 3 篇笔记在使用 GPT-5.4 mini。");
  await expect(switchButton).toHaveText("改用上面的模型");

  if (STILLS_DIR) {
    await setAppearance(window, "light");
    await captureRowStill(window, "older-models-light-zh");
    await setAppearance(window, "dark");
    await captureRowStill(window, "older-models-dark-zh");
    await setAppearance(window, "light");
  }

  await switchButton.click();
  await expect(line).toHaveCount(0);
  await expect(undoHere).toContainText("已将 3 篇笔记改用 Claude Haiku 5.5");
  await expect(undoHere.getByTestId("undo-action")).toHaveText("撤销");

  await undoHere.getByTestId("undo-action").click();
  await expect(line).toBeVisible();
  await expect(line).toContainText("还有 3 篇笔记在使用 GPT-5.4 mini。");

  // 3. Local-to-cloud wording: seed a local Ollama pick on one Note (making several models, 1 local).
  await setLanguage(window, "en");
  await closeSettings(window);
  await closeApp();
  seedOldPick(dataDir, seeded.mindIds[0] ?? "", {
    providerId: seeded.ollamaId,
    modelId: "qwen3.5:4b",
  });
  window = await launch();
  settings = await openSettings(window, "ai");
  await expect(settings.getByTestId("older-note-models")).toContainText(
    "3 notes still use other models, 1 on this computer.",
  );
  await setLanguage(window, "zh-CN");
  await expect(settings.getByTestId("older-note-models")).toContainText(
    "还有 3 篇笔记在使用其他模型，其中 1 篇在这台电脑上。",
  );

  // Switching all three clears the line permanently after restart.
  await settings.getByTestId("older-note-models-switch").click();
  await expect(settings.getByTestId("older-note-models")).toHaveCount(0);
  await setLanguage(window, "en");
  window = await restart();
  settings = await openSettings(window, "ai");
  await expect(settings.getByTestId("model-default-row-chatModel")).toBeVisible();
  await expect(settings.getByTestId("older-note-models")).toHaveCount(0);
});
