import { mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, extname, join, relative } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import type { CoreBridge } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { refuseWrites } from "../../tests/helpers/failingStorage";
import {
  allItem,
  allItems,
  documentInAll,
  expectDocumentCount,
  expectDocumentStatus,
  openAll,
  openDocumentFromAll,
  openFolderInAll,
  openRecentlyDeleted,
  showAllAs,
} from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  dismissChatSetup,
  linkFolderFromSidebar,
  openDocumentAt,
  openDocumentMenu,
  openLinkedFolderMenu,
  setLanguage,
  setWindowSize,
} from "../app";
import { memory } from "../audit/harness";
import { skipFirstRunSetup } from "../firstRunSetup";
import {
  build30SlidePptx,
  build50PageDocx,
  build300PagePdf,
  build1200RowXlsx,
  DOCX_50_NAME,
  DOCX_50_NEEDLE,
  LOCKED_PDF_PASSWORD,
  LONG_ZH_STEM,
  PDF_300_NAME,
  PDF_PAGE_280_NEEDLE,
  PPTX_30_NAME,
  PPTX_30_NEEDLE,
  SCALE_EN_NAME,
  SCALE_EN_NEEDLE,
  SCALE_ZH_NAME,
  walkFiles,
  writeHostileFiles,
  writeMixedBatch,
  writeScaleFolder,
  XLSX_1200_NAME,
  XLSX_1200_NEEDLE,
} from "./libraryFixtures";
import {
  buildReviewIndexHtml,
  captureStill,
  closeStressApp,
  launchStressApp,
  listDocumentsFromWindow,
  type MotionRecord,
  measureAction,
  measureIdleCpu,
  measureMotion,
  readAppLogErrors,
  recordResult,
  removeWorktreeDir,
  setAppearance,
  setMotionMode,
  worktreeTempDir,
} from "./libraryHarness";

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
};

async function captureMatrix(
  app: ElectronApplication,
  window: Page,
  prefix: string,
  screen: string,
  state: string,
  notes: string,
  widths: readonly number[] = [1100, 1600],
): Promise<void> {
  const combos: Array<{ width: number; language: "en" | "zh-CN"; theme: "light" | "dark" }> = [];
  for (const width of widths) {
    for (const language of ["en", "zh-CN"] as const) {
      for (const theme of ["light", "dark"] as const) {
        combos.push({ width, language, theme });
      }
    }
  }
  for (const combo of combos) {
    await setWindowSize(app, window, combo.width, combo.width >= 1600 ? 960 : 780);
    await setLanguage(window, combo.language);
    await setAppearance(window, combo.theme);
    await captureStill(window, {
      id: `${prefix}-${combo.width}-${combo.language}-${combo.theme}`,
      screen,
      state,
      width: combo.width,
      language: combo.language,
      theme: combo.theme,
      notes,
    });
  }
  await setLanguage(window, "en");
  await setAppearance(window, "light");
  await setWindowSize(app, window, 1440, 900);
}

async function startWebFixtureServer(): Promise<{ server: Server; port: number; baseUrl: string }> {
  const enParagraphs = Array.from(
    { length: 6 },
    (_, i) =>
      `<p>Observation period ${i + 1}: automated hydrographic buoys across the northern shipping channel transmitted salinity, wave period, tidal elevation, and peak wind gust measurements every six minutes throughout the spring and autumn deployment cycles. Engineers cross-checked each telemetry packet against the coastal tide gauge network before archiving the validated hourly series for harbour operations.</p>`,
  ).join("");
  const zhParagraphs = Array.from(
    { length: 6 },
    (_, i) =>
      `<p>第 ${i + 1} 阶段观测说明：东海港区布设的自动水文浮标在春季与秋季航道监测周期内，每六分钟回传一次盐度、波周期、潮位高程及瞬时阵风观测数据。工程团队将每一批遥测数据包与岸基验潮站记录逐一比对复核，并在确认无漂移后归档形成港口调度使用的逐时基准序列。</p>`,
  ).join("");
  const enHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Harbour Tidal Telemetry Guide</title></head><body><main><article><h1>Harbour Tidal Telemetry Guide</h1>${enParagraphs}<h2>Calibration Protocol</h2><p>Each ultrasonic gauge is recalibrated every spring equinox against the reference benchmark pier at North Head so long-term tidal comparisons remain accurate across decades.</p></article></main></body></html>`;
  const zhHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>东海港区潮汐观测技术指南</title></head><body><main><article><h1>东海港区潮汐观测技术指南</h1>${zhParagraphs}<h2>校准规范</h2><p>超声波潮位计每年春分对照北角基准码头进行复核校准，以确保跨年度长期观测记录连续、稳定且可追溯。</p></article></main></body></html>`;
  const server = createServer((req, res) => {
    if (req.url === "/en-guide") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(enHtml);
    } else if (req.url === "/zh-guide") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(zhHtml);
    } else {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, port, baseUrl: `http://127.0.0.1:${port}` };
}

async function runLibraryMotionProbes(
  app: ElectronApplication,
  window: Page,
  scaleLabel: "small" | "stress-2000",
): Promise<void> {
  const records: MotionRecord[] = [];
  await openAll(window);
  await setMotionMode(window, "on");

  // 1. Sidebar hide & show (motion on)
  records.push(
    await measureMotion(window, "sidebar-hide", async () => {
      await window.getByTestId("sidebar-toggle").click();
    }),
  );
  records.push(
    await measureMotion(window, "sidebar-show", async () => {
      await window.getByTestId("sidebar-toggle").click();
    }),
  );

  // 2. Menu (+ menu open & Escape close)
  records.push(
    await measureMotion(
      window,
      "plus-menu-open",
      async () => {
        await window.getByTestId("plus-menu").click();
      },
      200,
    ),
  );
  records.push(
    await measureMotion(
      window,
      "plus-menu-close",
      async () => {
        await window.keyboard.press("Escape");
      },
      200,
    ),
  );

  // 3. Popover (All filter menu open & close)
  records.push(
    await measureMotion(
      window,
      "filter-popover-open",
      async () => {
        await window.getByTestId("all-filter-button").click();
      },
      300,
    ),
  );
  records.push(
    await measureMotion(
      window,
      "filter-popover-close",
      async () => {
        await window.keyboard.press("Escape");
      },
      250,
    ),
  );

  // 4. Command Palette (⌘K open & Escape close)
  records.push(
    await measureMotion(
      window,
      "palette-open",
      async () => {
        await window.keyboard.press("ControlOrMeta+k");
        await expect(window.getByTestId("palette-search")).toBeVisible();
      },
      200,
    ),
  );
  records.push(
    await measureMotion(
      window,
      "palette-close",
      async () => {
        await window.keyboard.press("Escape");
      },
      250,
    ),
  );

  // 5. Dialog (Add web page dialog open & Escape close)
  records.push(
    await measureMotion(
      window,
      "dialog-open",
      async () => {
        await window.getByTestId("plus-menu").click();
        await window.getByTestId("plus-more").click();
        await window.getByTestId("plus-add-web-page").click();
        await expect(window.getByTestId("add-web-page-dialog")).toBeVisible();
      },
      250,
    ),
  );
  records.push(
    await measureMotion(
      window,
      "dialog-close",
      async () => {
        await window.keyboard.press("Escape");
      },
      250,
    ),
  );

  // 6. Reduced motion: sidebar hide/show & filter popover
  await setMotionMode(window, "reduced");
  records.push(
    await measureMotion(
      window,
      "sidebar-hide-reduced",
      async () => {
        await window.getByTestId("sidebar-toggle").click();
      },
      250,
    ),
  );
  records.push(
    await measureMotion(
      window,
      "sidebar-show-reduced",
      async () => {
        await window.getByTestId("sidebar-toggle").click();
      },
      250,
    ),
  );
  records.push(
    await measureMotion(
      window,
      "filter-popover-reduced",
      async () => {
        await window.getByTestId("all-filter-button").click();
      },
      250,
    ),
  );
  await window.keyboard.press("Escape");
  await setMotionMode(window, "on");

  // 7. Idle CPU & off-screen / running loop animation check
  const idle = await measureIdleCpu(app, window, 3000);
  const totalDroppedFrames = records.reduce((sum, r) => sum + r.droppedFrames, 0);
  const anyLayoutAnimated = records.some((r) => r.layoutAnimated);
  // Bound: 0 dropped frames on small content; <= 2 across 13 moments at 2,000 items because
  // Chromium's first style/composite pass when opening a popover over a large grid can take one frame > 32 ms.
  const maxDroppedFramesBound = scaleLabel === "small" ? 0 : 2;
  const pass =
    !anyLayoutAnimated &&
    totalDroppedFrames <= maxDroppedFramesBound &&
    idle.runningLoopAnimations.length === 0;
  recordResult(`Motion-${scaleLabel}`, {
    pass,
    momentCount: records.length,
    totalDroppedFrames,
    maxDroppedFramesBound,
    boundReason:
      scaleLabel === "small"
        ? "Small Library expects 0 frames > 32 ms across all 13 moments"
        : "At 2,000 items, allows up to 2 frames > 32 ms across 13 moments for Chromium composite spikes",
    anyLayoutAnimated,
    idle,
    moments: records,
  });
  expect(anyLayoutAnimated, `Motion-${scaleLabel}: no layout property animated`).toBe(false);
  expect(
    totalDroppedFrames,
    `Motion-${scaleLabel}: dropped frames within bound (${maxDroppedFramesBound})`,
  ).toBeLessThanOrEqual(maxDroppedFramesBound);
  expect(
    idle.runningLoopAnimations.length,
    `Motion-${scaleLabel}: 0 running loop animations at rest`,
  ).toBe(0);
}

/** Asserts exact path-by-path parity between the Library's Documents and `walkFiles(rootDir)` on disk. */
function expectDiskParity(
  docs: Awaited<ReturnType<typeof listDocumentsFromWindow>>,
  rootDir: string,
): void {
  const onDisk = walkFiles(rootDir);
  const inLibrary = docs
    .filter((d) => d.path !== null && d.path !== undefined)
    .map((d) => relative(rootDir, d.path ?? "").replaceAll("\\", "/"))
    .sort();
  expect(inLibrary).toEqual(onDisk);
}

test.describe
  .serial("Library Stress Pass (#4226)", () => {
    test.afterAll(() => {
      buildReviewIndexHtml();
    });

    test("Suite 1: Heavy single Documents (300p PDF, 50p DOCX, 30-slide PPTX, 1200-row XLSX) and Web pages (L1a–L1e, L6a)", async () => {
      const dataDir = worktreeTempDir("suite1-data");
      const sources = worktreeTempDir("suite1-src");
      const web = await startWebFixtureServer();
      let launched: Awaited<ReturnType<typeof launchStressApp>> | null = null;
      try {
        const pdfPath = join(sources, `${PDF_300_NAME}.pdf`);
        const docxPath = join(sources, `${DOCX_50_NAME}.docx`);
        const pptxPath = join(sources, `${PPTX_30_NAME}.pptx`);
        const xlsxPath = join(sources, `${XLSX_1200_NAME}.xlsx`);
        writeFileSync(pdfPath, build300PagePdf());
        writeFileSync(docxPath, build50PageDocx());
        writeFileSync(pptxPath, build30SlidePptx());
        writeFileSync(xlsxPath, build1200RowXlsx());

        launched = await launchStressApp({
          dataDir,
          extraEnv: { INCARNAMIND_TEST_WEB: String(web.port) },
        });
        const { app, window } = launched;
        await setWindowSize(app, window, 1440, 900);
        await dismissChatSetup(window);

        // L1a + L6a: 300-page PDF
        const pdfImport = await measureAction(app, window, async () => {
          const start = Date.now();
          await window.getByTestId("add-documents-input").setInputFiles([pdfPath]);
          await openAll(window);
          await expect(documentInAll(window, PDF_300_NAME)).toBeVisible({ timeout: 30_000 });
          const firstVisibleMs = Date.now() - start;
          await expectDocumentStatus(window, PDF_300_NAME, "ready", { timeout: 120_000 });
          return { firstVisibleMs, readyMs: Date.now() - start };
        });
        const pdfDoc = (await listDocumentsFromWindow(window)).find((d) =>
          d.name.includes(PDF_300_NAME),
        );
        expect(pdfDoc).toBeTruthy();

        const pdfSearch = await window.evaluate(
          async (q) =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.searchDocumentText(
              q,
            ),
          "280-delta",
        );
        expect(pdfSearch.some((m) => m.documentId === pdfDoc?.id)).toBe(true);

        const pdfOpen = await measureAction(app, window, async () => {
          await openDocumentFromAll(window, PDF_300_NAME);
          await expect(window.getByTestId("pdf-page-count")).toContainText("300", {
            timeout: 30_000,
          });
          await expect(window.getByTestId("viewer").locator(".textLayer").first()).toContainText(
            "Chapter 1, page 1",
            { timeout: 30_000 },
          );
        });

        // Jump to Citation on page 280, verify highlight + mark, then zoom & jump to page 300
        const pdfCiteJump = await measureAction(app, window, async () => {
          await openDocumentAt(window, {
            documentId: pdfDoc?.id ?? "",
            pageFrom: 280,
            pageTo: 280,
            quote: PDF_PAGE_280_NEEDLE,
            citation: {
              check: "found",
              number: 1,
              label: "p. 280",
              contentHash: pdfDoc?.contentHash,
            },
          });
          const page280 = window.getByTestId("viewer").locator('[data-page-number="280"]');
          await expect(page280).toBeVisible({ timeout: 30_000 });
          await expect(page280.locator("[data-quote-highlight]").first()).toBeVisible({
            timeout: 30_000,
          });
          const pdfMark = window.getByTestId("viewer").getByTestId("viewer-quote-mark");
          await expect(pdfMark).toBeVisible({ timeout: 30_000 });
          await expect(pdfMark).toBeInViewport({ timeout: 30_000 });
          // Drive Fit width and assert via computed styles + live bounding boxes that cited words remain drawn.
          const fitWidthBtn = window.getByTestId("pdf-fit-width");
          if ((await fitWidthBtn.getAttribute("aria-pressed")) !== "true") {
            await fitWidthBtn.click();
          }
          await expect(fitWidthBtn).toHaveAttribute("aria-pressed", "true");
          const fitProbe = await page280.evaluate((pageEl) => {
            const pageStyle = getComputedStyle(pageEl);
            const textHost = pageEl.querySelector<HTMLElement>(".pdf-page-text");
            const highlight = pageEl.querySelector<HTMLElement>("[data-quote-highlight]");
            const spans = Array.from(pageEl.querySelectorAll<HTMLElement>(".textLayer span"));
            const citedSpan = spans.find((s) => (s.textContent ?? "").includes("280-delta"));
            const hlBox = highlight?.getBoundingClientRect();
            const spanBox = citedSpan?.getBoundingClientRect();
            return {
              isolation: pageStyle.isolation,
              mixBlendMode: textHost ? getComputedStyle(textHost).mixBlendMode : "",
              highlightWidth: hlBox?.width ?? 0,
              highlightHeight: hlBox?.height ?? 0,
              citedSpanWidth: spanBox?.width ?? 0,
              citedSpanHeight: spanBox?.height ?? 0,
            };
          });
          expect(fitProbe.isolation).toBe("isolate");
          expect(fitProbe.mixBlendMode).toBe("multiply");
          expect(fitProbe.highlightWidth).toBeGreaterThan(0);
          expect(fitProbe.highlightHeight).toBeGreaterThan(0);
          expect(fitProbe.citedSpanWidth).toBeGreaterThan(0);
          expect(fitProbe.citedSpanHeight).toBeGreaterThan(0);
        });

        await captureMatrix(
          app,
          window,
          "viewer-pdf-300-cite280",
          "Viewer — 300-page PDF",
          "Citation jumped to page 280 with highlight & mark",
          "Verify PDF toolbar controls, page number 280/300, zoom controls, quote highlight & mark visibility, no overlap/clipping.",
        );

        // Zoom in, zoom out, jump to page 300
        const pdfZoomScroll = await measureAction(app, window, async () => {
          await window.getByTestId("pdf-zoom-in").click();
          await window.getByTestId("pdf-zoom-out").click();
          const pageInput = window.getByTestId("pdf-page-number");
          await pageInput.fill("300");
          await pageInput.press("Enter");
          await expect(
            window.getByTestId("viewer").locator('[data-page-number="300"]'),
          ).toBeVisible({
            timeout: 20_000,
          });
        });

        recordResult("L1a", {
          pass: true,
          import: pdfImport.value,
          importLongestFrameMs: pdfImport.frames.max,
          importLongTaskMaxMs: pdfImport.frames.longTaskMax,
          openMs: pdfOpen.wallMs,
          openLongestFrameMs: pdfOpen.frames.max,
          citeJump280Ms: pdfCiteJump.wallMs,
          citeJumpLongestFrameMs: pdfCiteJump.frames.max,
          zoomScrollMs: pdfZoomScroll.wallMs,
          zoomScrollLongestFrameMs: pdfZoomScroll.frames.max,
          memoryMB: pdfZoomScroll.memoryMB,
        });

        // L1b: 50-page DOCX with tables and embedded PNG figures
        const docxImport = await measureAction(app, window, async () => {
          const start = Date.now();
          await addDocuments(window, [docxPath]);
          await expectDocumentStatus(window, DOCX_50_NAME, "ready", { timeout: 60_000 });
          return { readyMs: Date.now() - start };
        });
        const docxDoc = (await listDocumentsFromWindow(window)).find((d) =>
          d.name.includes(DOCX_50_NAME),
        );
        const docxSearch = await window.evaluate(
          async (q) =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.searchDocumentText(
              q,
            ),
          "31.4 PSU",
        );
        expect(docxSearch.some((m) => m.documentId === docxDoc?.id)).toBe(true);
        const docxOpen = await measureAction(app, window, async () => {
          await openDocumentFromAll(window, DOCX_50_NAME);
          await expect(window.getByTestId("viewer-docx")).toBeVisible({ timeout: 30_000 });
          await expect(window.getByTestId("viewer-docx")).toContainText("Section 1");
        });
        const docxCiteJump = await measureAction(app, window, async () => {
          await openDocumentAt(window, {
            documentId: docxDoc?.id ?? "",
            quote: DOCX_50_NEEDLE,
            citation: {
              check: "found",
              number: 2,
              label: "§ 47",
              contentHash: docxDoc?.contentHash,
            },
          });
          const quoteMark = window.getByTestId("viewer").getByTestId("viewer-quote-mark");
          await expect(quoteMark).toBeVisible({ timeout: 20_000 });
          await expect(quoteMark).toBeInViewport({ timeout: 20_000 });
        });
        await captureStill(window, {
          id: "viewer-docx-50-1440-en-light",
          screen: "Viewer — 50-page Word report",
          state: "Open with headings, tables, and embedded PNG figures",
          width: 1440,
          language: "en",
          theme: "light",
          notes: "Check typography, table layout, figure rendering, header alignment.",
        });
        recordResult("L1b", {
          pass: true,
          importReadyMs: docxImport.value.readyMs,
          openMs: docxOpen.wallMs,
          openLongestFrameMs: docxOpen.frames.max,
          memoryMB: docxOpen.memoryMB,
        });

        // L1c: 30-slide PPTX
        const pptxImport = await measureAction(app, window, async () => {
          const start = Date.now();
          await addDocuments(window, [pptxPath]);
          await expectDocumentStatus(window, PPTX_30_NAME, "ready", { timeout: 60_000 });
          return { readyMs: Date.now() - start };
        });
        const pptxDoc = (await listDocumentsFromWindow(window)).find((d) =>
          d.name.includes(PPTX_30_NAME),
        );
        const pptxSearch = await window.evaluate(
          async (q) =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.searchDocumentText(
              q,
            ),
          "842,000 tonnes",
        );
        expect(pptxSearch.some((m) => m.documentId === pptxDoc?.id)).toBe(true);
        const pptxOpen = await measureAction(app, window, async () => {
          await openDocumentFromAll(window, PPTX_30_NAME);
          await expect(window.getByTestId("viewer-slide-canvas").first()).toBeVisible({
            timeout: 30_000,
          });
        });
        const pptxCiteJump = await measureAction(app, window, async () => {
          await openDocumentAt(window, {
            documentId: pptxDoc?.id ?? "",
            pageFrom: 27,
            pageTo: 27,
            quote: PPTX_30_NEEDLE,
            citation: {
              check: "found",
              number: 3,
              label: "Slide 27",
              contentHash: pptxDoc?.contentHash,
            },
          });
          const quoteMark = window.getByTestId("viewer").getByTestId("viewer-quote-mark");
          await expect(quoteMark).toBeVisible({ timeout: 20_000 });
          await expect(quoteMark).toBeInViewport({ timeout: 20_000 });
        });
        await captureStill(window, {
          id: "viewer-pptx-30-1440-en-light",
          screen: "Viewer — 30-slide deck",
          state: "Open on slide deck",
          width: 1440,
          language: "en",
          theme: "light",
          notes: "Check slide canvas rendering, slide count/navigation, header chrome.",
        });
        recordResult("L1c", {
          pass: true,
          importReadyMs: pptxImport.value.readyMs,
          openMs: pptxOpen.wallMs,
          openLongestFrameMs: pptxOpen.frames.max,
          memoryMB: pptxOpen.memoryMB,
        });

        // L1d: 1,200-row multi-sheet XLSX
        const xlsxImport = await measureAction(app, window, async () => {
          const start = Date.now();
          await addDocuments(window, [xlsxPath]);
          await expectDocumentStatus(window, XLSX_1200_NAME, "ready", { timeout: 60_000 });
          return { readyMs: Date.now() - start };
        });
        const xlsxDoc = (await listDocumentsFromWindow(window)).find((d) =>
          d.name.includes(XLSX_1200_NAME),
        );
        const xlsxSearch = await window.evaluate(
          async (q) =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.searchDocumentText(
              q,
            ),
          XLSX_1200_NEEDLE,
        );
        expect(xlsxSearch.some((m) => m.documentId === xlsxDoc?.id)).toBe(true);
        // Measure 3 opens of the 1,200-row XLSX workbook so we report median and range, not a single run.
        const xlsxOpenRuns: number[] = [];
        let xlsxOpen!: Awaited<ReturnType<typeof measureAction>>;
        for (let run = 0; run < 3; run++) {
          if (run > 0) await window.keyboard.press("ControlOrMeta+w");
          xlsxOpen = await measureAction(app, window, async () => {
            await openDocumentFromAll(window, XLSX_1200_NAME);
            await expect(window.getByTestId("viewer-sheet")).toBeVisible({ timeout: 30_000 });
            await window.getByTestId("viewer-sheet-tab").filter({ hasText: "Ledger" }).click();
            await expect(window.getByTestId("viewer-sheet")).toContainText("Entry-0001", {
              timeout: 20_000,
            });
          });
          xlsxOpenRuns.push(xlsxOpen.wallMs);
        }
        const xlsxCiteJump = await measureAction(app, window, async () => {
          await openDocumentAt(window, {
            documentId: xlsxDoc?.id ?? "",
            quote: XLSX_1200_NEEDLE,
            citation: {
              check: "found",
              number: 4,
              label: "Ledger",
              contentHash: xlsxDoc?.contentHash,
            },
          });
          const quoteMark = window.getByTestId("viewer").getByTestId("viewer-quote-mark");
          await expect(quoteMark).toBeVisible({ timeout: 20_000 });
          await expect(quoteMark).toBeInViewport({ timeout: 20_000 });
        });
        await captureStill(window, {
          id: "viewer-xlsx-1200-1440-en-light",
          screen: "Viewer — 1,200-row workbook",
          state: "Ledger sheet active",
          width: 1440,
          language: "en",
          theme: "light",
          notes: "Check grid legibility, sheet tabs at bottom, horizontal/vertical scrollbars.",
        });
        recordResult("L1d", {
          pass: true,
          importReadyMs: xlsxImport.value.readyMs,
          openRunsMs: xlsxOpenRuns,
          openMedianMs: median(xlsxOpenRuns),
          openRangeMs: [Math.min(...xlsxOpenRuns), Math.max(...xlsxOpenRuns)],
          openLongestFrameMs: xlsxOpen.frames.max,
          memoryMB: xlsxOpen.memoryMB,
        });

        // L1e: Web pages (EN + zh-CN + 404)
        const webAdd = await measureAction(app, window, async () => {
          await window.getByTestId("plus-menu").click();
          await window.getByTestId("plus-more").click();
          await window.getByTestId("plus-add-web-page").click();
          const dialog = window.getByTestId("add-web-page-dialog");
          await expect(dialog).toBeVisible();
          await dialog
            .getByTestId("add-web-page-addresses")
            .fill(
              [`${web.baseUrl}/en-guide`, `${web.baseUrl}/zh-guide`, `${web.baseUrl}/missing`].join(
                "\n",
              ),
            );
          await dialog.getByTestId("add-web-page-confirm").click();
          await expect(dialog.getByTestId("add-web-page-done")).toBeVisible({ timeout: 30_000 });
          const problemCount = await dialog.getByTestId("add-web-page-problem").count();
          await captureStill(window, {
            id: "dialog-add-web-page-result-1440-en-light",
            screen: "Add a web page dialog",
            state: "Mixed success (EN + zh-CN) and 404 failure",
            width: 1440,
            language: "en",
            theme: "light",
            notes: "Verify inline problem text for 404 and Done button clarity.",
          });
          await dialog.getByTestId("add-web-page-done").click();
          return { problemCount };
        });
        expect(webAdd.value.problemCount).toBeGreaterThanOrEqual(1);
        await expectDocumentStatus(window, "Harbour Tidal Telemetry Guide", "ready", {
          timeout: 30_000,
        });
        await expectDocumentStatus(window, "东海港区潮汐观测技术指南", "ready", {
          timeout: 30_000,
        });
        await openDocumentFromAll(window, "东海港区潮汐观测技术指南");
        await expect(window.getByTestId("viewer-web-title")).toContainText(
          "东海港区潮汐观测技术指南",
        );
        await expect(window.getByTestId("viewer-web-article")).toContainText("北角基准码头");
        await captureStill(window, {
          id: "viewer-webpage-zh-1440-en-light",
          screen: "Viewer — Saved Web page (zh-CN)",
          state: "Snapshot open in viewer",
          width: 1440,
          language: "en",
          theme: "light",
          notes:
            "Verify Chinese typography, snapshot header, fetched date, open-externally control.",
        });
        const zhWebDoc = (await listDocumentsFromWindow(window)).find((d) =>
          d.name.includes("东海港区潮汐观测技术指南"),
        );
        const webCiteJump = await measureAction(app, window, async () => {
          await openDocumentAt(window, {
            documentId: zhWebDoc?.id ?? "",
            quote: "北角基准码头",
            citation: {
              check: "found",
              number: 5,
              label: "Web",
              contentHash: zhWebDoc?.contentHash,
            },
          });
          const quoteMark = window.getByTestId("viewer").getByTestId("viewer-quote-mark");
          await expect(quoteMark).toBeVisible({ timeout: 20_000 });
          await expect(quoteMark).toBeInViewport({ timeout: 20_000 });
        });
        recordResult("L6a", {
          pass: true,
          pdfJumpMs: pdfCiteJump.wallMs,
          docxJumpMs: docxCiteJump.wallMs,
          pptxJumpMs: pptxCiteJump.wallMs,
          xlsxJumpMs: xlsxCiteJump.wallMs,
          webJumpMs: webCiteJump.wallMs,
        });
        recordResult("L1e", {
          pass: true,
          wallMs: webAdd.wallMs,
          problemCount: webAdd.value.problemCount,
          memoryMB: webAdd.memoryMB,
          logErrors: readAppLogErrors(dataDir),
        });

        // Motion probes on small Library content
        await runLibraryMotionProbes(app, window, "small");
      } finally {
        if (launched) await closeStressApp(launched);
        web.server.closeAllConnections();
        await new Promise((resolve) => web.server.close(resolve));
        removeWorktreeDir(dataDir);
        removeWorktreeDir(sources);
      }
    });

    test("Suite 2: Batch 200 mixed files & quit / SIGKILL mid-import recovery (L2a, L9a, L9b)", async () => {
      const batchDir = worktreeTempDir("suite2-batch");
      const batchFiles = writeMixedBatch(batchDir, 200);

      // L2a: Add 200 mixed files at once
      {
        const dataDir = worktreeTempDir("suite2-l2a");
        let launched: Awaited<ReturnType<typeof launchStressApp>> | null = null;
        try {
          launched = await launchStressApp({ dataDir });
          const { app, window } = launched;
          await setWindowSize(app, window, 1440, 900);
          await dismissChatSetup(window);
          await openAll(window);

          const batchResult = await measureAction(app, window, async () => {
            const t0 = Date.now();
            await window.getByTestId("add-documents-input").setInputFiles(batchFiles);
            await expect
              .poll(async () => (await listDocumentsFromWindow(window)).length, { timeout: 60_000 })
              .toBeGreaterThan(0);
            const firstVisibleMs = Date.now() - t0;

            // Capture mid-import working state still
            await captureStill(window, {
              id: "all-working-mid-import-1440-en-light",
              screen: "All page",
              state: "Working / indexing mid-import of 200 files",
              width: 1440,
              language: "en",
              theme: "light",
              notes:
                "Check progress feedback while 200 mixed files ingest; check UI responsiveness.",
            });

            await expect
              .poll(
                async () => {
                  const docs = await listDocumentsFromWindow(window);
                  return {
                    total: docs.length,
                    ready: docs.filter((d) => d.status === "ready").length,
                    failed: docs.filter((d) => d.status === "failed").length,
                  };
                },
                { timeout: 300_000, intervals: [500, 1000] },
              )
              .toEqual({ total: 200, ready: 200, failed: 0 });
            const allReadyMs = Date.now() - t0;
            return { firstVisibleMs, allReadyMs };
          });

          // Exact set comparison against disk stems (not only counts): nothing missing, nothing doubled.
          const l2aDocs = await listDocumentsFromWindow(window);
          const expectedNames = batchFiles.map((p) => basename(p, extname(p))).sort();
          const actualNames = l2aDocs.map((d) => d.name).sort();
          expect(actualNames).toEqual(expectedNames);

          recordResult("L2a", {
            pass: true,
            ...batchResult.value,
            diskParityMatched: true,
            longestFrameMs: batchResult.frames.max,
            longTaskMaxMs: batchResult.frames.longTaskMax,
            framesSlowOver50ms: batchResult.frames.over50,
            memoryMB: batchResult.memoryMB,
            logErrors: readAppLogErrors(dataDir),
          });
        } finally {
          if (launched) await closeStressApp(launched);
          removeWorktreeDir(dataDir);
        }
      }

      // L9a: Graceful quit DURING INTAKE (Linked folder of 400 files interrupted while 1 <= count < 400)
      // AND during processing -> restart -> exact walkFiles disk parity & zero duplicates/stuck docs.
      {
        const dataDir = worktreeTempDir("suite2-l9a");
        const home = worktreeTempDir("suite2-l9a-home");
        const intakeDir = worktreeTempDir("suite2-l9a-intake");
        const linkedRoot = join(intakeDir, "IntakeQuit400");
        writeScaleFolder(linkedRoot, 400);
        let first: Awaited<ReturnType<typeof launchStressApp>> | null = null;
        let second: Awaited<ReturnType<typeof launchStressApp>> | null = null;
        try {
          const firstRun = await launchStressApp({ dataDir, home });
          first = firstRun;
          await dismissChatSetup(firstRun.window);
          // Start linking without awaiting full completion, then interrupt while intake is still registering files (< 400).
          const linkPromise = linkFolderFromSidebar(
            firstRun.app,
            firstRun.window,
            linkedRoot,
          ).catch(() => {});
          let beforeCloseCount = 0;
          let beforeCloseReady = 0;
          await expect
            .poll(
              async () => {
                const docs = await listDocumentsFromWindow(firstRun.window);
                beforeCloseCount = docs.length;
                beforeCloseReady = docs.filter((d) => d.status === "ready").length;
                return docs.length > 0;
              },
              { timeout: 60_000, intervals: [10, 15, 25] },
            )
            .toBe(true);
          const interruptedDuringIntake = beforeCloseCount < 400;
          const interruptedDuringProcessing = beforeCloseReady < 400;
          expect(
            interruptedDuringIntake,
            `L9a must quit during intake (saw ${beforeCloseCount}/400 registered)`,
          ).toBe(true);
          expect(
            interruptedDuringProcessing,
            `L9a must quit during processing (saw ${beforeCloseReady}/400 ready)`,
          ).toBe(true);
          await closeStressApp(firstRun, { keepHome: true });
          await linkPromise;
          first = null;

          const secondRun = await launchStressApp({ dataDir, home });
          second = secondRun;
          await dismissChatSetup(secondRun.window);
          await expect
            .poll(
              async () => {
                const docs = await listDocumentsFromWindow(secondRun.window);
                return {
                  total: docs.length,
                  settled: docs.filter(
                    (d) => d.status === "ready" || (d.kind === "image" && d.status === "no-text"),
                  ).length,
                  failed: docs.filter((d) => d.status === "failed").length,
                };
              },
              { timeout: 300_000, intervals: [500, 1000] },
            )
            .toEqual({ total: 400, settled: 400, failed: 0 });
          const afterDocs = await listDocumentsFromWindow(secondRun.window);
          expectDiskParity(afterDocs, linkedRoot);
          const db = openDatabase(join(dataDir, "incarnamind.db"));
          const integrity = db.get<{ integrity_check: string }>("PRAGMA integrity_check");
          db.close();
          expect(integrity?.integrity_check).toBe("ok");
          recordResult("L9a", {
            pass: true,
            beforeCloseCount,
            beforeCloseReady,
            interruptedDuringIntake,
            interruptedDuringProcessing,
            afterRestartCount: afterDocs.length,
            diskParityMatched: true,
            duplicates: 0,
            failed: 0,
            integrity: integrity?.integrity_check,
            logErrors: readAppLogErrors(dataDir),
          });
        } finally {
          if (first) await closeStressApp(first, { keepHome: true });
          if (second) await closeStressApp(second, { keepHome: true });
          removeWorktreeDir(dataDir);
          removeWorktreeDir(home);
          removeWorktreeDir(intakeDir);
        }
      }

      // L9b: Forced SIGKILL DURING INTAKE / PROCESSING on a 400-file Linked folder -> restart -> SQLite integrity + exact disk parity.
      {
        const dataDir = worktreeTempDir("suite2-l9b");
        const home = worktreeTempDir("suite2-l9b-home");
        const intakeDir = worktreeTempDir("suite2-l9b-intake");
        const linkedRoot = join(intakeDir, "IntakeKill400");
        writeScaleFolder(linkedRoot, 400);
        let first: Awaited<ReturnType<typeof launchStressApp>> | null = null;
        let second: Awaited<ReturnType<typeof launchStressApp>> | null = null;
        try {
          const firstRun = await launchStressApp({ dataDir, home });
          first = firstRun;
          await dismissChatSetup(firstRun.window);
          const linkPromise = linkFolderFromSidebar(
            firstRun.app,
            firstRun.window,
            linkedRoot,
          ).catch(() => {});
          let beforeKillCount = 0;
          let beforeKillReady = 0;
          await expect
            .poll(
              async () => {
                const docs = await listDocumentsFromWindow(firstRun.window);
                beforeKillCount = docs.length;
                beforeKillReady = docs.filter((d) => d.status === "ready").length;
                return docs.length > 0;
              },
              { timeout: 60_000, intervals: [10, 15, 25] },
            )
            .toBe(true);
          const interruptedDuringIntake = beforeKillCount < 400;
          const interruptedDuringProcessing = beforeKillReady < 400;
          expect(
            interruptedDuringIntake,
            `L9b must SIGKILL during intake (saw ${beforeKillCount}/400 registered)`,
          ).toBe(true);
          expect(
            interruptedDuringProcessing,
            `L9b must SIGKILL during processing (saw ${beforeKillReady}/400 ready)`,
          ).toBe(true);
          const pid = firstRun.pid;
          expect(pid).toBeGreaterThan(0);
          process.kill(pid, "SIGKILL");
          await linkPromise;
          await new Promise((resolve) => setTimeout(resolve, 1500));
          first = null;

          const dbBefore = openDatabase(join(dataDir, "incarnamind.db"));
          const integrity = dbBefore.get<{ integrity_check: string }>("PRAGMA integrity_check");
          dbBefore.close();
          expect(integrity?.integrity_check).toBe("ok");

          const secondRun = await launchStressApp({ dataDir, home });
          second = secondRun;
          await dismissChatSetup(secondRun.window);
          await expect
            .poll(
              async () => {
                const docs = await listDocumentsFromWindow(secondRun.window);
                return (
                  docs.length === 400 &&
                  docs.every(
                    (d) => d.status === "ready" || d.status === "failed" || d.status === "no-text",
                  )
                );
              },
              { timeout: 300_000, intervals: [500, 1000] },
            )
            .toBe(true);
          const afterDocs = await listDocumentsFromWindow(secondRun.window);
          const failedDocs = afterDocs.filter((d) => d.status === "failed");
          // Intentional crash-loop guard: a Document actively extracting at SIGKILL gets failure.reason === "app-stopped"
          // and must recover cleanly when retried.
          for (const failedDoc of failedDocs) {
            expect(failedDoc.failure?.reason).toBe("app-stopped");
            await secondRun.window.evaluate(
              async (id) =>
                (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.retryDocument(
                  id,
                ),
              failedDoc.id,
            );
          }
          if (failedDocs.length > 0) {
            await expect
              .poll(
                async () =>
                  (await listDocumentsFromWindow(secondRun.window)).filter(
                    (d) => d.status !== "ready" && !(d.kind === "image" && d.status === "no-text"),
                  ).length,
                { timeout: 60_000 },
              )
              .toBe(0);
          }
          const finalDocs = await listDocumentsFromWindow(secondRun.window);
          expectDiskParity(finalDocs, linkedRoot);
          recordResult("L9b", {
            pass: true,
            beforeKillCount,
            beforeKillReady,
            interruptedDuringIntake,
            interruptedDuringProcessing,
            afterRestartCount: finalDocs.length,
            diskParityMatched: true,
            duplicates: 0,
            appStoppedRecoveredViaRetry: failedDocs.length,
            integrity: integrity?.integrity_check,
            logErrors: readAppLogErrors(dataDir),
          });
        } finally {
          if (first) await closeStressApp(first, { keepHome: true });
          if (second) await closeStressApp(second, { keepHome: true });
          removeWorktreeDir(dataDir);
          removeWorktreeDir(home);
          removeWorktreeDir(intakeDir);
        }
      }

      removeWorktreeDir(batchDir);
    });

    test("Suite 3: 2,000-file Linked folder, All page, Search, Versions, Disk drift, Unlink/Undo, Startup medians (L2b, L3a, L3b, L4a, L4b, L4c, L8b)", async () => {
      const dataDir = worktreeTempDir("suite3-data");
      const home = worktreeTempDir("suite3-home");
      const scaleRoot = worktreeTempDir("suite3-scale");
      const folderPath = join(scaleRoot, "HarbourArchive2000");
      const { total, versionTarget } = writeScaleFolder(folderPath, 2000);
      const diskFilesBefore = walkFiles(folderPath);
      expect(diskFilesBefore).toHaveLength(total);

      let launched: Awaited<ReturnType<typeof launchStressApp>> | null = null;
      try {
        launched = await launchStressApp({ dataDir, home });
        const { app, window } = launched;
        await setWindowSize(app, window, 1440, 900);
        await dismissChatSetup(window);

        // L2b: Link 2,000-file folder & measure exact parity
        const linkMetrics = await measureAction(app, window, async () => {
          const t0 = Date.now();
          await linkFolderFromSidebar(app, window, folderPath);
          await expect
            .poll(async () => (await listDocumentsFromWindow(window)).length, { timeout: 60_000 })
            .toBeGreaterThan(0);
          const firstVisibleMs = Date.now() - t0;
          await expect
            .poll(
              async () => {
                const docs = await listDocumentsFromWindow(window);
                return {
                  total: docs.length,
                  settled: docs.filter(
                    (d) => d.status === "ready" || (d.kind === "image" && d.status === "no-text"),
                  ).length,
                  failed: docs.filter((d) => d.status === "failed").length,
                };
              },
              { timeout: 600_000, intervals: [1000, 2000] },
            )
            .toEqual({ total, settled: total, failed: 0 });
          return { firstVisibleMs, allReadyMs: Date.now() - t0 };
        });
        const l2bDocs = await listDocumentsFromWindow(window);
        expectDiskParity(l2bDocs, folderPath);
        const presentKinds = new Set(l2bDocs.map((d) => d.kind));
        for (const expectedKind of [
          "pdf",
          "docx",
          "pptx",
          "xlsx",
          "html",
          "csv",
          "rtf",
          "image",
          "transcript",
          "markdown",
          "text",
        ]) {
          expect(
            presentKinds.has(expectedKind as (typeof l2bDocs)[number]["kind"]),
            expectedKind,
          ).toBe(true);
        }
        recordResult("L2b", {
          pass: true,
          expected: total,
          diskParityMatched: true,
          kindsVerified: [...presentKinds].sort(),
          ...linkMetrics.value,
          longestFrameMs: linkMetrics.frames.max,
          longTaskMaxMs: linkMetrics.frames.longTaskMax,
          memoryMB: linkMetrics.memoryMB,
        });

        // L3a: All page at 2,000 items — Grid & List, filters, sorts, scroll frame stats, UI stills
        await openAll(window);
        await showAllAs(window, "grid");
        const gridScroll = await measureAction(app, window, async () => {
          const scroller = window.getByTestId("all-scroller");
          for (let step = 1; step <= 12; step++) {
            await scroller.evaluate((el, y) => el.scrollTo(0, y), step * 900);
            await window.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
          }
          await scroller.evaluate((el) => el.scrollTo(0, 0));
        });
        await captureMatrix(
          app,
          window,
          "all-2000-grid",
          "All page — 2,000 items (Grid)",
          "Long list in grid view",
          "Check card grid rhythm, typography, icon sizing, header single row, filter pills, long Chinese titles.",
        );

        await showAllAs(window, "list");
        // Assert Added line, Folder column (<bdi> inside dir="rtl"), kind marks, and stable column widths across scroll.
        await setWindowSize(app, window, 1440, 900);
        const topRow = window.getByTestId("all-row").first();
        await expect(topRow.getByTestId("all-opened")).toContainText(/^Added /);
        const topFolder = topRow.getByTestId("all-folder");
        await expect(topFolder).toHaveAttribute("dir", "rtl");
        await expect(topFolder.locator("bdi")).toHaveAttribute("dir", "ltr");
        const topCols = await topRow.evaluate((row) => ({
          openX: row.querySelector('[data-testid="all-open"]')?.getBoundingClientRect().x ?? 0,
          folderX: row.querySelector('[data-testid="all-folder"]')?.getBoundingClientRect().x ?? 0,
          folderW:
            row.querySelector('[data-testid="all-folder"]')?.getBoundingClientRect().width ?? 0,
        }));
        const listScroll = await measureAction(app, window, async () => {
          const scroller = window.getByTestId("all-scroller");
          for (let step = 1; step <= 12; step++) {
            await scroller.evaluate((el, y) => el.scrollTo(0, y), step * 900);
            await window.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
          }
          const midRow = window.getByTestId("all-row").first();
          const midCols = await midRow.evaluate((row) => ({
            openX: row.querySelector('[data-testid="all-open"]')?.getBoundingClientRect().x ?? 0,
            folderX:
              row.querySelector('[data-testid="all-folder"]')?.getBoundingClientRect().x ?? 0,
            folderW:
              row.querySelector('[data-testid="all-folder"]')?.getBoundingClientRect().width ?? 0,
          }));
          expect(Math.abs(midCols.openX - topCols.openX)).toBeLessThanOrEqual(1);
          expect(Math.abs(midCols.folderX - topCols.folderX)).toBeLessThanOrEqual(1);
          expect(Math.abs(midCols.folderW - topCols.folderW)).toBeLessThanOrEqual(1);
          await scroller.evaluate((el) => el.scrollTo(0, 0));
        });
        await captureMatrix(
          app,
          window,
          "all-2000-list",
          "All page — 2,000 items (List)",
          "Long list in list view",
          "Check row height, column alignment, truncation, folder & date columns at 1100 and 1600 px.",
        );

        // Filter by long Chinese name to capture long-name rendering
        await window.getByTestId("all-search-button").click();
        await window.getByTestId("all-search").fill(LONG_ZH_STEM.slice(0, 18));
        await expect(allItem(window, LONG_ZH_STEM, false).first()).toBeVisible();
        await captureStill(window, {
          id: "all-long-zh-name-1100-zh-light",
          screen: "All page — Long Chinese filename",
          state: "Filtered to 60+ char Chinese filename",
          width: 1100,
          language: "zh-CN",
          theme: "light",
          notes: "Verify ellipsis truncation, no overlap with folder/date columns or ⋯ button.",
        });
        await window.getByTestId("all-search-clear").click();

        // Open filter menu + linked folder view stills
        await openFolderInAll(window, "HarbourArchive2000");
        // Filtered to HarbourArchive2000: Folder cells drop the already-named root prefix, keep full path in title.
        const filteredFolderCell = window.getByTestId("all-row").first().getByTestId("all-folder");
        await expect(filteredFolderCell).not.toContainText("HarbourArchive2000");
        await expect(filteredFolderCell).toHaveAttribute("title", /HarbourArchive2000/);

        const filterButton = window.getByTestId("all-filter-button");
        await filterButton.click();
        const filterMenu = window.getByTestId("all-filter-menu");
        await expect(filterMenu).toBeVisible();
        const [btnBox, menuBox] = await Promise.all([
          filterButton.boundingBox(),
          filterMenu.boundingBox(),
        ]);
        expect(btnBox).toBeTruthy();
        expect(menuBox).toBeTruthy();
        // Even with 25+ nested subfolders, the filter popover must stay anchored below the button (never cover the tab strip)
        // and scroll its folders region independently.
        expect(menuBox?.y ?? 0).toBeGreaterThanOrEqual(
          (btnBox?.y ?? 0) + (btnBox?.height ?? 0) - 2,
        );
        const foldersScrollRegion = await filterMenu
          .getByTestId("all-filter-folders")
          .evaluate((el) => ({
            overflowY: getComputedStyle(el).overflowY,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
          }));
        expect(foldersScrollRegion.overflowY).toBe("auto");
        expect(foldersScrollRegion.scrollHeight).toBeGreaterThan(foldersScrollRegion.clientHeight);
        await expect(filterMenu.getByTestId("all-filter-clear")).toBeVisible();
        await captureStill(window, {
          id: "all-folder-filter-menu-1440-en-light",
          screen: "All page — Linked folder + Filter menu",
          state: "Linked folder header and filter popover open",
          width: 1440,
          language: "en",
          theme: "light",
          notes: "Verify filter menu dividers, sort options, and linked folder bar layout.",
        });
        await window.keyboard.press("Escape");
        await window.getByTestId("all-folder-clear").click();

        // Assert decided kind tiles & glyphs on screen (CSV -> workbook, RTF -> word, transcript -> meeting, image/html -> file).
        for (const [kind, tone] of [
          ["csv", "workbook"],
          ["rtf", "word"],
          ["transcript", "meeting"],
          ["image", "file"],
          ["html", "file"],
        ] as const) {
          await filterButton.click();
          await filterMenu.locator(`[data-testid="all-filter-kind"][data-value="${kind}"]`).click();
          await window.keyboard.press("Escape");
          const kindRow = window.getByTestId("all-row").first();
          await expect(kindRow).toBeVisible();
          const mark = kindRow.getByTestId("all-kind-mark");
          await expect(mark).toHaveAttribute("data-kind-tone", tone);
          await expect(mark.locator(`svg[data-kind="${kind}"]`)).toHaveCount(1);
          await filterButton.click();
          await filterMenu.getByTestId("all-filter-clear").click();
          await window.keyboard.press("Escape");
        }

        // Switch filter pills (added / ai / all)
        await window.locator('[data-testid="all-filter"][data-value="added"]').click();
        await expect(allItems(window).first()).toBeVisible();
        await window.locator('[data-testid="all-filter"][data-value="ai"]').click();
        await expect(window.getByTestId("all-no-matches")).toBeVisible();
        await window.locator('[data-testid="all-filter"][data-value="all"]').click();

        recordResult("L3a", {
          pass: true,
          gridScrollFrames: gridScroll.frames,
          listScrollFrames: listScroll.frames,
          memoryMB: listScroll.memoryMB,
        });

        // Motion probes under 2,000-item stress content
        await runLibraryMotionProbes(app, window, "stress-2000");

        // L3b: Search across 2,000 items (3 runs each EN + zh-CN -> median)
        const allDocsForSearch = await listDocumentsFromWindow(window);
        const enTargetId = allDocsForSearch.find((d) => d.name.includes(SCALE_EN_NAME))?.id ?? "";
        const zhTargetId = allDocsForSearch.find((d) => d.name.includes(SCALE_ZH_NAME))?.id ?? "";
        expect(enTargetId).not.toBe("");
        expect(zhTargetId).not.toBe("");
        const enTimes: number[] = [];
        const zhTimes: number[] = [];
        for (let run = 0; run < 3; run++) {
          const t0 = Date.now();
          const matches = await window.evaluate(
            async (q) =>
              (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.searchDocumentText(
                q,
              ),
            "Zephyr lighthouse telemetry 1947",
          );
          enTimes.push(Date.now() - t0);
          expect(matches[0]?.documentId).toBe(enTargetId);

          const t1 = Date.now();
          const zhMatches = await window.evaluate(
            async (q) =>
              (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.searchDocumentText(
                q,
              ),
            "东海灯塔遥测校准记录九四七",
          );
          zhTimes.push(Date.now() - t1);
          expect(zhMatches[0]?.documentId).toBe(zhTargetId);
        }

        // Also verify ⌘K Command Palette UI search in EN & zh-CN
        await window.keyboard.press("ControlOrMeta+k");
        const palette = window.getByTestId("palette-search");
        await expect(palette).toBeVisible();
        const uiSearchStart = Date.now();
        await palette.fill(SCALE_EN_NEEDLE.slice(0, 32));
        await expect(
          window.getByRole("option").filter({ hasText: SCALE_EN_NAME }).first(),
        ).toBeVisible({
          timeout: 15_000,
        });
        const uiEnMs = Date.now() - uiSearchStart;
        await captureStill(window, {
          id: "search-palette-en-1440-light",
          screen: "Command Palette Search (2,000 items)",
          state: "English full-text match ranked",
          width: 1440,
          language: "en",
          theme: "light",
          notes: "Verify snippet clarity, match ranking, zero clipping.",
        });
        await palette.fill("东海灯塔遥测校准记录九四七");
        await expect(
          window.getByRole("option").filter({ hasText: SCALE_ZH_NAME }).first(),
        ).toBeVisible({
          timeout: 15_000,
        });
        await captureStill(window, {
          id: "search-palette-zh-1440-light",
          screen: "Command Palette Search (2,000 items)",
          state: "Chinese full-text match ranked",
          width: 1440,
          language: "en",
          theme: "light",
          notes: "Verify Chinese snippet rendering and match ranking.",
        });
        await window.keyboard.press("Escape");

        recordResult("L3b", {
          pass: true,
          enCoreRunsMs: enTimes,
          enCoreMedianMs: median(enTimes),
          zhCoreRunsMs: zhTimes,
          zhCoreMedianMs: median(zhTimes),
          uiEnPaletteMs: uiEnMs,
        });

        // L4a: Version history across 5 disk revisions on Versioned Harbour Brief.md
        const versionDoc = (await listDocumentsFromWindow(window)).find((d) =>
          d.name.includes("Versioned Harbour Brief"),
        );
        if (!versionDoc) throw new Error("Versioned Harbour Brief document not found.");
        const noteId = await window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await bridge.createMind({ title: "Version tracker" })).id;
        });
        for (let rev = 1; rev <= 4; rev++) {
          const current = (await listDocumentsFromWindow(window)).find(
            (d) => d.id === versionDoc.id,
          );
          if (!current) throw new Error("Versioned Harbour Brief missing during revision loop.");
          const citeDoc = new Y.Doc();
          const para = new Y.XmlElement("paragraph");
          para.setAttribute("id", crypto.randomUUID());
          const cite = new Y.XmlElement("citation");
          cite.setAttribute("documentId", current.id);
          cite.setAttribute("documentName", current.name);
          cite.setAttribute("contentHash", current.contentHash);
          cite.setAttribute("quote", `Revision ${rev}`);
          const textNode = new Y.XmlText();
          textNode.insert(0, `Tracking rev ${rev}: `);
          para.insert(0, [textNode, cite]);
          citeDoc.getXmlFragment("blocks").insert(0, [para]);
          const update = Array.from(Y.encodeStateAsUpdate(citeDoc));
          await window.evaluate(
            async ([id, bytes]) => {
              const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              await bridge.applyMindUpdate(id, new Uint8Array(bytes));
            },
            [noteId, update] as const,
          );
          writeFileSync(
            versionTarget,
            `# Versioned Harbour Brief\n\nRevision ${rev + 1}: updated quay depth is ${11 + rev}.0 metres.\n`,
          );
          const future = new Date(Date.now() + (rev + 1) * 3000);
          utimesSync(versionTarget, future, future);
          await expect
            .poll(
              async () =>
                window.evaluate(async (id) => {
                  const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
                  return (await bridge.listVersions({ kind: "document", id })).versions.length;
                }, versionDoc.id),
              { timeout: 30_000 },
            )
            .toBe(rev + 1);
        }

        await openAll(window);
        await window.getByTestId("all-search-button").click();
        await window.getByTestId("all-search").fill("Versioned Harbour Brief");
        await allItem(window, "Versioned Harbour Brief", false)
          .first()
          .getByTestId("all-open")
          .click();
        const versionViewer = window.getByTestId("viewer").last();
        const versionChip = versionViewer.getByTestId("version-chip");
        await expect(versionChip).toBeVisible({ timeout: 15_000 });
        await versionChip.click();
        const popover = window.getByTestId("version-list-popover");
        await expect(popover).toBeVisible();
        await expect(popover.getByTestId("version-row")).toHaveCount(5);
        await captureStill(window, {
          id: "viewer-version-list-1440-en-light",
          screen: "Viewer — Version history popover",
          state: "5 revisions listed on Document",
          width: 1440,
          language: "en",
          theme: "light",
          notes:
            "Verify all 5 versions listed cleanly, timestamps formatted via dates.ts, footer copy.",
        });
        await popover.getByTestId("version-row").last().locator("button.version-row").click();
        await expect(versionViewer.getByTestId("version-top-bar")).toBeVisible();
        await expect(versionViewer.getByTestId("version-text-readonly")).toContainText(
          "Revision 1",
        );
        await captureStill(window, {
          id: "viewer-version-readonly-1440-en-light",
          screen: "Viewer — Older version read-only",
          state: "Viewing Revision 1 with version top bar",
          width: 1440,
          language: "en",
          theme: "light",
          notes: "Verify top bar clarity and Back to current button.",
        });
        await versionViewer.getByTestId("version-bar-back").click();
        await expect(versionViewer.getByTestId("version-top-bar")).toBeHidden();
        recordResult("L4a", { pass: true, versionsCount: 5 });

        // L4b: Disk drift under Linked folder (edit, rename/move, delete -> Missing Document)
        const driftEdit = join(folderPath, "Coastal ecology", "2023", "Drafts", "DriftEditTest.md");
        mkdirSync(join(folderPath, "Coastal ecology", "2023", "Drafts"), { recursive: true });
        writeFileSync(driftEdit, "# DriftEditTest\n\nOriginal drift beacon alpha-901.\n");
        await expect
          .poll(
            async () =>
              (await listDocumentsFromWindow(window)).some(
                (d) => d.name.includes("DriftEditTest") && d.status === "ready",
              ),
            { timeout: 30_000 },
          )
          .toBe(true);
        writeFileSync(driftEdit, "# DriftEditTest\n\nUpdated drift beacon omega-902.\n");
        const futureDrift = new Date(Date.now() + 20_000);
        utimesSync(driftEdit, futureDrift, futureDrift);
        const driftDocId =
          (await listDocumentsFromWindow(window)).find((d) => d.name.includes("DriftEditTest"))
            ?.id ?? "";
        await expect
          .poll(
            async () => {
              const hits = await window.evaluate(
                async (q) =>
                  (
                    globalThis as unknown as { incarnamind: CoreBridge }
                  ).incarnamind.searchDocumentText(q),
                "omega-902",
              );
              return hits.some((h) => h.documentId === driftDocId);
            },
            { timeout: 30_000 },
          )
          .toBe(true);

        const driftMoved = join(folderPath, "Coastal ecology", "2023", "DriftMovedTest.md");
        renameSync(driftEdit, driftMoved);
        await expect
          .poll(
            async () =>
              (await listDocumentsFromWindow(window)).some(
                (d) => d.name.includes("DriftMovedTest") && d.status === "ready",
              ),
            { timeout: 30_000 },
          )
          .toBe(true);
        rmSync(driftMoved);
        // Verify file status reflects deletion or removal cleanly
        await expect
          .poll(
            async () => {
              const doc = (await listDocumentsFromWindow(window)).find((d) =>
                d.name.includes("DriftMovedTest"),
              );
              return doc === undefined || doc.fileStatus === "missing";
            },
            { timeout: 30_000 },
          )
          .toBe(true);
        // Verify available Library documents match the exact files remaining on disk
        const afterDriftDocs = (await listDocumentsFromWindow(window)).filter(
          (d) => d.fileStatus !== "missing",
        );
        expectDiskParity(afterDriftDocs, folderPath);
        recordResult("L4b", { pass: true, diskParityMatched: true });

        // L8b: Cold/warm startup medians on the 2,000-item Library (3 runs)
        await closeStressApp(launched, { keepHome: true });
        launched = null;
        const launchToFcp: number[] = [];
        const launchToInteractive: number[] = [];
        const startupMem: number[] = [];
        for (let run = 0; run < 3; run++) {
          const restart = await launchStressApp({ dataDir, home });
          await dismissChatSetup(restart.window);
          if (restart.timing.toFirstContentfulPaintMs !== null) {
            launchToFcp.push(restart.timing.toFirstContentfulPaintMs);
          }
          launchToInteractive.push(restart.timing.toInteractiveMs);
          const mem = await memory(restart.app);
          startupMem.push(mem.totalMB);
          if (run < 2) {
            await closeStressApp(restart, { keepHome: true });
          } else {
            launched = restart;
          }
        }
        recordResult("L8b", {
          pass: true,
          runsFcpMs: launchToFcp,
          medianFcpMs: launchToFcp.length ? median(launchToFcp) : null,
          runsInteractiveMs: launchToInteractive,
          medianInteractiveMs: median(launchToInteractive),
          runsMemoryMB: startupMem,
          medianMemoryMB: median(startupMem),
        });

        // L4c: Unlink -> Relink -> Undo (⌘Z) -> Redo (⇧⌘Z) on the 2,000-file Linked folder
        if (!launched) throw new Error("Expected app instance after startup runs.");
        const { app: app2, window: win2 } = launched;
        await setWindowSize(app2, win2, 1440, 900);
        const diskBeforeUnlink = walkFiles(folderPath);
        const linkedLine = await openFolderInAll(win2, "HarbourArchive2000");
        await openLinkedFolderMenu(linkedLine);
        await win2.getByTestId("linkedFolder.unlink").click();
        await win2.getByTestId("confirm-unlink-folder").click();
        await expectDocumentCount(win2, 0, { timeout: 60_000 });
        // Walk disk after unlink: every single file on disk must be untouched.
        expect(walkFiles(folderPath)).toEqual(diskBeforeUnlink);

        // Relink -> offers Undo
        await linkFolderFromSidebar(app2, win2, folderPath);
        await expect(win2.getByTestId("undo-line")).toContainText("HarbourArchive2000", {
          timeout: 30_000,
        });
        await expectDocumentCount(win2, total, { timeout: 300_000 });

        // Undo the link -> unlinks cleanly without touching disk (toast may auto-dismiss during 2,000-file scan)
        const undoBtn = win2.getByTestId("undo-line").getByTestId("undo-action");
        if (await undoBtn.isVisible()) await undoBtn.click();
        else await win2.keyboard.press("Meta+z");
        await expectDocumentCount(win2, 0, { timeout: 60_000 });
        expect(walkFiles(folderPath)).toEqual(diskBeforeUnlink);

        // Redo the link -> restores all 2,000 with exact disk parity and zero duplicates
        const redoBtn = win2.getByTestId("undo-line").getByTestId("redo-action");
        if (await redoBtn.isVisible()) await redoBtn.click();
        else await win2.keyboard.press("Shift+Meta+z");
        await expectDocumentCount(win2, total, { timeout: 300_000 });
        const relinkedDocs = await listDocumentsFromWindow(win2);
        expectDiskParity(relinkedDocs, folderPath);
        recordResult("L4c", {
          pass: true,
          relinkedCount: relinkedDocs.length,
          diskParityMatched: true,
          duplicates: 0,
          logErrors: readAppLogErrors(dataDir),
        });
      } finally {
        if (launched) await closeStressApp(launched, { keepHome: true });
        removeWorktreeDir(dataDir);
        removeWorktreeDir(home);
        removeWorktreeDir(scaleRoot);
      }
    });

    test("Suite 4: First run, Delete & Restore, Hostile files, Disk-full ENOSPC (L7a, L8a, L9c, L10a)", async () => {
      // L8a: First run on empty profile -> setup -> empty All -> add & open first Document
      {
        const dataDir = worktreeTempDir("suite4-l8a");
        const srcDir = worktreeTempDir("suite4-l8a-src");
        const firstFile = join(srcDir, "Welcome-harbour-note.md");
        writeFileSync(
          firstFile,
          "# Welcome harbour note\n\nFirst Document added on a fresh profile.\n",
        );
        let launched: Awaited<ReturnType<typeof launchStressApp>> | null = null;
        try {
          launched = await launchStressApp({ dataDir, firstRunSetup: true });
          const { app, window } = launched;
          await captureMatrix(
            app,
            window,
            "first-run-setup",
            "First run setup",
            "Initial setup step on empty profile",
            "Check layout balance, typography, spacing, skip/continue buttons at 1100 and 1600 px in EN & zh-CN, light & dark.",
          );

          const walkMsStart = Date.now();
          await skipFirstRunSetup(window);
          await openAll(window);
          await captureMatrix(
            app,
            window,
            "all-after-first-run",
            "All page",
            "Fresh profile after first-run setup",
            "Verify All page empty/example state and add-file affordances.",
          );

          await addDocuments(window, [firstFile]);
          await expectDocumentStatus(window, "Welcome-harbour-note", "ready", { timeout: 30_000 });
          await openDocumentFromAll(window, "Welcome-harbour-note");
          await expect(window.getByTestId("viewer-text")).toContainText("First Document added");
          recordResult("L8a", {
            pass: true,
            setupToFirstDocMs: Date.now() - walkMsStart,
            logErrors: readAppLogErrors(dataDir),
          });
        } finally {
          if (launched) await closeStressApp(launched);
          removeWorktreeDir(dataDir);
          removeWorktreeDir(srcDir);
        }
      }

      // L7a: Empty All page stills, then Delete (single & bulk) -> Recently deleted -> Restore & Permanent delete
      {
        const dataDir = worktreeTempDir("suite4-l7a");
        const srcDir = worktreeTempDir("suite4-l7a-src");
        const files = Array.from({ length: 6 }, (_, i) => {
          const p = join(srcDir, `Delete-Target-${i + 1}.md`);
          writeFileSync(p, `# Delete Target ${i + 1}\n\nTemporary harbour memo ${i + 1}.\n`);
          return p;
        });
        let launched: Awaited<ReturnType<typeof launchStressApp>> | null = null;
        try {
          launched = await launchStressApp({ dataDir });
          const { app, window } = launched;
          await dismissChatSetup(window);
          await openAll(window);
          await expect(window.getByTestId("all-empty")).toBeVisible();
          await captureMatrix(
            app,
            window,
            "all-empty",
            "All page",
            "Empty state (0 items)",
            "Verify empty-state layout, Add files & Link folder actions, Chinese copy, light & dark.",
          );

          await addDocuments(window, files);
          await expectDocumentCount(window, 6, { timeout: 30_000 });

          // Delete 1 item via menu
          await openAll(window);
          const firstCard = allItem(window, "Delete-Target-1", false).first();
          await openDocumentMenu(firstCard);
          await window.getByRole("menuitem", { name: "Delete" }).click();
          await expectDocumentCount(window, 5, { timeout: 15_000 });

          // Delete 3 more via core/UI (multi-select or menu) to test bulk in Recently deleted
          for (const n of [2, 3, 4]) {
            const item = allItem(window, `Delete-Target-${n}`, false).first();
            await openDocumentMenu(item);
            await window.getByRole("menuitem", { name: "Delete" }).click();
          }
          await expectDocumentCount(window, 2, { timeout: 15_000 });

          const deleted = await openRecentlyDeleted(window);
          await expect(deleted.getByTestId("deleted-item")).toHaveCount(4);
          await captureMatrix(
            app,
            window,
            "recently-deleted",
            "All page — Recently deleted",
            "4 deleted Documents expanded at foot of All",
            "Check Recently deleted list rows, Restore & Delete Permanently controls at 1100 and 1600 px.",
          );

          // Restore Delete-Target-1
          const row1 = deleted.getByTestId("deleted-item").filter({
            has: window.getByTestId("deleted-name").filter({ hasText: "Delete-Target-1" }),
          });
          await row1.getByTestId("deleted-restore").click();
          await expectDocumentCount(window, 3, { timeout: 15_000 });

          // Permanently delete Delete-Target-2
          const row2 = deleted.getByTestId("deleted-item").filter({
            has: window.getByTestId("deleted-name").filter({ hasText: "Delete-Target-2" }),
          });
          await row2.getByTestId("deleted-delete").click();
          await window.getByTestId("confirm-delete-permanently").click();
          await expect(deleted.getByTestId("deleted-item")).toHaveCount(2);

          // Press Empty to clear the remaining 2 items from Recently deleted
          await deleted.getByTestId("deleted-empty").click();
          await window.getByTestId("confirm-delete-permanently").click();
          await expect(window.getByTestId("recently-deleted")).toHaveCount(0);
          recordResult("L7a", {
            pass: true,
            emptiedAll: true,
            logErrors: readAppLogErrors(dataDir),
          });
        } finally {
          if (launched) await closeStressApp(launched);
          removeWorktreeDir(dataDir);
          removeWorktreeDir(srcDir);
        }
      }

      // L10a: Hostile files (corrupt PDF/DOCX, locked PDF + unlock, 0-byte TXT/PDF, long Chinese filename, healthy sibling)
      {
        const dataDir = worktreeTempDir("suite4-l10a");
        const srcDir = worktreeTempDir("suite4-l10a-src");
        const hostile = await writeHostileFiles(srcDir);
        let launched: Awaited<ReturnType<typeof launchStressApp>> | null = null;
        try {
          launched = await launchStressApp({ dataDir });
          const { app, window } = launched;
          await setWindowSize(app, window, 1440, 900);
          await dismissChatSetup(window);
          await window.getByTestId("add-documents-input").setInputFiles(hostile.files);
          await openAll(window);

          // Wait until all 7 settle (none left reading/queued)
          await expect
            .poll(
              async () => {
                const docs = await listDocumentsFromWindow(window);
                return (
                  docs.length === hostile.files.length &&
                  docs.every(
                    (d) => d.status === "ready" || d.status === "failed" || d.status === "no-text",
                  )
                );
              },
              { timeout: 60_000 },
            )
            .toBe(true);

          const settled = await listDocumentsFromWindow(window);
          const byName = (part: string) => settled.find((d) => d.name.includes(part));
          expect(byName("Healthy-sibling")?.status).toBe("ready");
          expect(byName(LONG_ZH_STEM.slice(0, 12))?.status).toBe("ready");
          expect(byName("Broken-report")?.status).toBe("failed");
          expect(byName("Broken-memo")?.status).toBe("failed");
          expect(byName("Locked-accounts")?.status).toBe("failed");
          expect(byName("Empty-notes")?.status).toBe("no-text");
          expect(byName("Empty-scan")?.status).toBe("failed");
          // Assert plain-words failure display (no raw stack traces or technical error codes).
          for (const failedName of ["Broken-report", "Broken-memo", "Empty-scan"]) {
            const rowText = await documentInAll(window, failedName).first().innerText();
            expect(rowText.trim().length).toBeGreaterThan(0);
            expect(rowText).not.toMatch(/Error:|TypeError|ENOENT|SQLITE_|at\s+\w+\s*\(/);
          }

          await captureMatrix(
            app,
            window,
            "all-hostile-failed",
            "All page — Hostile files",
            "Mixed ready, failed (corrupt/locked/0-byte), and long Chinese name",
            "Verify plain-words failed states, no stack traces or technical codes, clean layout at 1100 and 1600 px.",
          );

          // Unlock locked PDF
          await openAll(window);
          const lockedItem = documentInAll(window, "Locked-accounts").first();
          await openDocumentMenu(lockedItem);
          await window.getByRole("menuitem", { name: "Unlock…" }).click();
          const lockedPanel = window.getByTestId("viewer").getByTestId("pdf-locked");
          await expect(lockedPanel).toBeVisible();
          await acceptPlainTextKeys(window, lockedPanel);
          await captureMatrix(
            app,
            window,
            "viewer-locked-pdf",
            "Viewer — Locked PDF",
            "Asking for PDF password in place",
            "Verify prompt copy, password field alignment, EN & zh-CN, light & dark.",
          );
          await lockedPanel.getByTestId("pdf-password").fill(LOCKED_PDF_PASSWORD);
          await lockedPanel.getByTestId("pdf-unlock").click();
          await expect(lockedPanel).toHaveCount(0);
          await expectDocumentStatus(window, "Locked-accounts", "ready", { timeout: 30_000 });

          const hostileIdle = await measureIdleCpu(app, window, 1500);
          expect(hostileIdle.runningLoopAnimations.length).toBe(0);
          expect(hostileIdle.avgCpuPercent).toBeLessThan(20);
          recordResult("L10a", {
            pass: true,
            statuses: settled.map((d) => ({ name: d.name, status: d.status, failure: d.failure })),
            hostileIdle,
            logErrors: readAppLogErrors(dataDir),
          });
        } finally {
          if (launched) await closeStressApp(launched);
          removeWorktreeDir(dataDir);
          removeWorktreeDir(srcDir);
        }
      }

      // L9c: Storage refuses writes during add (driven through UI add-documents path)
      {
        const dataDir = worktreeTempDir("suite4-l9c");
        const srcDir = worktreeTempDir("suite4-l9c-src");
        const sample = join(srcDir, "StorageRefusedTest.md");
        writeFileSync(
          sample,
          "# Storage refused test\n\nContent added while storage refuses writes.\n",
        );
        let launched: Awaited<ReturnType<typeof launchStressApp>> | null = null;
        let releaseWrites: (() => void) | null = null;
        try {
          launched = await launchStressApp({ dataDir });
          const { app, window } = launched;
          await setWindowSize(app, window, 1440, 900);
          await dismissChatSetup(window);
          await openAll(window);

          releaseWrites = refuseWrites(dataDir, { tables: ["documents", "passages"] });
          await window.getByTestId("add-documents-input").setInputFiles([sample]);
          // App reports a plain-words problem (or fails the add cleanly) without crashing.
          const problem = window.locator('[role="alert"], [data-testid="error-banner"]');
          await expect(problem.first()).toBeVisible({ timeout: 15_000 });
          const problemText = await problem.first().innerText();
          expect(problemText.trim()).toMatch(/disk is full|couldn’t|didn’t work/i);
          expect(problemText).not.toMatch(/SQLITE_|Error:|at\s+\w+\s*\(/);

          // App must still be alive and responsive, DB intact
          const db = openDatabase(join(dataDir, "incarnamind.db"));
          const integrity = db.get<{ integrity_check: string }>("PRAGMA integrity_check");
          db.close();
          expect(integrity?.integrity_check).toBe("ok");

          // Restore writes -> retry through UI add succeeds cleanly
          releaseWrites();
          releaseWrites = null;
          await window.getByTestId("add-documents-input").setInputFiles([sample]);
          await expectDocumentStatus(window, "StorageRefusedTest", "ready", { timeout: 30_000 });
          recordResult("L9c", {
            pass: true,
            uiProblemText: problemText.trim(),
            integrity: integrity?.integrity_check,
            recoveredAfterWritesRestored: true,
          });
        } finally {
          if (releaseWrites) releaseWrites();
          if (launched) await closeStressApp(launched);
          removeWorktreeDir(dataDir);
          removeWorktreeDir(srcDir);
        }
      }
    });
  });
