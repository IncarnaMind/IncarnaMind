import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openPrivacySettings,
  removeDataFolder,
  setLanguage,
} from "./app";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("the Privacy page lists multi-use built-in chat and tagging flows, revokes one use and takes it back", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveChatProvider({
      kind: "openai-compatible",
      baseUrl: "https://llm.example.com/v1",
      modelId: "example-model",
    });
    await bridge.saveLibrarySettings({
      ...(await bridge.getLibrary()).settings,
      automatic: true,
      turnOn: true,
    });
  });

  const privacy = await openPrivacySettings(window);
  const service = privacy.getByTestId("data-service");
  await expect(service).toHaveCount(1);
  await expect(service).toContainText("llm.example.com");
  const decision = service.getByTestId("data-service-decision");
  await expect(decision).toContainText("Allowed when you chose llm.example.com, ");
  await decision.getByTestId("data-service-decision-details").click();
  await expect(privacy.getByText(/Allowed when you chose/)).toHaveCount(1);
  const chat = service.locator('[data-testid="data-flow"][data-flow-id="chat"]');
  await expect(chat).toContainText("Chat");
  await expect(chat).toContainText(
    "This note’s text, your text and earlier Questions and Answers, minus excluded text",
  );
  await expect(chat).toContainText("passages from your Documents");
  await expect(service.locator('[data-flow-id="tagging"]')).toContainText("Automatic Tags");

  const undoLine = privacy.getByTestId("consent-settings").getByTestId("undo-line-here");
  const tagging = service.locator('[data-testid="data-flow"][data-flow-id="tagging"]');
  await tagging.getByTestId("data-flow-revoke").click();
  await expect(service).toHaveAttribute("data-consent", "partly");
  await expect(chat).toHaveAttribute("data-consent", "accepted");
  await expect(tagging).toHaveAttribute("data-consent", "not-asked");
  await expect(tagging.getByTestId("data-flow-allow")).toBeFocused();
  await expect(undoLine).toContainText("Stopped allowing Automatic Tags for llm.example.com");
  await undoLine.getByTestId("undo-action").click();
  await expect(tagging).toHaveAttribute("data-consent", "accepted");
  await expect(service).toHaveAttribute("data-consent", "accepted");

  await setLanguage(window, "zh-CN");
  await expect(chat).toContainText(
    "这篇笔记的正文、你写的内容和之前的问题和回答，不含已排除的内容",
  );
  await app.close();
});

test("each use of a service has a button named for it, a service with one use has only its own, and focus stays on the last button", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await acceptPlainTextKeys(window);
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveChatProvider({
      kind: "openai-compatible",
      baseUrl: "https://llm.example.com/v1",
      modelId: "example-model",
    });
    await bridge.saveRerankSettings({ kind: "cohere", apiKey: "not-a-real-key" });
  });
  const privacy = await openPrivacySettings(window);
  const services = privacy.getByTestId("data-service");
  await expect(services).toHaveCount(2);
  const cohere = services.filter({ hasText: "Cohere" });
  await cohere.getByTestId("data-service-decision-details").click();
  await expect(cohere.getByTestId("data-flow")).toHaveCount(1);
  await expect(cohere.getByTestId("data-flow-revoke")).toHaveCount(0);
  await expect(cohere.getByTestId("data-service-revoke")).toHaveCount(1);

  const llm = services.filter({ hasText: "llm.example.com" });
  await llm.getByTestId("data-service-decision-details").click();
  await expect(llm.getByRole("button", { name: "Stop allowing Chat", exact: true })).toHaveCount(1);
  const count = await llm.getByTestId("data-flow").count();
  expect(count).toBeGreaterThan(1);
  const allowed = await llm.getByTestId("data-flow-revoke").count();
  for (let stopped = 1; stopped <= allowed; stopped++) {
    await llm.getByTestId("data-flow-revoke").first().click();
    await expect(llm.getByTestId("data-flow-revoke")).toHaveCount(allowed - stopped);
  }
  await expect(llm).toHaveAttribute("data-consent", "not-asked");
  await expect(llm.getByTestId("data-flow-revoke")).toHaveCount(0);
  await expect(llm.getByTestId("data-flow-allow")).toHaveCount(
    await llm.getByTestId("data-flow").count(),
  );
  await expect(llm.locator("button:focus")).toHaveCount(1);
  await app.close();
});
