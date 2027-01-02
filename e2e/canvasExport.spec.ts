import { copyFile, mkdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { allItemByKey, openAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openSavedPage,
  pointAndClick,
  removeDataFolder,
  requestsMade,
  runCommand,
  useOutputLocation as setOutputLocation,
} from "./app";
import { callTool, connectCanvasAgent, inCanvas, pointInCanvas, showCanvasTab } from "./canvases";
import { pdfText } from "./pdfText";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

const FIXTURES = join(__dirname, "fixtures", "canvases");
const SAMPLES_DIR = process.env.INCARNAMIND_EXPORT_SAMPLES;

let dataDir: string;
let home: string;
let outputDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  outputDir = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(outputDir);
});

const setLanguage = (window: Page, language: "en" | "zh-CN") =>
  window.evaluate(
    (value) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: value },
      }),
    language,
  );

function pngSize(bytes: Buffer): { width: number; height: number } {
  // PNG signature (8 bytes) + IHDR length/type (8 bytes) + width (4) + height (4).
  expect(
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  ).toBe(true);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

async function exportFromCanvasMenu(
  window: Page,
  format: "html" | "pdf" | "png",
  screenshotPath?: string,
): Promise<string> {
  const dismiss = window.getByTestId("export-dismiss");
  if (await dismiss.isVisible().catch(() => false)) {
    await dismiss.click();
    await expect(window.getByTestId("export-result")).toHaveCount(0);
  }
  await pointAndClick(window, window.getByTestId("export-canvas"));
  await expect(window.getByTestId("canvas-export-menu")).toBeVisible();
  if (screenshotPath) {
    await window.screenshot({ path: screenshotPath });
  }
  await pointAndClick(window, window.getByTestId(`canvas-export-as-${format}`));
  const done = window.getByTestId("export-done");
  await expect(done).toBeVisible({ timeout: 30_000 });
  const saved = await done.getAttribute("title");
  expect(saved).toBeTruthy();
  return saved ?? "";
}

test("Canvas export: ledger web page, PDF, picture, older version, and English/Chinese menu & saved lines", async ({
  browserName: _browserName,
}, testInfo) => {
  test.setTimeout(180_000);
  const ledgerHtml = await readFile(join(FIXTURES, "ledger-01.html"), "utf8");
  const { app, window } = await launchApp(dataDir, { home, sandboxed: true });
  try {
    await dismissChatSetup(window);
    await setOutputLocation(window, outputDir);
    const agent = await connectCanvasAgent(window);

    const published = await callTool<{ canvasId: string; version: number }>(
      agent,
      "publish_canvas",
      { title: "Ledger Tool", html: ledgerHtml },
    );
    const canvasId = published.canvasId;
    const url = await showCanvasTab(window, canvasId);
    await expect
      .poll(() => inCanvas(app, url, "document.getElementById('addForm') !== null"))
      .toBe(true);

    // window.print() inside a Canvas must do nothing (dialogs stay off).
    const printAlive = await inCanvas(app, url, `(() => { window.print(); return "alive"; })()`);
    expect(printAlive).toBe("alive");

    // Enter two rows into the ledger.
    const addRow = async (amount: string, note: string) => {
      await inCanvas(
        app,
        url,
        `(() => {
          document.getElementById("amount").value = ${JSON.stringify(amount)};
          document.getElementById("note").value = ${JSON.stringify(note)};
        })()`,
      );
      const submit = await pointInCanvas(
        app,
        window,
        canvasId,
        url,
        "#addForm button[type=submit]",
      );
      await window.mouse.click(submit.x, submit.y);
      await expect
        .poll(() => inCanvas(app, url, "document.getElementById('list')?.textContent ?? ''"))
        .toContain(note);
    };
    await addRow("42.50", "Lunch Alpha");
    await addRow("128.00", "Metro Beta");

    // Verify English menu rows and check line before exporting Web page.
    await pointAndClick(window, window.getByTestId("export-canvas"));
    const menu = window.getByTestId("canvas-export-menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId("canvas-export-as-html")).toHaveText("Web page");
    await expect(menu.getByTestId("canvas-export-as-pdf")).toHaveText("PDF");
    await expect(menu.getByTestId("canvas-export-as-png")).toHaveText("Picture");
    await expect(menu.getByTestId("export-canvas-state")).toBeVisible();
    await window.screenshot({ path: testInfo.outputPath("canvas-export-menu.png") });
    if (SAMPLES_DIR) {
      await mkdir(SAMPLES_DIR, { recursive: true });
      await copyFile(
        testInfo.outputPath("canvas-export-menu.png"),
        join(SAMPLES_DIR, "canvas-export-menu.png"),
      );
    }
    await window.keyboard.press("Escape");

    // 1. Export Web page (.html): entered data note shows on Saved line.
    const htmlPath = await exportFromCanvasMenu(window, "html");
    expect(htmlPath.endsWith(".html")).toBe(true);
    await expect(window.getByTestId("export-entered-data-omitted")).toHaveText(
      "What you entered isn’t in it.",
    );

    // 2. Export PDF (.pdf): holds the two entered rows.
    const pdfPath = await exportFromCanvasMenu(window, "pdf");
    expect(pdfPath.endsWith(".pdf")).toBe(true);
    await expect(window.getByTestId("export-entered-data-omitted")).toHaveCount(0);
    const pdfBytes = await readFile(pdfPath);
    const extracted = (await pdfText(new Uint8Array(pdfBytes))).join("\n");
    expect(extracted).toContain("Lunch Alpha");
    expect(extracted).toContain("Metro Beta");

    // 3. Export Picture (.png): full page at 2x, non-blank top and bottom.
    const pageHeight = Number(
      await inCanvas(app, url, "Math.ceil(document.documentElement.scrollHeight)"),
    );
    const pngPath = await exportFromCanvasMenu(window, "png");
    expect(pngPath.endsWith(".png")).toBe(true);
    const pngBytes = await readFile(pngPath);
    const { width, height } = pngSize(pngBytes);
    expect(width).toBeGreaterThan(200);
    expect(height).toBeGreaterThanOrEqual(pageHeight * 2 - 4);

    await copyFile(htmlPath, testInfo.outputPath("Ledger Tool.html"));
    await copyFile(pdfPath, testInfo.outputPath("Ledger Tool.pdf"));
    await copyFile(pngPath, testInfo.outputPath("Ledger Tool.png"));
    if (SAMPLES_DIR) {
      await copyFile(htmlPath, join(SAMPLES_DIR, "Ledger Tool.html"));
      await copyFile(pdfPath, join(SAMPLES_DIR, "Ledger Tool.pdf"));
      await copyFile(pngPath, join(SAMPLES_DIR, "Ledger Tool.png"));
    }

    // Open the saved HTML and inspect the PNG in a plain Chromium window with network recorded.
    const page = await openSavedPage(app, htmlPath);
    try {
      // The two rows entered in IncarnaMind are NOT in the exported web page.
      await expect(page.locator("#list")).not.toContainText("Lunch Alpha");
      await expect(page.locator("#list")).not.toContainText("Metro Beta");
      // The form still works interactively.
      await page.fill("#amount", "19.90");
      await page.fill("#note", "Coffee Standalone");
      await page.click('#addForm button[type="submit"]');
      await expect(page.locator("#list")).toContainText("Coffee Standalone");
      // Zero network requests left the page (only the local file: load itself).
      const outbound = (await requestsMade(app)).filter(
        (u) => !u.startsWith("file:") && !u.startsWith("data:") && !u.startsWith("blob:"),
      );
      expect(outbound).toEqual([]);

      // Inspect the exported PNG pixels near the top and bottom: non-blank and not a tiled repeat.
      const pngDataUrl = `data:image/png;base64,${pngBytes.toString("base64")}`;
      const pixelStats = await page.evaluate(async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0);
        const bandVariance = (yStart: number, yEnd: number) => {
          const h = Math.max(1, yEnd - yStart);
          const data = ctx.getImageData(0, yStart, canvas.width, h).data;
          const colors = new Set<number>();
          for (let i = 0; i < data.length; i += 16) {
            const key = ((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0);
            colors.add(key);
            if (colors.size > 20) break;
          }
          return colors.size;
        };
        // Compare left half vs right half of the top band to detect accidental horizontal tiling.
        const halfW = Math.floor(canvas.width / 2);
        const topH = Math.min(200, canvas.height);
        const leftData = ctx.getImageData(0, 0, halfW, topH).data;
        const rightData = ctx.getImageData(halfW, 0, halfW, topH).data;
        let sameCount = 0;
        let sampleCount = 0;
        for (let i = 0; i < leftData.length; i += 64) {
          sampleCount += 1;
          if (
            leftData[i] === rightData[i] &&
            leftData[i + 1] === rightData[i + 1] &&
            leftData[i + 2] === rightData[i + 2]
          ) {
            sameCount += 1;
          }
        }
        return {
          topColors: bandVariance(0, topH),
          bottomColors: bandVariance(Math.max(0, canvas.height - 220), canvas.height),
          halfMatchRatio: sampleCount > 0 ? sameCount / sampleCount : 1,
        };
      }, pngDataUrl);
      expect(pixelStats?.topColors).toBeGreaterThan(3);
      expect(pixelStats?.bottomColors).toBeGreaterThan(3);
      expect(pixelStats?.halfMatchRatio).toBeLessThan(0.95);
    } finally {
      await page.close();
    }

    // 4. Chinese menu and Saved line.
    await setLanguage(window, "zh-CN");
    await pointAndClick(window, window.getByTestId("export-canvas"));
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId("canvas-export-as-html")).toHaveText("网页");
    await expect(menu.getByTestId("canvas-export-as-pdf")).toHaveText("PDF");
    await expect(menu.getByTestId("canvas-export-as-png")).toHaveText("图片");
    await pointAndClick(window, menu.getByTestId("canvas-export-as-html"));
    await expect(window.getByTestId("export-done")).toBeVisible({ timeout: 30_000 });
    await expect(window.getByTestId("export-entered-data-omitted")).toHaveText(
      "不含你在页面里填写的内容。",
    );
    await setLanguage(window, "en");

    // 5. Older version exports that older version (v1 after updating to v2).
    const v1Html =
      "<!doctype html><html><head><title>Ver1</title></head><body><h1>Canvas Version One</h1></body></html>";
    const v2Html =
      "<!doctype html><html><head><title>Ver2</title></head><body><h1>Canvas Version Two</h1></body></html>";
    const versioned = await callTool<{ canvasId: string }>(agent, "publish_canvas", {
      title: "Versioned Canvas",
      html: v1Html,
    });
    await callTool(agent, "update_canvas", {
      canvasId: versioned.canvasId,
      version: 1,
      title: "Versioned Canvas",
      html: v2Html,
    });
    await showCanvasTab(window, versioned.canvasId);
    // Open Versions chip and select v1.
    await pointAndClick(window, window.getByTestId("version-chip"));
    const popover = window.getByTestId("version-list-popover");
    await expect(popover).toBeVisible();
    await popover.getByTestId("version-row").last().click();
    await expect(window.getByTestId("version-readonly-view")).toBeVisible();
    await expect(window.getByTestId("version-canvas-readonly")).toBeVisible();

    const oldHtmlPath = await exportFromCanvasMenu(window, "html");
    const oldHtml = await readFile(oldHtmlPath, "utf8");
    expect(oldHtml).toContain("Canvas Version One");
    expect(oldHtml).not.toContain("Canvas Version Two");

    const oldPdfPath = await exportFromCanvasMenu(window, "pdf");
    const oldPdfText = (await pdfText(new Uint8Array(await readFile(oldPdfPath)))).join("\n");
    expect(oldPdfText).toContain("Canvas Version One");
    expect(oldPdfText).not.toContain("Canvas Version Two");

    // 6. Shortcut Cmd/Ctrl+Shift+E opens the Canvas Export menu.
    await window.getByTestId("export-dismiss").click();
    await window.keyboard.press(process.platform === "darwin" ? "Meta+Shift+E" : "Control+Shift+E");
    await expect(window.getByTestId("canvas-export-menu")).toBeVisible();
    await window.keyboard.press("Escape");

    // 7. Very tall page (> 16,384 px at 2x): close its tab, trigger Export… from All's row menu
    // while the page isn't open, verify it opens and exports a Picture cut at 16,384 px.
    const tallHtml =
      '<!doctype html><html><head><style>body{margin:0;height:9000px;background:linear-gradient(#1f2330,#4a6cf7);}</style></head><body><div style="padding:20px;color:#fff">Tall top</div></body></html>';
    const tall = await callTool<{ canvasId: string }>(agent, "publish_canvas", {
      title: "Tall Page",
      html: tallHtml,
    });
    const tallTabClose = window
      .locator(`[data-testid="canvas-tab"][data-canvas-id="${tall.canvasId}"]`)
      .locator("..")
      .getByTestId("tab-close");
    if (await tallTabClose.isVisible().catch(() => false)) {
      await tallTabClose.click();
    }
    await openAll(window);
    const tallRow = allItemByKey(window, `canvas:${tall.canvasId}`);
    await expect(tallRow).toBeVisible();
    await pointAndClick(window, tallRow, { button: "right" });
    const rowMenu = window.getByTestId("canvas-actions").filter({ visible: true });
    await pointAndClick(window, rowMenu.getByTestId("canvas.exportMenu"));
    await expect(window.getByTestId("canvas-export-menu")).toBeVisible({ timeout: 15_000 });
    await pointAndClick(window, window.getByTestId("canvas-export-as-png"));
    const tallDone = window.getByTestId("export-done");
    await expect(tallDone).toBeVisible({ timeout: 30_000 });
    const tallPngPath = (await tallDone.getAttribute("title")) ?? "";
    const tallSize = pngSize(await readFile(tallPngPath));
    expect(tallSize.height).toBe(16384);
    await expect(window.getByTestId("export-clipped")).toHaveText("Cut at 16,384 px.");

    // 8. Export via ⌘K ("Export as PDF").
    await window.getByTestId("export-dismiss").click();
    await runCommand(window, "canvas.exportAs.pdf", "Export as PDF");
    await expect(window.getByTestId("export-done")).toBeVisible({ timeout: 30_000 });
    const palettePdf = (await window.getByTestId("export-done").getAttribute("title")) ?? "";
    expect(palettePdf.endsWith(".pdf")).toBe(true);
  } finally {
    await app.close();
  }
});
