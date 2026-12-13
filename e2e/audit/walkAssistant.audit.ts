/**
 * Retired assistant-panel and built-in-model walk audit cases split from e2e/audit/walk.audit.ts (#4256).
 */
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { writeFixtures } from "./fixtures";
import {
  allItemNamed,
  click,
  close,
  contrastScan,
  type Launched,
  launch,
  record,
  removeDir,
  sealShell,
  shot,
  tempDir,
  typeLike,
} from "./harness";

async function chooseFakeModel(window: Page) {
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveChatProvider({ kind: "ollama", modelId: "fake-model" });
  });
}

test("A4 approvals and consent", async () => {
  const dataDir = tempDir("data");
  let app: Launched | undefined;
  try {
    app = await launch(dataDir, { fakeChat: true, assistantPanel: true });
    const { window } = app;
    await sealShell(app.app);
    await chooseFakeModel(window);
    await window.evaluate(
      async ({ node, server }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const connector = await bridge.addConnector({
          name: "Tides",
          command: node,
          args: [server],
        });
        for (let tries = 0; tries < 300; tries++) {
          const found = (await bridge.listConnectors()).find((each) => each.id === connector.id);
          if (found?.state === "ready") break;
          await new Promise((done) => setTimeout(done, 100));
        }
        await bridge.revokeConsent("connectors", `connector:${connector.id}`);
      },
      {
        node: process.execPath,
        server: join(__dirname, "..", "..", "tests", "fixtures", "mcp-server.mjs"),
      },
    );
    await click(window, window.getByTestId("plus-menu"));
    await click(window, window.getByTestId("plus-new-mind"));
    await click(window, window.getByTestId("mind-editor"));
    await window.keyboard.press("ControlOrMeta+j");
    await typeLike(window, "Please book_boat from Dover", 45);
    await window.keyboard.press("Enter");
    const card = window.getByTestId("approval-card");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await window.waitForTimeout(400);
    await shot(window, "A60-approval-card");
    await contrastScan(window);
    await shot(window.getByTestId("assistant"), "A61-assistant-waiting-dot");
    await click(window, card.getByTestId("approval-allow-once"));
    const consent = window.getByTestId("consent-dialog");
    await expect(consent).toBeVisible({ timeout: 10_000 });
    await window.waitForTimeout(300);
    await shot(window, "A62-consent-dialog");
    await click(window, consent.getByTestId("consent-allow"));
    await window.waitForTimeout(3000);
    await shot(window, "A63-after-approval");

    await click(window, window.getByRole("button", { name: "Settings", exact: true }));
    await click(window, window.getByTestId("settings-nav-connectors"));
    await window.waitForTimeout(800);
    await shot(window, "A64-settings-connectors-with-one");
    await click(window, window.getByTestId("settings-nav-privacy"));
    await window.getByTestId("approvals").scrollIntoViewIfNeeded();
    await window.waitForTimeout(600);
    await shot(window, "A65-settings-approvals");
    await window.keyboard.press("Escape");
  } finally {
    if (app) await close(app);
    removeDir(dataDir);
  }
});

test("A5 offline: the chat model can't be reached", async () => {
  const dataDir = tempDir("data");
  let app: Launched | undefined;
  try {
    app = await launch(dataDir, { assistantPanel: true });
    const { window } = app;
    await sealShell(app.app);
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.saveChatProvider({
        kind: "ollama",
        modelId: "qwen3:0.6b",
        baseUrl: "http://127.0.0.1:9",
      } as never);
    });
    await click(window, window.getByTestId("plus-menu"));
    await click(window, window.getByTestId("plus-new-mind"));
    await click(window, window.getByTestId("mind-editor"));
    await window.waitForTimeout(500);
    await shot(window, "A70-model-unreachable-notice");
    await window.keyboard.press("ControlOrMeta+j");
    await typeLike(window, "What is in my documents?", 45);
    await window.keyboard.press("Enter");
    await window.waitForTimeout(6000);
    await shot(window, "A71-answer-error");
    record("walk.offline", {
      answerError: await window.getByTestId("answer-error").allTextContents(),
      readiness: await window.getByTestId("chat-readiness").allTextContents(),
    });
  } finally {
    if (app) await close(app);
    removeDir(dataDir);
  }
});

test("A6-assistant the composer @ scope picker", async () => {
  const dataDir = tempDir("data");
  const root = tempDir("fixtures");
  const fixtures = writeFixtures(root, 0);
  let app: Launched | undefined;
  try {
    app = await launch(dataDir, { examples: true, fakeChat: true, assistantPanel: true });
    const { window } = app;
    await sealShell(app.app);
    await click(
      window,
      (await allItemNamed(window, "Draft: credit committee paper")).getByTestId("all-open"),
    );
    await chooseFakeModel(window);
    await window.evaluate(async (folder) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.addLinkedFolder(folder);
    }, fixtures.formats);
    await window.keyboard.press("ControlOrMeta+j");
    await typeLike(window, "What do the reports say ", 40);
    await window.keyboard.type("@", { delay: 80 });
    await window.waitForTimeout(500);
    await shot(window, "A82-scope-picker");
    await window.keyboard.press("Escape");
  } finally {
    if (app) await close(app);
    removeDir(dataDir);
    removeDir(root);
  }
});
