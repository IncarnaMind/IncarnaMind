import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import { allItems, allPage, documentInAll, openAll, searchAll, showAllAs } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  expectHomeInFront,
  interceptOpenDialog,
  launchApp,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { chooseMeetings } from "./firstRunSetup";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

const STILLS = process.env.UI_FIX_STILLS_DIR;
const NO_FOCUS =
  process.env.INCARNAMIND_TEST_NO_FOCUS === "1" ? { INCARNAMIND_TEST_NO_FOCUS: "1" } : undefined;

const NOWHERE = "http://127.0.0.1:9";
const STAND_INS = { ollama: NOWHERE, decisions: NOWHERE } as const;

async function still(window: Page, name: string): Promise<void> {
  if (!STILLS) return;
  await mkdir(STILLS, { recursive: true });
  await window.screenshot({ path: join(STILLS, `${name}.png`), animations: "disabled" });
}

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(
    (value) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        device: { appearance: value },
      }),
    appearance,
  );
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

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

const MATRIX = [
  { language: "en" as const, appearance: "light" as const, width: 1300, height: 780 },
  { language: "en" as const, appearance: "dark" as const, width: 900, height: 720 },
  { language: "zh-CN" as const, appearance: "light" as const, width: 1300, height: 780 },
  { language: "zh-CN" as const, appearance: "dark" as const, width: 900, height: 720 },
];

for (const { language, appearance, width, height } of MATRIX) {
  const tag = `${language === "zh-CN" ? "zh" : "en"}-${appearance}-${width}`;

  test(`first-run Meetings step frames route as a choice and hides cloud audio line until set up (${tag})`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir, {
      ...STAND_INS,
      firstRunSetup: true,
      extraEnv: NO_FOCUS,
    });
    try {
      await assertNoBuiltInChatModel(window);
      await setWindowSize(app, window, width, height);
      await acceptPlainTextKeys(window);
      await setLanguage(window, language);
      await setAppearance(window, appearance);

      const panel = window.getByTestId("setup-panel");
      await expect(panel).toHaveAttribute("data-step", "work");
      await chooseMeetings(window);
      await expect(panel).toHaveAttribute("data-step", "ai");
      await panel.getByTestId("setup-skip").click();
      await expect(panel).toHaveAttribute("data-step", "meetings");

      await expect(panel).toContainText(language === "en" ? "Choose where" : "选择在哪里");
      await expect(panel.getByTestId("setup-transcription-summary")).toHaveCount(0);
      await still(window, `1-2-meetings-choice-${tag}`);

      await panel.getByTestId("setup-transcription-key").fill("sk-fake-12345");
      await expect(panel.getByTestId("setup-transcription-summary")).toContainText(
        language === "en"
          ? "Audio goes to Soniox while you record."
          : "录音期间，音频会发送给 Soniox。",
      );
      await still(window, `1-2-meetings-key-typed-${tag}`);
    } finally {
      await app.close();
    }
  });

  test(`first-start sidebar keeps All, marks examples, unifies Add/Link names, shows one failure status, narrows by search, and explains palette Enter vs Cmd+Enter (${tag})`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchApp(dataDir, {
      ...STAND_INS,
      examples: true,
      home: sources,
      extraEnv: NO_FOCUS,
    });
    try {
      await assertNoBuiltInChatModel(window);
      await setWindowSize(app, window, width, height);
      await setLanguage(window, language);
      await setAppearance(window, appearance);
      await expectHomeInFront(window);

      const addLabel = language === "en" ? "Add Documents…" : "添加文档…";
      const linkLabel = language === "en" ? "Link a folder…" : "关联文件夹…";

      // 1.3: Home uses the single names.
      await expect(window.getByTestId("home-add-files")).toHaveText(addLabel);
      await expect(window.getByTestId("home-link-folder")).toHaveText(linkLabel);
      await still(window, `1-3-home-actions-${tag}`);

      // 1.3: Sidebar + menu uses the same Add Documents… name.
      await window.getByTestId("plus-menu").click();
      await expect(window.getByTestId("plus-add-documents")).toContainText(addLabel);
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("plus-menu-items")).toBeHidden();

      // 1.1: All is in the sidebar from the first start, the examples in it marked as examples.
      const sidebar = window.getByTestId("sidebar");
      await expect(sidebar.getByTestId("sidebar-all")).toBeVisible();
      await openAll(window);
      await showAllAs(window, "list");
      const examples = allPage(window).locator("[data-example]");
      await expect(examples.first()).toBeVisible();
      await still(window, `1-1-all-first-start-${tag}`);

      // 1.3: All's + menu uses the same two names.
      await window.getByTestId("all-add").click();
      await expect(window.getByTestId("all-add-documents")).toContainText(addLabel);
      await expect(window.getByTestId("all-link-folder")).toContainText(linkLabel);
      await still(window, `1-3-all-add-menu-${tag}`);
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("all-add-documents")).toBeHidden();

      // Import 8 valid PDFs + 1 damaged PDF.
      const files: string[] = [];
      for (let i = 1; i <= 8; i++) {
        const hasMatch = i <= 2;
        const name = hasMatch ? `Harbour freight log ${i}.pdf` : `Harbour schedule ${i}.pdf`;
        const body = hasMatch
          ? `Morning crossing report ${i}. Freight vans waited in the marked lane.`
          : `Standard timetable entry ${i} for coastal vessels.`;
        const path = join(sources, name);
        await writeFile(path, buildPdf([{ lines: [body] }]));
        files.push(path);
      }
      const broken = join(sources, "North quay inspection (incomplete).pdf");
      await writeFile(broken, "%PDF-1.4\n% truncated damaged file\n");
      files.push(broken);
      await window.getByTestId("add-documents-input").setInputFiles(files);
      await expect
        .poll(
          () =>
            window.evaluate(async () => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              const docs = await core.listDocuments();
              const settled = docs.filter((d) => d.status === "ready" || d.status === "failed");
              return settled.length;
            }),
          { timeout: 30_000 },
        )
        .toBeGreaterThanOrEqual(11);

      // 2.1: The failed file's item shows one status, what failed in its tooltip.
      const brokenItem = documentInAll(window, "North quay inspection (incomplete)");
      await expect(brokenItem).toHaveAttribute("data-status", "failed");
      await expect(brokenItem.getByTestId("document-status")).toHaveCount(1);
      await still(window, `2-1-failed-doc-all-${tag}`);

      // 2.2: Search narrows All to the names that match, and clearing it brings every item back.
      const before = await allItems(window).count();
      await searchAll(window, "freight log");
      await expect(allItems(window)).toHaveCount(2, { timeout: 15_000 });
      await still(window, `2-2-all-search-${tag}`);
      await window.getByTestId("all-search-clear").click();
      await expect(allItems(window)).toHaveCount(before);

      // 2.3: Link folder dialog primary button is "Link folder" / "关联文件夹".
      const folder = join(sources, "October crossing papers");
      await mkdir(folder);
      await writeFile(join(folder, "Minutes.txt"), "October crossing minutes.\n");
      await interceptOpenDialog(app, folder);
      await window.getByTestId("all-add").click();
      await window.getByTestId("all-link-folder").click();
      const linkDialog = window.getByTestId("link-folder-dialog");
      await expect(linkDialog).toBeVisible();
      await expect(linkDialog.getByTestId("link-folder-confirm")).toHaveText(
        language === "en" ? "Link folder" : "关联文件夹",
      );
      await still(window, `2-3-link-folder-dialog-${tag}`);
      await window.keyboard.press("Escape");
      await expect(linkDialog).toBeHidden();

      // 3.1: Command palette hints distinguish Enter (preview, replaced by next) and Cmd+Enter (keep open in a tab).
      await window.keyboard.press("ControlOrMeta+k");
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.keyboard.type("Harbour freight log 1");
      const firstResult = window.getByTestId("palette-item").first();
      await expect(firstResult).toHaveAttribute("data-kind", "document");
      const hints = window.getByTestId("palette-hints");
      await expect(hints).toContainText(
        language === "en" ? "preview (replaced by next)" : "预览（下次打开会替换）",
      );
      await expect(hints).toContainText(
        language === "en" ? "keep open in a tab" : "在标签页中保持打开",
      );
      await still(window, `3-1-palette-hints-${tag}`);
      await window.keyboard.press("Escape");
    } finally {
      await app.close();
    }
  });
}
