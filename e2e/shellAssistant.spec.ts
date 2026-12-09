import { resolve } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  nameMind,
  newMind,
  removeDataFolder,
} from "./app";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const TIDE_SERVER = resolve(__dirname, "../tests/fixtures/mcp-server.mjs");

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

async function screenshot(page: Page, name: string, clip?: Locator): Promise<void> {
  if (!SCREENSHOTS) return;
  const path = `${SCREENSHOTS}/${name}.png`;
  if (clip) await clip.screenshot({ path });
  else await page.screenshot({ path });
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The element isn't visible.");
  return box;
}

test("an Answer that waits for the User's approval shows an amber dot on the assistant, folded too, and none on the Mind", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await connectLocalChatModel(window);
  await window.evaluate(
    async ({ node, server }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const connector = await core.addConnector({ name: "Tides", command: node, args: [server] });
      for (let tries = 0; tries < 300; tries++) {
        const found = (await core.listConnectors()).find((each) => each.id === connector.id);
        if (found?.state === "ready") return;
        await new Promise((done) => setTimeout(done, 100));
      }
      throw new Error("The Connector didn't get ready.");
    },
    { node: process.execPath, server: TIDE_SERVER },
  );

  await newMind(window);
  await nameMind(window, "Trip");
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.press("ControlOrMeta+j");
  await window.keyboard.type("Please book_boat from Dover");
  await window.keyboard.press("Enter");

  // The Answer is in the assistant, and so is its dot, by the conversation's title.
  const assistant = window.getByTestId("assistant");
  const card = assistant.getByTestId("approval-card");
  await expect(card).toBeVisible({ timeout: 15_000 });
  const dot = assistant.getByRole("img", { name: "Waiting for your approval" });
  await expect(dot).toBeVisible();
  expect((await boxOf(dot)).width).toBe(6);
  const header = await boxOf(assistant.getByTestId("assistant-header"));
  const dotBox = await boxOf(dot);
  expect(dotBox.y).toBeGreaterThanOrEqual(header.y);
  expect(dotBox.y + dotBox.height).toBeLessThanOrEqual(header.y + header.height);
  // The Mind it was asked beside has none, in the sidebar or on its tab: the Answer isn't in it.
  await expect(window.getByTestId("mind-approval")).toHaveCount(0);
  await expect(window.getByTestId("mind-tab-status")).toHaveCount(0);
  await screenshot(window, "assistant-approval", assistant);

  // Folded, the card is out of sight; the dot stays on what unfolds it.
  const fold = assistant.getByTestId("assistant-fold");
  await fold.click();
  await expect(card).toBeHidden();
  await expect(dot).toBeVisible();
  await screenshot(window, "assistant-approval-folded", assistant);
  await fold.click();

  await card.getByTestId("approval-deny").click();
  await expect(dot).toHaveCount(0);
  // The Answer goes on and then ends, as slowly as the machine is.
  await expect(assistant.getByTestId("assistant-answer").last()).toHaveAttribute(
    "data-status",
    "done",
    { timeout: 15_000 },
  );
  await app.close();
});
