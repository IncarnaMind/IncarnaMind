import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * Live checking marks (`EarlyMark`) and immediate `done / total` count during a background
 * whole-Note Check (#4036). Uses the scripted own-AI stand-in with no built-in model set up.
 * Set INCARNAMIND_SCREENSHOTS to a folder to save light and dark stills in English and Chinese.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

const EN_LINES = Array.from(
  { length: 12 },
  (_, i) => `Northwind Berth ${i + 1} handled ${510 + i * 11} vessels in Q3 2026.`,
);

const ZH_LINES = Array.from(
  { length: 12 },
  (_, i) => `青港第 ${i + 1} 泊位在 2026 年第三季度接靠船只 ${510 + i * 11} 艘次。`,
);

const FAULT_INDICES = new Set([1, 2, 4]);

const TRUTH_RULES = [
  ...EN_LINES.map((line, i) => ({
    match: line,
    verdict: FAULT_INDICES.has(i) ? "contradicted" : "supported",
    sourceQuote: line,
    explanation: FAULT_INDICES.has(i)
      ? "Vessel count differs from the ledger."
      : "Matches the ledger.",
  })),
  ...ZH_LINES.map((line, i) => ({
    match: line,
    verdict: FAULT_INDICES.has(i) ? "contradicted" : "supported",
    sourceQuote: line,
    explanation: FAULT_INDICES.has(i) ? "船只数量与总账不符。" : "与总账一致。",
  })),
];

let dataDir: string;
let sources: string;
let bin: string;
let home: string;
let scenario: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  home = await createDataFolder();
  scenario = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(bin);
  await removeDataFolder(home);
  await removeDataFolder(scenario);
});

async function setAppearance(window: Page, theme: "light" | "dark"): Promise<void> {
  await window.evaluate(async (appearance) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance } });
  }, theme);
  await expect(window.locator("html")).toHaveAttribute("data-theme", theme);
  await motionSettled(window);
}

async function saveStill(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

async function pasteLines(window: Page, lines: readonly string[]): Promise<void> {
  const editor = window.getByTestId("mind-editor").last();
  await editor.click();
  await editor.evaluate((node, text) => {
    const el = node.matches(".ProseMirror")
      ? node
      : (node.querySelector<HTMLElement>(".ProseMirror") ?? (node as HTMLElement));
    el.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", text);
    el.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
    );
  }, lines.join("\n"));
  await expect(editor).toContainText(lines[0] ?? "");
  await expect(editor).toContainText(lines[lines.length - 1] ?? "");
}

test("shows checking marks and live count in English and Chinese (light and dark), and follows edits", async () => {
  test.setTimeout(180_000);
  const enDoc = join(sources, "Northwind-Berths-EN.md");
  const zhDoc = join(sources, "Northwind-Berths-ZH.md");
  await writeFile(enDoc, ["# Northwind Berths", "", ...EN_LINES].join("\n\n"));
  await writeFile(zhDoc, ["# 青港泊位运营总账", "", ...ZH_LINES].join("\n\n"));

  const stepFile = join(scenario, "step.txt");
  await writeFile(stepFile, "0");
  await writeOwnAiCheckConfig(scenario, { stepFile, truth: TRUTH_RULES });

  const claudeBin = await installOwnAiDriverShim(bin);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await connectOwnAiStandIn(window);
    await addDocuments(window, [enDoc, zhDoc]);

    // --- English Note ---
    await setLanguage(window, "en");
    await setAppearance(window, "light");
    await newMind(window);
    await pasteLines(window, EN_LINES);

    const button = noteCheck(window);
    await expect(button).toHaveAttribute("data-state", "check", { timeout: 15_000 });
    await pointAndClick(window, button);

    // Live count starts at 0 / 12 and early checking marks appear for draw 0.
    await expect(button).toContainText("0", { timeout: 20_000 });
    await expect(button).toContainText("12");
    const earlyMarks = window.getByTestId("claim-mark-early");
    await expect
      .poll(async () => earlyMarks.count(), { timeout: 20_000 })
      .toBeGreaterThanOrEqual(1);

    // Step 6 sentences so settled marks (both supported and contradicted) and 6 checking marks coexist.
    await writeFile(stepFile, "6");
    const settledMarks = window.locator('[data-testid="claim-mark"]:not([data-check="checking"])');
    await expect
      .poll(async () => settledMarks.count(), { timeout: 20_000 })
      .toBeGreaterThanOrEqual(6);
    await expect(button).toContainText("6", { timeout: 15_000 });
    await expect(button).toContainText("12");
    await expect.poll(async () => earlyMarks.count(), { timeout: 15_000 }).toBe(6);

    await saveStill(window, "check-first-mark-en-light");
    await setAppearance(window, "dark");
    await saveStill(window, "check-first-mark-en-dark");

    // Editing a settled sentence above held lines keeps all 6 checking marks intact.
    await window
      .getByTestId("mind-editor")
      .last()
      .evaluate((root, target) => {
        const paragraphs = [...root.querySelectorAll<HTMLElement>("p")];
        const match = paragraphs.find((p) => p.textContent?.includes(target));
        if (!match) return;
        const range = root.ownerDocument.createRange();
        range.selectNodeContents(match);
        range.collapse(false);
        const sel = root.ownerDocument.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }, EN_LINES[3] ?? "");
    await window.keyboard.type(" Revised.");
    await motionSettled(window);
    await expect(earlyMarks).toHaveCount(6);

    // Deleting a held sentence drops only its own checking mark while the other 5 remain.
    await window
      .getByTestId("mind-editor")
      .last()
      .evaluate((root, target) => {
        const paragraphs = [...root.querySelectorAll<HTMLElement>("p")];
        const match = paragraphs.find((p) => p.textContent?.includes(target));
        if (!match) return;
        const range = root.ownerDocument.createRange();
        range.selectNodeContents(match);
        const sel = root.ownerDocument.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }, EN_LINES[8] ?? "");
    await window.keyboard.press("Backspace");
    await expect.poll(async () => earlyMarks.count(), { timeout: 10_000 }).toBe(5);

    // Release remaining sentences and confirm all checking marks clear on finish.
    await writeFile(stepFile, "all");
    await expect.poll(async () => earlyMarks.count(), { timeout: 30_000 }).toBe(0);

    // --- Simplified Chinese Note ---
    await writeFile(stepFile, "0");
    await setLanguage(window, "zh-CN");
    await setAppearance(window, "light");
    await newMind(window);
    await pasteLines(window, ZH_LINES);

    await expect(button).toHaveAttribute("data-state", "check", { timeout: 15_000 });
    await pointAndClick(window, button);
    await expect(button).toContainText("0", { timeout: 20_000 });
    await expect(button).toContainText("12");
    await expect
      .poll(async () => earlyMarks.count(), { timeout: 20_000 })
      .toBeGreaterThanOrEqual(1);

    await writeFile(stepFile, "6");
    await expect
      .poll(async () => settledMarks.count(), { timeout: 20_000 })
      .toBeGreaterThanOrEqual(6);
    await expect(button).toContainText("6", { timeout: 15_000 });
    await expect(button).toContainText("12");
    await expect.poll(async () => earlyMarks.count(), { timeout: 15_000 }).toBe(6);

    await saveStill(window, "check-first-mark-zh-light");
    await setAppearance(window, "dark");
    await saveStill(window, "check-first-mark-zh-dark");

    await writeFile(stepFile, "all");
    await expect.poll(async () => earlyMarks.count(), { timeout: 30_000 }).toBe(0);
  } finally {
    await app.close();
  }
});
