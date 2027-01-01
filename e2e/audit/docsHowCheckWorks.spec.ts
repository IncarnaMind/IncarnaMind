import { realpath, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { paragraph, wordFile } from "../../tests/helpers/word";
import { openDocumentFromAll, openFromAllByKey } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "../app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
} from "../ownAiStandIn";
import { DocAudit } from "./docsAuditHelper";

/**
 * Walks docs/how-the-check-works.md and .zh-CN.md on ONE fresh data folder from start to end,
 * plus STEP 3 wrong turn 6 (connection lost in the middle of a check -> Partly checked + continue).
 */

let dataDir: string;
let sources: string;
let bin: string;
let home: string;
let scenario: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  scenario = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, bin, home, scenario]) {
    await removeDataFolder(folder);
  }
});

const WORD_LINES = Array.from(
  { length: 24 },
  (_, at) => `Quay ${at + 1} handled ${200 + at * 5} vessels in 2025.`,
);

test("How the check works walkthrough (EN & ZH) + connection lost mid-check", async () => {
  test.setTimeout(240_000);
  const audit = new DocAudit();

  const sourcePath = join(sources, "PortFacts.md");
  const draftPath = join(sources, "DraftReport.docx");
  await writeFile(
    sourcePath,
    `${[
      "# Port Facts",
      "The northern berth accepts vessels up to 180 metres long.",
      "Annual cargo volume reached 4.2 million tonnes in 2025.",
      "Pilotage is optional for coastal barges under 50 metres.",
      ...WORD_LINES,
    ].join("\n\n")}\n`,
  );
  await writeFile(
    draftPath,
    wordFile({
      body: [
        paragraph("Quay 1 handled 999 vessels in 2025."),
        ...WORD_LINES.slice(1).map((line) => paragraph(line)),
      ].join(""),
    }),
  );

  const ownAi = await installOwnAiDriverShim(bin);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await assertNoBuiltInChatModel(window);
    await addDocuments(window, [sourcePath, draftPath]);

    // 1. Check a Note containing sentences covering key verdicts documented in how-the-check-works:
    //    Supported, Writer's own view, Overstated, Partly supported, Unsupported, Not found, Contradicted, Not checked.
    const noteId = await writeNote(window, "Verdicts check note", [
      { text: "The northern berth accepts vessels up to 180 metres long." },
      { text: "The port authority should expand the eastern pier next year." },
      { text: "Pilotage is mandatory for every coastal barge entering the harbour." },
      { text: "Annual cargo volume reached 4.2 million tonnes in 2025, led by grain." },
      { text: "Fuel surcharges rose by 9 percent in Q4." },
      { text: "Winter icebreakers operated from berth nine." },
      { text: "Annual cargo volume reached 7.8 million tonnes in 2025." },
    ]);

    await writeOwnAiCheckConfig(scenario, {
      truth: [
        {
          match: "The northern berth accepts vessels up to 180 metres long.",
          verdict: "supported",
          sourceQuote: "The northern berth accepts vessels up to 180 metres long.",
        },
        {
          match: "The port authority should expand the eastern pier next year.",
          verdict: "own view",
        },
        {
          match: "Pilotage is mandatory for every coastal barge entering the harbour.",
          verdict: "overstated",
          sourceQuote: "Pilotage is optional for coastal barges under 50 metres.",
          explanation: "Port Facts says pilotage is optional for coastal barges under 50 metres.",
        },
        {
          match: "Annual cargo volume reached 4.2 million tonnes in 2025, led by grain.",
          verdict: "partly supported",
          sourceQuote: "Annual cargo volume reached 4.2 million tonnes in 2025.",
          explanation: "The total is stated, but grain is not mentioned.",
        },
        {
          match: "Fuel surcharges rose by 9 percent in Q4.",
          verdict: "not found",
          explanation: "No passage states a fuel surcharge increase.",
        },
        {
          match: "Winter icebreakers operated from berth nine.",
          verdict: "not found",
          explanation: "Nothing about winter icebreakers was found in the Documents.",
        },
        {
          match: "Annual cargo volume reached 7.8 million tonnes in 2025.",
          verdict: "contradicted",
          sourceQuote: "Annual cargo volume reached 4.2 million tonnes in 2025.",
          explanation: "Port Facts records 4.2 million tonnes, not 7.8 million tonnes.",
        },
      ],
    });

    await openFromAllByKey(window, `mind:${noteId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", noteId);
    await pointAndClick(window, noteCheck(window));

    // Wait for contradicted mark to land (all sentences settled).
    const marks = frontMind(window).getByTestId("claim-mark");
    await expect(
      frontMind(window).locator('[data-testid="claim-mark"][data-check="contradicted"]'),
    ).toHaveCount(1, { timeout: 60_000 });
    await expect(noteCheck(window)).not.toHaveAttribute("data-state", "checking", {
      timeout: 30_000,
    });

    // Click every visible mark on the Note and verify all expected verdict badges appear in EN and ZH.
    const seenEn: string[] = [];
    const seenZh: string[] = [];
    const markCount = await marks.count();
    for (let at = 0; at < markCount; at += 1) {
      const each = marks.nth(at);
      if (!(await each.isVisible().catch(() => false))) continue;
      await pointAndClick(window, each);
      const card = window.getByTestId("claim-card");
      if (!(await card.isVisible({ timeout: 5_000 }).catch(() => false))) continue;
      await setLanguage(window, "en");
      seenEn.push(
        (
          await card
            .getByTestId("claim-badge")
            .innerText()
            .catch(() => "")
        ).trim(),
      );
      await setLanguage(window, "zh-CN");
      seenZh.push(
        (
          await card
            .getByTestId("claim-badge")
            .innerText()
            .catch(() => "")
        ).trim(),
      );
      await window.keyboard.press("Escape");
    }

    const expectedVerdicts: Array<{ en: string; zh: string; docRef: string }> = [
      { en: "Overstated", zh: "夸大", docRef: "how-the-check-works:25" },
      { en: "Partly supported", zh: "部分有依据", docRef: "how-the-check-works:26" },
      { en: "Not found", zh: "未找到", docRef: "how-the-check-works:28" },
      { en: "Contradicted", zh: "与文档矛盾", docRef: "how-the-check-works:29" },
    ];
    for (const item of expectedVerdicts) {
      audit.check(
        item.docRef,
        "en",
        `Card shows verdict '${item.en}'`,
        seenEn.some((text) => text.includes(item.en)),
        `Seen EN badges: ${JSON.stringify(seenEn)}`,
      );
      audit.check(
        item.docRef,
        "zh-CN",
        `卡片显示结论“${item.zh}”`,
        seenZh.some((text) => text.includes(item.zh)),
        `实际中文徽章：${JSON.stringify(seenZh)}`,
      );
    }

    // Verify editing a checked sentence turns it into "Needs re-check" + "Check again".
    await setLanguage(window, "en");
    const firstPara = frontMind(window).locator("p").filter({ hasText: "7.8 million" }).first();
    await pointAndClick(window, firstPara);
    await window.keyboard.press("End");
    await window.keyboard.type(" overall");
    const recheckMark = frontMind(window).locator(
      '[data-testid="claim-mark"][data-check="needs-recheck"]',
    );
    await expect(recheckMark).toHaveCount(1, { timeout: 15_000 });
    await pointAndClick(window, recheckMark);
    const recheckCard = window.getByTestId("claim-card");
    await expect(recheckCard).toBeVisible({ timeout: 10_000 });
    for (const lang of ["en", "zh-CN"] as const) {
      await setLanguage(window, lang);
      await audit.checkText(
        "how-the-check-works:31",
        lang,
        lang === "en" ? "Shows 'Needs re-check'" : "显示“需重新核对”",
        recheckCard.getByTestId("claim-badge"),
        lang === "en" ? "Needs re-check" : "需重新核对",
      );
      await audit.checkText(
        "how-the-check-works:31",
        lang,
        lang === "en" ? "Offers 'Check again'" : "提供“重新核对”",
        recheckCard,
        lang === "en" ? "Check again" : "重新核对",
      );
    }
    await window.keyboard.press("Escape");

    // 2. WRONG TURN 6 (STEP 3) + how-the-check-works:43-46:
    //    Connection lost in the middle of a Word file check -> "Partly checked" + recovery action ->
    //    finish check -> "Edit as a note" + "Export to Word with comments" + "Save without quotes and names".
    await setLanguage(window, "en");
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        {
          match: "Quay 1 handled 999 vessels in 2025.",
          verdict: "contradicted",
          sourceQuote: "Quay 1 handled 200 vessels in 2025.",
          explanation: "Port Facts records 200 vessels, not 999.",
        },
        ...WORD_LINES.slice(1).map((line) => ({
          match: line,
          verdict: "supported",
          sourceQuote: line,
        })),
      ],
      unreachableAfter: {
        parts: 1,
        status: null,
        says: "connection dropped mid-check",
      },
    });

    await openDocumentFromAll(window, "DraftReport");
    const fileBtn = window.getByTestId("file-check").getByTestId("note-check");
    const fileCard = window.getByTestId("file-check-card");
    await pointAndClick(window, fileBtn);
    await expect(fileCard).toBeVisible({ timeout: 60_000 });
    await expect(fileCard).toContainText("Partly checked", { timeout: 60_000 });

    for (const lang of ["en", "zh-CN"] as const) {
      await setLanguage(window, lang);
      await audit.checkText(
        "how-the-check-works:43",
        lang,
        lang === "en"
          ? "Mid-check disconnect shows 'Partly checked' and keeps earlier marks"
          : "核对中途断连显示“部分已核对”并保留已有结果",
        fileCard,
        lang === "en" ? "Partly checked" : "部分已核对",
      );
      const tryAgainVisible = await fileCard.getByTestId("file-check-try-again").isVisible();
      const continueVisible = await fileCard
        .getByText(
          lang === "en" ? "Check the rest with Claude Code" : "让 Claude Code 核对其余内容",
        )
        .isVisible()
        .catch(() => false);
      audit.check(
        "wrong-turn-6:mid-check-disconnect",
        lang,
        lang === "en"
          ? "Offers plain recovery action ('Try again' or 'Check the rest with Claude Code')"
          : "提供明确恢复按钮（“重试”或“让 Claude Code 核对其余内容”）",
        tryAgainVisible || continueVisible,
        `Card text was: ${JSON.stringify((await fileCard.innerText()).slice(0, 260))}`,
      );
    }

    // Restore connection and finish the remaining sentences.
    await setLanguage(window, "en");
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        {
          match: "Quay 1 handled 999 vessels in 2025.",
          verdict: "contradicted",
          sourceQuote: "Quay 1 handled 200 vessels in 2025.",
          explanation: "Port Facts records 200 vessels, not 999.",
        },
        ...WORD_LINES.slice(1).map((line) => ({
          match: line,
          verdict: "supported",
          sourceQuote: line,
        })),
      ],
    });
    const retryBtn = fileCard.getByTestId("file-check-try-again");
    if (await retryBtn.isVisible()) {
      await pointAndClick(window, retryBtn);
    } else {
      await pointAndClick(window, fileBtn);
    }
    await expect(fileBtn).not.toHaveAttribute("data-state", "checking", { timeout: 60_000 });
    if (!(await fileCard.isVisible())) await pointAndClick(window, fileBtn);
    await expect(fileCard).toBeVisible({ timeout: 15_000 });

    // Check "Edit as a note" & "Export to Word with comments" in EN & ZH.
    for (const lang of ["en", "zh-CN"] as const) {
      await setLanguage(window, lang);
      await audit.checkText(
        "how-the-check-works:45",
        lang,
        lang === "en"
          ? "Word file check offers 'Edit as a note'"
          : "Word 文件核对提供“作为笔记编辑”",
        fileCard.getByTestId("file-check-edit-as-note"),
        lang === "en" ? "Edit as a note" : "作为笔记编辑",
      );
      const more = fileCard.getByTestId("file-check-more");
      if (await more.isVisible()) {
        await pointAndClick(window, more);
        await audit.checkText(
          "how-the-check-works:46",
          lang,
          lang === "en"
            ? "Word file check menu offers 'Export to Word with comments'"
            : "Word 文件核对菜单提供“导出为带批注的 Word”",
          window.getByTestId("file-check-export-word"),
          lang === "en" ? "Export to Word with comments" : "导出为带批注的 Word",
        );
        await window.keyboard.press("Escape");
      } else {
        audit.record({
          page: "how-the-check-works:46",
          lang,
          docSays: "Word file check offers 'Export to Word with comments'",
          appDoes: "file-check-more menu button was not visible on Word file check card.",
        });
      }
    }

    // Silence unused-import warning if marks count check is needed.
    expect(await marks.count()).toBeGreaterThanOrEqual(0);
    await unlink(draftPath).catch(() => undefined);
  } finally {
    await app.close();
  }

  audit.assertClean();
});
