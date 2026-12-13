import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import { documentInAll, openAll } from "./all";
import {
  acceptPlainTextKeys,
  coreOf,
  createDataFolder,
  launchApp,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

// Belongs in List 2 (#4257): split from e2e/library.spec.ts during #4256 because it tests
// built-in cloud chat model page-image consent for Library auto-organization.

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

async function infoOf(window: Page, row: Locator): Promise<Locator> {
  await row.locator("[data-row-main]").focus();
  await window.keyboard.press("ControlOrMeta+i");
  const panel = window.getByTestId("info-panel");
  await expect(panel).toBeVisible();
  return panel;
}

test("a scan with no text waits for its page images to be allowed with a cloud model, and the Info panel's button allows them", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  try {
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await (await coreOf(window)).evaluate(async (core) => {
      const provider = await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-ant-not-a-real-key",
        modelId: "claude-sonnet-5-5",
      });
      await core.createLibraryGroup({ name: "Receipts", description: "Receipts and invoices" });
      await core.saveLibrarySettings({
        classifier: {
          kind: "chat",
          choice: { providerId: provider.id, modelId: "claude-sonnet-5-5" },
        },
        automatic: true,
        turnOn: true,
      });
    });
    const scan = join(sources, "Scanned receipt.pdf");
    await writeFile(scan, buildPdf([{ image: true }]));
    await window.getByTestId("add-documents-input").setInputFiles([scan]);
    await expect
      .poll(() =>
        window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await core.listDocuments()).find((each) => each.name === "Scanned receipt")
            ?.status;
        }),
      )
      .toBe("no-text");
    await (await coreOf(window)).evaluate((core) => core.classifyDocuments());
    await openAll(window);
    const info = await infoOf(window, documentInAll(window, "Scanned receipt"));
    const organize = info.getByTestId("info-organize");
    await expect(organize).toContainText("its page images aren’t sent to Anthropic");
    const allow = info.getByTestId("info-allow-page-images");
    await expect(allow).toHaveText("Allow page images");
    await setLanguage(window, "zh-CN");
    await expect(allow).toHaveText("允许发送页面图片");
    await setLanguage(window, "en");
    await allow.click();
    await expect(allow).toHaveCount(0);
    await expect(organize).toBeFocused();
    await expect(organize).not.toContainText("aren’t sent");
    expect(
      await (await coreOf(window)).evaluate(async (core) => {
        return (await core.listDataFlows()).find((each) => each.flow.id === "scan-images")?.consent;
      }),
    ).toBe("accepted");
  } finally {
    await app.close();
  }
});
