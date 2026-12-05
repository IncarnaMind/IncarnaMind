import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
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

const STILLS = process.env.UI_FIX_STILLS_DIR;
const NO_FOCUS =
  process.env.INCARNAMIND_TEST_NO_FOCUS === "1" ? { INCARNAMIND_TEST_NO_FOCUS: "1" } : undefined;

const NOWHERE = "http://127.0.0.1:9";
const STAND_INS = { fakeChat: true, ollama: NOWHERE, decisions: NOWHERE } as const;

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
      await setWindowSize(app, window, width, height);
      await acceptPlainTextKeys(window);
      await setLanguage(window, language);
      await setAppearance(window, appearance);

      const panel = window.getByTestId("setup-panel");
      await expect(panel).toHaveAttribute("data-step", "work");
      await panel.getByTestId("setup-skip").click();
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

  test(`first-start sidebar keeps Library, labels examples without counting them, unifies Add/Link names, shows one failure status, counts search matches, and explains palette Enter vs Cmd+Enter (${tag})`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchApp(dataDir, {
      ...STAND_INS,
      examples: true,
      home: sources,
      extraEnv: NO_FOCUS,
    });
    try {
      await setWindowSize(app, window, width, height);
      await setLanguage(window, language);
      await setAppearance(window, appearance);
      await expectHomeInFront(window);

      const addLabel = language === "en" ? "Add Documents…" : "添加文档…";
      const linkLabel = language === "en" ? "Link a folder…" : "关联文件夹…";
      const exampleLabel = language === "en" ? "Example" : "示例";

      // 1.3: Home uses the single names.
      await expect(window.getByTestId("home-add-files")).toHaveText(addLabel);
      await expect(window.getByTestId("home-link-folder")).toHaveText(linkLabel);
      await still(window, `1-3-home-actions-${tag}`);

      // 1.3: Sidebar + menu uses the same Add Documents… name.
      await window.getByTestId("plus-menu").click();
      await expect(window.getByTestId("plus-add-documents")).toContainText(addLabel);
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("plus-menu-items")).toBeHidden();

      // 1.1: Library stays in the sidebar from the first start, with 0 own Documents.
      const sidebar = window.getByTestId("sidebar");
      await expect(sidebar.getByTestId("open-library")).toBeVisible();
      await expect(sidebar.getByTestId("library-row-count")).toHaveText("0");

      await sidebar.getByTestId("open-library").click();
      const library = window.getByTestId("library");
      await expect(library).toBeVisible();
      await expect(library.getByTestId("library-count")).toHaveText("0");
      const exampleRows = library.getByTestId("library-document");
      await expect(exampleRows).toHaveCount(2);
      for (let i = 0; i < 2; i++) {
        await expect(exampleRows.nth(i).getByTestId("example-chip")).toHaveText(exampleLabel);
      }
      await expect(library.getByTestId("library-section-count")).toHaveCount(0);
      await still(window, `1-1-library-first-start-${tag}`);

      // 1.3: Library Add Documents menu uses the same two names.
      await library.getByTestId("library-add-documents").click();
      await expect(window.getByTestId("library-add-files")).toContainText(addLabel);
      await expect(window.getByTestId("library-link-folder")).toContainText(linkLabel);
      await still(window, `1-3-library-add-menu-${tag}`);
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("library-add-documents-items")).toBeHidden();

      // Import 8 valid PDFs + 1 damaged PDF last so the failed row appears at the top.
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
      await expect(library.getByTestId("library-count")).toHaveText("9", { timeout: 30_000 });
      await expect(library.getByTestId("library-problem")).toBeVisible({ timeout: 30_000 });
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

      // 2.1: Failed row shows one status (what failed + what to do), no duplicate "Failed" label.
      const brokenRow = library
        .getByTestId("library-document")
        .filter({ hasText: "North quay inspection (incomplete)" });
      await expect(brokenRow.getByTestId("library-fix-reason")).toBeVisible();
      await expect(brokenRow.getByTestId("library-fix-retry")).toBeVisible();
      await expect(brokenRow.getByTestId("document-status")).toHaveCount(0);
      await still(window, `2-1-failed-doc-library-${tag}`);

      // 2.2: Search shows "2 of 9" / "9 个中的 2 个" and moves import status out of results.
      await library.getByTestId("library-search").fill("freight vans");
      await expect(library.getByTestId("library-document")).toHaveCount(2, { timeout: 15_000 });
      await expect(library.getByTestId("library-count")).toHaveText(
        language === "en" ? "2 of 9" : "9 个中的 2 个",
      );
      await expect(library.getByTestId("library-problem")).toHaveCount(0);
      await still(window, `2-2-library-search-${tag}`);
      await library.getByTestId("library-search-clear").click();
      await expect(library.getByTestId("library-count")).toHaveText("9");
      await expect(library.getByTestId("library-problem")).toBeVisible();

      // 2.3: Link folder dialog primary button is "Link folder" / "关联文件夹".
      const folder = join(sources, "October crossing papers");
      await mkdir(folder);
      await writeFile(join(folder, "Minutes.txt"), "October crossing minutes.\n");
      await interceptOpenDialog(app, folder);
      await library.getByTestId("library-add-documents").click();
      await window.getByTestId("library-link-folder").click();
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
