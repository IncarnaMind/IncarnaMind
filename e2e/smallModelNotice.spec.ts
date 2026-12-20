import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  checkCard,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
} from "./app";

/**
 * A check run on a small model on this computer carries one quiet line saying
 * its verdicts may be wrong (#680). The scripted chat model answers; a tiny
 * stand-in for Ollama reports the model's size: 4B gets the line, 30B doesn't.
 */

const TIDES = buildPdf([
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);
const SENTENCE = "Spring tides happen at new and full moon.";

const NOTICE = {
  en: "Small model: its verdicts may be wrong. A larger one is more reliable.",
  "zh-CN": "模型较小，结论可能不准，换更大的模型更可靠。",
} as const;

const COMMAND_LABEL = {
  en: "Check against Documents",
  "zh-CN": "对照文档核对",
} as const;

let dataDir: string;
let sources: string;
let stop: () => Promise<void>;
let baseUrl: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  const sizes: Record<string, string> = { "scripted-4b": "4.5B", "scripted-30b": "30B" };
  const server = createServer((request, response) => {
    const send = (body: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.url === "/api/tags") {
      send({
        models: Object.entries(sizes).map(([name, size]) => ({
          name,
          model: name,
          size: 1_000_000_000,
          digest: name,
          details: { parameter_size: size },
        })),
      });
    } else if (request.url === "/api/show") {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        const name = (JSON.parse(body) as { model?: string }).model ?? "";
        send({
          capabilities: ["completion", "tools"],
          details: { parameter_size: sizes[name] ?? "" },
          model_info: {},
        });
      });
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stop = () => new Promise<void>((resolve) => server.close(() => resolve()));
});
test.afterEach(async () => {
  await stop();
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

async function checkSelection(window: Page, modelId: string, language: "en" | "zh-CN") {
  await window.evaluate(
    async ({ model, url }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.saveChatProvider({ kind: "ollama", baseUrl: url, modelId: model });
    },
    { model: modelId, url: baseUrl },
  );
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(SENTENCE);
  const line = editor.locator(":scope > p").first();
  await expect(line).toHaveText(SENTENCE);
  await slideSelect(window, line, "Spring tides", { line, words: "full moon." });

  await pointAndClick(window, window.getByTestId("sidebar-search"));
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(COMMAND_LABEL[language]);
  const item = window.getByTestId("palette").locator('[data-key="command:check.againstDocuments"]');
  await expect(item).toContainText(COMMAND_LABEL[language]);
  await pointAndClick(window, item);
  await expect(window.getByTestId("palette")).toHaveCount(0);

  const mark = window.getByTestId("claim-mark");
  await expect(mark).toHaveCount(1);
  await expect(mark).not.toHaveAttribute("data-check", "checking");
  // Before any verdict, the card's head and line hold the sentence count while mind-health is empty (#3840).
  const card = await checkCard(window);
  await expect(card.getByTestId("check-card-top")).toBeVisible();
  return card;
}

for (const language of ["en", "zh-CN"] as const) {
  test(`Check against Documents on a 4B model says its verdicts may be wrong, and on a 30B model doesn't, in ${language}`, async () => {
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await setLanguage(window, language);

      const card = await checkSelection(window, "scripted-4b", language);
      const notice = card.getByTestId("checks-small-model");
      await expect(notice).toHaveText(NOTICE[language]);
      // Quiet: in the badge's card under its head and any rows, without covering them, and not a problem.
      const cardBox = await card.boundingBox();
      const top = await card.getByTestId("check-card-top").boundingBox();
      const rows = await card.getByTestId("mind-health").boundingBox();
      const line = await notice.boundingBox();
      if (!cardBox || !top || !line) throw new Error("The lines aren't drawn.");
      const above = rows && rows.height > 0 ? rows : top;
      const apart = line.x >= above.x + above.width - 1 || line.y >= above.y + above.height - 1;
      expect(apart).toBe(true);
      expect(line.y + line.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1);
      await expect(window.getByTestId("checks-problem")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test(`a 30B model's verdicts carry no line, in ${language}`, async () => {
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await setLanguage(window, language);

      const card = await checkSelection(window, "scripted-30b", language);
      await expect(card.getByTestId("checks-small-model")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
