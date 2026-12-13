import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import type { FakeScanScript } from "../src/core/documents/scan/fake";
import { buildPdf } from "../tests/helpers/pdf";
import { expectDocumentStatus } from "./all";
import {
  acceptPlainTextKeys,
  askInAssistant,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  openSteps,
  removeDataFolder,
  useLocalChatModel,
} from "./app";

/**
 * Assistant-panel / built-in engine assertions split from `e2e/scans.spec.ts` (#4256, List 2):
 * the built-in Answer's `openSteps` check-count line for an unsure scanned Citation, and the
 * built-in `calculate` tool refusing a figure read from a scan's unsure word.
 */
const SCANS = join(__dirname, "../tests/fixtures/scans");
const picture = (id: string) => readFileSync(join(SCANS, `${id}.jpg`));
const read = JSON.parse(readFileSync(join(SCANS, "read.json"), "utf8")) as FakeScanScript;
const linesOf = (id: string) =>
  (read.pages[id]?.lines ?? []).map((line) =>
    typeof line === "string" ? line : { text: line.text, quad: line.quad },
  );

const CASES = {
  en: {
    pages: ["en-clean", "en-noisy"],
    unsure: ["convenience"],
    question: "Can either party terminate for convenience?",
    checkLine: "1 can’t be checked",
  },
  "zh-CN": {
    pages: ["zh-clean", "zh-noisy"],
    unsure: ["租赁"],
    question: "押金什么时候退还？",
    checkLine: "1 处无法核对",
  },
} as const;

const FIGURES = {
  en: {
    page: "en-noisy",
    line: "Ferry passengers rose to 74,450 between June and August, against 61,200 a year earlier.",
    grow: "How much did ferry passengers grow?",
    unclear: "The scan is unclear, so I can't work that figure out",
  },
  "zh-CN": {
    page: "zh-noisy",
    line: "夏季渡轮乘客增至 74,450 人次，上年为 61,200 人次。",
    grow: "夏季渡轮乘客增长了多少？",
    unclear: "扫描件上的这个数字识别不清",
  },
} as const;

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

async function ask(window: Page, text: string) {
  await newMind(window);
  await window.getByTestId("mind-editor").click();
  return askInAssistant(window, text);
}

for (const language of ["en", "zh-CN"] as const) {
  test(`an assistant Answer's check line counts a scanned Citation with an unsure word as can't be checked (${language})`, async () => {
    const chosen = CASES[language];
    const script = join(sources, "scans.json");
    await writeFile(
      script,
      JSON.stringify({
        pages: Object.fromEntries(
          chosen.pages.map((id, index) => [
            index + 1,
            { lines: linesOf(id), unsure: [...chosen.unsure] },
          ]),
        ),
      }),
    );
    const file = join(sources, "Scan.pdf");
    await writeFile(file, buildPdf(chosen.pages.map((id) => ({ scan: picture(id) }))));
    const { app, window } = await launchApp(dataDir, {
      fakeChat: true,
      scans: script,
      assistantPanel: true,
    });
    await dismissChatSetup(window);
    await window.evaluate(async (chosenLanguage) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateSettings({ user: { language: chosenLanguage } });
    }, language);
    await useLocalChatModel(window);
    await window.getByTestId("add-documents-input").setInputFiles([file]);
    await expectDocumentStatus(window, undefined, "ready", { timeout: 20_000 });

    const answer = await ask(window, chosen.question);
    await expect(answer.getByTestId("citation")).toHaveAttribute("data-check", "cant-check");
    const steps = await openSteps(window, answer);
    await expect(steps.locator('[data-step="check"]')).toContainText(chosen.checkLine);
    await app.close();
  });

  test(`built-in calculate refuses a figure read from a scan's unsure word (${language})`, async () => {
    const chosen = FIGURES[language];
    const lines = [{ text: chosen.line }, ...linesOf(chosen.page).slice(1)];
    const script = join(sources, "scans.json");
    await writeFile(script, JSON.stringify({ pages: { 1: { lines, unsure: ["74,450"] } } }));
    const file = join(sources, "Harbour report.pdf");
    await writeFile(file, buildPdf([{ scan: picture(chosen.page) }]));
    const { app, window } = await launchApp(dataDir, {
      fakeChat: true,
      scans: script,
      assistantPanel: true,
    });
    await dismissChatSetup(window);
    await window.evaluate(async (chosenLanguage) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateSettings({ user: { language: chosenLanguage } });
    }, language);
    await acceptPlainTextKeys(window);
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-ant-test",
        modelId: "claude-haiku-5-5",
      });
    });
    await window.getByTestId("add-documents-input").setInputFiles([file]);
    await expectDocumentStatus(window, undefined, "ready", { timeout: 20_000 });

    const grew = await ask(window, chosen.grow);
    await expect(grew).toContainText(chosen.unclear);
    await expect(grew.getByTestId("answer-figures")).toHaveCount(0);
    await app.close();
  });
}
