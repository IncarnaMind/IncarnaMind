import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { allItem, openAll, openFromAllByKey } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  frontMind,
  launchApp,
  markShownFor,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "../app";
import {
  assertNoBuiltInChatModel,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { DocAudit, modKey } from "./docsAuditHelper";

/**
 * Walks docs/quick-start.md and docs/quick-start.zh-CN.md from a fresh data folder to the end,
 * plus STEP 3 wrong turns 1 (Check with no AI connected) and 7 (two Notes with one name).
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
  for (const folder of [dataDir, sources, bin, scenario, home]) {
    await removeDataFolder(folder);
  }
});

test("Quick start walkthrough (EN & ZH) + Check with no AI + two Notes with one name", async () => {
  test.setTimeout(240_000);
  const audit = new DocAudit();

  const fileA = join(sources, "HarbourTariff.md");
  const fileB = join(sources, "BerthSchedule.md");
  await writeFile(
    fileA,
    "# Harbour Tariff\n\nBerth 4 charges 1,250 EUR per vessel call.\nThe cancellation period is 14 days before arrival.\n",
  );
  await writeFile(
    fileB,
    "# Berth Schedule\n\nMorning ferry departs at 07:40 daily.\nNight docking closes at 22:00.\n",
  );

  // Phase 1: Fresh first start with NO AI program on PATH (walks Step 2 + Set up later + Step 3 + Wrong Turn 1).
  {
    const { app, window } = await launchApp(dataDir, { home, firstRunSetup: true });
    try {
      await setWindowSize(app, window, 1440, 900);
      await assertNoBuiltInChatModel(window);

      // Step 2a: First open -> "What do you work on?" / "你主要做哪些工作？"
      await expect(window.getByTestId("setup-work").first()).toBeVisible({ timeout: 20_000 });
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        const title = lang === "en" ? "What do you work on?" : "你主要做哪些工作？";
        const skip = lang === "en" ? "Skip" : "跳过";
        await audit.checkText(
          "quick-start:19",
          lang,
          `First open shows '${title}'`,
          window.locator("h1, h2").first(),
          title,
        );
        await audit.checkText(
          "quick-start:19",
          lang,
          `Shows '${skip}' before picking`,
          window.getByTestId("setup-skip"),
          skip,
        );
      }

      // Pick one non-meeting work option (cards are shuffled, and Meetings adds a 3rd setup step).
      await setLanguage(window, "en");
      await pointAndClick(
        window,
        window
          .getByTestId("setup-work")
          .filter({ hasNotText: /Meeting|会议/ })
          .first(),
      );
      const nextBtn = window.getByTestId("setup-next");
      const nextLabelEn = (await nextBtn.innerText()).trim();
      audit.check(
        "quick-start:19",
        "en",
        "After picking work, button is 'Send and continue', 'Continue without sending', or 'Continue'",
        ["Send and continue", "Continue without sending", "Continue"].includes(nextLabelEn),
        `Button label was ${JSON.stringify(nextLabelEn)}`,
      );
      await setLanguage(window, "zh-CN");
      const nextLabelZh = (await nextBtn.innerText()).trim();
      audit.check(
        "quick-start:19",
        "zh-CN",
        "选择工作场景后按钮为“发送并继续”、“不发送，继续”或“继续”",
        ["发送并继续", "不发送，继续", "继续"].includes(nextLabelZh),
        `按钮文字为 ${JSON.stringify(nextLabelZh)}`,
      );
      await setLanguage(window, "en");
      await pointAndClick(window, nextBtn);

      // Step 2b: "Your AI" with no AI installed -> Install beside Claude Code, Get the app beside ChatGPT, Another app…, Set up later.
      await expect(window.getByTestId("setup-apps")).toBeVisible({ timeout: 20_000 });
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        const apps = window.getByTestId("setup-apps");
        await audit.checkText(
          "quick-start:19",
          lang,
          lang === "en" ? "Heading is 'Your AI'" : "标题为“你的 AI”",
          window.locator("h1, h2").first(),
          lang === "en" ? "Your AI" : "你的 AI",
        );
        await audit.checkText(
          "quick-start:23",
          lang,
          lang === "en" ? "Shows 'Install' beside Claude Code" : "Claude Code 旁显示“安装”",
          apps,
          lang === "en" ? "Install" : "安装",
        );
        await audit.checkText(
          "quick-start:24",
          lang,
          lang === "en" ? "Shows 'Get the app' beside ChatGPT" : "ChatGPT 旁显示“获取应用”",
          apps,
          lang === "en" ? "Get the app" : "获取应用",
        );
        await audit.checkText(
          "quick-start:26",
          lang,
          lang === "en" ? "Shows 'Another app…'" : "显示“其他应用…”",
          window.getByTestId("setup-another-app"),
          lang === "en" ? "Another app…" : "其他应用…",
        );
      }

      // Open Another app… and verify Qwen Code, Kimi Code, WorkBuddy, OpenCode are listed.
      await setLanguage(window, "en");
      await pointAndClick(window, window.getByTestId("setup-another-app"));
      for (const appName of ["Qwen Code", "Kimi Code", "WorkBuddy", "OpenCode"]) {
        await audit.checkVisible(
          "quick-start:26-28",
          "en",
          `'Another app…' lists ${appName}`,
          window.getByText(appName, { exact: false }),
          `${appName} not visible under Another app…`,
        );
      }
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("setup-another-app")).toBeVisible();

      // Click "Set up later" / "稍后设置".
      const laterBtn = window.getByRole("button", { name: "Set up later" });
      await audit.checkVisible(
        "quick-start:30",
        "en",
        "Shows 'Set up later' button",
        laterBtn,
        "'Set up later' button not found on Your AI step.",
      );
      await setLanguage(window, "zh-CN");
      await audit.checkVisible(
        "quick-start:30",
        "zh-CN",
        "显示“稍后设置”按钮",
        window.getByRole("button", { name: "稍后设置" }),
        "未找到“稍后设置”按钮。",
      );
      await setLanguage(window, "en");
      await pointAndClick(window, laterBtn);

      // Step 3: Home, sidebar '+', and All '+' all offer Add Documents… and Link a folder…
      await pointAndClick(window, window.getByTestId("sidebar-home"));
      await expect(window.getByTestId("home-add-files")).toBeVisible({ timeout: 15_000 });
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        const addLabel = lang === "en" ? "Add Documents…" : "添加文档…";
        const linkLabel = lang === "en" ? "Link a folder…" : "关联文件夹…";
        const newNoteLabel = lang === "en" ? "New note" : "新建笔记";
        const plusLabel = lang === "en" ? "New or add" : "新建或添加";
        const connectLabel = lang === "en" ? "Connect your AI" : "连接你的 AI";

        await audit.checkText(
          "quick-start:38",
          lang,
          `Home has '${addLabel}'`,
          window.getByTestId("home-add-files"),
          addLabel,
        );
        await audit.checkText(
          "quick-start:39",
          lang,
          `Home has '${linkLabel}'`,
          window.getByTestId("home-link-folder"),
          linkLabel,
        );
        await audit.checkText(
          "quick-start:45",
          lang,
          `Home has '${newNoteLabel}'`,
          window.getByTestId("home-new-mind"),
          newNoteLabel,
        );
        await audit.checkVisible(
          "quick-start:30",
          lang,
          `Without an AI, shows '${connectLabel}'`,
          window.getByRole("button", { name: connectLabel }),
          `Button '${connectLabel}' not visible on Home.`,
        );

        // Sidebar '+' ("New or add")
        const plus = window.getByTestId("plus-menu");
        const plusAria =
          (await plus.getAttribute("aria-label")) ?? (await plus.getAttribute("title")) ?? "";
        audit.check(
          "quick-start:36",
          lang,
          `Sidebar '+' has label '${plusLabel}'`,
          plusAria.includes(plusLabel),
          `Sidebar '+' aria-label/title was ${JSON.stringify(plusAria)}`,
        );
        await pointAndClick(window, plus);
        const plusItems = window.getByTestId("plus-menu-items");
        await expect(plusItems).toBeVisible();
        await audit.checkText(
          "quick-start:38",
          lang,
          `Sidebar '+' menu has '${addLabel}'`,
          plusItems,
          addLabel,
        );
        await audit.checkText(
          "quick-start:39",
          lang,
          `Sidebar '+' menu has '${linkLabel}'`,
          plusItems,
          linkLabel,
        );
        await audit.checkText(
          "quick-start:45",
          lang,
          `Sidebar '+' menu has '${newNoteLabel}'`,
          plusItems,
          newNoteLabel,
        );
        await window.keyboard.press("Escape");

        // All '+' menu
        await openAll(window);
        await pointAndClick(window, window.getByTestId("all-add"));
        const allItems = window.getByRole("menu").last();
        await expect(allItems).toBeVisible();
        await audit.checkText(
          "quick-start:38",
          lang,
          `All '+' menu has '${addLabel}'`,
          allItems,
          addLabel,
        );
        await audit.checkText(
          "quick-start:39",
          lang,
          `All '+' menu has '${linkLabel}'`,
          allItems,
          linkLabel,
        );
        await window.keyboard.press("Escape");
        await pointAndClick(window, window.getByTestId("sidebar-home"));
      }

      // Add the two Documents so Check has files to check against.
      await setLanguage(window, "en");
      await addDocuments(window, [fileA, fileB]);

      // WRONG TURN 1 (STEP 3): No AI connected yet and Check is pressed in a Note.
      const draftId = await writeNote(window, "Port summary", [
        { text: "Berth 4 charges 1,250 EUR per vessel call." },
      ]);
      await openFromAllByKey(window, `mind:${draftId}`);
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", draftId);

      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        const checkBtn = noteCheck(window);
        await expect(checkBtn).toBeVisible();
        await pointAndClick(window, checkBtn);
        const card = window.getByTestId("check-card");
        await card.waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
        const cardShown = await card.isVisible().catch(() => false);
        const connectText = lang === "en" ? "Connect your AI" : "连接你的 AI";
        if (cardShown) {
          const text = (await card.innerText()).trim();
          audit.check(
            "wrong-turn-1:no-ai-check",
            lang,
            `Pressing Check with no AI connected explains in plain words and offers '${connectText}'`,
            text.includes(connectText),
            `Check card text was: ${JSON.stringify(text.slice(0, 260))}`,
          );
          await window.keyboard.press("Escape");
        } else {
          const noAiLine = window.getByTestId("note-ask-no-ai");
          const lineText = (await noAiLine.innerText().catch(() => "")).trim();
          audit.record({
            page: "wrong-turn-1:no-ai-check",
            lang,
            docSays: `Pressing Check with no AI connected tells the User in place what happened and offers '${connectText}'`,
            appDoes: `Check card did not open (button text=${JSON.stringify((await checkBtn.innerText()).trim())}, note foot=${JSON.stringify(lineText)})`,
          });
        }
      }

      // Click "Connect your AI" on the Note foot and verify Settings › AI opens.
      await setLanguage(window, "en");
      await pointAndClick(window, window.getByTestId("note-ask-connect"));
      await expect(window.getByTestId("agents-settings")).toBeVisible({ timeout: 15_000 });
    } finally {
      await app.close();
    }
  }

  // Phase 2: Same data folder, now with scripted Claude Code on PATH -> connect via Settings › AI switch,
  // test Step 4 (New note via Ctrl+T, Ask box, starter "Summarize these Documents", Enter/Send),
  // Step 5 (Check -> Mark -> open source highlighted -> Add as Citation), and Wrong Turn 7 (two Notes with one name).
  const ownAi = await installOwnAiDriverShim(bin);
  await writeOwnAiScenario(scenario, {
    mode: "cite-script",
    target: "reply",
    entries: [],
    reply: "Berth 4 charges 1,250 EUR per vessel call and the cancellation period is 14 days.",
  });
  await writeOwnAiCheckConfig(scenario, {
    truth: [
      {
        match: "Berth 4 charges 1,250 EUR per vessel call.",
        verdict: "supported",
        sourceQuote: "Berth 4 charges 1,250 EUR per vessel call.",
      },
      {
        match: "Morning ferry departs at 09:00 daily.",
        verdict: "contradicted",
        sourceQuote: "Morning ferry departs at 07:40 daily.",
        explanation: "Berth Schedule states 07:40 daily, not 09:00.",
      },
    ],
  });

  {
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi,
      agentApps: [bin],
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      await acceptPlainTextKeys(window);
      await assertNoBuiltInChatModel(window);

      // Connect Claude Code via Settings › AI -> On this computer switch (mouse click).
      await window.keyboard.press(`${modKey()}+Comma`);
      await expect(window.getByTestId("settings-nav-ai")).toBeVisible({ timeout: 15_000 });
      await pointAndClick(window, window.getByTestId("settings-nav-ai"));
      const claudeRow = window.locator('[data-testid="agent-program"][data-client="claude-code"]');
      await expect(claudeRow).toBeVisible({ timeout: 15_000 });
      await pointAndClick(window, claudeRow.getByTestId("agent-program-toggle"));
      await expect(claudeRow).toHaveAttribute("data-ticked", "true", { timeout: 15_000 });
      await window.keyboard.press("Escape");

      // Step 4: New note via Ctrl+T / ⌘T, check placeholder, starter "Summarize these Documents", Send button.
      await window.keyboard.press(`${modKey()}+t`);
      await expect(frontMind(window)).toBeVisible({ timeout: 15_000 });

      const group = window.locator('[data-testid="tab-group"][data-focused]');
      const askInput = group.getByTestId("note-ask-input");
      const sendBtn = group.getByTestId("note-ask-send");
      const starters = group.getByTestId("note-ask-starters");
      await expect(askInput).toBeVisible({ timeout: 15_000 });

      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        const placeholder =
          lang === "en" ? "Ask, or describe a change…" : "提问，或描述要做的修改…";
        const starterText = lang === "en" ? "Summarize these Documents" : "总结这些文档";
        const sendLabel = lang === "en" ? "Send" : "发送";

        const actualPh = (await askInput.getAttribute("placeholder")) ?? "";
        audit.check(
          "quick-start:47",
          lang,
          `Note input placeholder is '${placeholder}'`,
          actualPh === placeholder,
          `Actual placeholder was ${JSON.stringify(actualPh)}`,
        );
        await audit.checkText(
          "quick-start:47",
          lang,
          `Starter '${starterText}' is offered on a new empty Note with 2 Documents`,
          starters,
          starterText,
        );
        const sendAria =
          (await sendBtn.getAttribute("aria-label")) ?? (await sendBtn.getAttribute("title")) ?? "";
        audit.check(
          "quick-start:47",
          lang,
          `Send button has name '${sendLabel}'`,
          sendAria === sendLabel,
          `Send button aria-label/title was ${JSON.stringify(sendAria)}`,
        );
      }

      // Click the starter "Summarize these Documents" and confirm the AI replies.
      await setLanguage(window, "en");
      await pointAndClick(
        window,
        group.getByTestId("note-ask-starter").filter({ hasText: "Summarize these Documents" }),
      );
      await expect(group).toContainText("1,250 EUR", { timeout: 30_000 });

      // Step 5: Write one supported uncited sentence + one contradicted sentence, click Check,
      // verify Mark -> click Mark -> Open source highlighted -> Add as Citation on supported sentence.
      const checkMindId = await writeNote(window, "Check walk note", [
        { text: "Berth 4 charges 1,250 EUR per vessel call." },
        { text: "Morning ferry departs at 09:00 daily." },
      ]);
      await openFromAllByKey(window, `mind:${checkMindId}`);
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", checkMindId);

      // Verify Check button label in EN & ZH before pressing.
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        await audit.checkText(
          "quick-start:51",
          lang,
          lang === "en" ? "Top button says 'Check'" : "顶部按钮显示“核对”",
          noteCheck(window),
          lang === "en" ? "Check" : "核对",
        );
      }
      await setLanguage(window, "en");
      await pointAndClick(window, noteCheck(window));

      const contradictedMark = frontMind(window).locator(
        '[data-testid="claim-mark"][data-check="contradicted"]',
      );
      await expect(contradictedMark).toHaveCount(1, { timeout: 45_000 });

      // Click Mark -> verify quote + Open source opens viewer beside note.
      await pointAndClick(window, contradictedMark);
      const card = window.getByTestId("claim-card");
      await expect(card).toBeVisible({ timeout: 10_000 });
      await audit.checkText(
        "quick-start:54",
        "en",
        "Mark card shows the quoted words from the Document",
        card,
        "07:40 daily",
      );
      const openQuote = card.getByTestId("claim-open-quote").first();
      await audit.checkVisible(
        "quick-start:54",
        "en",
        "Quoted words in the card are clickable to open the source beside the note",
        openQuote,
        "No clickable quote button found in claim card.",
      );
      if (await openQuote.isVisible()) {
        await pointAndClick(window, openQuote);
        await expect(window.getByTestId("viewer")).toBeVisible({ timeout: 15_000 });
      }

      // Check whether the supported uncited sentence gets a Mark offering "Add as Citation" / "添加为引用".
      const notePane = window.locator(`[data-testid="mind-pane"][data-mind-id="${checkMindId}"]`);
      const notCitedMark = notePane.locator(
        '[data-testid="claim-mark"][data-addable="true"], [data-testid="claim-mark"][data-check="supported"]',
      );
      const addCiteCount = await notCitedMark.count();
      if (addCiteCount > 0) {
        await markShownFor(window, notCitedMark.first());
        await pointAndClick(window, notCitedMark.first());
        await expect(card).toBeVisible({ timeout: 10_000 });
        for (const lang of ["en", "zh-CN"] as const) {
          await setLanguage(window, lang);
          const expected = lang === "en" ? "Add as Citation" : "添加为引用";
          await audit.checkText(
            "quick-start:54",
            lang,
            `Supported uncited sentence card offers '${expected}'`,
            card,
            expected,
          );
        }
        await setLanguage(window, "en");
        const addBtn = card.getByTestId("claim-add-citation");
        if (await addBtn.isVisible()) {
          await pointAndClick(window, addBtn);
          await expect(notePane.locator('[data-testid="citation"]')).toHaveCount(1, {
            timeout: 10_000,
          });
        }
      } else {
        audit.record({
          page: "quick-start:54",
          lang: "en",
          docSays:
            "Where your Documents support a sentence, 'Add as Citation' puts a numbered Citation after it.",
          appDoes:
            "No supported-uncited mark appeared on the uncited supported sentence after Check.",
        });
      }

      // WRONG TURN 7 (STEP 3): Two Notes with the exact same name.
      const dup1 = await writeNote(window, "Duplicate Budget Note", [
        { text: "First budget version notes." },
      ]);
      const dup2 = await writeNote(window, "Duplicate Budget Note", [
        { text: "Second budget version notes." },
      ]);
      expect(dup1).not.toBe(dup2);
      await openAll(window);
      const dupItems = allItem(window, "Duplicate Budget Note");
      const dupCount = await dupItems.count();
      audit.check(
        "wrong-turn-7:two-notes-same-name",
        "en",
        "Two Notes with the same name are both kept (neither overwrites the other) and open their own content",
        dupCount === 2,
        `Expected 2 items named 'Duplicate Budget Note' in All, found ${dupCount}.`,
      );
      if (dupCount === 2) {
        await pointAndClick(window, dupItems.nth(0));
        const firstText = await frontMind(window).innerText();
        await openAll(window);
        await pointAndClick(window, dupItems.nth(1));
        const secondText = await frontMind(window).innerText();
        audit.check(
          "wrong-turn-7:two-notes-same-name",
          "en",
          "Both same-named Notes keep their own distinct text",
          firstText !== secondText,
          "Opening the two same-named Notes showed identical text.",
        );
      }
    } finally {
      await app.close();
    }
  }

  audit.assertClean();
});
