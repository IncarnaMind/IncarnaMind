import { cp, readFile, realpath, symlink, writeFile } from "node:fs/promises";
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

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(async (value) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: value } });
  }, appearance);
  await expect
    .poll(() =>
      window.evaluate(
        () => document.documentElement.dataset.theme ?? document.documentElement.className,
      ),
    )
    .toContain(appearance === "dark" ? "dark" : "");
  await motionSettled(window);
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

async function prepareVault(): Promise<string> {
  const vault = join(sources, "vault");
  await cp(FIXTURE_VAULT, vault, { recursive: true });
  // Secret file outside the Linked folder + symlink inside the vault to confirm plain-text refusal.
  const secretPng = join(sources, "outside-secret.png");
  await writeFile(secretPng, await readFile(join(FIXTURE_VAULT, "diagram.png")));
  await symlink(secretPng, join(vault, "outside-symlink.png"));
  return vault;
}

test("Obsidian vault in English at 1100 px: properties, links, embeds, callouts, edge cases, and aliases", async () => {
  const vault = await prepareVault();
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1100, 820);
    await setLanguage(window, "en");

    await linkFolderFromSidebar(app, window, vault);
    await openAll(window);
    await expect(documentInAll(window, "Overview")).toBeVisible({ timeout: 20_000 });

    // Open Overview: Properties folded by default.
    await openDocumentFromAll(window, "Overview");
    const viewer = window.getByTestId("viewer-text");
    await expect(viewer).toBeVisible();

    const toggle = window.getByTestId("obsidian-properties-toggle");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveText("Properties");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(window.getByTestId("obsidian-properties-list")).toHaveCount(0);

    // Body shows clean text without brackets, comments, or front-matter-only tokens.
    await expect(viewer).toContainText(
      "Review the supplier schedule before signing the vendor order.",
    );
    await expect(viewer).not.toContainText("frontmatteronlytoken");
    await expect(viewer).not.toContainText("hiddencommenttoken");
    await expect(viewer).not.toContainText("multilinehidden");
    await expect(viewer).not.toContainText("[[");

    // Highlights and callouts render cleanly.
    await expect(viewer.locator(".obsidian-highlight")).toContainText("core milestone");
    await expect(viewer.getByTestId("obsidian-callout")).toHaveCount(2);
    await expect(viewer.getByTestId("obsidian-callout").first()).toContainText("Key Takeaway");

    // Valid image embed renders in place within text column width and window height.
    const embedImg = viewer.getByTestId("obsidian-embed-image");
    await expect(embedImg).toBeVisible();
    await expect
      .poll(() =>
        embedImg.evaluate((el) => {
          const img = el as HTMLImageElement;
          const col = img.closest(".viewer-text-page");
          const imgRect = img.getBoundingClientRect();
          const colRect = col?.getBoundingClientRect();
          return {
            loaded: img.complete && img.naturalWidth > 0,
            fitsWidth: colRect ? imgRect.width <= colRect.width + 1 : false,
            fitsHeight: imgRect.height <= globalThis.innerHeight,
          };
        }),
      )
      .toEqual({ loaded: true, fitsWidth: true, fitsHeight: true });

    // Corrupt image embed shows one-line unreadable message.
    await expect(viewer.getByTestId("obsidian-image-unreadable")).toHaveText(
      "This picture couldn’t be read.",
    );

    // Dead link and path-escape embeds render as plain text, never clickable buttons.
    await expect(
      viewer.getByTestId("obsidian-wikilink").filter({ hasText: "Missing Note" }),
    ).toHaveCount(0);
    await expect(viewer.getByTestId("obsidian-wikilink").filter({ hasText: "secret" })).toHaveCount(
      0,
    );
    await expect(
      viewer.getByTestId("obsidian-embed-link").filter({ hasText: "secret.pdf" }),
    ).toHaveCount(0);
    await expect(viewer).toContainText("Missing Note");

    await snap(window, "obsidian-en-1100-light-folded");

    // Expand Properties: plain two-column list of names and values.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const list = window.getByTestId("obsidian-properties-list");
    await expect(list).toBeVisible();
    await expect(list).toContainText("title");
    await expect(list).toContainText("Q3 Field Overview");
    await expect(list).toContainText("Field Handbook");
    await expect(list.locator('input[type="checkbox"]')).toBeChecked();

    await snap(window, "obsidian-en-1100-light-open");

    if (SCREENSHOTS) {
      await setAppearance(window, "dark");
      await snap(window, "obsidian-en-1100-dark-open");
      await setWindowSize(app, window, 1600, 960);
      await snap(window, "obsidian-en-1600-dark-open");
      await setAppearance(window, "light");
      await snap(window, "obsidian-en-1600-light-open");
      await setWindowSize(app, window, 1100, 820);
    }

    // Click PDF page embed: opens report.pdf at page 2.
    await viewer.getByTestId("obsidian-embed-link").filter({ hasText: "report.pdf" }).click();
    await expect(window.getByTestId("pdf-scroller")).toBeVisible({ timeout: 10_000 });
    await expect(window.getByTestId("pdf-page-number")).toHaveValue("2");

    // Return to Overview and click heading link [[Reference Note#Budget]]: scrolls to Budget.
    await openDocumentFromAll(window, "Overview");
    await expect(viewer).toBeVisible();
    await viewer
      .getByTestId("obsidian-wikilink")
      .filter({ hasText: "Reference Note > Budget" })
      .click();
    await expect(viewer).toContainText("Total vendor cap is $48,000 for Q3.");
    await expect.poll(() => viewer.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

    // Click renamed/missing heading link: opens Reference Note at top cleanly.
    await openDocumentFromAll(window, "Overview");
    await viewer
      .getByTestId("obsidian-wikilink")
      .filter({ hasText: "Reference Note > Renamed Heading" })
      .click();
    await expect(viewer).toContainText("Operations collects quarterly estimates");
    await expect.poll(() => viewer.evaluate((el) => el.scrollTop)).toBe(0);

    // Broken YAML note shows broken YAML verbatim and body below.
    await openDocumentFromAll(window, "Broken Front Matter");
    await expect(window.getByTestId("obsidian-properties-broken")).toContainText(
      "title: [unclosed",
    );
    await expect(viewer).toContainText("Visible paragraph after broken properties.");
    await snap(window, "obsidian-en-1100-light-broken");
    if (SCREENSHOTS) {
      await setAppearance(window, "dark");
      await snap(window, "obsidian-en-1100-dark-broken");
      await setAppearance(window, "light");
    }

    // Front-matter-only note shows Properties cleanly, never "This file is empty".
    await openDocumentFromAll(window, "Properties Only");
    await expect(window.getByTestId("obsidian-properties-toggle")).toHaveText("Properties");
    await window.getByTestId("obsidian-properties-toggle").click();
    await expect(window.getByTestId("obsidian-properties-list")).toContainText("Metadata Card");

    // Alias search in Library finds Overview without showing extra alias text in the row.
    await openAll(window);
    await searchAll(window, "Field Handbook");
    const row = documentInAll(window, "Overview");
    await expect(row).toBeVisible();
    await expect(row).not.toContainText("Field Handbook");
  } finally {
    await app.close();
  }
});

test("Obsidian vault in Chinese (zh-CN) at 1100 px: 属性, Chinese links, headings, callouts, and aliases", async () => {
  const vault = await prepareVault();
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
    await expect(viewer).toBeVisible();

    const toggle = window.getByTestId("obsidian-properties-toggle");
    await expect(toggle).toHaveText("属性");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(viewer).not.toContainText("属性密语词");
    await expect(viewer).not.toContainText("中文隐藏注释词");
    await expect(viewer).not.toContainText("[[");
    await expect(viewer.locator(".obsidian-highlight")).toContainText("重点交付物");
    await expect(viewer.getByTestId("obsidian-callout")).toContainText("实施提示");
    await expect(
      viewer.getByTestId("obsidian-wikilink").filter({ hasText: "不存在的笔记" }),
    ).toHaveCount(0);

    await snap(window, "obsidian-zh-1100-light-folded");

    await toggle.click();
    const list = window.getByTestId("obsidian-properties-list");
    await expect(list).toContainText("负责人");
    await expect(list).toContainText("林晨");
    await expect(list).toContainText("季度路线图");

    await snap(window, "obsidian-zh-1100-light-open");
    if (SCREENSHOTS) {
      await setAppearance(window, "dark");
      await snap(window, "obsidian-zh-1100-dark-open");
      await setWindowSize(app, window, 1600, 960);
      await snap(window, "obsidian-zh-1600-dark-open");
      await setAppearance(window, "light");
      await snap(window, "obsidian-zh-1600-light-open");
      await setWindowSize(app, window, 1100, 820);
    }

    // Click Chinese heading link: opens 参考资料 at 预算评估.
    await viewer.getByTestId("obsidian-wikilink").filter({ hasText: "预算说明" }).click();
    await expect(viewer).toContainText("第三季度研发预算为三十六万元。");

    // Unreadable picture message in Simplified Chinese.
    await openDocumentFromAll(window, "Overview");
    await expect(viewer.getByTestId("obsidian-image-unreadable")).toHaveText("无法读取这张图片。");

    // Chinese alias search in Library finds 项目计划 with nothing extra on the row.
    await openAll(window);
    await searchAll(window, "季度路线图");
    const row = documentInAll(window, "项目计划");
    await expect(row).toBeVisible();
    await expect(row).not.toContainText("季度路线图");
  } finally {
    await app.close();
  }
});
