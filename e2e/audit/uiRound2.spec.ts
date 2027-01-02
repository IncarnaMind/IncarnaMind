/**
 * Round-2 UI visual audit stills (1280 × 800, Linux): captures every surface not yet settled in
 * round 1 across English light, Simplified Chinese light, and English dark, using realistic
 * harbour concession, credit memo, and steering call content. Runs only when explicitly named.
 */
import { chmod, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge, type Meeting } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { xlsxOf } from "../../tests/helpers/office";
import { buildPdf } from "../../tests/helpers/pdf";
import { para, pptxOf, sp, txBody, xfrm } from "../../tests/helpers/pptx";
import { paragraph, wordFile } from "../../tests/helpers/word";
import { allItem, openAll, openDocumentFromAll } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  confirmFirstRecording,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  openDocumentAt,
  openSettings,
  pointAndClick,
  removeDataFolder,
  runFromPalette,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setWindowSize,
  showSettingsPage,
} from "../app";
import {
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
} from "../ownAiStandIn";
import { installProgram, programAt } from "../program";

const WIDTH = 1280;
const HEIGHT = 800;

async function setTheme(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(
    (mode) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        device: { appearance: mode },
      }),
    appearance,
  );
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

/** Captures full-window 1280 × 800 stills in English and Chinese, light and dark. */
async function snap(
  app: ElectronApplication,
  window: Page,
  name: string,
  reopen?: (language: "en" | "zh-CN") => Promise<void>,
): Promise<void> {
  const testInfo = test.info();
  for (const [language, theme, tag] of [
    ["en", "light", "en-light"],
    ["zh-CN", "light", "zh-light"],
    ["en", "dark", "en-dark"],
    ["zh-CN", "dark", "zh-dark"],
  ] as const) {
    await setLanguage(window, language);
    await setTheme(window, theme);
    await setWindowSize(app, window, WIDTH, HEIGHT);
    if (reopen) await reopen(language);
    await motionSettled(window);
    await window.waitForTimeout(120);
    await window.screenshot({ path: testInfo.outputPath(`${name}--${tag}.png`) });
  }
  await setLanguage(window, "en");
  await setTheme(window, "light");
  await motionSettled(window);
}

const AUDIT_PDF = buildPdf([
  {
    lines: [
      "Harbour Operations Audit 2026",
      "Prepared for the Kestrel Bay Port Authority Finance Committee.",
      "Executive summary: passenger and freight volumes rose 6.4% year on year.",
    ],
  },
  {
    lines: [
      "Section 2: Channel Maintenance and Ferry Punctuality",
      "Annual dredging cost in 2025 was £320,000 across the east channel.",
      "Kestrel Bay operates 18 daily ferry crossings with 94.2% on-time arrival.",
      "Concession lease Clause 14.2 caps tariff adjustments at CPI plus 1.5%.",
    ],
  },
  {
    lines: [
      "Section 3: Capital Reserve and Berth Utilisation",
      "Capital reserve balance stood at £4.8 million on 31 December 2025.",
      "Average berth occupancy across North and South Quays reached 81.5%.",
    ],
  },
]);

const CONCESSION_WORD = wordFile({
  body: [
    paragraph("Kestrel Bay Concession Report — Q3 2026"),
    paragraph(
      "Kestrel Bay operates 18 daily ferry crossings with 94.2% on-time arrival across the peak summer timetable.",
    ),
    paragraph(
      "Annual dredging cost reached £410,000 across the east channel in 2025, exceeding the baseline budget.",
    ),
    paragraph(
      "Under lease Clause 14.2, annual tariff adjustments are capped at CPI plus 1.5% unless capital works trigger a review.",
    ),
    paragraph(
      "We recommend approving Phase 2 slipway reinforcement ahead of the winter timetable.",
    ),
  ].join(""),
});

function build200RowLedger(): Buffer {
  const rows: (string | number)[][] = [
    ["Berth", "Vessel", "Cargo Category", "Calls 2025", "Tariff (£)", "East Channel Share (£)"],
  ];
  const vessels = [
    "MV Kestrel",
    "MV Solent",
    "MV Redstone",
    "MV Aldergrove",
    "MV Beacon",
    "MV Northwind",
  ];
  const cargoes = ["Passenger Ferry", "Ro-Ro Freight", "Coastal Bulk", "Container Feeder"];
  for (let i = 1; i <= 199; i++) {
    rows.push([
      `Berth ${String(i).padStart(3, "0")}`,
      `${vessels[i % vessels.length]} ${Math.ceil(i / 6)}`,
      cargoes[i % cargoes.length] ?? "Ro-Ro Freight",
      12 + (i % 19),
      1850 + i * 15,
      1400 + (i % 11) * 85,
    ]);
  }
  rows.push(["Total — East Channel Dredging", "All vessels", "Maintenance", 18, 410000, 410000]);
  return xlsxOf([{ name: "Operating Ledger 2026", rows }]);
}

const RUN = (text: string, bold = false) =>
  `<a:r><a:rPr lang="en-GB" sz="2200"${bold ? ' b="1"' : ""}/><a:t>${text}</a:t></a:r>`;
const TITLE_RUN = (text: string) =>
  `<a:r><a:rPr lang="en-GB" sz="3200" b="1"/><a:t>${text}</a:t></a:r>`;
const ACCENT_BOX =
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="1E3A5F"/></a:solidFill>';
const ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>';

const EXPANSION_DECK = pptxOf({
  slides: [
    {
      shapes:
        sp({
          id: 2,
          name: "Title",
          spPr: xfrm(600000, 1200000, 7800000, 900000),
          body: txBody(para([TITLE_RUN("Board Review — Port Expansion")])),
        }) +
        sp({
          id: 3,
          name: "Subtitle",
          txBox: true,
          spPr: xfrm(600000, 2300000, 7200000, 600000),
          body: txBody(
            para([RUN("Kestrel Bay Concession · Finance Committee · October 2026")]),
            '<a:bodyPr wrap="square"><a:spAutoFit/></a:bodyPr>',
          ),
        }),
    },
    {
      shapes:
        sp({
          id: 4,
          name: "SlideTitle",
          spPr: xfrm(457200, 350000, 8000000, 650000),
          body: txBody(para([TITLE_RUN("Operating Performance")])),
        }) +
        sp({
          id: 5,
          name: "Metrics",
          txBox: true,
          spPr: xfrm(457200, 1250000, 5600000, 800000),
          body: txBody(
            para([
              RUN("Kestrel Bay operates 18 daily crossings with "),
              RUN("94.2% on-time arrival.", true),
            ]),
            '<a:bodyPr wrap="square"><a:spAutoFit/></a:bodyPr>',
          ),
        }) +
        sp({
          id: 6,
          name: "Dredging",
          txBox: true,
          spPr: xfrm(457200, 2250000, 5600000, 800000),
          body: txBody(
            para([RUN("Annual dredging cost reached £410,000 across the east channel in 2025.")]),
            '<a:bodyPr wrap="square"><a:spAutoFit/></a:bodyPr>',
          ),
        }) +
        sp({
          id: 7,
          name: "Highlight",
          spPr: xfrm(6500000, 1250000, 1900000, 1800000) + ACCENT_BOX,
        }),
    },
    {
      shapes:
        sp({
          id: 8,
          name: "SlideTitle3",
          spPr: xfrm(457200, 350000, 8000000, 650000),
          body: txBody(para([TITLE_RUN("Tariff & Lease Framework")])),
        }) +
        sp({
          id: 9,
          name: "Clause",
          txBox: true,
          spPr: xfrm(457200, 1300000, 7600000, 700000),
          body: txBody(
            para([RUN("Lease Clause 14.2 caps tariff adjustments at CPI plus 1.5%.")]),
            '<a:bodyPr wrap="square"><a:spAutoFit/></a:bodyPr>',
          ),
        }),
    },
    {
      shapes:
        sp({
          id: 10,
          name: "SlideTitle4",
          spPr: xfrm(457200, 350000, 8000000, 650000),
          body: txBody(para([TITLE_RUN("Committee Recommendation")])),
        }) +
        sp({
          id: 11,
          name: "Rec",
          txBox: true,
          spPr: xfrm(457200, 1300000, 7600000, 700000),
          body: txBody(
            para([RUN("Approve Phase 2 slipway reinforcement from the £4.8 million reserve.")]),
            '<a:bodyPr wrap="square"><a:spAutoFit/></a:bodyPr>',
          ),
        }),
    },
  ],
  parts: [{ name: "_rels/.rels", data: ROOT_RELS }],
});

const FILE_TRUTH = [
  { match: "Kestrel Bay Concession Report", verdict: "nothing to check" },
  { match: "Board Review", verdict: "nothing to check" },
  { match: "Operating Performance", verdict: "nothing to check" },
  { match: "Tariff & Lease Framework", verdict: "nothing to check" },
  { match: "Committee Recommendation", verdict: "nothing to check" },
  {
    match: "94.2%",
    verdict: "supported",
    sourceQuote: "Kestrel Bay operates 18 daily ferry crossings with 94.2% on-time arrival.",
  },
  {
    match: "410,000",
    verdict: "contradicted",
    sourceQuote: "Annual dredging cost in 2025 was £320,000 across the east channel.",
    explanation:
      "The 2026 Harbour Operations Audit reports £320,000 for east channel dredging in 2025, not £410,000.",
    change: { replace: "£410,000", with: "£320,000" },
  },
  {
    match: "410000",
    verdict: "contradicted",
    sourceQuote: "Annual dredging cost in 2025 was £320,000 across the east channel.",
    explanation: "The audit records £320,000 for east channel dredging in 2025.",
  },
  {
    match: "Clause 14.2",
    verdict: "supported",
    sourceQuote: "Concession lease Clause 14.2 caps tariff adjustments at CPI plus 1.5%.",
  },
  { match: "We recommend", verdict: "own view" },
  { match: "Approve Phase 2", verdict: "own view" },
];

async function centreOf(locator: Locator): Promise<{ x: number; y: number }> {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error("Locator not visible");
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

test("rows 1–4: Word file, 200-row workbook, deck, and PDF at Citation", async () => {
  test.setTimeout(240_000);
  const dataDir = await createDataFolder();
  const sources = await createDataFolder();
  const ownBin = await createDataFolder();
  const scenarioDir = await createDataFolder();
  const holdFile = join(scenarioDir, "hold-check");
  const readyFile = join(scenarioDir, "ready-check");

  const files = {
    "Harbour Operations Audit 2026.pdf": AUDIT_PDF,
    "Kestrel Bay Concession Report.docx": CONCESSION_WORD,
    "Port Operating Ledger 2026.xlsx": build200RowLedger(),
    "Board Review — Port Expansion.pptx": EXPANSION_DECK,
  };
  for (const [name, bytes] of Object.entries(files)) {
    await writeFile(join(sources, name), bytes);
  }
  await writeFile(holdFile, "1");
  await writeOwnAiCheckConfig(scenarioDir, {
    truth: FILE_TRUTH,
    holdFile,
    readyFile,
    holdAfter: 0,
  });

  const { app, window } = await launchApp(dataDir, {
    ownAi: await installOwnAiDriverShim(ownBin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await setWindowSize(app, window, WIDTH, HEIGHT);
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    await connectOwnAiStandIn(window);
    await addDocuments(
      window,
      Object.keys(files).map((name) => join(sources, name)),
    );

    // 1a. Word file open before check — measure press-to-first-words and wait for drawn content.
    await openAll(window);
    const wordOpener = allItem(window, "Kestrel Bay Concession Report").getByTestId("all-open");
    await expect(wordOpener).toBeVisible();
    const pressAt = Date.now();
    await pointAndClick(window, wordOpener);
    await expect(window.getByTestId("viewer-docx")).toHaveAttribute("data-rendered", "yes", {
      timeout: 30_000,
    });
    const firstWordsMs = Date.now() - pressAt;
    console.log(`[uiRound2] word-press-to-first-words-ms=${firstWordsMs}`);
    await test.info().attach("word-press-to-first-words-ms", {
      body: `${firstWordsMs}\n`,
      contentType: "text/plain",
    });
    const checkBtn = window.getByTestId("file-check").getByTestId("note-check");
    await expect(checkBtn).toHaveAttribute("data-state", "check");
    await snap(app, window, "01a-word-before-check");

    // 1b. Word file while check is running (held via holdFile).
    await pointAndClick(window, checkBtn);
    await expect(checkBtn).toHaveAttribute("data-state", "checking", { timeout: 20_000 });
    await snap(app, window, "01b-word-running-check");

    // 1c. Release hold and capture Word file after check.
    await rm(holdFile, { force: true });
    await expect(checkBtn).toHaveAttribute("data-state", "look", { timeout: 60_000 });
    await expect(window.getByTestId("file-check-card")).toBeVisible();
    await snap(app, window, "01c-word-after-check");

    // 1d. Wrong sentence open in detail + 4. PDF open at the cited place.
    const wrongItem = window.getByTestId("file-check-card").getByTestId("file-check-item").first();
    await pointAndClick(window, wrongItem);
    await snap(app, window, "01d-word-wrong-sentence-open");

    // Click the source quote/document button inside the wrong sentence to open the PDF at the Citation.
    const openSource = window
      .getByTestId("file-check-card")
      .locator("button")
      .filter({ hasText: /Harbour Operations Audit|Page 2|p\. 2/i })
      .first();
    if (await openSource.isVisible().catch(() => false)) {
      await pointAndClick(window, openSource);
    } else {
      const pdfId = await documentIdOf(window, "Harbour Operations Audit 2026");
      await openDocumentAt(window, {
        documentId: pdfId,
        pageFrom: 2,
        quote: "Annual dredging cost in 2025 was £320,000 across the east channel.",
        citation: { check: "found", number: 1 },
      });
    }
    await expect(window.getByTestId("viewer").first()).toBeVisible();
    await window.waitForTimeout(500);
    await snap(app, window, "04-pdf-at-citation");

    // Close open tabs before opening the 200-row workbook.
    await writeOwnAiCheckConfig(scenarioDir, { truth: FILE_TRUTH });
    await openDocumentFromAll(window, "Port Operating Ledger 2026");
    const wbCheck = window.getByTestId("file-check").getByTestId("note-check").last();
    await pointAndClick(window, wbCheck);
    await expect(wbCheck).toHaveAttribute("data-state", "look", { timeout: 60_000 });
    await expect(window.getByTestId("file-check-card")).toBeVisible();
    await snap(app, window, "02-workbook-200-rows-checked");

    // 3a. Deck open: slide and list of slides.
    await openDocumentFromAll(window, "Board Review — Port Expansion");
    const viewer = window.getByTestId("viewer").last();
    await expect(viewer.getByTestId("viewer-slides")).toHaveAttribute("data-drawn", "yes", {
      timeout: 30_000,
    });
    const outlineBtn = viewer.getByTestId("outline-button");
    if (await outlineBtn.isVisible().catch(() => false)) {
      await pointAndClick(window, outlineBtn);
      await expect(viewer.getByTestId("outline")).toBeVisible();
    }
    await snap(app, window, "03a-deck-slide-and-list");

    // 3b. Deck with one line being edited on slide 2.
    const slide2 = viewer.getByTestId("viewer-slide-editor").nth(1);
    const editText = slide2.getByText("94.2% on-time arrival.");
    const editable = slide2.locator('[contenteditable="true"]');
    await snap(app, window, "03b-deck-editing-line", async () => {
      if (!(await editable.isVisible().catch(() => false))) {
        const pt = await centreOf(editText);
        await window.mouse.dblclick(pt.x, pt.y);
      }
      await expect(editable).toBeFocused();
    });
    await window.keyboard.press("Escape");

    // 3c. Deck after check.
    const deckCheck = window.getByTestId("file-check").getByTestId("note-check").last();
    await pointAndClick(window, deckCheck);
    await expect(deckCheck).toHaveAttribute("data-state", "look", { timeout: 60_000 });
    await expect(window.getByTestId("file-check-card")).toBeVisible();
    await snap(app, window, "03c-deck-after-check");
  } finally {
    await app.close();
    await Promise.all([dataDir, sources, ownBin, scenarioDir].map(removeDataFolder));
  }
});

test("rows 5–6: ways out of a Note and of a file, and Versions", async () => {
  test.setTimeout(180_000);
  const dataDir = await createDataFolder();
  const sources = await createDataFolder();
  const exportsDir = join(sources, "Exports");
  await mkdir(exportsDir, { recursive: true });
  await writeFile(join(sources, "Kestrel Bay Concession Report.docx"), CONCESSION_WORD);
  await writeFile(join(sources, "Harbour Operations Audit 2026.pdf"), AUDIT_PDF);

  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, WIDTH, HEIGHT);
    await dismissChatSetup(window);
    await setOutputLocation(window, exportsDir);
    await addDocuments(window, [
      join(sources, "Kestrel Bay Concession Report.docx"),
      join(sources, "Harbour Operations Audit 2026.pdf"),
    ]);

    // Make a realistic Note with 3 checkpoints (idle, export, idle).
    await newMind(window);
    await nameMind(window, "Q3 Credit Committee Memo — Kestrel Bay");
    const editor = window.getByTestId("mind-editor").first();
    await editor.click();
    await window.keyboard.press("End");
    await window.keyboard.press("Enter");
    await window.keyboard.type(
      "Kestrel Bay operates 18 daily ferry crossings with 94.2% on-time arrival across the summer timetable.",
    );
    const mindId = await (await coreOf(window)).evaluate(async (core) => {
      const [first] = await core.listMinds();
      const id = first?.id ?? "";
      await core.saveCheckpoint(id, "idle");
      return id;
    });

    const endOfNote = process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End";
    await editor.click();
    await window.keyboard.press(endOfNote);
    await window.keyboard.press("Enter");
    await window.keyboard.type(
      "Annual dredging cost stood at £320,000 in 2025, keeping capital reserves at £4.8 million.",
    );
    await (await coreOf(window)).evaluate(async (core, id) => {
      await core.saveCheckpoint(id, "export");
    }, mindId);

    await editor.click();
    await window.keyboard.press(endOfNote);
    await window.keyboard.press("Enter");
    await window.keyboard.type(
      "Revised recommendation: defer berth dredging contingency until Q1 2027 tender review.",
    );
    await (await coreOf(window)).evaluate(async (core, id) => {
      await core.saveCheckpoint(id, "idle");
    }, mindId);

    // 5a. Note's export menu open.
    await snap(app, window, "05a-note-export-menu", async () => {
      if (
        !(await window
          .getByTestId("export-menu")
          .isVisible()
          .catch(() => false))
      ) {
        await pointAndClick(window, window.getByTestId("export-mind"));
      }
      await expect(window.getByTestId("export-menu")).toBeVisible();
    });

    // 5b. Note's "More formats ›" export submenu open.
    await snap(app, window, "05b-note-export-more-menu", async () => {
      if (
        !(await window
          .getByTestId("export-menu")
          .isVisible()
          .catch(() => false))
      ) {
        await pointAndClick(window, window.getByTestId("export-mind"));
      }
      await window.getByTestId("export-more").hover();
      await window.waitForTimeout(150);
    });

    // 5e. Export as Word and capture what the screen says after the file is saved.
    if (
      !(await window
        .getByTestId("export-menu")
        .isVisible()
        .catch(() => false))
    ) {
      await pointAndClick(window, window.getByTestId("export-mind"));
    }
    await pointAndClick(window, window.getByTestId("export-menu").getByTestId("export-as-docx"));
    await expect(window.getByTestId("export-result")).toBeVisible({ timeout: 20_000 });
    await snap(app, window, "05d-after-file-saved");
    const dismissExport = window.getByTestId("export-result").locator("button").last();
    if (await dismissExport.isVisible().catch(() => false)) {
      await pointAndClick(window, dismissExport);
    }

    // 6a. Versions list open.
    await snap(app, window, "06a-versions-list", async (lang) => {
      if (
        !(await window
          .getByTestId("version-list-popover")
          .isVisible()
          .catch(() => false))
      ) {
        await runFromPalette(window, translate(lang, "versions.command"));
      }
      await expect(window.getByTestId("version-list-popover")).toBeVisible();
    });

    // Open the earliest checkpoint read-only so Compare shows a real diff against current.
    const popover = window.getByTestId("version-list-popover");
    if (!(await popover.isVisible().catch(() => false))) {
      await runFromPalette(window, translate("en", "versions.command"));
    }
    const fold = popover.getByTestId("version-fold-toggle");
    if (await fold.isVisible().catch(() => false)) await pointAndClick(window, fold);
    await pointAndClick(
      window,
      popover.getByTestId("version-row").last().locator("button.version-row"),
    );
    await expect(window.getByTestId("version-top-bar")).toBeVisible();

    // 6b. One earlier version open read-only.
    await snap(app, window, "06b-versions-one-open");

    // 6c. Compare view open.
    await pointAndClick(window, window.getByTestId("version-bar-compare"));
    await expect(window.getByTestId("version-compare-body")).toBeVisible();
    await snap(app, window, "06c-versions-compare");

    // 6d. Bringing it back ("Put back"): what the screen says after restoring.
    await pointAndClick(window, window.getByTestId("version-bar-put-back"));
    await expect(window.getByTestId("version-top-bar")).toBeHidden();
    await expect(window.getByTestId("undo-message")).toBeVisible();
    await snap(app, window, "06d-versions-restored");

    // 5c. Open Word file and show its file menu (ways out of a file).
    await openDocumentFromAll(window, "Kestrel Bay Concession Report");
    const viewer = window.getByTestId("viewer").last();
    await snap(app, window, "05c-file-export-menu", async () => {
      if (
        !(await window
          .locator('[role="menu"]:visible')
          .isVisible()
          .catch(() => false))
      ) {
        await pointAndClick(window, viewer.getByTestId("document-file-menu"));
      }
      await expect(window.locator('[role="menu"]:visible').first()).toBeVisible();
    });
  } finally {
    await app.close();
    await Promise.all([dataDir, sources].map(removeDataFolder));
  }
});

test("row 7: Meetings — list, recording, writing notes, and finished notes with transcript open", async () => {
  test.setTimeout(240_000);
  const dataDir = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const bin = await realpath(await createDataFolder());
  const modeFile = join(bin, "mode");
  const holdNotesFile = `${modeFile}.hold`;
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "meetingClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);

  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile },
    transcriber: {
      lines: [
        "Thanks for joining the Kestrel Bay steering call.",
        "When do the second ramp works start?",
        "What does dredging add to the tender?",
        "Can the 07:40 ferry keep running during works?",
        "Let us confirm the tide tables by Friday.",
        "Thanks everyone, we will circulate the minutes today.",
      ],
      theirLines: [
        "The contractor is on the line with us.",
        "The ramp works start on 3 March and close the slipway for six weeks.",
        "The dredging adds about two hundred thousand pounds, taking the budget to 1.4 million.",
        "The 07:40 crossing moves to 07:55 while the works last.",
        "The harbour master confirms the tide tables by Friday.",
        "Agreed, speak on Thursday after next.",
      ],
      maxSpeechMs: 6000,
    },
  });
  const meetingsOf = () =>
    window.evaluate(async () =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMeetings(),
    );

  try {
    await setWindowSize(app, window, WIDTH, HEIGHT);
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    const meetingFolderId = await window.evaluate(async (allSharedId) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await core.createLibraryGroup({ name: "Kestrel Bay", description: "" });
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id, allSharedId],
        propose: true,
      });
      await core.updateSettings({
        device: { meetingNotesAgentId: pairing.id, meetingPanel: false },
      });
      return folder.id;
    }, ALL_SHARED_ID);

    // Record first meeting so the list has a real meeting entry, and capture recording state.
    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-record-meeting"));
    await confirmFirstRecording(window);
    await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording", {
      timeout: 15_000,
    });
    await expect
      .poll(async () => (await meetingsOf()).some((m: Meeting) => m.status === "recording"), {
        timeout: 30_000,
      })
      .toBe(true);
    const active = (await meetingsOf()).find((m: Meeting) => m.status === "recording");
    if (!active) throw new Error("No active meeting");
    await window.evaluate(
      async ({ mindId, folderId }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.renameMind(mindId, "Harbour Board — Second Ramp Call");
        await core.moveToFolder({ mindIds: [mindId], folderId });
      },
      { mindId: active.mindId, folderId: meetingFolderId },
    );
    const editor = window.getByTestId("mind-editor").first();
    await editor.locator("p").first().click();
    await window.keyboard.type("Ramp works: dates and £1.4m budget");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Early ferry timetable during works");
    await expect
      .poll(
        async () =>
          (await meetingsOf()).find((m: Meeting) => m.id === active.id)?.transcript?.lines ?? 0,
        { timeout: 60_000 },
      )
      .toBeGreaterThanOrEqual(4);

    // 7b. While recording (after the capture line's 8 s window ends).
    await expect(window.getByTestId("meeting-capture-line")).toBeHidden({ timeout: 25_000 });
    await snap(app, window, "07b-meeting-recording");

    // Stop recording and wait for transcript to save.
    await pointAndClick(window, window.getByTestId("meeting-foot-stop"));
    await expect
      .poll(
        async () =>
          (await meetingsOf()).find((m: Meeting) => m.id === active.id)?.transcript?.state,
        { timeout: 60_000 },
      )
      .toBe("saved");

    // 7c. Notes being written (held via holdNotesFile so "Filling in the note…" shows cleanly).
    const transcriptDocId = (await meetingsOf()).find((m: Meeting) => m.id === active.id)
      ?.transcript?.documentId;
    await writeFile(`${modeFile}.doc`, transcriptDocId ?? "");
    await writeFile(modeFile, "notes-en");
    await writeFile(holdNotesFile, "1");
    await pointAndClick(window, window.getByTestId("meeting-write-notes"));
    await window.waitForTimeout(1500);
    await snap(app, window, "07c-meeting-writing-notes");

    // Release hold and wait for finished notes, then open Transcript sheet.
    await rm(holdNotesFile, { force: true });
    await expect
      .poll(async () => (await editor.innerText()).includes("slipway"), { timeout: 60_000 })
      .toBe(true);
    const accept = window.getByTestId("proposals-accept-all");
    if (await accept.isVisible().catch(() => false)) await pointAndClick(window, accept);

    // 7d. Finished notes with transcript open.
    await pointAndClick(window, window.getByTestId("meeting-foot-transcript"));
    await expect(window.getByTestId("meeting-sheet")).toBeVisible();
    await snap(app, window, "07d-meeting-finished-with-transcript");

    // 7a. Meetings list (All filtered to Meetings).
    await openAll(window);
    await snap(app, window, "07a-meeting-list", async () => {
      const btn = window.getByTestId("all-filter-button");
      const activeFilter = await btn.getAttribute("data-active").catch(() => null);
      if (activeFilter !== "true") {
        await pointAndClick(window, btn);
        const meetingOption = window
          .getByTestId("all-filter-kinds")
          .locator('[data-testid="all-filter-kind"]')
          .filter({ hasText: /Meeting|会议/ })
          .first();
        if (await meetingOption.isVisible().catch(() => false)) {
          await pointAndClick(window, meetingOption);
        }
        await window.keyboard.press("Escape");
      }
    });
  } finally {
    await app.close();
    await Promise.all([dataDir, home, bin].map(removeDataFolder));
  }
});

test("row 8: Note conversation — 6 steps folded/unfolded, long answer, table, waiting Apply, offline, queued", async () => {
  test.setTimeout(240_000);
  const dataDir = await createDataFolder();
  const sources = await realpath(await createDataFolder());
  const home = await realpath(await createDataFolder());
  const bin = await realpath(await createDataFolder());
  await installProgram(
    programAt(bin, "claude"),
    join(__dirname, "..", "fixtures", "fakeClaudeCode.mjs"),
  );

  const modeFile = join(bin, "mode");
  const offlineFile = join(bin, "offline");
  const setMode = (mode: string) => writeFile(modeFile, mode);
  const setStep = (n: number) => writeFile(join(bin, "mode.step"), String(n));

  const docs: [string, string][] = [
    [
      "Ferry interview 1 — deckhand",
      "The 07:40 crossing leaves late most weeks because loading freight vans takes too long.",
    ],
    [
      "Ferry interview 2 — harbour master",
      "The single ramp at Kestrel Bay is the bottleneck on the early crossing. A second ramp is planned for 2027.",
    ],
    [
      "Ferry interview 3 — commuter",
      "I have missed the 08:15 train four times since September because the 07:40 ferry left at 07:55.",
    ],
    [
      "Ferry interview 4 — cafe owner",
      "The queue on the quay starts at 07:00 on weekdays whenever freight vans arrive late.",
    ],
    [
      "Ferry interview 5 — timetable audit",
      "Printed timetable states 07:40 departure, whereas observed median departure is 07:54.",
    ],
  ];
  const paths: string[] = [];
  for (const [name, text] of docs) {
    const p = join(sources, `${name}.md`);
    await writeFile(p, `# ${name}\n\n${text}\n`);
    paths.push(p);
  }

  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile,
      INCARNAMIND_TEST_OFFLINE_FILE: offlineFile,
    },
  });
  const outcomesOf = (mindId: string) =>
    window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.noteTurnsForMind(id)).map((t) => t.outcome);
    }, mindId);
  const waitTurnDone = async (mindId: string, before: number) => {
    await expect
      .poll(
        async () => {
          const list = await outcomesOf(mindId);
          return list.length > before && list.at(-1) !== "working";
        },
        { timeout: 45_000 },
      )
      .toBe(true);
  };

  try {
    await setWindowSize(app, window, WIDTH, HEIGHT);
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    const folderId = await window.evaluate(
      async ({ files, allSharedId }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
        await bridge.addDocuments(files, { groupId: folder.id });
        await bridge.setAgentsEnabled(true);
        await bridge.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id, allSharedId],
          propose: true,
        });
        return folder.id;
      },
      { files: paths, allSharedId: ALL_SHARED_ID },
    );
    await expectReadyDocuments(window, docs.length);

    const makeNote = async (title: string, body: string): Promise<string> => {
      const id = await window.evaluate(
        async ({ folder, name }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const m = await bridge.createMind({ title: name, folderId: folder, headed: true });
          return m.id;
        },
        { folder: folderId, name: title },
      );
      await openAll(window);
      await pointAndClick(window, allItem(window, title).getByTestId("all-open"));
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", id);
      const ed = frontMind(window).getByTestId("mind-editor");
      await ed.click();
      await window.keyboard.press("End");
      await window.keyboard.press("Enter");
      await window.keyboard.type(body);
      return id;
    };

    const ask = async (text: string) => {
      const input = window
        .locator('[data-testid="tab-group"][data-focused]')
        .getByTestId("note-ask-input");
      await pointAndClick(window, input);
      await window.keyboard.type(text);
      await window.keyboard.press("Enter");
    };

    const openConversation = async () => {
      const panel = window.getByTestId("note-ask-panel");
      const column = window.getByTestId("note-column");
      if (
        (await panel.isVisible().catch(() => false)) ||
        (await column.isVisible().catch(() => false))
      ) {
        return;
      }
      const pill = window.getByTestId("note-ask-pill-open");
      if (await pill.isVisible().catch(() => false)) await pointAndClick(window, pill);
    };

    // 8a/8b/8c: Six steps folded & unfolded + long answer (mode="long" executes read_mind + 5 reads = 6 steps).
    const noteLong = await makeNote(
      "Kestrel Bay Ferry Delay Review",
      "The 07:40 crossing from Kestrel Bay is the primary reliability risk in the winter timetable.",
    );
    await setMode("long");
    await setStep(20);
    await ask(
      "Compare what the crew, passengers, and timetable audit say about the 07:40 crossing.",
    );
    await waitTurnDone(noteLong, 0);
    await openConversation();
    const stepsToggle = window.getByTestId("note-column-steps-toggle").last();
    await expect(stepsToggle).toBeVisible({ timeout: 15_000 });
    await snap(app, window, "08a-conv-six-steps-folded");

    await pointAndClick(window, stepsToggle);
    const stepsList = window.getByTestId("note-column-steps-list").last();
    await expect(stepsList).toBeVisible();
    const readGroupBtn = stepsList.locator("button").first();
    if (await readGroupBtn.isVisible().catch(() => false)) {
      await pointAndClick(window, readGroupBtn);
    }
    await snap(app, window, "08b-conv-six-steps-unfolded");

    // Collapse steps so the long multi-paragraph answer is prominent.
    await pointAndClick(window, stepsToggle);
    await snap(app, window, "08c-conv-long-answer");

    // 8d: Answer with a table.
    const noteTable = await makeNote(
      "Berth Punctuality Comparison",
      "Compare scheduled versus observed departures across Kestrel Bay and Redstone berths.",
    );
    await setMode("reply-table");
    await ask("Put the 2025 berth punctuality comparison in a table.");
    await waitTurnDone(noteTable, 0);
    await openConversation();
    await snap(app, window, "08d-conv-table-answer");

    // 8e: A change waiting for Apply (rewriting >50% of the User's own text holds for Apply/Discard).
    const noteApply = await makeNote(
      "Tide Bulletin Draft",
      "Old quay notice: low water occurs at midnight on Thursdays and notices are pinned at the west gate.",
    );
    await setMode("revise");
    await setStep(5);
    await ask("Correct this paragraph to reflect twice-daily tides posted every morning.");
    await waitTurnDone(noteApply, 0);
    await openConversation();
    await expect(window.getByTestId("change-bar").first()).toBeVisible({ timeout: 15_000 });
    await snap(app, window, "08e-conv-waiting-apply");

    // 8f: Failure (offline) — trigger real offline reason via INCARNAMIND_TEST_OFFLINE_FILE.
    const noteOffline = await makeNote(
      "Channel Dredging Brief",
      "Summarise the contractor tender clauses for east channel maintenance.",
    );
    await writeFile(offlineFile, "1");
    await setMode("offline");
    await ask("Check whether the contractor tender covers weekend dredging.");
    await waitTurnDone(noteOffline, 0);
    await openConversation();
    await snap(app, window, "08f-conv-failure-offline");
    await rm(offlineFile, { force: true });

    // 8g: Queued message while a turn is running.
    await makeNote(
      "Harbour Plan Action List",
      "Review ramp construction timing and commuter notice milestones.",
    );
    await setStep(0);
    await setMode("queue-turn");
    await ask("What does the 2027 harbour plan add for Kestrel Bay?");
    await expect(window.getByTestId("note-ask-pill-text")).toHaveText("Writing reply", {
      timeout: 20_000,
    });
    await ask("Also list the dates commuters need two weeks notice.");
    await openConversation();
    await expect(window.getByTestId("note-column-held")).toBeVisible({ timeout: 10_000 });
    await snap(app, window, "08g-conv-queued");
    await setStep(10);
  } finally {
    await app.close();
    await Promise.all([dataDir, sources, home, bin].map(removeDataFolder));
  }
});

test("rows 9–12: Search, Recently deleted, menus & dialogs, and Settings pages (General, Meetings, Privacy)", async () => {
  test.setTimeout(180_000);
  const dataDir = await createDataFolder();
  const sources = await createDataFolder();
  await writeFile(join(sources, "Harbour Operations Audit 2026.pdf"), AUDIT_PDF);
  await writeFile(join(sources, "Kestrel Bay Concession Report.docx"), CONCESSION_WORD);
  await writeFile(join(sources, "Port Operating Ledger 2026.xlsx"), build200RowLedger());

  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, WIDTH, HEIGHT);
    await dismissChatSetup(window);
    await addDocuments(window, [
      join(sources, "Harbour Operations Audit 2026.pdf"),
      join(sources, "Kestrel Bay Concession Report.docx"),
      join(sources, "Port Operating Ledger 2026.xlsx"),
    ]);

    // Seed realistic Folders, Notes, and 5 deleted items.
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const concession = await core.createLibraryGroup({
        name: "Kestrel Bay Concession",
        description: "",
      });
      await core.createLibraryGroup({ name: "Board Materials", description: "" });
      const docs = await core.listDocuments();
      const pdf = docs.find((d) => d.kind === "pdf");
      if (pdf) {
        await core.moveToFolder({ mindIds: [], documentIds: [pdf.id], folderId: concession.id });
      }
      for (const title of [
        "Harbour Concession — Credit Memo",
        "Lease Clause 14.2 Review",
        "Dredging Tender Comparison",
      ]) {
        const m = await core.createMind({ title, folderId: concession.id, headed: true });
        if (title.includes("Harbour")) {
          await core.saveCheckpoint(m.id, "idle");
        }
      }
      // Create and delete 5 realistic items so Recently deleted holds 5 entries.
      for (const name of [
        "Draft Tariff Schedule 2025",
        "Winter Ferry Timetable (superseded)",
        "Preliminary Berth Survey",
        "Old Committee Agenda",
        "Archived Port Boundary Notes",
      ]) {
        const m = await core.createMind({ title: name, folderId: concession.id });
        await core.deleteMind(m.id);
      }
    });

    // 9a. Search open with results in Notes and Documents.
    await snap(app, window, "09a-search-results", async () => {
      const field = window.getByTestId("palette-search");
      if (!(await field.isVisible().catch(() => false))) {
        await pointAndClick(window, window.getByTestId("sidebar-search"));
      }
      await expect(field).toBeFocused();
      await field.fill("Harbour");
      await window.waitForTimeout(200);
    });

    // 9b. Search open with no result.
    await snap(app, window, "09b-search-no-result", async () => {
      const field = window.getByTestId("palette-search");
      if (!(await field.isVisible().catch(() => false))) {
        await pointAndClick(window, window.getByTestId("sidebar-search"));
      }
      await expect(field).toBeFocused();
      await field.fill("ZanzibarRail");
      await window.waitForTimeout(200);
    });
    await window.keyboard.press("Escape");

    // 10a. Recently deleted with 5 items.
    await openAll(window);
    const deletedHead = window.getByTestId("deleted-heading");
    await deletedHead.scrollIntoViewIfNeeded();
    if ((await deletedHead.getAttribute("aria-expanded")) === "false") {
      await pointAndClick(window, deletedHead);
    }
    await expect(window.getByTestId("deleted-item")).toHaveCount(5);
    await snap(app, window, "10a-recently-deleted-five");

    // 11e. Dialog asking before deleting for good.
    const emptyBtn = window
      .getByTestId("recently-deleted")
      .getByRole("button", { name: /Empty|清空|Delete Permanently|永久删除/ })
      .first();
    await snap(app, window, "11e-dialog-delete-permanently", async () => {
      if (
        !(await window
          .getByTestId("delete-permanently-dialog")
          .isVisible()
          .catch(() => false))
      ) {
        await pointAndClick(window, emptyBtn);
      }
      await expect(window.getByTestId("delete-permanently-dialog")).toBeVisible();
    });

    // Confirm permanent deletion so Recently deleted is empty, and capture 10b.
    await pointAndClick(window, window.getByTestId("confirm-delete-permanently"));
    await expect(window.getByTestId("recently-deleted")).toHaveCount(0);
    await snap(app, window, "10b-recently-deleted-empty");

    // 11a. Right-click menu of a Note.
    await openAll(window);
    await snap(app, window, "11a-menu-note", async () => {
      await window.keyboard.press("Escape");
      const target = allItem(window, "Harbour Concession — Credit Memo").getByTestId("all-open");
      await pointAndClick(window, target, { button: "right" });
      await expect(window.locator('[role="menu"]:visible').first()).toBeVisible();
    });
    await window.keyboard.press("Escape");

    // 11b. Right-click menu of a file.
    await snap(app, window, "11b-menu-file", async () => {
      await window.keyboard.press("Escape");
      const target = allItem(window, "Harbour Operations Audit 2026").getByTestId("all-open");
      await pointAndClick(window, target, { button: "right" });
      await expect(window.locator('[role="menu"]:visible').first()).toBeVisible();
    });
    await window.keyboard.press("Escape");

    // 11c. Right-click menu of a Folder (in sidebar).
    await snap(app, window, "11c-menu-folder", async () => {
      await window.keyboard.press("Escape");
      const folder = window
        .getByTestId("sidebar-folder")
        .filter({ hasText: "Kestrel Bay Concession" })
        .first();
      await pointAndClick(window, folder, { button: "right" });
      await expect(window.locator('[role="menu"]:visible').first()).toBeVisible();
    });
    await window.keyboard.press("Escape");

    // 11d. Making a new Folder (inline field in All).
    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-new-folder"));
    await expect(window.getByTestId("all-folder-line").locator("input")).toBeVisible();
    await snap(app, window, "11d-dialog-new-folder");
    await window.keyboard.press("Escape");

    // 11f. Empty Folder state ("This Folder is empty." + "Add files…").
    await pointAndClick(
      window,
      window.getByTestId("sidebar-folder").filter({ hasText: "Board Materials" }).first(),
    );
    await expect(window.getByTestId("all-folder-add-files")).toBeVisible();
    await snap(app, window, "11f-empty-folder");

    // 12a/12b/12c. Settings: General, Meetings, Privacy.
    await openSettings(window, "general");
    await snap(app, window, "12a-settings-general");
    await showSettingsPage(window, "meetings");
    await snap(app, window, "12b-settings-meetings");
    await showSettingsPage(window, "privacy");
    await snap(app, window, "12c-settings-privacy");
  } finally {
    await app.close();
    await Promise.all([dataDir, sources].map(removeDataFolder));
  }
});
