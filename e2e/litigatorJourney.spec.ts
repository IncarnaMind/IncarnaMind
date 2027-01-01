import { readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { parseCsv } from "../tests/helpers/csv";
import { part, unzip } from "../tests/helpers/docx";
import { buildPdf } from "../tests/helpers/pdf";
import { paragraph, wordFile } from "../tests/helpers/word";
import { expectDocumentStatus, openDocumentFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  openExportMore,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";
import {
  addFilesToOpenFolderInUi,
  closeSettingsInUi,
  connectClaudeCodeInUi,
  createFolderInUi,
  createStepTimer,
  expectFolderKeptInsideInUi,
  keepOpenFolderInsideInUi,
  prepareClaudeCodeShim,
  setOutputFolderInUi,
} from "./journeyHelpers";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";
import { pdfText } from "./pdfText";

/*
 * Whole-task journey 5 — Litigator, English (#332):
 * Two Folders kept inside ("Matter Alpha" and "Matter Beta"). A Word draft with cites to the
 * record is checked inside Matter Alpha with the User's own AI over MCP; one sentence contradicts
 * Exhibit A, and one sentence matches confidential text that exists only inside Matter Beta (so
 * the wall must leave it unsupported). After a full app restart, the draft is returned as Word
 * with check comments and its check record is saved as PDF and CSV; every sent file is opened on
 * disk and checked for the expected comments/verdicts and zero leakage from Matter Beta.
 */

const EXHIBIT_A = buildPdf([
  {
    lines: [
      "Exhibit A: Master Supply Agreement",
      "Clause 14.2: Notice of termination requires 60 days written notice delivered by courier.",
      "Clause 18.1: Liability under this agreement is capped at $2,400,000.",
    ],
  },
]);

const EXHIBIT_B = buildPdf([
  {
    lines: [
      "Exhibit B: Deposition of Jordan Patel",
      "Jordan Patel testified that the shipment arrived at Berth 4 on October 12.",
    ],
  },
]);

// Confidential document kept strictly inside Matter Beta: none of these words may leak into
// Matter Alpha's check, Word comments, or check record.
const BETA_MEMO = buildPdf([
  {
    lines: [
      "PRIVATE MATTER BETA RECORD",
      "The Cobalt-9713 settlement escrow of $9,800,000 was agreed in June between Northstar and Meridian.",
    ],
  },
]);

const SUPPORTED_A =
  "Under Clause 14.2 of the Master Supply Agreement, termination requires 60 days written notice delivered by courier.";
const CONTRADICTED_A =
  "Under Clause 18.1 of the Master Supply Agreement, liability is capped at $5,000,000.";
const BETA_LEAK_PROBE =
  "The Cobalt-9713 settlement escrow of $9,800,000 was agreed in June between Northstar and Meridian.";
const SUPPORTED_B = "Jordan Patel testified that the shipment arrived at Berth 4 on October 12.";

const MOTION_DRAFT = wordFile({
  body: [
    paragraph(SUPPORTED_A),
    paragraph(CONTRADICTED_A),
    paragraph(BETA_LEAK_PROBE),
    paragraph(SUPPORTED_B),
  ].join(""),
});

let dataDir: string;
let sources: string;
let out: string;
let home: string;
let bin: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  out = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const dir of [dataDir, sources, out, home, bin, scenarioDir]) {
    await removeDataFolder(dir);
  }
});

test("Journey 5 — Litigator (English): kept-inside Folder, record check, restart, Word comments and check record with zero cross-Folder leak", async () => {
  test.setTimeout(300_000);
  const timer = createStepTimer("litigator");

  const exhibitAPath = join(sources, "Exhibit A - Contract.pdf");
  const exhibitBPath = join(sources, "Exhibit B - Deposition.pdf");
  const draftPath = join(sources, "Motion Draft.docx");
  const betaPath = join(sources, "Confidential Beta Memo.pdf");
  await writeFile(exhibitAPath, EXHIBIT_A);
  await writeFile(exhibitBPath, EXHIBIT_B);
  await writeFile(draftPath, MOTION_DRAFT);
  await writeFile(betaPath, BETA_MEMO);
  const claude = await prepareClaudeCodeShim(home, bin);

  const launchOpts = {
    home,
    ownAi: claude,
    agentApps: [bin],
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  };

  let running = await timer.step("launch app", async () => {
    const started = await launchApp(dataDir, launchOpts);
    await setWindowSize(started.app, started.window, 1440, 900);
    await dismissChatSetup(started.window);
    await assertNoBuiltInChatModel(started.window);
    return started;
  });

  try {
    await timer.step("connect Claude Code and set output folder in Settings", async () => {
      await connectClaudeCodeInUi(running.window);
      await setOutputFolderInUi(running.app, running.window, out);
    });

    await timer.step("create Matter Beta kept inside with confidential memo", async () => {
      await createFolderInUi(running.window, "Matter Beta");
      await addFilesToOpenFolderInUi(running.app, running.window, [betaPath]);
      await expectDocumentStatus(running.window, "Confidential Beta Memo", "ready", {
        timeout: 30_000,
      });
      await keepOpenFolderInsideInUi(running.window);
    });

    await timer.step("create Matter Alpha kept inside with exhibits and draft", async () => {
      await createFolderInUi(running.window, "Matter Alpha");
      await addFilesToOpenFolderInUi(running.app, running.window, [
        exhibitAPath,
        exhibitBPath,
        draftPath,
      ]);
      for (const name of ["Exhibit A - Contract", "Exhibit B - Deposition", "Motion Draft"]) {
        await expectDocumentStatus(running.window, name, "ready", { timeout: 30_000 });
      }
      await keepOpenFolderInsideInUi(running.window);
    });

    await timer.step(
      "check explains Matter Alpha is kept inside; grant Matter Alpha only in Settings AI",
      async () => {
        await openDocumentFromAll(running.window, "Motion Draft");
        const checkBtn = running.window.getByTestId("file-check").getByTestId("note-check");
        await expect(checkBtn).toHaveAttribute("data-state", "check");
        await pointAndClick(running.window, checkBtn);
        const card = running.window.getByTestId("file-check-card");
        await expect(card).toBeVisible({ timeout: 20_000 });
        await expect(card).toContainText(
          "Claude Code can’t read this Document: its Folder keeps its work inside it.",
        );
        await expect(card).not.toContainText("Checking needs your AI");
        await test.info().attach("file-check-walled-notice.png", {
          body: await running.window.screenshot(),
          contentType: "image/png",
        });

        await pointAndClick(running.window, card.getByTestId("file-check-open-settings"));
        const settings = running.window.getByTestId("settings");
        await expect(settings).toBeVisible();
        const program = settings.locator(
          '[data-testid="agent-program"][data-client="claude-code"]',
        );
        await expect(program.getByTestId("agent-pairing-reads")).toHaveText(
          "Reads all your Documents and notes, and what you add later. A Folder that keeps its work inside it is shared only on its own.",
        );
        await pointAndClick(running.window, program.getByTestId("agent-folders"));
        const picker = program.getByTestId("agent-pairing-folders");
        await expect(picker).toBeVisible();
        await pointAndClick(running.window, picker.getByTestId("agent-share-folders"));
        // A kept-inside Folder cannot share an agent with other Folders, so untick "Not in a Folder" first.
        const unsortedRow = picker
          .getByTestId("agent-folder-row")
          .filter({ has: running.window.getByText("Not in a Folder", { exact: true }) });
        if ((await unsortedRow.count()) > 0) {
          const unsortedBox = unsortedRow.getByTestId("agent-folder");
          if (await unsortedBox.isChecked()) {
            await pointAndClick(running.window, unsortedBox);
            await expect(unsortedBox).not.toBeChecked();
          }
        }
        const alphaRow = picker
          .getByTestId("agent-folder-row")
          .filter({ has: running.window.getByText("Matter Alpha", { exact: true }) });
        await expect(alphaRow.getByTestId("agent-folder-wall")).toBeVisible();
        await pointAndClick(running.window, alphaRow.getByTestId("agent-folder"));
        await expect(alphaRow.getByTestId("agent-folder")).toBeChecked();
        const betaRow = picker
          .getByTestId("agent-folder-row")
          .filter({ has: running.window.getByText("Matter Beta", { exact: true }) });
        await expect(betaRow.getByTestId("agent-folder")).not.toBeChecked();
        await expect(program.getByTestId("agent-pairing-reads")).toContainText("Matter Alpha");
        await expect(program.getByTestId("agent-pairing-reads")).not.toContainText("Matter Beta");
        await test.info().attach("settings-ai-program-folders.png", {
          body: await running.window.screenshot(),
          contentType: "image/png",
        });
        await closeSettingsInUi(running.window);
      },
    );

    await timer.step("check Motion Draft against Matter Alpha record", async () => {
      const checkBtn = running.window.getByTestId("file-check").getByTestId("note-check");
      await expect(checkBtn).toHaveAttribute("data-state", "check");
      await pointAndClick(running.window, checkBtn);
      await expect(checkBtn).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      const card = running.window.getByTestId("file-check-card");
      await expect(card).toBeVisible();
      const marks = running.window.getByTestId("file-check-marks").getByTestId("claim-mark");
      await expect(marks.and(running.window.locator('[data-check="supported"]'))).toHaveCount(2);
      await expect(marks.and(running.window.locator('[data-check="contradicted"]'))).toHaveCount(1);
      await expect(marks.and(running.window.locator('[data-check="unsupported"]'))).toHaveCount(1);
      // Confirm the check card itself never mentions Matter Beta's confidential memo.
      await expect(card).not.toContainText("Confidential Beta Memo");
    });

    await timer.step("restart app in the middle and verify state persists", async () => {
      await running.app.close();
      running = await launchApp(dataDir, launchOpts);
      await setWindowSize(running.app, running.window, 1440, 900);
      await dismissChatSetup(running.window);
      await assertNoBuiltInChatModel(running.window);
      await expectFolderKeptInsideInUi(running.window, "Matter Beta");
      await expectFolderKeptInsideInUi(running.window, "Matter Alpha");
      await openDocumentFromAll(running.window, "Motion Draft");
      const checkBtn = running.window.getByTestId("file-check").getByTestId("note-check");
      await expect(checkBtn).toHaveAttribute("data-state", "look", { timeout: 30_000 });
      const marks = running.window.getByTestId("file-check-marks").getByTestId("claim-mark");
      await expect(marks.and(running.window.locator('[data-check="contradicted"]'))).toHaveCount(1);
      await expect(marks.and(running.window.locator('[data-check="unsupported"]'))).toHaveCount(1);
    });

    await timer.step("return Motion Draft as Word with check comments", async () => {
      const checkBtn = running.window.getByTestId("file-check").getByTestId("note-check");
      const card = running.window.getByTestId("file-check-card");
      if (!(await card.isVisible())) await pointAndClick(running.window, checkBtn);
      await expect(card).toBeVisible();
      await pointAndClick(running.window, card.getByTestId("file-check-more"));
      const exportWord = running.window.getByTestId("file-check-export-word");
      await expect(exportWord).toBeVisible();
      await pointAndClick(running.window, exportWord);
      const saved = running.window.getByTestId("export-result");
      await expect(saved).toHaveAttribute("data-state", "saved", { timeout: 30_000 });
    });

    await timer.step("open Motion Draft as a Note and export check record PDF + CSV", async () => {
      const checkBtn = running.window.getByTestId("file-check").getByTestId("note-check");
      const card = running.window.getByTestId("file-check-card");
      if (!(await card.isVisible())) await pointAndClick(running.window, checkBtn);
      await expect(card).toBeVisible();
      const editAsNote = card
        .locator(".check-card-actions button")
        .filter({ hasText: "Edit as a note" });
      await expect(editAsNote).toBeVisible();
      await pointAndClick(running.window, editAsNote);
      const note = frontMind(running.window);
      await expect(note.getByTestId("mind-editor")).toContainText(SUPPORTED_A, { timeout: 30_000 });
      await expect(
        note.locator('[data-testid="claim-mark"][data-check="contradicted"]'),
      ).toHaveCount(1);
      await expect(
        note.locator('[data-testid="claim-mark"][data-check="unsupported"]'),
      ).toHaveCount(1);

      const more = await openExportMore(running.window);
      await pointAndClick(running.window, more.getByTestId("export-check-record"));
      const done = running.window.getByTestId("export-result").getByTestId("export-done");
      await expect(done).toContainText(basename(out), { timeout: 30_000 });
    });

    await timer.step("inspect sent Word file and check record on disk", async () => {
      const files = (await readdir(out)).sort();
      expect(files).toEqual([
        "Check record – Motion Draft.csv",
        "Check record – Motion Draft.pdf",
        "Motion Draft.docx",
      ]);

      // 1. Word file with comments: contains contradicted + unsupported comments, zero Beta leakage.
      const docx = unzip(await readFile(join(out, "Motion Draft.docx")));
      const docXml = part(docx, "word/document.xml");
      const commentsXml = part(docx, "word/comments.xml");
      expect(docXml).toContain("60 days written notice");
      expect(commentsXml).toContain('w:author="IncarnaMind"');
      expect(commentsXml).toContain("Contradicted");
      expect(commentsXml).toContain("Not found");
      expect(commentsXml).toContain("Exhibit A");
      for (const secret of [
        "Confidential Beta Memo",
        "Matter Beta",
        "PRIVATE MATTER BETA RECORD",
      ]) {
        expect(commentsXml).not.toContain(secret);
        expect(docXml).not.toContain(secret);
      }

      // 2. Check record PDF + CSV: valid PDF header, extracted text with expected verdicts, zero Beta leakage.
      const pdfBytes = await readFile(join(out, "Check record – Motion Draft.pdf"));
      expect(pdfBytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      expect(pdfBytes.byteLength).toBeGreaterThan(1000);
      const pdfContent = (await pdfText(pdfBytes)).join("\n");
      expect(pdfContent).toContain("60 days written notice");
      expect(pdfContent).toContain("Supported");
      expect(pdfContent).toContain("Contradicted");
      expect(pdfContent).toContain("Not found");
      for (const secret of [
        "Confidential Beta Memo",
        "Matter Beta",
        "PRIVATE MATTER BETA RECORD",
      ]) {
        expect(pdfContent).not.toContain(secret);
      }

      const csv = await readFile(join(out, "Check record – Motion Draft.csv"), "utf8");
      const rows = parseCsv(csv);
      const headerAt = rows.findIndex((each) => each[0] === "Kind" && each[1] === "Sentence");
      expect(headerAt).toBeGreaterThan(0);
      const sentenceRows = rows.slice(headerAt + 1).filter((each) => each[0] === "Sentence");
      const verdictOf = (fragment: string) =>
        sentenceRows.find((each) => each[1]?.includes(fragment))?.[2];
      expect(verdictOf("60 days written notice")).toBe("Supported");
      expect(verdictOf("$5,000,000")).toBe("Contradicted");
      expect(verdictOf("Cobalt-9713")).toBe("Not found");
      expect(verdictOf("Berth 4")).toBe("Supported");
      expect(csv).not.toContain("Confidential Beta Memo");
      expect(csv).not.toContain("Matter Beta");
      expect(csv).not.toContain("PRIVATE MATTER BETA RECORD");
    });

    timer.summary();
  } finally {
    await running.app.close();
  }
});
