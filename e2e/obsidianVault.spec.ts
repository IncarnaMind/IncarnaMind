import { cp, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { documentInAll, openAll, openDocumentFromAll, searchAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  linkFolderFromSidebar,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

const FIXTURE_VAULT = join(__dirname, "..", "tests", "fixtures", "obsidian-vault");
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function snap(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

test("Obsidian vault in English at 1100 px: link, image, folded properties, muted comment, and Citation unfolding properties", async () => {
  const vault = join(sources, "vault");
  await cp(FIXTURE_VAULT, vault, { recursive: true });
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1100, 820);
    await setLanguage(window, "en");

    await linkFolderFromSidebar(app, window, vault);
    await openAll(window);
    await expect(documentInAll(window, "Overview")).toBeVisible({ timeout: 20_000 });
    await openDocumentFromAll(window, "Overview");

    const viewer = window.getByTestId("viewer-text");
    await expect(viewer).toBeVisible();

    // Properties start folded under "Properties"; comment shows muted with its %%.
    const props = viewer.getByTestId("obsidian-properties");
    await expect(props).toBeVisible();
    await expect(props.getByTestId("obsidian-properties-toggle")).toHaveText("Properties");
    await expect(props).not.toHaveAttribute("open", "");
    await expect(viewer.getByTestId("obsidian-comment").first()).toContainText(
      "%%hiddencommenttoken%%",
    );
    await expect(viewer.getByTestId("obsidian-highlight")).toContainText("core milestone");
    const hidden = props.getByText("frontmatteronlytoken");
    await expect(hidden).toBeHidden();
    await pointAndClick(window, props.getByTestId("obsidian-properties-toggle"));
    await expect(hidden).toBeVisible();
    await pointAndClick(window, props.getByTestId("obsidian-properties-toggle"));
    await expect(hidden).toBeHidden();
    await expect(viewer).toContainText(
      "Review the supplier schedule before signing the vendor order.",
    );
    await expect(viewer).not.toContainText("[[");

    // Embedded image loads in place.
    const img = viewer.getByTestId("viewer-markdown-image").first();
    await expect(img).toBeVisible();
    await expect
      .poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    await snap(window, "obsidian-en-1100-folded");

    // Clicking a wikilink opens the linked note at its heading.
    await viewer
      .getByTestId("obsidian-wikilink")
      .filter({ hasText: "Reference Note#Budget" })
      .click();
    await expect(viewer).toContainText("Total vendor cap is $48,000 for Q3.");

    // Opening a Citation inside front matter unfolds Properties and highlights the quote.
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const docs = await bridge.listDocuments();
      const overview = docs.find((d) => d.name === "Overview");
      if (!overview) throw new Error("Overview missing");
      await bridge.changeLayout("main", {
        type: "open",
        item: { kind: "document", documentId: overview.id },
        place: { pageFrom: 1, pageTo: 1, quote: "secret_note: frontmatteronlytoken" },
        where: { in: "beside" },
        focus: true,
      });
    });
    await expect(viewer.getByTestId("obsidian-properties")).toHaveAttribute("open", "");
    await expect(viewer.locator("[data-quote-highlight]")).toContainText("frontmatteronlytoken");
    await snap(window, "obsidian-en-1100-citation-properties");

    // Alias search finds Overview.
    await openAll(window);
    await searchAll(window, "Field Handbook");
    await expect(documentInAll(window, "Overview")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("Obsidian vault in Chinese (zh-CN) at 1100 px: 属性 folded, muted comment, Chinese link, and alias", async () => {
  const vault = join(sources, "vault");
  await cp(FIXTURE_VAULT, vault, { recursive: true });
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1100, 820);
    await setLanguage(window, "zh-CN");

    await linkFolderFromSidebar(app, window, vault);
    await openAll(window);
    await expect(documentInAll(window, "项目计划")).toBeVisible({ timeout: 20_000 });
    await openDocumentFromAll(window, "项目计划");

    const viewer = window.getByTestId("viewer-text");
    const props = viewer.getByTestId("obsidian-properties");
    await expect(props.getByTestId("obsidian-properties-toggle")).toHaveText("属性");
    await expect(props).not.toHaveAttribute("open", "");
    await expect(viewer.getByTestId("obsidian-comment")).toContainText("%%中文隐藏注释词%%");
    await expect(viewer.getByTestId("obsidian-highlight")).toContainText("重点交付物");
    const hidden = props.getByText("属性密语词");
    await expect(hidden).toBeHidden();
    await pointAndClick(window, props.getByTestId("obsidian-properties-toggle"));
    await expect(hidden).toBeVisible();
    await pointAndClick(window, props.getByTestId("obsidian-properties-toggle"));
    await expect(hidden).toBeHidden();
    await snap(window, "obsidian-zh-1100-folded");

    // Clicking Chinese wikilink opens 参考资料.
    await viewer.getByTestId("obsidian-wikilink").filter({ hasText: "预算说明" }).click();
    await expect(viewer).toContainText("第三季度研发预算为三十六万元。");

    // Opening a Citation inside Chinese properties unfolds 属性.
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const docs = await bridge.listDocuments();
      const plan = docs.find((d) => d.name === "项目计划");
      if (!plan) throw new Error("项目计划 missing");
      await bridge.changeLayout("main", {
        type: "open",
        item: { kind: "document", documentId: plan.id },
        place: { pageFrom: 1, pageTo: 1, quote: "隐藏字段: 属性密语词" },
        where: { in: "beside" },
        focus: true,
      });
    });
    await expect(viewer.getByTestId("obsidian-properties")).toHaveAttribute("open", "");
    await expect(viewer.locator("[data-quote-highlight]")).toContainText("属性密语词");
    await snap(window, "obsidian-zh-1100-citation-properties");

    await openAll(window);
    await searchAll(window, "季度路线图");
    await expect(documentInAll(window, "项目计划")).toBeVisible();
  } finally {
    await app.close();
  }
});
