/**
 * Comprehensive UI strain audit across every main screen, sheet, dialog, state,
 * window size (1366x768, 1024x700, 640x460, 1366x768@150%), theme (light/dark),
 * language (en/zh-CN), hard content (120-char spaceless EN name, 60-char ZH name,
 * 2,000 Documents, 8-deep Folder, 30-col table, 500-sentence Note, 200-item result list),
 * and keyboard-only navigation (Tab reachability, visible focus, Escape restore).
 *
 * Excluded from default `npm run test:smoke` unless explicitly named; run on GitHub via
 * `.github/workflows/specs.yml`.
 */
import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../../src/core/api";
import { settingsPages } from "../../src/renderer/src/settingsPages";
import type { TestHooks } from "../../src/shared/testHooks";
import { xlsxOf } from "../../tests/helpers/office";
import { buildPdf } from "../../tests/helpers/pdf";
import { pptxOf, sp, txBody, xfrm } from "../../tests/helpers/pptx";
import { openAll, openFolderInAll, openRecentlyDeleted, showAllAs } from "../all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  interceptOpenDialog,
  launchApp,
  newMind,
  openAddSheet,
  openExportOptions,
  openMeetingSheet,
  openSettings,
  openShareSheet,
  panelOf,
  recordMeeting,
  removeDataFolder,
  runCommand,
  showSettingsPage,
  stopMeeting,
  transcriptSaved,
} from "../app";
import { connectCanvasAgent, publishCanvas, showCanvasTab } from "../canvases";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import {
  applyVariant,
  applyViewport,
  probeEscapeLayer,
  probeKeyboard,
  probeMatrix,
  probeScreen,
  type SuiteReport,
  saveReport,
  setZoomFactor,
  VAR_EN_LIGHT,
  VAR_ZH_DARK,
  VARIANTS,
  VP_DESKTOP,
  VP_SMALLEST,
  VP_ZOOM150,
} from "./strainProbes";

// 120-character file name without spaces (including .md extension).
const EN_120_FILE =
  "QuarterlyConsolidatedFinancialStatementsAndManagementDiscussionAnalysisReport2026FinalAuditedVersionSubmittedToBoard1.md";
// 60-character Chinese name without spaces (including .md or as folder/note title).
const ZH_60_NAME =
  "二零二六年第三季度华东沿海港口航道疏浚及冷链仓储基础设施建设项目综合财务审计与风险评估正式归档总报告修订审定稿";
const ZH_60_FILE = `${ZH_60_NAME}.md`;

const ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>';
const BLUE =
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="2A5BD7"/></a:solidFill>';

const SAMPLE_DECK = pptxOf({
  slides: [
    {
      shapes:
        sp({
          id: 2,
          name: "Title",
          spPr: xfrm(457200, 300000, 8000000, 700000),
          body: txBody(
            '<a:p><a:r><a:rPr lang="en-GB" sz="2800" b="1"/><a:t>Q3 Harbour Board Review</a:t></a:r></a:p>',
          ),
        }) +
        sp({
          id: 3,
          name: "Summary",
          txBox: true,
          spPr: xfrm(457200, 1300000, 5200000, 900000),
          body: txBody(
            '<a:p><a:r><a:rPr lang="en-GB" sz="2000"/><a:t>Revenue rose 14% to 410 million across all berths.</a:t></a:r></a:p>',
          ),
        }) +
        sp({ id: 4, name: "Box", spPr: xfrm(6400000, 1300000, 1800000, 1200000) + BLUE }),
    },
    {
      shapes: sp({
        id: 2,
        name: "Slide2",
        spPr: xfrm(457200, 300000, 8000000, 700000),
        body: txBody(
          '<a:p><a:r><a:rPr lang="en-GB" sz="2400" b="1"/><a:t>Capital expenditure outlook</a:t></a:r></a:p>',
        ),
      }),
    },
  ],
  parts: [{ name: "_rels/.rels", data: ROOT_RELS }],
});

const WIDE_XLSX = xlsxOf([
  {
    name: "Quarterly Metrics",
    rows: [
      [
        "Berth",
        ...Array.from({ length: 30 }, (_, c) => `Metric_${String(c + 1).padStart(2, "0")}`),
      ],
      ...Array.from({ length: 35 }, (_, r) => [
        `Berth ${r + 1}`,
        ...Array.from({ length: 30 }, (_, c) => (r + 1) * 100 + c),
      ]),
    ],
  },
  {
    name: "Summary Notes",
    rows: [
      ["Item", "Value"],
      ["Total Berths", 35],
    ],
  },
]);

const SAMPLE_PDF = buildPdf([
  { lines: ["Tides and the Moon", "Harbours publish the times of high water every 12 months."] },
  { lines: ["Spring tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Neap tides", "Neap tides happen at the first and third quarter moons."] },
]);

async function safe(report: SuiteReport, step: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    const msg =
      err instanceof Error ? err.message.split("\n").slice(0, 3).join(" | ") : String(err);
    report.errors.push({ step, error: msg });
    saveReport(report);
  }
}

async function dismissOpenLayers(page: Page): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
  }
}

test("S1: Home, All, 8-deep Folder, 2000 Documents, Hard Names, Empty/Loading/Failed, Dialogs", async () => {
  test.setTimeout(15 * 60_000);
  const dataDir = await createDataFolder();
  const sources = await realpath(await createDataFolder());
  const linkedDir = join(sources, "LinkedHarbour");
  const report: SuiteReport = {
    suite: "S1-home-all-folders-dialogs",
    screens: [],
    keyboard: [],
    escape: [],
    errors: [],
  };

  try {
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);

      // 1. Empty states: Home, All, Recently deleted
      await safe(report, "empty-home", async () => {
        await window.getByTestId("sidebar-home").click();
        await expect(window.getByTestId("home")).toBeVisible();
        await probeMatrix(app, window, report, "empty-home");
      });

      await safe(report, "empty-all", async () => {
        await openAll(window);
        await probeMatrix(app, window, report, "empty-all");
      });

      // 2. Hard names + 8-deep Folder + empty Folder
      await mkdir(linkedDir, { recursive: true });
      const en120Path = join(sources, EN_120_FILE);
      const zh60Path = join(sources, ZH_60_FILE);
      const linkedFile = join(linkedDir, "HarbourLog.txt");
      await writeFile(en120Path, "# Long English Report\n\nTidal data for 2026.\n");
      await writeFile(zh60Path, "# 中文长文件名报告\n\n港口潮汐与航道疏浚数据汇总。\n");
      await writeFile(linkedFile, "Harbour log entry 1: high water at 06:12.\n");

      await addDocuments(window, [en120Path, zh60Path]);

      // Build 8-deep folder chain + an empty folder + file hard-named docs into depth 8.
      const { deepestId, emptyFolderName } = await window.evaluate(
        async ({ zhName, enFile, zhFile }) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const names = [
            "Depth01-Operations",
            "Depth02-Harbour",
            "Depth03-Surveys",
            "Depth04-EastBasin",
            "Depth05-Transects",
            "Depth06-Sediment",
            "Depth07-Archive",
            zhName,
          ];
          let parentId: string | null = null;
          for (const name of names) {
            const created = await core.createLibraryGroup({ name, description: "" });
            if (parentId) await core.moveLibraryGroups([{ id: created.id, parentId }]);
            parentId = created.id;
          }
          const empty = await core.createLibraryGroup({
            name: "EmptyArchiveFolder",
            description: "",
          });
          const docs = await core.listDocuments();
          for (const d of docs) {
            if (d.path.endsWith(enFile) || d.path.endsWith(zhFile)) {
              await core.assignDocumentGroup(d.id, parentId);
            }
          }
          await core.createMind({ title: zhName, folderId: parentId });
          return { deepestId: parentId ?? "", emptyFolderName: empty.name };
        },
        { zhName: ZH_60_NAME, enFile: EN_120_FILE, zhFile: ZH_60_FILE },
      );

      // Probe empty folder
      await safe(report, "empty-folder", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await openFolderInAll(window, emptyFolderName);
        await probeMatrix(app, window, report, "empty-folder");
      });

      // Expand 8-deep folder in sidebar and open deepest folder in All
      await safe(report, "folder-8-deep", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await openFolderInAll(window, ZH_60_NAME);
        // Expand sidebar folder toggles to show deep nesting.
        for (let depth = 0; depth < 8; depth++) {
          const closed = window
            .getByTestId("sidebar")
            .locator('button[aria-expanded="false"]')
            .first();
          if ((await closed.count()) === 0) break;
          await closed.click().catch(() => undefined);
          await window.waitForTimeout(80);
        }
        await probeMatrix(app, window, report, "folder-8-deep");
      });

      // Probe populated Home
      await safe(report, "home-populated", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await window.getByTestId("sidebar-home").click();
        await expect(window.getByTestId("home")).toBeVisible();
        await probeMatrix(app, window, report, "home-populated");
      });

      // Probe All in Grid and List with hard names
      await safe(report, "all-hard-names-grid", async () => {
        await openAll(window);
        await showAllAs(window, "grid");
        await probeMatrix(app, window, report, "all-hard-names-grid");
      });

      await safe(report, "all-hard-names-list", async () => {
        await openAll(window);
        await showAllAs(window, "list");
        await probeMatrix(app, window, report, "all-hard-names-list");
      });

      // 3. Dialogs on Home/All
      await safe(report, "dialog-command-palette", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await window.keyboard.press("ControlOrMeta+k");
        await expect(window.getByTestId("palette")).toBeVisible();
        await probeMatrix(app, window, report, "dialog-command-palette", {
          afterSwitch: async () => {
            if (!(await window.getByTestId("palette").isVisible())) {
              await window.keyboard.press("ControlOrMeta+k");
              await expect(window.getByTestId("palette")).toBeVisible();
            }
          },
        });
        await dismissOpenLayers(window);
      });

      await safe(report, "dialog-add-web-page", async () => {
        await dismissOpenLayers(window);
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await window.getByTestId("plus-menu").click();
        await window.getByTestId("plus-more").hover();
        await window.getByTestId("plus-add-web-page").click();
        const dlg = window.getByTestId("add-web-page-dialog");
        await expect(dlg).toBeVisible();
        await dlg.getByTestId("add-web-page-addresses").fill("not-a-valid-url");
        await probeMatrix(app, window, report, "dialog-add-web-page");
        await dismissOpenLayers(window);
      });

      await safe(report, "dialog-link-folder", async () => {
        await dismissOpenLayers(window);
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await interceptOpenDialog(app, linkedDir);
        await window.getByTestId("plus-menu").click();
        await window.getByTestId("plus-link-folder").click();
        const dlg = window.getByTestId("link-folder-dialog");
        await expect(dlg.getByTestId("link-folder-files")).toBeVisible({ timeout: 20_000 });
        await probeMatrix(app, window, report, "dialog-link-folder");
        await dlg.getByTestId("link-folder-confirm").click();
        await expect(dlg).toBeHidden();
        await expectReadyDocuments(window, 3);
      });

      await safe(report, "dialog-move-to-and-info-and-peek", async () => {
        await dismissOpenLayers(window);
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await openAll(window);
        await showAllAs(window, "list");
        const firstRow = window.locator('[data-testid="all-row"]').first();
        await expect(firstRow).toBeVisible();
        // Peek via Space
        await firstRow.locator("[data-row-main]").focus();
        await window.keyboard.press("Space");
        if (
          await window
            .getByTestId("peek")
            .isVisible()
            .catch(() => false)
        ) {
          await probeMatrix(app, window, report, "dialog-peek", {
            viewports: [VP_DESKTOP, VP_SMALLEST, VP_ZOOM150],
            variants: [VAR_EN_LIGHT, VAR_ZH_DARK],
          });
          await window.keyboard.press("Escape");
        }
        // Move to picker (showing 8-deep folders!)
        await firstRow.hover();
        await firstRow.locator('[data-testid$="-menu"]').first().click();
        const moveItem = window.locator('[role="menu"]:visible [data-testid$=".moveTo"]').first();
        if (await moveItem.isVisible().catch(() => false)) {
          await moveItem.click();
          await expect(window.getByTestId("move-to-picker")).toBeVisible();
          await probeMatrix(app, window, report, "dialog-move-to");
          await dismissOpenLayers(window);
        }
        // Get info panel
        await firstRow.hover();
        await firstRow.locator('[data-testid$="-menu"]').first().click();
        const infoItem = window.locator('[role="menu"]:visible [data-testid$=".info"]').first();
        if (await infoItem.isVisible().catch(() => false)) {
          await infoItem.click();
          await expect(window.getByTestId("info-panel")).toBeVisible();
          await probeMatrix(app, window, report, "dialog-info-panel");
          await dismissOpenLayers(window);
        }
      });

      await safe(report, "dialog-feedback", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await runCommand(window, "help.feedback", "Send feedback");
        await expect(window.getByTestId("feedback-dialog")).toBeVisible();
        await probeMatrix(app, window, report, "dialog-feedback");
        await dismissOpenLayers(window);
      });

      await safe(report, "dialog-delete-permanently", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        // Delete the empty folder so Recently deleted has an item, then open Delete permanently dialog.
        await window.evaluate(async (id) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const groups = (await core.getLibrary()).groups;
          const empty = groups.find((g) => g.name === "EmptyArchiveFolder");
          if (empty) await core.deleteLibraryGroup(empty.id);
          return id;
        }, deepestId);
        await openRecentlyDeleted(window);
        const delBtn = window
          .getByTestId("all-page")
          .getByRole("button", { name: /Delete permanently|Empty/i })
          .first();
        if (await delBtn.isVisible().catch(() => false)) {
          await delBtn.click();
          const dlg = window.getByTestId("delete-permanently-dialog");
          if (await dlg.isVisible().catch(() => false)) {
            await probeMatrix(app, window, report, "dialog-delete-permanently");
            await dismissOpenLayers(window);
          }
        }
      });

      // 4. Failed / Missing / Unavailable / Error notice states
      await safe(report, "state-missing-and-unavailable-and-error", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await rm(linkedFile);
        await window.waitForTimeout(3000);
        await openAll(window);
        await probeScreen(window, report, "state-missing-document", VP_DESKTOP, VAR_EN_LIGHT, true);
        await probeScreen(window, report, "state-missing-document", VP_SMALLEST, VAR_ZH_DARK, true);

        const movedDir = `${linkedDir}-moved`;
        await rename(linkedDir, movedDir);
        await window.waitForTimeout(4000);
        await probeScreen(
          window,
          report,
          "state-unavailable-folder",
          VP_DESKTOP,
          VAR_EN_LIGHT,
          true,
        );
        await rename(movedDir, linkedDir);

        // Trigger action error notice
        await window.evaluate(async () => {
          const hooks = (globalThis as { incarnamindTestHooks?: TestHooks }).incarnamindTestHooks;
          await hooks?.addPaths(["/nonexistent/path/missing-file.pdf"]).catch(() => undefined);
        });
        const alert = window.getByRole("alert").first();
        if (await alert.isVisible({ timeout: 5_000 }).catch(() => false)) {
          await probeMatrix(app, window, report, "state-error-notice", {
            viewports: [VP_DESKTOP, VP_SMALLEST, VP_ZOOM150],
            variants: [VAR_EN_LIGHT, VAR_ZH_DARK],
          });
        }
      });

      // 5. 2,000 Documents + loading state + 200+ search results in Command Palette
      await safe(report, "scale-2000-documents", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        const batchDir = join(sources, "Archive2000");
        await mkdir(batchDir, { recursive: true });
        const paths = await Promise.all(
          Array.from({ length: 2000 }, async (_, idx) => {
            const p = join(batchDir, `HarbourReport_${String(idx + 1).padStart(4, "0")}.txt`);
            await writeFile(p, `Harbour report ${idx + 1}: berth tonnage ${idx * 11}.\n`);
            return p;
          }),
        );
        // Kick off addDocuments in background and capture indexing/loading state first.
        const addPromise = window.evaluate(async (files) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await core.addDocuments(files);
        }, paths);
        await window.waitForTimeout(1500);
        await openAll(window);
        await probeScreen(window, report, "state-loading-indexing", VP_DESKTOP, VAR_EN_LIGHT, true);
        await addPromise;
        await expect
          .poll(
            () =>
              window.evaluate(async () => {
                const docs = await (
                  globalThis as unknown as { incarnamind: CoreBridge }
                ).incarnamind.listDocuments();
                return docs.filter((d) => d.status === "ready").length;
              }),
            { timeout: 240_000, intervals: [2000] },
          )
          .toBeGreaterThanOrEqual(2000);

        await openAll(window);
        await showAllAs(window, "list");
        await probeMatrix(app, window, report, "all-2000-docs-list");
        await showAllAs(window, "grid");
        await probeMatrix(app, window, report, "all-2000-docs-grid", {
          viewports: [VP_DESKTOP, VP_SMALLEST, VP_ZOOM150],
          variants: [VAR_EN_LIGHT, VAR_ZH_DARK],
        });

        // 200+ search results in Command Palette
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await window.keyboard.press("ControlOrMeta+k");
        const search = window.getByTestId("palette-search");
        await expect(search).toBeVisible();
        await search.fill("HarbourReport");
        await window.waitForTimeout(500);
        await probeMatrix(app, window, report, "palette-200-results", {
          viewports: [VP_DESKTOP, VP_SMALLEST, VP_ZOOM150],
          variants: [VAR_EN_LIGHT, VAR_ZH_DARK],
        });
        await dismissOpenLayers(window);
      });
    } finally {
      await app.close().catch(() => undefined);
    }
  } finally {
    await removeDataFolder(dataDir);
    await removeDataFolder(sources);
  }
});

test("S2: Note (500 sentences, 30-col table), Conversation, Check Results (200) & Card, Versions, Export & Share", async () => {
  test.setTimeout(15 * 60_000);
  const dataDir = await createDataFolder();
  const sources = await realpath(await createDataFolder());
  const binDir = await realpath(await createDataFolder());
  const scenarioDir = await realpath(await createDataFolder());
  const report: SuiteReport = {
    suite: "S2-note-check-versions-export",
    screens: [],
    keyboard: [],
    escape: [],
    errors: [],
  };

  try {
    const shim = await installOwnAiDriverShim(binDir);
    const pdfPath = join(sources, "Tides.pdf");
    await writeFile(pdfPath, SAMPLE_PDF);

    const { app, window } = await launchApp(dataDir, {
      ownAi: shim,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await dismissChatSetup(window);
      await addDocuments(window, [pdfPath]);
      await connectOwnAiStandIn(window);

      // 1. Empty Note
      await safe(report, "empty-note", async () => {
        await newMind(window);
        await expect(window.getByTestId("mind-editor")).toBeVisible();
        await probeMatrix(app, window, report, "empty-note");
      });

      // 2. Populate 500-sentence Note + 30-column table + 200 Check results + Citation
      const [tides] = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const passage = {
        passageId: "p-strain-1",
        documentId: tides?.id,
        documentName: "Tides",
        contentHash: tides?.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: "Harbours publish the times of high water every 12 months.",
        check: "found",
        checkReason: null,
      };
      const checkedAt = new Date(Date.now() + 60_000).toISOString();

      await window.getByTestId("mind-editor").evaluate(
        (dom, { p, at, zhTitle }) => {
          const editor = (dom as unknown as { editor: Editor }).editor;
          const states = ["supported", "unsupported", "contradicted", "not-checked"] as const;
          const makeMark = (i: number, text: string) => {
            const state = states[i % states.length] ?? "supported";
            return {
              type: "claimCheck",
              attrs: {
                id: `strain-check-${i}`,
                request: "strain-req-1",
                action: "check-against-documents",
                state,
                text,
                scope: { folderId: null, widened: false },
                versions: [],
                excluded: [],
                checkedAt: at,
                ...(state === "supported" && { evidence: p }),
                ...(state === "unsupported" && {
                  unsupported: {
                    reason: "Document does not state this exact figure for berth depth.",
                    covered: "yearly tide tables",
                    uncovered: "specific berth depth",
                    quoted: p,
                  },
                }),
                ...(state === "contradicted" && {
                  contradiction: {
                    reason: "Tide tables are published every 12 months, not every 6 months.",
                    quoted: p,
                  },
                }),
              },
            };
          };

          // 30-column table (6 rows)
          const headerRow = {
            type: "tableRow",
            content: Array.from({ length: 30 }, (_, c) => ({
              type: "tableHeader",
              content: [{ type: "paragraph", content: [{ type: "text", text: `Col ${c + 1}` }] }],
            })),
          };
          const bodyRows = Array.from({ length: 5 }, (_, r) => ({
            type: "tableRow",
            content: Array.from({ length: 30 }, (_, c) => ({
              type: "tableCell",
              content: [
                { type: "paragraph", content: [{ type: "text", text: `R${r + 1}C${c + 1}` }] },
              ],
            })),
          }));

          const blocks: object[] = [
            { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: zhTitle }] },
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "Harbours publish the times of high water every 12 months ",
                  marks: [makeMark(0, "Harbours publish the times of high water every 12 months.")],
                },
                { type: "citation", attrs: p },
                { type: "text", text: "." },
              ],
            },
            { type: "table", content: [headerRow, ...bodyRows] },
          ];

          // 500 sentences across 100 paragraphs (5 sentences each); first 200 sentences carry claimCheck marks.
          let idx = 1;
          for (let para = 0; para < 100; para++) {
            if (para % 20 === 0) {
              blocks.push({
                type: "heading",
                attrs: { level: 2 },
                content: [
                  { type: "text", text: `Section ${para / 20 + 1} — Harbour Survey Findings` },
                ],
              });
            }
            const content: object[] = [];
            for (let s = 0; s < 5; s++) {
              const text = `Sentence ${idx} records that berth ${(idx % 14) + 1} handled ${idx * 12} tonnes during quarter ${(idx % 4) + 1}. `;
              if (idx < 200) {
                content.push({ type: "text", text, marks: [makeMark(idx, text.trim())] });
              } else {
                content.push({ type: "text", text });
              }
              idx++;
            }
            blocks.push({ type: "paragraph", content });
          }

          editor.commands.setContent({ type: "doc", content: blocks });
        },
        { p: passage, at: checkedAt, zhTitle: ZH_60_NAME },
      );
      await window.waitForTimeout(500);

      // Probe 500-sentence Note with 30-col table
      await safe(report, "note-500s-30col", async () => {
        await probeMatrix(app, window, report, "note-500s-30col");
      });

      // 3. Check results panel (200+ results!)
      await safe(report, "check-results-200", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        const btn = window.getByTestId("note-check").first();
        await expect(btn).toBeVisible();
        // If the button still reads "Check", click once to finish registering the check summary.
        if (!/\d+/.test((await btn.textContent()) ?? "")) {
          await btn.click();
          await expect(btn).toContainText(/\d+/, { timeout: 30_000 });
        }
        if (
          !(await window
            .getByTestId("check-card")
            .isVisible()
            .catch(() => false))
        ) {
          await btn.click();
        }
        await expect(window.getByTestId("check-card")).toBeVisible({ timeout: 15_000 });
        await probeMatrix(app, window, report, "check-results-200", {
          afterSwitch: async () => {
            if (!(await window.getByTestId("check-card").isVisible())) {
              await window.getByTestId("note-check").first().click();
              await expect(window.getByTestId("check-card")).toBeVisible();
            }
          },
        });
        await dismissOpenLayers(window);
      });

      // 4. Claim check card & Citation card
      await safe(report, "claim-card", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        const mark = window.getByTestId("claim-mark").first();
        if (await mark.isVisible().catch(() => false)) {
          await mark.click();
          await expect(window.getByTestId("claim-card")).toBeVisible();
          await probeMatrix(app, window, report, "claim-card");
          await dismissOpenLayers(window);
        }
      });

      await safe(report, "citation-card", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        const chip = window.getByTestId("citation-chip").first();
        if (await chip.isVisible().catch(() => false)) {
          await chip.click();
          await window.waitForTimeout(300);
          await probeMatrix(app, window, report, "citation-card", {
            viewports: [VP_DESKTOP, VP_SMALLEST, VP_ZOOM150],
            variants: [VAR_EN_LIGHT, VAR_ZH_DARK],
          });
          await dismissOpenLayers(window);
        }
      });

      // 5. Note's conversation (drawer + side column + failed state)
      await safe(report, "note-conversation-drawer-and-column", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await writeOwnAiScenario(scenarioDir, {
          mode: "plain",
          reply:
            "Based on the tide report, harbours publish high water times every 12 months, and spring tides occur at new and full moon.",
        });
        await askNoteOwnAi(window, "Summarise the tide publication schedule.", { openReply: true });
        await probeMatrix(app, window, report, "note-conversation-drawer");

        // Switch conversation to side column if toggle exists.
        const dockBtn = window.locator("[data-beside-conversation]").first();
        if (await dockBtn.isVisible().catch(() => false)) {
          await dockBtn.click();
          await window.waitForTimeout(400);
          await probeMatrix(app, window, report, "note-conversation-column");
        }

        // Failed conversation state
        await writeOwnAiScenario(scenarioDir, {
          mode: "fail",
          error: "Simulated provider outage during strain audit.",
        });
        await window.getByTestId("note-ask-input").fill("Check again during outage");
        await window.getByTestId("note-ask-send").click();
        await window.waitForTimeout(1500);
        await probeScreen(
          window,
          report,
          "note-conversation-failed",
          VP_DESKTOP,
          VAR_EN_LIGHT,
          true,
        );
        await probeScreen(
          window,
          report,
          "note-conversation-failed",
          VP_SMALLEST,
          VAR_ZH_DARK,
          true,
        );
      });

      // 6. Versions (popover, read-only old version, compare)
      await safe(report, "versions", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        // Save two checkpoints on the active Note so Versions has at least two states.
        await window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const minds = await core.listMinds();
          const target = minds.at(-1);
          if (target) {
            await core.saveCheckpoint(target.id, "idle");
            await core.saveCheckpoint(target.id, "export");
          }
        });
        await window.waitForTimeout(500);
        const chip = window.getByTestId("version-chip").first();
        await expect(chip).toBeVisible({ timeout: 10_000 });
        await chip.click();
        await expect(window.getByTestId("version-list-popover")).toBeVisible();
        await probeMatrix(app, window, report, "versions-popover", {
          viewports: [VP_DESKTOP, VP_SMALLEST, VP_ZOOM150],
          variants: [VAR_EN_LIGHT, VAR_ZH_DARK],
          afterSwitch: async () => {
            if (!(await window.getByTestId("version-list-popover").isVisible())) {
              const c = window.getByTestId("version-chip").first();
              if (await c.isVisible().catch(() => false)) await c.click();
            }
          },
        });
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        if (!(await window.getByTestId("version-list-popover").isVisible())) {
          await window.getByTestId("version-chip").first().click();
          await expect(window.getByTestId("version-list-popover")).toBeVisible();
        }
        // Open an older version row
        const rows = window.getByTestId("version-row");
        if ((await rows.count()) >= 2) {
          await rows.nth(1).click();
          await expect(window.getByTestId("version-top-bar")).toBeVisible();
          await probeMatrix(app, window, report, "versions-readonly");
          const cmp = window.getByTestId("version-bar-compare");
          if (await cmp.isVisible().catch(() => false)) {
            await cmp.click();
            await expect(window.getByTestId("version-compare-body")).toBeVisible();
            await probeMatrix(app, window, report, "versions-compare");
          }
          const back = window.getByTestId("version-bar-back");
          if (await back.isVisible().catch(() => false)) await back.click();
        } else {
          await dismissOpenLayers(window);
        }
      });

      // 7. Export dialog, Share dialog, Outline, Page menu, Slash menu
      await safe(report, "dialog-export", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await openExportOptions(window);
        await expect(window.getByTestId("export-dialog")).toBeVisible();
        await probeMatrix(app, window, report, "dialog-export");
        await dismissOpenLayers(window);
      });

      await safe(report, "dialog-share", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await openShareSheet(window);
        if (
          await window
            .getByTestId("share-dialog")
            .isVisible()
            .catch(() => false)
        ) {
          await probeMatrix(app, window, report, "dialog-share");
          await dismissOpenLayers(window);
        }
      });

      await safe(report, "note-page-menu-and-outline", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await window.getByTestId("page-menu").first().click();
        await window.waitForTimeout(200);
        await probeScreen(window, report, "note-page-menu", VP_DESKTOP, VAR_EN_LIGHT, true, app);
        await probeScreen(window, report, "note-page-menu", VP_SMALLEST, VAR_ZH_DARK, true, app);
        await dismissOpenLayers(window);

        const outlineToggle = window
          .getByRole("button", { name: /Outline|大纲|Tabs|标签页/i })
          .first();
        if (await outlineToggle.isVisible().catch(() => false)) {
          await outlineToggle.click();
          await window.waitForTimeout(300);
          if (
            await window
              .getByTestId("outline")
              .isVisible()
              .catch(() => false)
          ) {
            await probeMatrix(app, window, report, "note-outline", {
              viewports: [VP_DESKTOP, VP_SMALLEST, VP_ZOOM150],
              variants: [VAR_EN_LIGHT, VAR_ZH_DARK],
            });
          }
        }
      });
    } finally {
      await app.close().catch(() => undefined);
    }
  } finally {
    for (const d of [dataDir, sources, binDir, scenarioDir]) await removeDataFolder(d);
  }
});

test("S3: Document (PDF, Word, Markdown), Page (Canvas), Deck (PPTX), Workbook (30-col XLSX), Split & Failed", async () => {
  test.setTimeout(15 * 60_000);
  const dataDir = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const report: SuiteReport = {
    suite: "S3-viewers-canvas-deck-workbook",
    screens: [],
    keyboard: [],
    escape: [],
    errors: [],
  };

  try {
    const pdfPath = join(sources, "TideReport.pdf");
    const badPdfPath = join(sources, "DamagedReport.pdf");
    const mdPath = join(sources, EN_120_FILE);
    const deckPath = join(sources, "BoardReview.pptx");
    const xlsxPath = join(sources, "WideMetrics30Col.xlsx");
    await writeFile(pdfPath, SAMPLE_PDF);
    await writeFile(badPdfPath, Buffer.from("%PDF-1.4\nnot a valid pdf body\n"));
    await writeFile(
      mdPath,
      "# Harbour Markdown Document\n\n## Overview\n\nSpring tides occur at new and full moon.\n\n| Col1 | Col2 | Col3 |\n|---|---|---|\n| A | B | C |\n",
    );
    await writeFile(deckPath, SAMPLE_DECK);
    await writeFile(xlsxPath, WIDE_XLSX);

    const { app, window } = await launchApp(dataDir, { home, sandboxed: true });
    try {
      await dismissChatSetup(window);
      // Copy one real docx fixture from tests/fixtures/formats if present
      const docxFixture = join(process.cwd(), "tests", "fixtures", "formats", "sample.docx");
      const filesToAdd = [pdfPath, mdPath, deckPath, xlsxPath];
      await addDocuments(window, filesToAdd);
      await window.evaluate(async (p) => {
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addDocuments([p]);
      }, badPdfPath);
      await window.evaluate(async (p) => {
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind
          .addDocuments([p])
          .catch(() => undefined);
      }, docxFixture);
      await window.waitForTimeout(2000);

      const docs = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const openDocByName = async (fragment: string) => {
        const found = docs.find((d) => d.path.includes(fragment));
        if (!found) throw new Error(`Document not found: ${fragment}`);
        await openAll(window);
        await showAllAs(window, "list");
        const item = window.locator(`[data-item="document:${found.id}"]`).first();
        await expect(item).toBeVisible({ timeout: 10_000 });
        await item.getByTestId("all-open").click();
        await expect(window.getByTestId("viewer")).toBeVisible({ timeout: 15_000 });
        await window.waitForTimeout(500);
      };

      // 1. PDF viewer + Find bar + Annotations pane
      await safe(report, "viewer-pdf", async () => {
        await openDocByName("TideReport.pdf");
        await probeMatrix(app, window, report, "viewer-pdf");
        // Open Find bar inside PDF viewer
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await window.keyboard.press("ControlOrMeta+f");
        await window.waitForTimeout(300);
        await probeScreen(window, report, "viewer-pdf-find", VP_DESKTOP, VAR_EN_LIGHT, true);
        await probeScreen(window, report, "viewer-pdf-find", VP_SMALLEST, VAR_ZH_DARK, true);
        await dismissOpenLayers(window);
      });

      // 2. Split view: PDF beside Note
      await safe(report, "viewer-split-beside-note", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await newMind(window);
        await openDocByName("TideReport.pdf");
        await probeMatrix(app, window, report, "viewer-split-beside-note");
      });

      // 3. Markdown viewer (with 120-char filename)
      await safe(report, "viewer-markdown-120char", async () => {
        await openDocByName(EN_120_FILE);
        await probeMatrix(app, window, report, "viewer-markdown-120char");
      });

      // 4. Word (.docx) viewer if fixture existed
      if (docs.some((d) => d.path.endsWith(".docx"))) {
        await safe(report, "viewer-docx", async () => {
          await openDocByName(".docx");
          await probeMatrix(app, window, report, "viewer-docx");
        });
      }

      // 5. Deck (.pptx) viewer
      await safe(report, "viewer-deck", async () => {
        await openDocByName("BoardReview.pptx");
        await expect(window.getByTestId("viewer-slides")).toBeVisible({ timeout: 20_000 });
        await probeMatrix(app, window, report, "viewer-deck");
      });

      // 6. Workbook (.xlsx) 30-column tab
      await safe(report, "viewer-workbook-30col", async () => {
        await openDocByName("WideMetrics30Col.xlsx");
        await expect(window.getByTestId("viewer-grid")).toBeVisible({ timeout: 20_000 });
        await probeMatrix(app, window, report, "viewer-workbook-30col");
      });

      // 7. Failed / damaged PDF viewer state
      await safe(report, "viewer-failed-pdf", async () => {
        await openDocByName("DamagedReport.pdf");
        await probeMatrix(app, window, report, "viewer-failed-pdf", {
          viewports: [VP_DESKTOP, VP_SMALLEST, VP_ZOOM150],
          variants: [VAR_EN_LIGHT, VAR_ZH_DARK],
        });
      });

      // 8. Canvas (Page) tab
      await safe(report, "viewer-canvas-page", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        const agent = await connectCanvasAgent(window);
        const canvasId = await publishCanvas(
          agent,
          ZH_60_NAME,
          "<!doctype html><meta charset='utf-8'><h1>Harbour Dashboard</h1><p>Quarterly metrics overview for all berths.</p>",
        );
        await showCanvasTab(window, canvasId);
        await probeMatrix(app, window, report, "viewer-canvas-page");
      });
    } finally {
      await app.close().catch(() => undefined);
    }
  } finally {
    for (const d of [dataDir, home, sources]) await removeDataFolder(d);
  }
});

test("S4: Meetings (First Recording, Live Recording, Transcript Sheet, Call Window, Saved Transcript)", async () => {
  test.setTimeout(15 * 60_000);
  const dataDir = await createDataFolder();
  const report: SuiteReport = {
    suite: "S4-meetings-and-call-window",
    screens: [],
    keyboard: [],
    escape: [],
    errors: [],
  };

  try {
    const { app, window } = await launchApp(dataDir, {
      fakeChat: true,
      extraEnv: {
        INCARNAMIND_FAKE_SPEECH_MINE:
          "We need to confirm the Q3 harbour dredging timeline and berth maintenance schedule.",
        INCARNAMIND_FAKE_SPEECH_THEIRS:
          "Dredging begins on 3 March and closes the east slipway for six weeks.",
      },
    });
    try {
      await dismissChatSetup(window);
      // Enable call window (`meetingPanel: true`) and local fake transcription.
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.updateSettings({
          device: { meetingPanel: true, transcriptionRoute: "local" },
        });
      });

      // 1. Start recording (captures first-recording sheet if shown, then live bar & sheet)
      await safe(report, "meeting-live-and-call-window", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await recordMeeting(window);
        await window.waitForTimeout(1500);

        // Probe live meeting bar on main window
        await probeMatrix(app, window, report, "meeting-live-bar", {
          viewports: [VP_DESKTOP, VP_SMALLEST, VP_ZOOM150],
          variants: [VAR_EN_LIGHT, VAR_ZH_DARK],
        });

        // Probe live Transcript sheet
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await openMeetingSheet(window);
        await probeMatrix(app, window, report, "meeting-live-sheet");

        // Probe Call Window (meetingPanel.html) at normal, narrow, zoomed 150%, light/dark, EN/ZH
        const callWin = await panelOf(app);
        for (const variant of VARIANTS) {
          await applyVariant(window, variant);
          await callWin.waitForTimeout(300);
          await setZoomFactor(app, callWin, 1, "meetingPanel.html");
          await probeScreen(
            callWin,
            report,
            "call-window-default",
            { id: "panel-default", width: 400, height: 500, zoom: 1 },
            variant,
            true,
            app,
          );
          await setZoomFactor(app, callWin, 1.5, "meetingPanel.html");
          await callWin.waitForTimeout(300);
          await probeScreen(
            callWin,
            report,
            "call-window-z150",
            { id: "panel-z150", width: 400, height: 500, zoom: 1.5 },
            variant,
            true,
            app,
          );
        }
        await setZoomFactor(app, callWin, 1, "meetingPanel.html");

        // Stop meeting & probe saved Transcript sheet
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await stopMeeting(window);
        await transcriptSaved(window, 30_000).catch(() => undefined);
        await openMeetingSheet(window).catch(() => undefined);
        await probeMatrix(app, window, report, "meeting-saved-transcript");
      });
    } finally {
      await app.close().catch(() => undefined);
    }
  } finally {
    await removeDataFolder(dataDir);
  }
});

test("S5: Settings (All 4 Pages & Sub-Dialogs)", async () => {
  test.setTimeout(15 * 60_000);
  const dataDir = await createDataFolder();
  const report: SuiteReport = {
    suite: "S5-settings",
    screens: [],
    keyboard: [],
    escape: [],
    errors: [],
  };

  try {
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      const settings = await openSettings(window, "general");

      for (const page of settingsPages) {
        await safe(report, `settings-${page}`, async () => {
          await showSettingsPage(window, page);
          await probeMatrix(app, window, report, `settings-${page}`, {
            afterSwitch: async () => {
              if (!(await settings.isVisible())) await openSettings(window, page);
              await showSettingsPage(window, page);
            },
          });
        });
      }

      // Add provider sheet under Settings > AI
      await safe(report, "settings-add-provider-sheet", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await showSettingsPage(window, "ai");
        const sheet = await openAddSheet(settings).catch(() => null);
        if (sheet && (await sheet.isVisible().catch(() => false))) {
          await probeMatrix(app, window, report, "settings-add-provider", {
            viewports: [VP_DESKTOP, VP_SMALLEST, VP_ZOOM150],
            variants: [VAR_EN_LIGHT, VAR_ZH_DARK],
          });
          await dismissOpenLayers(window);
        }
      });
    } finally {
      await app.close().catch(() => undefined);
    }
  } finally {
    await removeDataFolder(dataDir);
  }
});

test("S6: Keyboard-Only Navigation (Reachability, Visible Focus, Escape Restore)", async () => {
  test.setTimeout(15 * 60_000);
  const dataDir = await createDataFolder();
  const sources = await realpath(await createDataFolder());
  const report: SuiteReport = {
    suite: "S6-keyboard-only",
    screens: [],
    keyboard: [],
    escape: [],
    errors: [],
  };

  try {
    const pdfPath = join(sources, "Tides.pdf");
    await writeFile(pdfPath, SAMPLE_PDF);

    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await addDocuments(window, [pdfPath]);

      const checkVps = [VP_DESKTOP, VP_SMALLEST] as const; // 1366x768 and 640x460
      const checkVars = [VAR_EN_LIGHT, VAR_ZH_DARK] as const; // en-light and zh-dark

      for (const variant of checkVars) {
        await applyVariant(window, variant);
        for (const vp of checkVps) {
          await applyViewport(app, window, vp);

          // Home keyboard walk
          await safe(report, `kbd-home-${vp.id}-${variant.id}`, async () => {
            await window.getByTestId("sidebar-home").click();
            await expect(window.getByTestId("home")).toBeVisible();
            await probeKeyboard(window, report, "home", vp, variant, 35);
          });

          // All keyboard walk
          await safe(report, `kbd-all-${vp.id}-${variant.id}`, async () => {
            await openAll(window);
            await probeKeyboard(window, report, "all", vp, variant, 35);
          });

          // Note keyboard walk
          await safe(report, `kbd-note-${vp.id}-${variant.id}`, async () => {
            await newMind(window);
            await expect(window.getByTestId("mind-editor")).toBeVisible();
            await probeKeyboard(window, report, "note", vp, variant, 35);
          });

          // Escape layer checks
          await safe(report, `esc-palette-${vp.id}-${variant.id}`, async () => {
            await probeEscapeLayer(window, report, {
              layer: "command-palette",
              vp,
              variant,
              openerTestId: "plus-menu",
              open: async () => {
                await window.keyboard.press("ControlOrMeta+k");
                await expect(window.getByTestId("palette")).toBeVisible();
              },
              isOpen: () => window.getByTestId("palette").isVisible(),
            });
          });

          await safe(report, `esc-plus-menu-${vp.id}-${variant.id}`, async () => {
            await probeEscapeLayer(window, report, {
              layer: "plus-menu",
              vp,
              variant,
              openerTestId: "plus-menu",
              open: async () => {
                await window.getByTestId("plus-menu").press("Enter");
                await expect(window.getByRole("menu").first()).toBeVisible();
              },
              isOpen: () =>
                window
                  .getByRole("menu")
                  .first()
                  .isVisible()
                  .catch(() => false),
            });
          });

          await safe(report, `esc-settings-${vp.id}-${variant.id}`, async () => {
            await probeEscapeLayer(window, report, {
              layer: "settings-dialog",
              vp,
              variant,
              open: async () => {
                await openSettings(window, "general");
                await probeKeyboard(window, report, "settings-general", vp, variant, 30);
              },
              isOpen: () =>
                window
                  .getByTestId("settings")
                  .isVisible()
                  .catch(() => false),
            });
          });

          await safe(report, `esc-export-${vp.id}-${variant.id}`, async () => {
            await probeEscapeLayer(window, report, {
              layer: "export-dialog",
              vp,
              variant,
              open: async () => {
                await openExportOptions(window);
                await expect(window.getByTestId("export-dialog")).toBeVisible();
                await probeKeyboard(window, report, "export-dialog", vp, variant, 25);
              },
              isOpen: () =>
                window
                  .getByTestId("export-dialog")
                  .isVisible()
                  .catch(() => false),
            });
          });

          await safe(report, `esc-note-page-menu-${vp.id}-${variant.id}`, async () => {
            await probeEscapeLayer(window, report, {
              layer: "note-page-menu",
              vp,
              variant,
              openerTestId: "page-menu",
              open: async () => {
                await window.getByTestId("page-menu").first().click();
                await expect(window.getByRole("menu").first()).toBeVisible();
              },
              isOpen: () =>
                window
                  .getByRole("menu")
                  .first()
                  .isVisible()
                  .catch(() => false),
            });
          });

          await safe(report, `esc-peek-${vp.id}-${variant.id}`, async () => {
            await openAll(window);
            await showAllAs(window, "list");
            const row = window
              .locator('[data-testid="all-row"][data-item^="document:"] [data-row-main]')
              .first();
            if (await row.isVisible().catch(() => false)) {
              await row.focus();
              await probeEscapeLayer(window, report, {
                layer: "peek",
                vp,
                variant,
                open: async () => {
                  await window.keyboard.press("Space");
                  await expect(window.getByTestId("peek")).toBeVisible();
                },
                isOpen: () =>
                  window
                    .getByTestId("peek")
                    .isVisible()
                    .catch(() => false),
              });
            }
          });

          await safe(report, `esc-add-web-page-${vp.id}-${variant.id}`, async () => {
            await probeEscapeLayer(window, report, {
              layer: "add-web-page-dialog",
              vp,
              variant,
              openerTestId: "plus-menu",
              open: async () => {
                await window.getByTestId("plus-menu").click();
                await window.getByTestId("plus-more").hover();
                await window.getByTestId("plus-add-web-page").click();
                await expect(window.getByTestId("add-web-page-dialog")).toBeVisible();
                await probeKeyboard(window, report, "add-web-page-dialog", vp, variant, 15);
              },
              isOpen: () =>
                window
                  .getByTestId("add-web-page-dialog")
                  .isVisible()
                  .catch(() => false),
            });
          });

          await safe(report, `kbd-viewer-pdf-${vp.id}-${variant.id}`, async () => {
            await openAll(window);
            await showAllAs(window, "list");
            const openBtn = window
              .locator('[data-testid="all-row"][data-item^="document:"] [data-testid="all-open"]')
              .first();
            if (await openBtn.isVisible().catch(() => false)) {
              await openBtn.click();
              await expect(window.getByTestId("viewer")).toBeVisible({ timeout: 10_000 });
              // Also open beside Note so sidebar folds away and test if Tab lands offscreen!
              await probeKeyboard(window, report, "viewer-pdf", vp, variant, 35);
            }
          });

          await safe(report, `kbd-folded-sidebar-${vp.id}-${variant.id}`, async () => {
            const toggle = window.getByTestId("sidebar-toggle").first();
            if (
              (await toggle.isVisible().catch(() => false)) &&
              (await toggle.getAttribute("aria-expanded")) === "true"
            ) {
              await toggle.click();
              await window.waitForTimeout(300);
              await probeKeyboard(window, report, "folded-sidebar", vp, variant, 35);
              await toggle.click();
              await window.waitForTimeout(200);
            }
          });
        }
      }
    } finally {
      await app.close().catch(() => undefined);
    }
  } finally {
    await removeDataFolder(dataDir);
    await removeDataFolder(sources);
  }
});

test("S7: Versions (Popover, Read-Only, Compare, Keyboard)", async () => {
  test.setTimeout(10 * 60_000);
  const dataDir = await createDataFolder();
  const report: SuiteReport = {
    suite: "S7-versions",
    screens: [],
    keyboard: [],
    escape: [],
    errors: [],
  };

  try {
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await applyViewport(app, window, VP_DESKTOP);
      await applyVariant(window, VAR_EN_LIGHT);

      await newMind(window);
      const editor = window.getByTestId("mind-editor").first();
      await expect(editor).toBeVisible();
      await editor.click();
      await window.keyboard.type("Harbour Dredging Report");
      await window.keyboard.press("Enter");
      await window.keyboard.type(
        "Initial draft: Q3 revenue reached 380 million across all berths.",
      );
      await window.waitForTimeout(500);

      const mindId = await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const minds = await core.listMinds();
        const id = minds.at(-1)?.id ?? "";
        if (id) await core.saveCheckpoint(id, "export");
        return id;
      });
      await window.keyboard.press("Enter");
      await window.keyboard.type("Revised draft: Q3 revenue reached 410 million with 24% margin.");
      await window.waitForTimeout(500);
      await window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        if (id) await core.saveCheckpoint(id, "idle");
      }, mindId);
      await window.waitForTimeout(500);

      const chip = window.getByTestId("version-chip").first();
      await expect(chip).toBeVisible({ timeout: 15_000 });

      // 1. Popover
      await safe(report, "versions-popover", async () => {
        await chip.click();
        await expect(window.getByTestId("version-list-popover")).toBeVisible();
        await probeMatrix(app, window, report, "versions-popover", {
          afterSwitch: async () => {
            if (!(await window.getByTestId("version-list-popover").isVisible())) {
              const c = window.getByTestId("version-chip").first();
              if (await c.isVisible().catch(() => false)) {
                await c.click();
              } else {
                await window.getByTestId("page-menu").first().click();
                const item = window
                  .locator('[role="menu"]:visible [data-testid="mind.versions"]')
                  .first();
                if (await item.isVisible().catch(() => false)) await item.click();
              }
            }
          },
        });
        await dismissOpenLayers(window);
      });

      // 2. Escape on Versions popover
      await safe(report, "esc-versions-popover", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await probeEscapeLayer(window, report, {
          layer: "version-list-popover",
          vp: VP_DESKTOP,
          variant: VAR_EN_LIGHT,
          openerTestId: "version-chip",
          open: async () => {
            await window.getByTestId("version-chip").first().click();
            await expect(window.getByTestId("version-list-popover")).toBeVisible();
          },
          isOpen: () =>
            window
              .getByTestId("version-list-popover")
              .isVisible()
              .catch(() => false),
        });
      });

      // 3. Read-only older version + Compare view across full matrix + keyboard
      await safe(report, "versions-readonly-and-compare", async () => {
        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await window.getByTestId("version-chip").first().click();
        await expect(window.getByTestId("version-list-popover")).toBeVisible();
        const rows = window.getByTestId("version-row");
        await expect(rows)
          .toHaveCount(2, { timeout: 10_000 })
          .catch(() => undefined);
        await rows.last().click();
        await expect(window.getByTestId("version-top-bar")).toBeVisible({ timeout: 10_000 });
        await probeMatrix(app, window, report, "versions-readonly");
        await applyViewport(app, window, VP_SMALLEST);
        await applyVariant(window, VAR_ZH_DARK);
        await probeKeyboard(window, report, "versions-readonly", VP_SMALLEST, VAR_ZH_DARK, 25);

        await applyViewport(app, window, VP_DESKTOP);
        await applyVariant(window, VAR_EN_LIGHT);
        await window.getByTestId("version-bar-compare").click();
        await expect(window.getByTestId("version-compare-body")).toBeVisible({ timeout: 10_000 });
        await probeMatrix(app, window, report, "versions-compare");
        await applyViewport(app, window, VP_SMALLEST);
        await applyVariant(window, VAR_ZH_DARK);
        await probeKeyboard(window, report, "versions-compare", VP_SMALLEST, VAR_ZH_DARK, 25);
      });
    } finally {
      await app.close().catch(() => undefined);
    }
  } finally {
    await removeDataFolder(dataDir);
  }
});
