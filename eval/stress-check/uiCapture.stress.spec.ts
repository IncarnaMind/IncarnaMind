import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { chmod, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openDocumentFromAll, openFromAllByKey } from "../../e2e/all";
import {
  acceptPlainTextKeys,
  blocksUpdate,
  claudeCodeInHome,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  exportFromMenu,
  frontMind,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  mindNode,
  motionSettled,
  newMind,
  noteCheck,
  openDocumentAt,
  openExportOptions,
  openShareSheet,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setWindowSize,
  writeNote,
} from "../../e2e/app";
import type { CitationAttributes, CoreBridge } from "../../src/core/api";
import { startReferenceServices } from "../../tests/helpers/referenceServices";
import {
  build30SlideDeck,
  build50PageWordReport,
  build80ReferencePaper,
  build1200RowWorkbook,
  buildReferenceCorpus,
  buildRoundTripDocx,
  buildSmallReferencePdf,
  buildTruthNote,
} from "./fixtures";

const REVIEW_DIR = resolve(__dirname, "..", "results", "ui-review");
const STILLS_DIR = join(REVIEW_DIR, "stills");
mkdirSync(STILLS_DIR, { recursive: true });
const STRESS_OWN_AI = resolve(__dirname, "stressOwnAi.mjs");

interface CapturedStill {
  id: string;
  screen: string;
  state: string;
  lang: "en" | "zh-CN";
  theme: "light" | "dark";
  width: number;
  height: number;
  file: string;
  notes: string[];
}

const captured: CapturedStill[] = [];

async function setTheme(window: Page, theme: "light" | "dark") {
  await window.evaluate(async (appearance) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance } });
  }, theme);
  await expect(window.locator("html")).toHaveAttribute("data-theme", theme);
}

/** Checks for horizontal overflow, clipping, and overlapping text on visible controls. */
async function collectDomAuditNotes(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const notes: string[] = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (document.documentElement.scrollWidth > vw + 2) {
      notes.push(
        `Horizontal page overflow: scrollWidth=${document.documentElement.scrollWidth} > innerWidth=${vw}`,
      );
    }
    const selectors = [
      '[data-testid="note-check"]',
      '[data-testid="note-check-stop"]',
      '[data-testid="check-card"]',
      '[data-testid="claim-card"]',
      '[data-testid="file-check-card"]',
      '[data-testid="export-dialog"]',
      '[data-testid="export-result"]',
      '[data-testid="share-dialog"]',
      '[data-testid="references-line"]',
    ];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll<HTMLElement>(sel)) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.right > vw + 2) {
          notes.push(`Clipped right: ${sel} right=${Math.round(rect.right)} > vw=${vw}`);
        }
        if (rect.left < -2) {
          notes.push(`Clipped left: ${sel} left=${Math.round(rect.left)} < 0`);
        }
        if (rect.bottom > vh + 2) {
          notes.push(`Extends past bottom: ${sel} bottom=${Math.round(rect.bottom)} > vh=${vh}`);
        }
      }
    }
    // Check visible buttons for text clipping (scrollWidth > clientWidth) without ellipsis
    for (const btn of document.querySelectorAll<HTMLElement>("button")) {
      const rect = btn.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = getComputedStyle(btn);
      if (btn.scrollWidth > btn.clientWidth + 4 && style.textOverflow !== "ellipsis") {
        const label = (btn.innerText || btn.getAttribute("aria-label") || "").trim().slice(0, 40);
        if (label)
          notes.push(
            `Button text may clip: "${label}" (${btn.scrollWidth}px > ${btn.clientWidth}px)`,
          );
      }
    }
    return notes;
  });
}

async function snap(
  app: Parameters<typeof setWindowSize>[0],
  window: Page,
  meta: Omit<CapturedStill, "file" | "notes">,
  extraNotes: string[] = [],
) {
  await setWindowSize(app, window, meta.width, meta.height);
  await setLanguage(window, meta.lang);
  await setTheme(window, meta.theme);
  await window.mouse.move(meta.width / 2, meta.height - 120);
  await motionSettled(window);
  const domNotes = await collectDomAuditNotes(window);
  const file = `stills/${meta.id}.png`;
  await window.screenshot({ path: join(REVIEW_DIR, file), animations: "disabled" });
  captured.push({
    ...meta,
    file,
    notes: [...domNotes, ...extraNotes],
  });
}

function writeReviewIndexHtml() {
  const esc = (s: string) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const rows = captured
    .map(
      (c) => `
    <section class="still-card ${c.notes.some((n) => /Clipped|overflow|Extends|clip/i.test(n)) ? "has-issue" : ""}">
      <div class="meta">
        <h2>${esc(c.screen)} — ${esc(c.state)}</h2>
        <span class="tag">${esc(c.lang)}</span>
        <span class="tag">${esc(c.theme)}</span>
        <span class="tag">${c.width}×${c.height}</span>
      </div>
      <div class="grid">
        <a href="${esc(c.file)}" target="_blank"><img src="${esc(c.file)}" alt="${esc(c.id)}" loading="lazy" /></a>
        <div class="notes">
          <h3>Audit Notes</h3>
          ${
            c.notes.length > 0
              ? `<ul>${c.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`
              : `<p class="ok">No automated layout overflow/clipping detected.</p>`
          }
        </div>
      </div>
    </section>`,
    )
    .join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Check Area UI/UX Review Stills (#4226)</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 24px; background: #f4f5f7; color: #17191c; }
  h1 { font-size: 24px; margin: 0 0 8px; }
  .summary { color: #4a4f57; margin-bottom: 24px; }
  .still-card { background: #fff; border: 1px solid #e3e5e9; border-radius: 10px; padding: 16px; margin-bottom: 20px; }
  .still-card.has-issue { border-color: #d97706; }
  .meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  .meta h2 { font-size: 16px; margin: 0; }
  .tag { background: #eef0f3; color: #4a4f57; font-size: 12px; padding: 2px 8px; border-radius: 999px; }
  .grid { display: grid; grid-template-columns: 2fr 1fr; gap: 16px; align-items: start; }
  img { width: 100%; border: 1px solid #e3e5e9; border-radius: 6px; display: block; }
  .notes h3 { font-size: 14px; margin: 0 0 8px; }
  .notes ul { margin: 0; padding-left: 18px; font-size: 13px; line-height: 1.5; }
  .ok { color: #166534; font-size: 13px; margin: 0; }
  table.states { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e3e5e9; border-radius: 10px; margin-bottom: 24px; font-size: 13px; }
  table.states th, table.states td { border: 1px solid #e3e5e9; padding: 8px 10px; text-align: left; vertical-align: top; }
  table.states th { background: #f8f9fb; font-weight: 600; }
</style>
</head>
<body>
  <h1>Check Area — UI/UX Full-Window Review Stills (#4226)</h1>
  <p class="summary">Total captures: ${captured.length}. Test data only. Viewports: 1100×800 and 1600×1000, EN &amp; zh-CN, Light &amp; Dark.</p>
  <h2>Unified Check Control States (Notes, Files, Canvases)</h2>
  <table class="states">
    <thead>
      <tr>
        <th>State</th>
        <th><code>data-state</code></th>
        <th>English</th>
        <th>Simplified Chinese</th>
        <th>Visual (28 px pill, same place &amp; size)</th>
        <th>Count meaning</th>
        <th>Click action</th>
      </tr>
    </thead>
    <tbody>
      <tr><td>1. Never checked</td><td><code>check</code></td><td>Check</td><td>核对</td><td>Primary ink pill, word alone (no tick)</td><td>None (never shows sentence count)</td><td>Runs Check in one press (no card first)</td></tr>
      <tr><td>2. Checking with progress</td><td><code>checking</code></td><td>Checking… 1 of 2 / Checking… / Reading…</td><td>正在核对 1/2… / 正在核对… / 正在读取…</td><td>Neutral framed pill, pulsing dot + Stop button beside it</td><td>Progress only (done / total)</td><td>Opens progress card; Stop stops run</td></tr>
      <tr><td>3. All supported</td><td><code>checked</code></td><td>Checked</td><td>已核对</td><td>Quiet framed pill with green check (<code>--color-success</code>)</td><td>None</td><td>Opens Checks summary card</td></tr>
      <tr><td>4. Some need a look</td><td><code>look</code></td><td>2 need a look (compact: 2)</td><td>需要留意 2 处 (compact: 2)</td><td>Warning wash pill &amp; ink, worst finding’s mark (<code>≠</code> when contradicted, <code>!</code> when unsupported, matching the margin)</td><td>Count of claims needing a look</td><td>Opens Checks summary card</td></tr>
      <tr><td>5. Out of date after edit</td><td><code>check</code> (<code>data-outdated</code>)</td><td>Check again</td><td>重新核对</td><td>Primary ink pill, word alone (no tick)</td><td>None (tooltip names new/edited count)</td><td>Re-checks new/edited sentences in one press</td></tr>
      <tr><td>6a. Nothing to check yet (Note / meeting Note)</td><td><code>unavailable</code></td><td>Check (disabled)</td><td>核对 (禁用)</td><td>Muted outlined pill, word alone (no tick), stays in place (never appears/disappears while typing, conversing, or recording)</td><td>None (tip: "Nothing to check yet" / "Available once notes are written" / "Accept or reject changes first")</td><td>Disabled (no-op)</td></tr>
      <tr><td>6b. Cannot be checked (File / Canvas)</td><td><code>unavailable</code></td><td>Check (disabled)</td><td>核对 (禁用)</td><td>Muted outlined pill, word alone (no tick), stays in place</td><td>None (tip: "Can’t check this file")</td><td>Disabled (no-op)</td></tr>
      <tr><td>7. Failed</td><td><code>failed</code></td><td>Check failed (compact: Failed)</td><td>核对失败 (compact: 失败)</td><td>Quiet framed neutral pill, <code>!</code> alert mark, no colour</td><td>None (tooltip holds plain problem)</td><td>Opens card with problem + Sign in / Check again</td></tr>
    </tbody>
  </table>
  ${rows}
</body>
</html>`;
  writeFileSync(join(REVIEW_DIR, "index.html"), html, "utf8");
  writeFileSync(join(REVIEW_DIR, "stills.json"), JSON.stringify(captured, null, 2), "utf8");
}

test.describe("UI/UX Full-Window Capture Suite for Check (#4226)", () => {
  test.afterAll(() => {
    writeReviewIndexHtml();
  });

  test("Capture Note Check screens (empty, idle, working, checked, claim card, check summary, failed/signed-out, Export, Share, Word import)", async () => {
    const dataDir = await createDataFolder();
    const sources = await realpath(await createDataFolder());
    const home = await realpath(await createDataFolder());
    const bin = await realpath(await createDataFolder());
    const out = await realpath(await createDataFolder());
    const configPath = join(bin, "stress-config.json");
    const holdPath = join(bin, "hold");

    try {
      await writeFile(
        join(bin, "claude"),
        `#!/bin/sh\nexec "${process.execPath}" "${STRESS_OWN_AI}" "$@"\n`,
      );
      await chmod(join(bin, "claude"), 0o755);
      await claudeCodeInHome(home);

      const corpusPath = join(
        sources,
        "National Maritime Operations Register 2025 Long Filename Audit Copy.md",
      );
      await writeFile(corpusPath, buildReferenceCorpus("en", 40));
      const pdfPath = join(sources, "Harbour Annual Ledger 2025.pdf");
      await writeFile(pdfPath, buildSmallReferencePdf("en"));
      const truth = buildTruthNote(30, "en");

      const writeCfg = (mode: "normal" | "slow-batch" | "signed-out") =>
        writeFileSync(
          configPath,
          JSON.stringify({
            mode,
            holdFile: mode === "slow-batch" ? holdPath : undefined,
            truth: truth.map((t) => ({
              match: t.text,
              verdict:
                t.expected === "not-found"
                  ? "not found"
                  : t.expected === "own-view"
                    ? "own view"
                    : t.expected,
              sourceQuote: t.sourceQuote,
              wrongFragment: t.wrongFragment,
              rightFragment: t.rightFragment,
            })),
          }),
        );
      writeCfg("normal");

      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: join(bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        const folderId = await window.evaluate(
          async (files) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const folder = await bridge.createLibraryGroup({
              name: "Maritime Audit & Long Folder Name Stress Review",
              description: "",
            });
            await bridge.addDocuments(files, { groupId: folder.id });
            await bridge.setAgentsEnabled(true);
            await bridge.connectAgent({
              name: "Claude Code",
              client: "claude-code",
              folderIds: [folder.id],
            });
            return folder.id;
          },
          [corpusPath, pdfPath],
        );
        await expectReadyDocuments(window, 2);

        // 1. Cannot be checked (Empty Note — unavailable state in EN/zh-CN, Light/Dark)
        await newMind(window);
        await expect(noteCheck(window)).toHaveAttribute("data-state", "unavailable");
        for (const [lang, theme, width, height] of [
          ["en", "light", 1100, 800],
          ["en", "dark", 1600, 1000],
          ["zh-CN", "light", 1100, 800],
          ["zh-CN", "dark", 1600, 1000],
        ] as const) {
          await snap(app, window, {
            id: `check-state-unavailable-${lang}-${theme}-${width}`,
            screen: "Check Control — 6. Cannot Be Checked (Empty Note)",
            state: "unavailable (muted pill in place)",
            lang,
            theme,
            width,
            height,
          });
        }

        // 2. Populated 30-sentence Note with long title — Idle before Check
        const longTitle =
          "Comprehensive 2025 Maritime Operations & Terminal Financial Verification Memorandum (Long Title Stress Test)";
        const mindId = await writeNote(
          window,
          longTitle,
          truth.map((t) => ({ text: t.text })),
          { folderId },
        );
        await openFromAllByKey(window, `mind:${mindId}`);
        await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);

        for (const [lang, theme, width, height] of [
          ["en", "light", 1100, 800],
          ["en", "dark", 1600, 1000],
          ["zh-CN", "light", 1100, 800],
          ["zh-CN", "dark", 1600, 1000],
        ] as const) {
          await snap(app, window, {
            id: `note-idle-${lang}-${theme}-${width}`,
            screen: "Note Check",
            state: "Idle (30 sentences, long title)",
            lang,
            theme,
            width,
            height,
          });
        }

        // 3. Working state (mid-Check with Stop button visible)
        writeFileSync(holdPath, "hold");
        writeCfg("slow-batch");
        await setLanguage(window, "en");
        await setTheme(window, "light");
        await setWindowSize(app, window, 1100, 800);
        await pointAndClick(window, noteCheck(window));
        await expect(noteCheck(window)).toHaveAttribute("data-state", "checking", {
          timeout: 30_000,
        });
        await expect(noteCheck(window).locator(".note-check-words")).toHaveText(/\d+/, {
          timeout: 30_000,
        });
        for (const [lang, theme, width, height] of [
          ["en", "light", 1100, 800],
          ["en", "dark", 1600, 1000],
          ["zh-CN", "light", 1100, 800],
          ["zh-CN", "dark", 1600, 1000],
        ] as const) {
          await snap(app, window, {
            id: `check-state-checking-${lang}-${theme}-${width}`,
            screen: "Check Control — 2. Checking With Progress",
            state: "checking (progress + Stop)",
            lang,
            theme,
            width,
            height,
          });
        }

        // Release hold and let Check finish
        writeCfg("normal");
        const { unlinkSync } = await import("node:fs");
        unlinkSync(holdPath);
        await expect(noteCheck(window)).not.toHaveAttribute("data-state", "checking", {
          timeout: 120_000,
        });

        // 4. Checked state + Check summary card open + Claim card open (Contradicted)
        for (const [lang, theme, width, height] of [
          ["en", "light", 1100, 800],
          ["en", "dark", 1600, 1000],
          ["zh-CN", "light", 1100, 800],
          ["zh-CN", "dark", 1600, 1000],
        ] as const) {
          await snap(app, window, {
            id: `note-checked-${lang}-${theme}-${width}`,
            screen: "Note Check",
            state: "Checked (30 sentences, marks in margin)",
            lang,
            theme,
            width,
            height,
          });
        }

        // Open Check summary card
        await setLanguage(window, "en");
        await setTheme(window, "light");
        await setWindowSize(app, window, 1100, 800);
        await pointAndClick(window, noteCheck(window));
        await expect(window.getByTestId("check-card")).toBeVisible();
        await snap(app, window, {
          id: "check-card-en-light-1100",
          screen: "Check Summary Card",
          state: "Open (30 sentences)",
          lang: "en",
          theme: "light",
          width: 1100,
          height: 800,
        });
        await snap(app, window, {
          id: "check-card-zh-dark-1600",
          screen: "Check Summary Card",
          state: "Open (30 sentences)",
          lang: "zh-CN",
          theme: "dark",
          width: 1600,
          height: 1000,
        });
        await window.keyboard.press("Escape");

        // Open Contradicted Claim Card + Jump to Passage
        const contradicted = window
          .locator('[data-testid="claim-mark"][data-check="contradicted"]')
          .first();
        await pointAndClick(window, contradicted);
        await expect(window.getByTestId("claim-card")).toBeVisible();
        await snap(app, window, {
          id: "claim-card-contradicted-en-light-1100",
          screen: "Claim Check Card",
          state: "Contradicted card open",
          lang: "en",
          theme: "light",
          width: 1100,
          height: 800,
        });
        await snap(app, window, {
          id: "claim-card-contradicted-zh-dark-1600",
          screen: "Claim Check Card",
          state: "Contradicted card open",
          lang: "zh-CN",
          theme: "dark",
          width: 1600,
          height: 1000,
        });
        // Click quote to open side-by-side Document viewer
        await pointAndClick(
          window,
          window.getByTestId("claim-card").getByTestId("claim-open-quote").first(),
        );
        await expect(
          window.getByRole("region", { name: /Document viewer|文档查看器/ }),
        ).toBeVisible({ timeout: 15_000 });
        await snap(app, window, {
          id: "passage-jump-en-light-1600",
          screen: "Note + Document Viewer Passage Jump",
          state: "Side-by-side viewer opened from Claim card",
          lang: "en",
          theme: "light",
          width: 1600,
          height: 1000,
        });
        // Close the side-by-side Document tab so subsequent Note Check captures target the Note cleanly.
        const docTab = window.getByTestId("document-tab").first();
        if (await docTab.isVisible().catch(() => false)) {
          await pointAndClick(window, docTab.locator("..").getByTestId("tab-close"));
          await expect(window.getByTestId("document-tab")).toHaveCount(0);
        }

        // 5. Export options dialog, Export result line & Share dialog
        await setOutputLocation(window, out);
        await openExportOptions(window);
        await expect(window.getByTestId("export-dialog")).toBeVisible();
        await snap(app, window, {
          id: "export-dialog-en-light-1100",
          screen: "Export Options Dialog",
          state: "Open",
          lang: "en",
          theme: "light",
          width: 1100,
          height: 800,
        });
        await snap(app, window, {
          id: "export-dialog-zh-dark-1600",
          screen: "Export Options Dialog",
          state: "Open",
          lang: "zh-CN",
          theme: "dark",
          width: 1600,
          height: 1000,
        });
        await window.keyboard.press("Escape");

        await setLanguage(window, "en");
        await setTheme(window, "light");
        await exportFromMenu(window, "docx");
        await expect(window.getByTestId("export-result")).toBeVisible();
        await snap(app, window, {
          id: "export-result-docx-en-light-1100",
          screen: "Export Result Line (Word w/ Check Comments)",
          state: "Saved",
          lang: "en",
          theme: "light",
          width: 1100,
          height: 800,
        });

        await exportFromMenu(window, "pdf");
        await snap(app, window, {
          id: "export-result-pdf-zh-dark-1100",
          screen: "Export Result Line (PDF Unmarked Warning)",
          state: "Unmarked warning",
          lang: "zh-CN",
          theme: "dark",
          width: 1100,
          height: 800,
        });

        // Share dialog (add 2 citations first so share contents show)
        const [doc] = await window.evaluate(() =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
        );
        if (doc) {
          const citeAttr: CitationAttributes = {
            passageId: "p-1",
            documentId: doc.id,
            documentName: doc.name,
            contentHash: doc.contentHash,
            pageFrom: 1,
            pageTo: 1,
            location: { kind: "lines", from: 1, to: 1 },
            quote: "Entry F001",
            check: "found",
            checkReason: null,
          };
          await window.evaluate(
            async ({ id, bytes }) => {
              const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              await bridge.applyMindUpdate(id, new Uint8Array(bytes));
            },
            {
              id: mindId,
              bytes: Array.from(
                blocksUpdate([
                  mindNode("paragraph", { id: randomUUID() }, [
                    "Cited summary ",
                    mindNode("citation", { ...citeAttr }),
                    ".",
                  ]),
                ]),
              ),
            },
          );
        }
        await openShareSheet(window);
        await expect(window.getByTestId("share-dialog")).toBeVisible();
        await snap(app, window, {
          id: "share-dialog-en-light-1100",
          screen: "Share as Web Page Dialog",
          state: "Open",
          lang: "en",
          theme: "light",
          width: 1100,
          height: 800,
        });
        await snap(app, window, {
          id: "share-dialog-zh-dark-1600",
          screen: "Share as Web Page Dialog",
          state: "Open",
          lang: "zh-CN",
          theme: "dark",
          width: 1600,
          height: 1000,
        });
        await window.keyboard.press("Escape");

        // 6. All supported + Out of date after an edit (Check Control states 3 & 5)
        const cleanSentences = truth.filter((t) => t.expected === "supported").slice(0, 3);
        const cleanMind = await writeNote(
          window,
          "Clean Supported Note",
          cleanSentences.map((t) => ({ text: t.text })),
          { folderId },
        );
        await openFromAllByKey(window, `mind:${cleanMind}`);
        await expect(frontMind(window)).toHaveAttribute("data-mind-id", cleanMind);
        await pointAndClick(window, noteCheck(window));
        await expect(noteCheck(window)).toHaveAttribute("data-state", "checked", {
          timeout: 60_000,
        });
        for (const [lang, theme, width, height] of [
          ["en", "light", 1100, 800],
          ["en", "dark", 1600, 1000],
          ["zh-CN", "light", 1100, 800],
          ["zh-CN", "dark", 1600, 1000],
        ] as const) {
          await snap(app, window, {
            id: `check-state-checked-${lang}-${theme}-${width}`,
            screen: "Check Control — 3. All Supported",
            state: "checked (quiet neutral pill, no colour)",
            lang,
            theme,
            width,
            height,
          });
        }
        // Edit the checked Note to trigger State 5 (Out of date after an edit -> Check again)
        const cleanEditor = frontMind(window).getByTestId("mind-editor");
        await pointAndClick(window, cleanEditor);
        await window.keyboard.press("End");
        await window.keyboard.type(" In December 2025 the terminal logged 12 extra arrivals.");
        await expect(noteCheck(window)).toHaveAttribute("data-state", "check");
        await expect(noteCheck(window)).toHaveAttribute("data-outdated", "");
        for (const [lang, theme, width, height] of [
          ["en", "light", 1100, 800],
          ["en", "dark", 1600, 1000],
          ["zh-CN", "light", 1100, 800],
          ["zh-CN", "dark", 1600, 1000],
        ] as const) {
          await snap(app, window, {
            id: `check-state-outdated-${lang}-${theme}-${width}`,
            screen: "Check Control — 5. Out of Date After Edit",
            state: "check outdated (Check again / 重新核对)",
            lang,
            theme,
            width,
            height,
          });
        }

        // 7. Failed / signed-out Check state (Check Control state 7)
        writeCfg("signed-out");
        const failMind = await writeNote(
          window,
          "Failed Check State Note",
          truth.slice(0, 3).map((t) => ({ text: t.text })),
          { folderId },
        );
        await openFromAllByKey(window, `mind:${failMind}`);
        await pointAndClick(window, noteCheck(window));
        await expect(noteCheck(window)).toHaveAttribute("data-state", "failed", {
          timeout: 30_000,
        });
        if (!(await window.getByTestId("check-card").isVisible())) {
          await pointAndClick(window, noteCheck(window));
        }
        for (const [lang, theme, width, height] of [
          ["en", "light", 1100, 800],
          ["en", "dark", 1600, 1000],
          ["zh-CN", "light", 1100, 800],
          ["zh-CN", "dark", 1600, 1000],
        ] as const) {
          await snap(app, window, {
            id: `check-state-failed-${lang}-${theme}-${width}`,
            screen: "Check Control — 7. Failed / Signed Out",
            state: "failed (warning pill + error card)",
            lang,
            theme,
            width,
            height,
          });
        }

        // 7. Word Import dialog
        const rtFixture = buildRoundTripDocx("en");
        const rtPath = join(sources, "Maritime Roundtrip Review.docx");
        await writeFile(rtPath, rtFixture.buffer);
        await interceptOpenDialog(app, rtPath);
        await setLanguage(window, "en");
        await setTheme(window, "light");
        await importWordFromMenu(window);
        await snap(app, window, {
          id: "word-import-dialog-en-light-1100",
          screen: "Word Import Dialog",
          state: "Open (someone else's tracked changes & comments)",
          lang: "en",
          theme: "light",
          width: 1100,
          height: 800,
        });
        await window.keyboard.press("Escape");
      } finally {
        await app.close();
      }
    } finally {
      for (const f of [dataDir, sources, home, bin, out]) await removeDataFolder(f);
    }
  });

  test("Capture File Check viewers (50p Word, 30-slide deck, 1200-row workbook, 80-reference paper)", async () => {
    const dataDir = await createDataFolder();
    const sources = await realpath(await createDataFolder());
    const home = await realpath(await createDataFolder());
    const bin = await realpath(await createDataFolder());
    const configPath = join(bin, "stress-config.json");
    const paper = build80ReferencePaper();
    const services = await startReferenceServices({
      works: paper.crossrefWorks,
      openalex: paper.openAlexWorks,
    });

    try {
      await writeFile(
        join(bin, "claude"),
        `#!/bin/sh\nexec "${process.execPath}" "${STRESS_OWN_AI}" "$@"\n`,
      );
      await chmod(join(bin, "claude"), 0o755);
      await claudeCodeInHome(home);
      await writeFile(
        configPath,
        JSON.stringify({
          mode: "normal",
          truth: [
            {
              match: "Alderwick Berth 1 handled 511 vessels",
              verdict: "supported",
              sourceQuote:
                "In 2025 Alderwick Berth 1 handled 511 vessels and generated $17 million in revenue.",
            },
          ],
        }),
      );

      const pdfPath = join(sources, "Coastal Sediment 80 References Long Paper Title.pdf");
      const docxPath = join(sources, "50-Page Maritime Audit Report.docx");
      const pptxPath = join(sources, "30-Slide Operations Deck.pptx");
      const xlsxPath = join(sources, "1200-Row Maritime Workbook.xlsx");
      const notesPath = join(sources, "Notes.md");

      await writeFile(pdfPath, paper.pdf);
      await writeFile(docxPath, build50PageWordReport("en").buffer);
      await writeFile(pptxPath, build30SlideDeck().buffer);
      await writeFile(xlsxPath, build1200RowWorkbook().buffer);
      await writeFile(
        notesPath,
        "# Notes\n\nIn 2025 Alderwick Berth 1 handled 511 vessels and generated $17 million in revenue.\n",
      );

      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: join(bin, "claude"),
        referenceLookup: services.url,
        extraEnv: { INCARNAMIND_STRESS_CONFIG: configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1100, 800);
        await window.evaluate(
          async (files) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const folder = await bridge.createLibraryGroup({
              name: "File Viewer Stress",
              description: "",
            });
            await bridge.addDocuments(files, { groupId: folder.id });
            await bridge.setAgentsEnabled(true);
            await bridge.connectAgent({
              name: "Claude Code",
              client: "claude-code",
              folderIds: [folder.id],
            });
          },
          [pdfPath, docxPath, pptxPath, xlsxPath, notesPath],
        );
        await expectReadyDocuments(window, 4);
        await expect
          .poll(async () =>
            window.evaluate(async () => {
              const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              const all = await bridge.listDocuments();
              return all.filter((d) => d.status === "ready" || d.status === "no-text").length;
            }),
          )
          .toBe(5);
        const docs = await window.evaluate(() =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
        );

        // Capture Word, Deck, and Workbook viewers with File Check button
        for (const [kind, label] of [
          ["docx", "50-Page Word Viewer"],
          ["pptx", "30-Slide Deck Viewer"],
          ["xlsx", "1200-Row Workbook Viewer"],
        ] as const) {
          const doc = docs.find((d) => d.kind === kind);
          if (!doc) continue;
          await openDocumentAt(window, { documentId: doc.id });
          if (kind === "docx") {
            await window
              .locator(".docx-wrapper, [data-testid='docx-view'] section")
              .first()
              .waitFor({ timeout: 15_000 })
              .catch(() => {});
          }
          await snap(app, window, {
            id: `file-viewer-${kind}-en-light-1100`,
            screen: label,
            state: "Idle (Check button in toolbar)",
            lang: "en",
            theme: "light",
            width: 1100,
            height: 800,
          });
          await snap(app, window, {
            id: `file-viewer-${kind}-zh-dark-1600`,
            screen: label,
            state: "Idle (Check button in toolbar)",
            lang: "zh-CN",
            theme: "dark",
            width: 1600,
            height: 1000,
          });
        }

        // Capture 80-reference check card
        await openDocumentFromAll(window, "Coastal Sediment 80 References");
        await setLanguage(window, "en");
        await setTheme(window, "light");
        await setWindowSize(app, window, 1100, 800);
        const checkBtn = window.getByTestId("file-check").getByTestId("note-check");
        await pointAndClick(window, checkBtn);
        await expect(checkBtn).not.toHaveAttribute("data-state", /check|checking/, {
          timeout: 90_000,
        });
        if (!(await window.getByTestId("file-check-card").isVisible())) {
          await pointAndClick(window, checkBtn);
        }
        const line = window.getByTestId("references-line");
        await pointAndClick(window, line.getByTestId("references-check"));
        await expect(line.getByTestId("references-done")).toBeVisible({ timeout: 120_000 });

        await snap(app, window, {
          id: "reference-check-80-en-light-1100",
          screen: "Reference Check Card (80 references)",
          state: "Checked (80 rows, 15 invented flagged first)",
          lang: "en",
          theme: "light",
          width: 1100,
          height: 800,
        });
        await snap(app, window, {
          id: "reference-check-80-zh-dark-1600",
          screen: "Reference Check Card (80 references)",
          state: "Checked (80 rows, 15 invented flagged first)",
          lang: "zh-CN",
          theme: "dark",
          width: 1600,
          height: 1000,
        });
      } finally {
        await app.close();
      }
    } finally {
      await services.close();
      for (const f of [dataDir, sources, home, bin]) await removeDataFolder(f);
    }
  });

  test("Capture all 7 Check control states for a File and a meeting Note (EN & zh-CN, light & dark) + narrow image header", async () => {
    const dataDir = await createDataFolder();
    const sources = await realpath(await createDataFolder());
    const home = await realpath(await createDataFolder());
    const bin = await realpath(await createDataFolder());
    const configPath = join(bin, "stress-config.json");
    const holdPath = join(bin, "hold-states");

    try {
      await writeFile(
        join(bin, "claude"),
        `#!/bin/sh\nexec "${process.execPath}" "${STRESS_OWN_AI}" "$@"\n`,
      );
      await chmod(join(bin, "claude"), 0o755);
      await claudeCodeInHome(home);

      const truth = buildTruthNote(6, "en");
      const supportedSentence = truth.find((t) => t.expected === "supported")!;
      const contradictedSentence = truth.find((t) => t.expected === "contradicted")!;
      const corpusPath = join(sources, "Maritime Register 2025.md");
      const cleanFilePath = join(sources, "Clean Summary.md");
      const lookFilePath = join(sources, "Audit Findings.md");
      const failFilePath = join(sources, "Failing Draft.md");
      const pngPath = join(sources, "Harbour Chart.png");
      await writeFile(corpusPath, buildReferenceCorpus("en", 15));
      await writeFile(cleanFilePath, `# Clean Summary\n\n${supportedSentence.text}\n`);
      await writeFile(
        lookFilePath,
        `# Audit Findings\n\n${supportedSentence.text}\n\n${contradictedSentence.text}\n`,
      );
      await writeFile(failFilePath, `# Failing Draft\n\n${supportedSentence.text}\n`);
      // Minimal valid 1x1 PNG
      await writeFile(
        pngPath,
        Buffer.from(
          "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082",
          "hex",
        ),
      );

      const writeCfg = (mode: "normal" | "slow-batch" | "signed-out", holdBeforeReport = false) =>
        writeFileSync(
          configPath,
          JSON.stringify({
            mode,
            holdBeforeReport,
            holdFile: holdBeforeReport || mode === "slow-batch" ? holdPath : undefined,
            truth: truth.map((t) => ({
              match: t.text,
              verdict:
                t.expected === "not-found"
                  ? "not found"
                  : t.expected === "own-view"
                    ? "own view"
                    : t.expected,
              sourceQuote: t.sourceQuote,
              wrongFragment: t.wrongFragment,
              rightFragment: t.rightFragment,
            })),
          }),
        );
      writeCfg("normal");

      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: join(bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1100, 800);
        const folderId = await window.evaluate(
          async (files) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const folder = await bridge.createLibraryGroup({
              name: "Control States",
              description: "",
            });
            await bridge.addDocuments(files, { groupId: folder.id });
            await bridge.setAgentsEnabled(true);
            await bridge.connectAgent({
              name: "Claude Code",
              client: "claude-code",
              folderIds: [folder.id],
            });
            return folder.id;
          },
          [corpusPath, cleanFilePath, lookFilePath, failFilePath, pngPath],
        );
        await expectReadyDocuments(window, 4);
        await expect
          .poll(async () =>
            window.evaluate(async () => {
              const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              const all = await bridge.listDocuments();
              return all.filter((d) => d.status === "ready" || d.status === "no-text").length;
            }),
          )
          .toBe(5);
        const docs = await window.evaluate(() =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
        );
        const cleanDoc = docs.find((d) => d.name.includes("Clean Summary"))!;
        const lookDoc = docs.find((d) => d.name.includes("Audit Findings"))!;
        const failDoc = docs.find((d) => d.name.includes("Failing Draft"))!;
        const imgDoc = docs.find((d) => d.kind === "image")!;

        const snapPair = async (idPrefix: string, screen: string, state: string) => {
          for (const [lang, theme, width, height] of [
            ["en", "light", 1100, 800],
            ["zh-CN", "dark", 1100, 800],
          ] as const) {
            await snap(app, window, {
              id: `${idPrefix}-${lang}-${theme}`,
              screen,
              state,
              lang,
              theme,
              width,
              height,
            });
          }
        };

        // --- File Check Control States ---
        // File 1: Never checked
        await openDocumentAt(window, { documentId: cleanDoc.id });
        const fileBtn = window.getByTestId("file-check").getByTestId("note-check");
        await expect(fileBtn).toHaveAttribute("data-state", "check");
        await snapPair("file-state-1-never", "File Check Control — 1. Never checked", "check");

        // File 2: Checking with progress
        writeFileSync(holdPath, "hold");
        writeCfg("normal", true);
        await pointAndClick(window, fileBtn);
        await expect(fileBtn).toHaveAttribute("data-state", "checking", { timeout: 30_000 });
        await snapPair("file-state-2-checking", "File Check Control — 2. Checking", "checking");
        writeFileSync(configPath, JSON.stringify({ mode: "normal", truth: [] }));
        await window.evaluate(() => {});
        const { unlinkSync, existsSync } = await import("node:fs");
        writeCfg("normal", false);
        if (existsSync(holdPath)) unlinkSync(holdPath);

        // File 3: All supported (green check)
        await expect(fileBtn).toHaveAttribute("data-state", "checked", { timeout: 60_000 });
        await expect(fileBtn).toHaveAttribute("data-tone", "success");
        await snapPair(
          "file-state-3-checked",
          "File Check Control — 3. All supported",
          "checked (green)",
        );

        // File 4: Some need a look (contradicted ≠ mark)
        await openDocumentAt(window, { documentId: lookDoc.id });
        await pointAndClick(window, fileBtn);
        await expect(fileBtn).toHaveAttribute("data-state", "look", { timeout: 60_000 });
        await snapPair(
          "file-state-4-look",
          "File Check Control — 4. Some need a look",
          "look (contradicted ≠)",
        );

        // File 6: Cannot be checked (Image) + verify Tags stays visible and Check pill fits inside header at 900, 1100, and 1600
        await openDocumentAt(window, { documentId: imgDoc.id });
        await expect(fileBtn).toHaveAttribute("data-state", "unavailable");
        await expect(fileBtn).toBeDisabled();
        for (const [width, height] of [
          [1600, 1000],
          [1100, 800],
          [900, 700],
        ] as const) {
          await setWindowSize(app, window, width, height);
          const header = window.getByTestId("viewer-header");
          await expect(
            header.getByTestId("document-tags-menu"),
            `Tags button must stay visible on image header at ${width}px`,
          ).toBeVisible();
          await expect(fileBtn).toBeVisible();
          const fit = await window.evaluate(() => {
            const hdr = document.querySelector<HTMLElement>('[data-testid="viewer-header"]');
            const pill = hdr?.querySelector<HTMLElement>(
              '[data-testid="file-check"] [data-testid="note-check"]',
            );
            if (!hdr || !pill) return null;
            const hr = hdr.getBoundingClientRect();
            const pr = pill.getBoundingClientRect();
            return {
              overflow: hdr.scrollWidth - hdr.clientWidth,
              pillRightDiff: pr.right - hr.right,
              pillLeftDiff: pr.left - hr.left,
            };
          });
          expect(fit, `viewer-header fit at ${width}px`).not.toBeNull();
          expect(fit!.overflow, `viewer-header overflow at ${width}px`).toBeLessThanOrEqual(2);
          expect(fit!.pillRightDiff, `Check pill right edge at ${width}px`).toBeLessThanOrEqual(1);
          expect(fit!.pillLeftDiff, `Check pill left edge at ${width}px`).toBeGreaterThanOrEqual(
            -1,
          );
        }
        await snapPair(
          "file-state-6-unavailable",
          "File Check Control — 6. Cannot be checked (Image)",
          "unavailable (disabled)",
        );

        // File 7: Failed
        writeCfg("signed-out");
        await openDocumentAt(window, { documentId: failDoc.id });
        await pointAndClick(window, fileBtn);
        await expect(fileBtn).toHaveAttribute("data-state", "failed", { timeout: 30_000 });
        await snapPair("file-state-7-failed", "File Check Control — 7. Failed", "failed");

        // --- Meeting Note Check Control States ---
        writeCfg("normal");
        const meeting = await window.evaluate(async (fId) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return bridge.createMeeting({ folderId: fId });
        }, folderId);
        await openFromAllByKey(window, `mind:${meeting.mindId}`);
        const meetBtn = noteCheck(window);

        // Meeting 6: Empty meeting Note (unavailable, disabled)
        await expect(meetBtn).toHaveAttribute("data-state", "unavailable");
        await expect(meetBtn).toBeDisabled();
        await snapPair(
          "meeting-state-6-unavailable",
          "Meeting Note Check Control — 6. Empty (unavailable)",
          "unavailable (disabled)",
        );

        // Meeting 1: Never checked
        await window.evaluate(
          async ({ id, bytes }) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            await bridge.applyMindUpdate(id, new Uint8Array(bytes));
          },
          {
            id: meeting.mindId,
            bytes: Array.from(
              blocksUpdate([mindNode("paragraph", { id: randomUUID() }, [supportedSentence.text])]),
            ),
          },
        );
        await expect(meetBtn).toHaveAttribute("data-state", "check");
        await snapPair(
          "meeting-state-1-never",
          "Meeting Note Check Control — 1. Never checked",
          "check",
        );

        // Meeting 2: Checking
        writeFileSync(holdPath, "hold");
        writeCfg("normal", true);
        await pointAndClick(window, meetBtn);
        await expect(meetBtn).toHaveAttribute("data-state", "checking", { timeout: 30_000 });
        await snapPair(
          "meeting-state-2-checking",
          "Meeting Note Check Control — 2. Checking",
          "checking",
        );
        writeCfg("normal", false);
        if (existsSync(holdPath)) unlinkSync(holdPath);

        // Meeting 3: All supported (green)
        await expect(meetBtn).toHaveAttribute("data-state", "checked", { timeout: 60_000 });
        await expect(meetBtn).toHaveAttribute("data-tone", "success");
        await snapPair(
          "meeting-state-3-checked",
          "Meeting Note Check Control — 3. All supported",
          "checked (green)",
        );

        // Meeting 5: Out of date after edit (Check again)
        const editor = frontMind(window).getByTestId("mind-editor");
        await pointAndClick(window, editor);
        await window.keyboard.press("End");
        await window.keyboard.press("Enter");
        await window.keyboard.type(contradictedSentence.text);
        await expect(meetBtn).toHaveAttribute("data-state", "check");
        await expect(meetBtn).toHaveAttribute("data-outdated", "");
        await snapPair(
          "meeting-state-5-outdated",
          "Meeting Note Check Control — 5. Out of date (Check again)",
          "check outdated",
        );

        // Meeting 4: Some need a look (contradicted ≠ mark)
        await pointAndClick(window, meetBtn);
        await expect(meetBtn).toHaveAttribute("data-state", "look", { timeout: 60_000 });
        await snapPair(
          "meeting-state-4-look",
          "Meeting Note Check Control — 4. Some need a look",
          "look (contradicted ≠)",
        );

        // Meeting 7: Failed
        writeCfg("signed-out");
        const failMeeting = await window.evaluate(async (fId) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return bridge.createMeeting({ folderId: fId });
        }, folderId);
        await window.evaluate(
          async ({ id, bytes }) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            await bridge.applyMindUpdate(id, new Uint8Array(bytes));
          },
          {
            id: failMeeting.mindId,
            bytes: Array.from(
              blocksUpdate([mindNode("paragraph", { id: randomUUID() }, [supportedSentence.text])]),
            ),
          },
        );
        await openFromAllByKey(window, `mind:${failMeeting.mindId}`);
        await pointAndClick(window, meetBtn);
        await expect(meetBtn).toHaveAttribute("data-state", "failed", { timeout: 30_000 });
        await snapPair(
          "meeting-state-7-failed",
          "Meeting Note Check Control — 7. Failed",
          "failed",
        );
      } finally {
        await app.close();
      }
    } finally {
      for (const f of [dataDir, sources, home, bin]) await removeDataFolder(f);
    }
  });
});
