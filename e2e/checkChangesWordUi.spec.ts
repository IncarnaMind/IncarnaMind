import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { paragraph, run, wordFile } from "../tests/helpers/word";
import {
  acceptPlainTextKeys,
  boxBottom,
  boxesOverlap,
  boxOf,
  boxRight,
  catchCopies,
  changeOnScreen,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  expectReadyDocuments,
  exportFromMenu,
  frontMind,
  frontMindName,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  noteCheck,
  noteCheckOnLine,
  pointAndClick,
  removeDataFolder,
  savedLine,
  useOutputLocation as selectOutputLocation,
  setLanguage,
  setWindowSize,
  slideSelect,
} from "./app";
import { assertNoBuiltInChatModel, connectOwnAiStandIn } from "./ownAiStandIn";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function shot(window: Page, name: string) {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({
    path: join(SCREENSHOTS, `${name}.png`),
    animations: "disabled",
  });
}

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(
    (theme) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        device: { appearance: theme },
      }),
    appearance,
  );
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

let dataDir: string;
let sources: string;
let home: string;
let out: string;
let bin: string;

let claudeBin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  out = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  const fixture = join(__dirname, "fixtures", "fakeClaudeCode.mjs");
  if (process.platform === "win32") {
    claudeBin = join(bin, "claude.cmd");
    await writeFile(claudeBin, `@echo off\r\n"${process.execPath}" "${fixture}" %*\r\n`);
  } else {
    claudeBin = join(bin, "claude");
    await writeFile(claudeBin, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`);
    await chmod(claudeBin, 0o755);
  }
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
  await removeDataFolder(out);
  await removeDataFolder(bin);
});

test("waiting changes foot bar over Note input, compact change control, out-of-date pill, waiting-only Check card, and Word author changes", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Agent connection is hidden.");
  test.skip(process.platform === "win32", "Stand-in claude binary uses a shell wrapper.");
  test.setTimeout(180_000);

  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1440, 900);
    await catchCopies(window);
    await acceptPlainTextKeys(window);

    const tides = join(sources, "Tides.md");
    await writeFile(
      tides,
      "# Tides\n\nSpring tides happen twice a month, at new moon and full moon.\n",
    );
    const { folderId, launch } = await window.evaluate(async (path) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({
        name: "Harbour",
        description: "Ferry ops.",
      });
      await bridge.addDocuments([path], { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      const claude = await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      return { folderId: folder.id, launch: claude.launch };
    }, tides);
    await expectReadyDocuments(window, 1);

    await newMind(window);
    await nameMind(window, "October ferry brief");
    await enterContent(window);
    const lines = [
      "The morning ferry leaves at seven forty.",
      "Passengers board at the east ramp.",
      "Crew check the ballast pumps before departure.",
      "Winter timetables begin in early November.",
      "Extra sailings run on bank holidays.",
    ];
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) await window.keyboard.press("Enter");
      await window.keyboard.type(lines[i] ?? "");
    }
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor.locator(":scope > p")).toHaveCount(5);

    const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
    await window.evaluate(
      async (place) => {
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.moveToFolder({
          mindIds: [place.mindId],
          folderId: place.folderId,
        });
      },
      { mindId, folderId },
    );

    const agent = new Client({ name: "test-agent", version: "1.0.0" });
    await agent.connect(
      new StdioClientTransport({
        command: launch.command,
        args: launch.args,
        env: launch.env,
        stderr: "pipe",
      }),
    );
    try {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      });
      const version = (read.structuredContent as { version: string }).version;
      const proposed = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version,
          changes: [
            { paragraph: "¶1", text: "The 07:40 crossing departs from Pier 2 each weekday." },
            { paragraph: "¶2", text: "Foot passengers board through the north concourse gate." },
            { paragraph: "¶3", text: "Engineers inspect the twin hydraulic ramps before sailing." },
            { paragraph: "¶4", text: "Reduced winter sailings start on 4 November." },
            { paragraph: "¶5", text: "Holiday relief vessels run every forty minutes." },
          ],
        },
      });
      expect(proposed.isError ?? false).toBe(false);
      expect(proposed.structuredContent).toMatchObject({ status: "waiting" });
    } finally {
      await agent.close();
    }

    const footBar = window.getByTestId("changes-foot-bar");
    const changeBar = window.getByTestId("change-bar");
    const askBox = window
      .locator('[data-testid="tab-group"][data-focused]')
      .getByTestId("note-ask-box");
    const headerCheck = noteCheck(window);

    // 5 waiting changes: foot bar sits 8px above Note input; no held line, top bar, or pill Accept all.
    await expect(askBox).toBeVisible();
    await expect(footBar).toBeVisible();
    await expect(editor.getByTestId("applied-line")).toHaveCount(0);
    await expect(window.getByTestId("proposals-bar")).toHaveCount(0);
    await expect(window.getByTestId("note-ask-accept-all")).toHaveCount(0);
    await expect(footBar.getByTestId("changes-foot-from")).toHaveText("from Claude Code");
    await expect(headerCheck.locator(".note-check-count")).toHaveCount(0);

    // Focus first waiting change and check placement + geometry at 1440 light/dark and 900.
    await pointAndClick(window, editor.locator("ins.proposal-insert").first());
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("1 of 5");
    await expect(changeBar).toBeVisible();
    await expect(changeBar.getByTestId("change-bar-uncited")).toHaveText("1 with no Citation");
    await expect(changeBar.getByTestId("change-bar-author")).toHaveCount(0);

    const checkFootGeometry = async (label: string) => {
      const [foot, page, input] = [
        await boxOf(footBar),
        await boxOf(window.locator(".mind-tab-page:visible")),
        await boxOf(askBox),
      ];
      expect(foot.height, `${label}: foot bar single-line height`).toBeLessThanOrEqual(34);
      expect(foot.x, `${label}: left inside page`).toBeGreaterThanOrEqual(page.x);
      expect(boxRight(foot), `${label}: right inside page`).toBeLessThanOrEqual(boxRight(page) + 1);
      expect(foot.width, `${label}: never wider than input`).toBeLessThanOrEqual(input.width + 1);
      expect(
        Math.abs(input.y - boxBottom(foot) - 8),
        `${label}: 8px above Note input`,
      ).toBeLessThanOrEqual(2);
      const clipped = await footBar.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(clipped, `${label}: foot bar never clipped`).toBe(false);
    };

    const checkChangeBarGeometry = async (label: string, target: ReturnType<Page["locator"]>) => {
      const [barBox, page, column, input] = [
        await boxOf(changeBar),
        await boxOf(window.locator(".mind-tab-page:visible")),
        await boxOf(
          window.locator('[data-testid="tab-group"][data-focused] .mind-measure').first(),
        ),
        await boxOf(askBox),
      ];
      const { change } = await changeOnScreen(editor, target);
      expect(boxesOverlap(barBox, change), `${label}: never covers its change`).toBe(false);
      expect(boxBottom(barBox), `${label}: never overlaps Note input`).toBeLessThanOrEqual(
        input.y + 1,
      );
      if ((await footBar.count()) > 0 && (await footBar.isVisible())) {
        const foot = await boxOf(footBar);
        expect(boxBottom(barBox), `${label}: never overlaps foot bar`).toBeLessThanOrEqual(
          foot.y + 1,
        );
      }
      expect(barBox.width, `${label}: never wider than text column`).toBeLessThanOrEqual(
        column.width + 1,
      );
      expect(barBox.x, `${label}: left inside page`).toBeGreaterThanOrEqual(page.x);
      expect(boxRight(barBox), `${label}: right inside page`).toBeLessThanOrEqual(
        boxRight(page) + 1,
      );
      const outlineBtn = window
        .locator('[data-testid="tab-group"][data-focused]')
        .getByTestId("outline-button");
      if ((await outlineBtn.count()) > 0 && (await outlineBtn.isVisible())) {
        const btnBox = await boxOf(outlineBtn);
        expect(
          boxRight(btnBox),
          `${label}: outline button stays in left gutter clear of text`,
        ).toBeLessThanOrEqual(column.x - 4);
      }
    };

    await checkFootGeometry("1440 en");
    await checkChangeBarGeometry("1440 en", editor.locator("ins.proposal-insert").first());
    await shot(window, "five-changes-en-light-1440");

    await setAppearance(window, "dark");
    await shot(window, "five-changes-en-dark-1440");
    await setAppearance(window, "light");

    await setWindowSize(app, window, 900, 720);
    await pointAndClick(window, editor.locator("ins.proposal-insert").first());
    await expect(changeBar).toBeVisible();
    // Change Card keeps both Check's note and the held reason legible at 900px (#3655).
    await expect(changeBar.getByTestId("change-bar-uncited")).toHaveText("1 with no Citation");
    await expect(changeBar.getByTestId("change-bar-held")).toHaveText("Rewrites most of your text");
    await checkFootGeometry("900 en");
    await checkChangeBarGeometry("900 en", editor.locator("ins.proposal-insert").first());
    await shot(window, "five-changes-en-light-900");

    // Keyboard arrow from foot bar wins over stationary pointer hovering change 1, and focuses editor.
    await editor.locator("ins.proposal-insert").first().hover();
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("1/5");
    await footBar.getByTestId("changes-foot-prev").focus();
    await window.keyboard.press("Enter");
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("5/5");
    await expect(editor).toBeFocused();
    await checkChangeBarGeometry("900 en arrow 5", editor.locator("ins.proposal-insert").last());
    await shot(window, "foot-arrow-keyboard-en-900");

    // With the Note input grown (an AI question card over the foot), the control on the last change moves above.
    await writeFile(join(bin, "mode"), "ask-command");
    await pointAndClick(window, askBox.getByTestId("note-ask-input"));
    await window.keyboard.type("Check the late crossings");
    await window.keyboard.press("Enter");
    const askCard = window.getByTestId("own-ask-card");
    await expect(askCard).toBeVisible({ timeout: 20_000 });
    await window
      .locator('[data-testid="tab-group"][data-focused] [data-testid="mind-scroller"]')
      .evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
    await pointAndClick(window, editor.locator("ins.proposal-insert").last());
    await expect(changeBar).toBeVisible();
    await checkChangeBarGeometry(
      "900 en grown input",
      editor.locator("ins.proposal-insert").last(),
    );
    await shot(window, "change-bar-grown-input-en-900");

    await setLanguage(window, "zh-CN");
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("5/5");
    await expect(changeBar.getByTestId("change-bar-uncited")).toHaveText("1 句无引用");
    await expect(changeBar.getByTestId("change-bar-held")).toHaveText("会改写大部分内容");
    await checkChangeBarGeometry(
      "900 zh grown input",
      editor.locator("ins.proposal-insert").last(),
    );
    await shot(window, "change-bar-grown-input-zh-900");

    await pointAndClick(window, askCard.getByTestId("own-ask-deny"));
    await expect(askCard).toHaveCount(0);

    await pointAndClick(window, editor.locator("ins.proposal-insert").first());
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("1/5");
    await expect(footBar.getByTestId("changes-foot-from")).toHaveCount(0);
    await expect(changeBar.getByTestId("change-bar-uncited")).toHaveText("1 句无引用");
    await expect(changeBar.getByTestId("change-bar-held")).toHaveText("会改写大部分内容");
    await checkFootGeometry("900 zh");
    await checkChangeBarGeometry("900 zh", editor.locator("ins.proposal-insert").first());
    await setAppearance(window, "dark");
    await shot(window, "five-changes-zh-dark-900");
    await setAppearance(window, "light");

    await editor.locator("ins.proposal-insert").first().hover();
    await footBar.getByTestId("changes-foot-prev").focus();
    await window.keyboard.press("Enter");
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("5/5");
    await expect(editor).toBeFocused();
    await shot(window, "foot-arrow-keyboard-zh-900");
    await pointAndClick(window, editor.locator("ins.proposal-insert").first());

    await setWindowSize(app, window, 1440, 900);
    await pointAndClick(window, editor.locator("ins.proposal-insert").first());
    await expect(footBar.getByTestId("changes-foot-from")).toHaveText("来自 Claude Code");
    await shot(window, "five-changes-zh-light-1440");
    await setLanguage(window, "en");

    // Stepping arrows move through all 5 changes and wrap both ways.
    await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("2 of 5");
    await pointAndClick(window, footBar.getByTestId("changes-foot-prev"));
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("1 of 5");
    await pointAndClick(window, footBar.getByTestId("changes-foot-prev"));
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("5 of 5");
    await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
    await expect(footBar.getByTestId("changes-foot-position")).toHaveText("1 of 5");

    // Tab reaches the change control and foot bar; Esc from either returns focus to the change.
    await pointAndClick(window, editor.locator("ins.proposal-insert").first());
    await window.keyboard.press("Tab");
    const focusedInBar = await window.evaluate(() =>
      Boolean(document.activeElement?.closest('[data-testid="change-bar"]')),
    );
    expect(focusedInBar).toBe(true);
    await window.keyboard.press("Escape");
    await expect(editor).toBeFocused();
    await footBar.getByTestId("changes-foot-next").focus();
    await window.keyboard.press("Escape");
    await expect(editor).toBeFocused();

    // Waiting-only Note: Check button has no lying count, and Check card guides to the change.
    await expect(noteCheckOnLine(window)).toHaveCount(0);
    await expect(headerCheck.locator(".note-check-count")).toHaveCount(0);
    await pointAndClick(window, headerCheck);
    const checkCard = window.getByTestId("check-card");
    await expect(checkCard).toBeVisible();
    await expect(checkCard.getByTestId("checks-decide-waiting")).toContainText(
      "Decide the waiting changes before checking.",
    );
    await shot(window, "waiting-only-check-en-light-1440");

    await setLanguage(window, "zh-CN");
    await setAppearance(window, "dark");
    await setWindowSize(app, window, 900, 720);
    await expect(checkCard.getByTestId("checks-decide-waiting")).toContainText(
      "请先处理待处理的修订，再进行核对。",
    );
    await shot(window, "waiting-only-check-zh-dark-900");
    await setAppearance(window, "light");
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);

    await pointAndClick(window, checkCard.getByTestId("checks-go-to-waiting"));
    await expect(checkCard).toHaveCount(0);
    await expect(changeBar).toBeVisible();

    // Out-of-date change renders as the compact pill matching the control.
    await pointAndClick(window, editor.getByTestId("change-was").first());
    const firstDel = editor.locator("del.proposal-delete").first();
    await expect(firstDel).toBeVisible();
    await slideSelect(window, firstDel, "forty");
    await window.keyboard.type("thirty");
    const stale = window.getByTestId("change-out-of-date");
    await expect(stale).toBeVisible();
    await shot(window, "out-of-date-en-light-1440");
    await setLanguage(window, "zh-CN");
    await setAppearance(window, "dark");
    await setWindowSize(app, window, 900, 720);
    await shot(window, "out-of-date-zh-dark-900");
    await setAppearance(window, "light");
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);
    await pointAndClick(window, stale.getByTestId("change-reject"));

    // Reject 3 more so only 1 waiting change remains: foot bar disappears!
    for (let i = 0; i < 3; i++) {
      await pointAndClick(window, editor.locator("ins.proposal-insert").first());
      await expect(changeBar).toBeVisible();
      await pointAndClick(window, changeBar.getByTestId("change-reject"));
    }

    await expect(footBar).toHaveCount(0);
    await expect(editor.getByTestId("applied-line")).toHaveCount(0);
    await expect(window.getByTestId("proposals-bar")).toHaveCount(0);
    await expect(window.getByTestId("note-ask-accept-all")).toHaveCount(0);
    const lastIns = editor.locator("ins.proposal-insert").first();
    await pointAndClick(window, lastIns);
    await expect(changeBar).toBeVisible();
    await expect(changeBar).toHaveAttribute("data-place", "beside");
    await checkChangeBarGeometry("one-change 1440 en", lastIns);
    await shot(window, "one-change-margin-en-light-1440");
    await setAppearance(window, "dark");
    await shot(window, "one-change-margin-en-dark-1440");
    await setAppearance(window, "light");

    await setWindowSize(app, window, 900, 720);
    await pointAndClick(window, lastIns);
    await expect(changeBar).toBeVisible();
    await expect(changeBar).toHaveAttribute("data-place", "under");
    await checkChangeBarGeometry("one-change 900 en", lastIns);
    await shot(window, "one-change-under-en-light-900");
    await setLanguage(window, "zh-CN");
    await setAppearance(window, "dark");
    await checkChangeBarGeometry("one-change 900 zh", lastIns);
    await shot(window, "one-change-under-zh-dark-900");
    await setAppearance(window, "light");
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);

    // Accept the last change via keyboard shortcut ⌘↵.
    await pointAndClick(window, lastIns);
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(editor.locator("ins.proposal-insert")).toHaveCount(0);

    // Word author tracked change keeps top TheirChangesBar and shows author + date on ChangeBar.
    const danaDocx = join(sources, "Harbour redline.docx");
    const dana = 'w:author="Dana Kim" w:date="2026-10-08T10:15:00Z"';
    await writeFile(
      danaDocx,
      wordFile({
        body: paragraph(
          `${run("Harbour vessels moor at ")}<w:del w:id="1" ${dana}><w:r><w:delText>Pier 1</w:delText></w:r></w:del><w:ins w:id="2" ${dana}>${run("Pier 3")}</w:ins>${run(" during winter gales.")}`,
        ),
      }),
    );
    await interceptOpenDialog(app, danaDocx);
    const danaDialog = await importWordFromMenu(window);
    await danaDialog.getByTestId("word-import-confirm").click();
    await expect(danaDialog).toBeHidden();
    await expect(window.getByTestId("proposals-bar")).toBeVisible();
    await expect(window.getByTestId("their-changes-count")).toHaveText("1 change from Dana Kim");
    await expect(footBar).toHaveCount(0);
    const theirIns = frontMind(window).locator("ins.proposal-theirs").first();
    await pointAndClick(window, theirIns);
    await expect(changeBar).toBeVisible();
    await expect(changeBar.getByTestId("change-bar-author")).toContainText("Dana Kim");
    await shot(window, "word-author-change-en-light-1440");
    await setLanguage(window, "zh-CN");
    await setAppearance(window, "dark");
    await setWindowSize(app, window, 900, 720);
    await pointAndClick(window, theirIns);
    await expect(changeBar).toBeVisible();
    await shot(window, "word-author-change-zh-dark-900");

    // An edit that lands while its tab's editor is unmounted still clears on Undo and returns on Redo.
    await setAppearance(window, "light");
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1300, 780);
    await newMind(window);
    await nameMind(window, "Unmounted redo brief");
    await enterContent(window);
    await window.keyboard.type("Harbour notes for October.");
    const redoId = await frontMind(window).getAttribute("data-mind-id");
    if (!redoId) throw new Error("Expected redo mind id.");
    await window.evaluate(
      async (place) => {
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.moveToFolder({
          mindIds: [place.mindId],
          folderId: place.folderId,
        });
      },
      { mindId: redoId, folderId },
    );
    const turnsBefore = await window.evaluate(
      async (id) =>
        (
          await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.noteTurnsForMind(
            id,
          )
        ).length,
      redoId,
    );
    await writeFile(join(bin, "mode"), "summary-two");
    await writeFile(join(bin, "mode.step"), "0");
    const redoAskInput = window
      .locator('[data-testid="tab-group"][data-focused]')
      .getByTestId("note-ask-input");
    await pointAndClick(window, redoAskInput);
    await window.keyboard.type("Add ferry interview summary");
    await window.keyboard.press("Enter");
    await expect(frontMind(window).getByTestId("mind-editor")).toContainText("Ferry interviews", {
      timeout: 25_000,
    });
    // Open another tab so Unmounted redo brief's editor unmounts while the turn finishes.
    await newMind(window);
    await expect(frontMind(window)).not.toHaveAttribute("data-mind-id", redoId);
    await writeFile(join(bin, "mode.step"), "1");
    await expect
      .poll(
        () =>
          window.evaluate(async (id) => {
            const turns = await (
              globalThis as unknown as { incarnamind: CoreBridge }
            ).incarnamind.noteTurnsForMind(id);
            return turns.length > 0 ? turns.at(-1)?.outcome : null;
          }, redoId),
        { timeout: 25_000 },
      )
      .not.toBe("working");
    await expect
      .poll(
        () =>
          window.evaluate(
            async (id) =>
              (
                await (
                  globalThis as unknown as { incarnamind: CoreBridge }
                ).incarnamind.noteTurnsForMind(id)
              ).length,
            redoId,
          ),
        { timeout: 10_000 },
      )
      .toBeGreaterThan(turnsBefore);
    // Switch back: applied line is drawn, clears on Undo, and returns on Redo as it stood before.
    await pointAndClick(
      window,
      window.getByTestId("tab-strip").getByRole("tab").filter({ hasText: "Unmounted redo brief" }),
    );
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", redoId);
    const returnedEditor = frontMind(window).getByTestId("mind-editor");
    const returnedLine = returnedEditor.getByTestId("applied-line");
    await expect(returnedEditor).toContainText("Commuters miss the 08:15 train", {
      timeout: 15_000,
    });
    const redoUndoPill = window
      .locator('[data-testid="tab-group"][data-focused]')
      .getByTestId("note-ask-undo");
    await expect(returnedLine).toHaveCount(1);
    await expect(redoUndoPill).toBeVisible();
    await returnedEditor.focus();
    await window.keyboard.press("ControlOrMeta+z");
    await expect(returnedLine).toHaveCount(0);
    await expect(redoUndoPill).toHaveCount(0);
    // Redo brings the foot's Undo back, where the change is said once, so the page draws no line
    // of its own for it (#3762, #4341).
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(redoUndoPill).toBeVisible();
    await expect(returnedLine).toHaveCount(1);
    await expect(returnedLine).toBeHidden();
  } finally {
    await app.close();
  }
});

test("Check popover single-line heading, single header Check button, applied Undo/Redo line, Word export line, and Word import naming + focus", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Agent connection is hidden.");
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await selectOutputLocation(window, out);
    await setWindowSize(app, window, 1300, 780);

    // Create "October ferry brief" with manual text (no AI text marks).
    await newMind(window);
    await nameMind(window, "October ferry brief");
    await enterContent(window);
    await window.keyboard.type("The north quay holds 42 boats in winter.");
    const editor = frontMind(window).getByTestId("mind-editor");

    // Check popover heading stays strictly one line at 900px in EN & ZH, and no bottom Check button exists.
    await expect(noteCheckOnLine(window)).toHaveCount(0);
    const headerCheck = noteCheck(window);
    await expect(headerCheck).toBeEnabled();
    await shot(window, "single-check-button-en-light-1440");

    await setWindowSize(app, window, 900, 720);
    // With no Documents added yet, clicking Check opens the "Not checked yet" popover directly.
    await pointAndClick(window, headerCheck);
    const card = window.getByTestId("check-card");
    await expect(card).toBeVisible();
    const heading = card.locator(".check-card-head-words");
    await expect(heading).toHaveText("Not checked yet");
    const assertSingleLine = async (label: string) => {
      const lines = await heading.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const tops = new Set(
          [...range.getClientRects()].filter((r) => r.width > 1).map((r) => Math.round(r.top)),
        );
        return tops.size;
      });
      expect(lines, `${label}: Check popover heading stays on one line`).toBe(1);
    };
    await assertSingleLine("900 en");
    await shot(window, "check-popover-en-light-900");
    await setAppearance(window, "dark");
    await shot(window, "check-popover-en-dark-900");
    await setAppearance(window, "light");
    await setLanguage(window, "zh-CN");
    await expect(heading).toHaveText("尚未核对");
    await assertSingleLine("900 zh");
    await shot(window, "check-popover-zh-light-900");
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1300, 780);

    // Word export of a manual Note: no "AI text marked", and unchecked count sits on its own line below Saved.
    await editor.click();
    await window.keyboard.press("End");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Spring tides peak on Friday evening.");
    await exportFromMenu(window, "docx");
    const result = window.getByTestId("export-result");
    const done = result.getByTestId("export-done");
    const saved = result.getByTestId("export-saved");
    const chosen = result.getByTestId("export-chosen");
    const unchecked = result.getByTestId("export-unchecked");
    await expect(done).toContainText(savedLine("October ferry brief.docx", out));
    await expect(chosen).toHaveCount(0);
    await expect(unchecked).toHaveText("2 sentences not checked yet");
    const [savedBox, uncheckedBox] = [await boxOf(saved), await boxOf(unchecked)];
    expect(uncheckedBox.y).toBeGreaterThanOrEqual(savedBox.y + savedBox.height - 2);
    await shot(window, "word-export-en-light-1300");

    await setLanguage(window, "zh-CN");
    await setAppearance(window, "dark");
    await setWindowSize(app, window, 900, 720);
    await shot(window, "word-export-zh-dark-900");
    await setAppearance(window, "light");
    await setWindowSize(app, window, 1300, 780);
    await pointAndClick(window, result.getByTestId("export-dismiss"));
    await expect(result).toHaveCount(0);

    // Undo of an applied change clears its inline applied line and foot Undo pill; Redo brings both
    // back as they stood: the foot's Undo shown, the page's line kept hidden (#3762, #4341).
    await writeFile(join(bin, "mode"), "change");
    const askInput = window
      .locator('[data-testid="tab-group"][data-focused]')
      .getByTestId("note-ask-input");
    await pointAndClick(window, askInput);
    await window.keyboard.type("Put the second paragraph in capitals");
    await window.keyboard.press("Enter");
    const appliedLine = editor.getByTestId("applied-line");
    const undoPill = window
      .locator('[data-testid="tab-group"][data-focused]')
      .getByTestId("note-ask-undo");
    await expect(appliedLine).toHaveCount(1, { timeout: 25_000 });
    await expect(undoPill).toBeVisible();
    await expect(editor).toContainText("SPRING TIDES PEAK ON FRIDAY EVENING.");
    await shot(window, "applied-before-undo-zh-light-1300");
    await editor.focus();
    await window.keyboard.press("ControlOrMeta+z");
    await expect(appliedLine).toHaveCount(0);
    await expect(undoPill).toHaveCount(0);
    await shot(window, "applied-after-undo-zh-light-1300");
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(undoPill).toBeVisible();
    await expect(appliedLine).toHaveCount(1);
    await expect(appliedLine).toBeHidden();
    await shot(window, "applied-after-redo-zh-light-1300");
    await setLanguage(window, "en");

    // Importing a .docx with the same title gets "October ferry brief 2" and opens focused in its editor.
    const dupDocx = join(sources, "October ferry brief.docx");
    await writeFile(
      dupDocx,
      wordFile({
        body: paragraph(run("Imported harbour schedule for October.")),
      }),
    );
    await interceptOpenDialog(app, dupDocx);
    const dupDialog = await importWordFromMenu(window);
    await dupDialog.getByTestId("word-import-confirm").click();
    await expect(dupDialog).toBeHidden();
    await expect(frontMindName(window)).toHaveText("October ferry brief 2", { timeout: 15_000 });
    await expect(frontMind(window).getByTestId("mind-editor")).toBeFocused();
    await shot(window, "word-import-duplicate-en-light-1300");
  } finally {
    await app.close();
  }
});
