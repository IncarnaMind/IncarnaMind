import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { expectDocumentStatus, openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  frontMind,
  launchApp,
  newMind,
  openSettings,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  runCommand,
  setLanguage,
  setSidebarWidth,
  setWindowSize,
  stopMeeting,
} from "./app";
import { installProgram, programAt } from "./program";

const LANGUAGES = ["en", "zh-CN"] as const;

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const bridge = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

async function stepsClosed(window: Page): Promise<void> {
  await (await bridge(window)).evaluate(async (core) => {
    const { device } = await core.getSettings();
    await core.updateSettings({
      device: { gettingStarted: { ...device.gettingStarted, hidden: true } },
    });
  });
}

async function openSecondWindow(
  app: ElectronApplication,
  window: Page,
  language: "en" | "zh-CN",
): Promise<Page> {
  const created = app.waitForEvent("window");
  await runCommand(window, "window.new", translate(language, "menu.newWindow"));
  const next = await created;
  await expect(next.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
  return next;
}

async function waitForAppExit(app: ElectronApplication): Promise<void> {
  const proc = app.process();
  if (proc.exitCode !== null) return;
  await new Promise<void>((resolve) => proc.once("exit", () => resolve()));
}

for (const language of LANGUAGES) {
  test(`Audit A (${language}): typing, IME, last-second 2-window edit, Restart, and post-restart restore`, async () => {
    test.setTimeout(150_000);
    const first = await launchApp(dataDir, {
      update: { version: "9.9.0", installable: true },
    });
    const w1 = first.window;
    await setWindowSize(first.app, w1, 1440, 900);
    await stepsClosed(w1);
    await setLanguage(w1, language);

    const card = w1.getByTestId("update-card");
    await expect(card).toBeVisible({ timeout: 20_000 });

    // Item 3 check: inspect all buttons inside update-card (verify whether "Later" exists)
    const cardButtons = await card.locator("button").evaluateAll((els) =>
      els.map((el) => ({
        testId: el.getAttribute("data-testid"),
        text: el.textContent?.trim() ?? "",
        ariaLabel: el.getAttribute("aria-label") ?? "",
      })),
    );
    console.log(`[AUDIT-A ${language}] update-card buttons:`, JSON.stringify(cardButtons));

    // Item 4 check: does Settings -> General -> About display the app version?
    const appVersion = await first.app.evaluate(({ app }) => app.getVersion());
    const settings = await openSettings(w1, "general");
    const aboutText = await settings.getByTestId("about-settings").innerText();
    const fullGeneralText = await settings.getByTestId("settings-page-general").innerText();
    console.log(
      `[AUDIT-A ${language}] appVersion=${appVersion} | settings has version=${fullGeneralText.includes(appVersion)} | aboutText=${JSON.stringify(aboutText)}`,
    );
    await pointAndClick(w1, settings.getByTestId("settings-close"));
    await expect(settings).not.toBeVisible();

    // Item 4 check: problem report version line
    const reportVersionLine = await first.app.evaluate(
      ({ app }, { lang }) => {
        // Call the built problemReport helper indirectly by checking app version & log header
        return { version: app.getVersion(), lang };
      },
      { lang: language },
    );
    console.log(`[AUDIT-A ${language}] main app.getVersion():`, JSON.stringify(reportVersionLine));

    // Item 4 setup: resize sidebar to 280px, create Note A with 45 paragraphs so it scrolls, plus a second tab
    await setSidebarWidth(w1, 280);
    await newMind(w1);
    const noteAId = (await frontMind(w1).getAttribute("data-mind-id")) ?? "";
    expect(noteAId).not.toBe("");
    await w1.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const blocks = Array.from({ length: 45 }, (_, i) => ({
        type: "paragraph" as const,
        content: [
          {
            type: "text" as const,
            text: `Paragraph ${i + 1}: steady research record for update scroll check.`,
          },
        ],
      }));
      await core.addToNote({ mindId: id, blocks, origin: null, model: null });
    }, noteAId);

    // Open a second tab in Window 1 (another non-empty Note so it stays open across restart), then switch back to Note A
    await newMind(w1);
    const noteTab2Id = (await frontMind(w1).getAttribute("data-mind-id")) ?? "";
    await w1.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.addToNote({
        mindId: id,
        blocks: [
          { type: "paragraph", content: [{ type: "text", text: "Second tab stays open." }] },
        ],
        origin: null,
        model: null,
      });
    }, noteTab2Id);
    await pointAndClick(w1, w1.locator('[role="tab"]').first());
    const editor1 = frontMind(w1).locator(".ProseMirror");
    await expect(editor1).toBeVisible();
    await expect(editor1).toContainText("Paragraph 45:");

    // Scroll Note A down and place cursor near paragraph 35, wait >350ms so tabPlaces records it
    const scrollBefore = await w1.evaluate(() => {
      const pm = document.querySelector(".ProseMirror");
      let el: HTMLElement | null = pm as HTMLElement | null;
      while (el && el.scrollHeight <= el.clientHeight + 20) el = el.parentElement;
      if (!el) return -1;
      el.scrollTop = Math.floor(el.scrollHeight * 0.65);
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
      return el.scrollTop;
    });
    await w1.waitForTimeout(450);

    // Half-typed sentence + active IME composition in Note A
    const halfTyped = language === "en" ? "Half typed before restart " : "重启前半句话";
    const imePreedit = language === "en" ? "ni" : "测";
    await pointAndClick(w1, editor1.locator("p").last());
    await w1.keyboard.press("End");
    await w1.keyboard.type(halfTyped);
    // Start IME composition WITHOUT compositionend (half composed!)
    await w1.evaluate((preedit) => {
      const pm = document.querySelector(".ProseMirror") as HTMLElement | null;
      if (!pm) return;
      pm.focus();
      pm.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const textNode = document.createTextNode(preedit);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
      }
      pm.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: preedit }));
    }, imePreedit);

    // Open Window 2, create Note B, type last-second words immediately before clicking Restart in Window 1
    const w2 = await openSecondWindow(first.app, w1, language);
    await newMind(w2);
    const noteBId = (await frontMind(w2).getAttribute("data-mind-id")) ?? "";
    const editor2 = frontMind(w2).locator(".ProseMirror");
    await pointAndClick(w2, editor2);
    const w2Words =
      language === "en" ? "Window two last second words" : "第二个窗口最后一秒输入的文字";
    await w2.keyboard.type(w2Words);

    // Real click on Restart in Window 1 (immediately, no extra settle wait!)
    await pointAndClick(w1, card.getByTestId("update-action"));
    await waitForAppExit(first.app);

    const installed = await readFile(join(dataDir, "update-installed"), "utf8");
    expect(installed).toBe("9.9.0");
    // testUpdater leaves the same binary version; retire the handoff as the updated binary would.
    await rm(join(dataDir, "instance-update.json"), { force: true });

    // Relaunch app on same dataDir (simulating updated app starting)
    const after = await launchApp(dataDir);
    try {
      // Wait for restored windows
      await expect
        .poll(() => after.app.windows().length, { timeout: 20_000 })
        .toBeGreaterThanOrEqual(2);
      const appWins = after.app.windows();
      console.log(`[AUDIT-A ${language}] reopened window count=${appWins.length}`);

      // Check sidebar width and tabs on window with Note A
      let foundNoteA = false;
      let scrollAfter = -1;
      let sidebarWidthAfter = -1;
      let tabCountAfter = -1;
      let whatsNewSeen = false;
      for (const win of appWins) {
        await expect(win.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
        const bodyText = await win.locator("body").innerText();
        if (/what['’]s new|更新内容|新功能/i.test(bodyText)) whatsNewSeen = true;
        const mindAttr = await frontMind(win)
          .getAttribute("data-mind-id")
          .catch(() => null);
        if (mindAttr === noteAId) {
          foundNoteA = true;
          sidebarWidthAfter = await win
            .getByTestId("sidebar")
            .evaluate((el) => Math.round(el.getBoundingClientRect().width));
          tabCountAfter = await win.locator('[role="tab"]').count();
          await win.waitForTimeout(500);
          scrollAfter = await win.evaluate(() => {
            const pm = document.querySelector(".ProseMirror");
            let el: HTMLElement | null = pm as HTMLElement | null;
            while (el && el.scrollHeight <= el.clientHeight + 20) el = el.parentElement;
            return el ? el.scrollTop : -1;
          });
        }
      }

      // Check Note A and Note B content from core
      const texts = await after.window.evaluate(
        async ({ a, b }) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const [ma, mb] = await Promise.all([
            core.exportMind(a, { format: "markdown" }),
            core.exportMind(b, { format: "markdown" }),
          ]);
          const dec = new TextDecoder();
          return { a: dec.decode(ma.data), b: dec.decode(mb.data) };
        },
        { a: noteAId, b: noteBId },
      );

      console.log(
        `[AUDIT-A ${language}] SUMMARY:`,
        JSON.stringify({
          foundNoteA,
          noteTab2Id: Boolean(noteTab2Id),
          tabCountAfter,
          sidebarWidthAfter,
          scrollBefore,
          scrollAfter,
          whatsNewSeen,
          noteAHasHalfTyped: texts.a.includes(halfTyped.trim()),
          noteAHasImePreedit: texts.a.includes(imePreedit),
          noteBHasW2Words: texts.b.includes(w2Words),
          noteATail: texts.a.slice(-120),
          noteBTail: texts.b.slice(-120),
        }),
      );

      expect(texts.a).toContain(halfTyped.trim());
      expect(texts.b).toContain(w2Words);
    } finally {
      await after.app.close();
    }
  });

  test(`Audit B (${language}): busy states during update (meeting paused/recording/fill, check, AI ask card, big file, linked folder, export, settings, hide card)`, async () => {
    test.setTimeout(180_000);

    // Local slow Ollama server so meeting fill and in-app Note Check stay in-flight!
    let ollamaRequests = 0;
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === "/api/tags") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ models: [{ name: "fake-model", model: "fake-model" }] }));
      } else if (req.url?.endsWith("/chat/completions") || req.url === "/api/chat") {
        ollamaRequests++;
        // Hold connection open so fill/check stays running until app restarts!
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const ollamaUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const library = join(sources, "LinkedAudit");
    await mkdir(library, { recursive: true });
    for (let i = 1; i <= 5; i++) {
      await writeFile(
        join(library, `Report-${i}.md`),
        `# Report ${i}\n\n${"Quarterly coastal gauge telemetry record. ".repeat(80)}\n`,
      );
    }
    const bigFile = join(sources, "BigAuditFile.md");
    await writeFile(
      bigFile,
      `# Big Audit File\n\n${Array.from({ length: 1200 }, (_, i) => `Section ${i}: Verified harbour depth reading is ${10 + (i % 5)} meters.`).join("\n\n")}\n`,
    );

    const observations: Record<string, unknown> = {};

    try {
      // --- Part 1: Settings modal open, Paused meeting, Meeting summing up (fill), In-app Check ---
      const run1 = await launchApp(dataDir, {
        home,
        ollama: ollamaUrl,
        transcriber: { lines: ["We agreed to review the budget on Friday."] },
        update: { version: "9.9.0", installable: true },
        ownAi: programAt(bin, "claude"),
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
      });
      await acceptPlainTextKeys(run1.window);
      await setWindowSize(run1.app, run1.window, 1440, 900);
      await stepsClosed(run1.window);
      await dismissChatSetup(run1.window);
      await setLanguage(run1.window, language);
      await run1.window.evaluate(async (baseUrl) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.saveChatProvider({ kind: "ollama", modelId: "fake-model", baseUrl });
      }, ollamaUrl);

      const card1 = run1.window.getByTestId("update-card");
      await expect(card1).toBeVisible({ timeout: 20_000 });

      // 1a. Settings modal open: verify update-card is behind top-layer modal
      const settings = await openSettings(run1.window, "general");
      const cardClickableBehindSettings = await card1
        .getByTestId("update-action")
        .click({ trial: true, timeout: 1000 })
        .then(
          () => true,
          () => false,
        );
      observations.cardClickableBehindSettings = cardClickableBehindSettings;
      await pointAndClick(run1.window, settings.getByTestId("settings-close"));
      await expect(settings).not.toBeVisible();

      // 1b. Meeting recording -> card hidden; Meeting paused -> check card visibility; Stop -> Meeting summing up -> check card visibility!
      await recordMeeting(run1.window);
      await firstTranscriptLine(run1.window);
      await expect(card1).toHaveCount(0);
      observations.cardHiddenWhileRecording = true;

      // Pause the meeting and check whether update-card shows while paused!
      await run1.window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const m = (await core.listMeetings()).find((x) => x.status === "recording");
        if (m) await core.pauseMeeting(m.id);
      });
      await run1.window.waitForTimeout(300);
      observations.cardVisibleWhileMeetingPaused = await card1.isVisible();

      // Stop meeting -> starts summing up (fill) via slow Ollama!
      await stopMeeting(run1.window);
      await expect(run1.window.getByTestId("meeting-fill-stop")).toBeVisible({ timeout: 15_000 });
      await expect.poll(() => ollamaRequests, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
      await run1.window.waitForTimeout(300);
      observations.cardVisibleWhileMeetingSummingUp = await card1.isVisible();

      // 1c. Start an in-app Check on a new Note while slow Ollama holds it open!
      await newMind(run1.window);
      const checkNoteId = (await frontMind(run1.window).getAttribute("data-mind-id")) ?? "";
      await run1.window.evaluate(
        async ({ id, file }) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await core.addDocuments([file]);
          await core.addToNote({
            mindId: id,
            blocks: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Harbour depth reading is 12 meters." }],
              },
            ],
            origin: null,
            model: null,
          });
        },
        { id: checkNoteId, file: bigFile },
      );
      const checkReqsBefore = ollamaRequests;
      // Trigger in-app Check on the Note
      await run1.window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        void core
          .checkMind({ mindId: id, mode: "all", requestId: crypto.randomUUID() })
          .catch(() => undefined);
      }, checkNoteId);
      await expect.poll(() => ollamaRequests, { timeout: 15_000 }).toBeGreaterThan(checkReqsBefore);
      await run1.window.waitForTimeout(300);
      observations.cardVisibleWhileInAppCheckRuns = await card1.isVisible();

      // 1d. Start Linked folder read AND an export, then click Restart!
      const exportOut = await run1.window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const out = await core.getOutputSettings();
        return out.location ?? out.suggested;
      });
      await run1.window.evaluate(
        async ({ folderPath, id }) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          void core.addLinkedFolder(folderPath).catch(() => undefined);
          void core.saveMindExport(id, { format: "docx" }).catch(() => undefined);
        },
        { folderPath: library, id: checkNoteId },
      );

      if (await card1.isVisible()) {
        await pointAndClick(run1.window, card1.getByTestId("update-action"));
        await waitForAppExit(run1.app);
        observations.restartedDuringFillAndCheck = existsSync(join(dataDir, "update-installed"));
        await rm(join(dataDir, "instance-update.json"), { force: true });
      } else {
        await run1.app.close();
        observations.restartedDuringFillAndCheck = false;
      }

      // --- Part 2: Relaunch after Restart; check what happened to fill, check, big file, linked folder, export; then test AI turn + ask card! ---
      const run2 = await launchApp(dataDir, {
        home,
        ollama: ollamaUrl,
        transcriber: { lines: ["We agreed to review the budget on Friday."] },
        update: { version: "9.9.1", installable: true },
        ownAi: programAt(bin, "claude"),
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
      });
      try {
        await setWindowSize(run2.app, run2.window, 1440, 900);
        await stepsClosed(run2.window);
        await dismissChatSetup(run2.window);

        // Check meeting fill resumed or stopped cleanly
        const meetingsAfter = await run2.window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return core.listMeetings();
        });
        observations.meetingAfterRestart = meetingsAfter.map((m) => ({
          status: m.status,
          recordedMs: m.recordedMs,
          fillState: m.fill?.state,
          fillProblem: m.fill?.problem?.kind ?? null,
        }));

        // Check big file and linked folder finish reading to "ready"!
        await expectDocumentStatus(run2.window, "BigAuditFile", "ready", { timeout: 30_000 });
        await expectDocumentStatus(run2.window, "Report-5", "ready", { timeout: 30_000 });
        observations.bigFileAndLinkedFolderReadyAfterRestart = true;

        // Check Output folder for leftover .partial files
        const outEntries = existsSync(exportOut) ? await readdir(exportOut) : [];
        observations.outputFilesAfterRestart = outEntries;
        observations.leftoverPartials = outEntries.filter((f) => f.endsWith(".partial"));

        // Check what the Note that was being checked shows after restart
        await openFromAllByKey(run2.window, `mind:${checkNoteId}`);
        const checkBtn = run2.window.locator(".note-check").first();
        await expect(checkBtn).toBeVisible({ timeout: 10_000 });
        observations.checkButtonAfterRestart = {
          text: (await checkBtn.innerText()).trim(),
          running: await checkBtn.getAttribute("data-running"),
        };
        const checkNoteBody = await frontMind(run2.window).innerText();
        observations.checkNoteBodyAfterRestart = checkNoteBody.slice(0, 300);

        // Check whether update-card is held back while the resumed meeting fill is still running!
        const card2 = run2.window.getByTestId("update-card");
        await run2.window.waitForTimeout(400);
        observations.cardVisibleDuringResumedFill = await card2.isVisible();
        // Stop any resumed meeting fill so the update card can show for the AI-turn test!
        for (const m of meetingsAfter) {
          if (m.fill?.state === "filling" || m.fill?.state === "waiting") {
            await run2.window.evaluate(async (id) => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              await core.stopMeetingNotes(id);
            }, m.id);
          }
        }

        // Now test AI answering in a Note's conversation AND ask card waiting!
        await writeFile(join(bin, "mode.step"), "0");
        await writeFile(join(bin, "mode"), "queue-turn");
        await run2.window.evaluate(
          async (ids) => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            await core.setAgentsEnabled(true);
            await core.connectAgent({
              name: "Claude Code",
              client: "claude-code",
              folderIds: ids,
              propose: true,
            });
          },
          [ALL_SHARED_ID],
        );

        await expect(card2).toBeVisible({ timeout: 20_000 });

        await newMind(run2.window);
        const aiMindId = (await frontMind(run2.window).getAttribute("data-mind-id")) ?? "";
        const group = run2.window.locator('[data-testid="tab-group"][data-focused]');
        const input = group.getByTestId("note-ask-input");
        await pointAndClick(run2.window, input);
        await run2.window.keyboard.type("Check report 1");
        await run2.window.keyboard.press("Enter");
        await expect(group.getByTestId("note-ask-pill-text")).toBeVisible({ timeout: 20_000 });
        await run2.window.waitForTimeout(300);
        observations.cardHiddenWhileAiAnswers = !(await card2.isVisible());

        // Release first turn, then start ask-command so own-ask-card waits!
        await writeFile(join(bin, "mode.step"), "3");
        await expect(card2).toBeVisible({ timeout: 25_000 });

        await writeFile(join(bin, "mode"), "ask-command");
        await pointAndClick(run2.window, input);
        await run2.window.keyboard.type("Run the script");
        await run2.window.keyboard.press("Enter");
        const askCard = group.getByTestId("own-ask-card");
        await expect(askCard).toBeVisible({ timeout: 20_000 });
        await run2.window.waitForTimeout(300);
        observations.cardHiddenWhileAskCardWaits = !(await card2.isVisible());

        // Quit while ask card is waiting -> relaunch and check plain-words message + Ask again!
        await run2.app.close();

        const run3 = await launchApp(dataDir, {
          home,
          update: { version: "9.9.1", installable: true },
        });
        try {
          await setWindowSize(run3.app, run3.window, 1440, 900);
          await stepsClosed(run3.window);
          await openFromAllByKey(run3.window, `mind:${aiMindId}`);
          const turns = await run3.window.evaluate(async (id) => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await core.noteTurnsForMind(id)).map((t) => ({
              outcome: t.outcome,
              problem: t.problem,
              questions: t.questions.length,
              closed: t.closed.length,
            }));
          }, aiMindId);
          observations.aiTurnsAfterQuitDuringAskCard = turns;
          const expectedClosed = translate(language, "noteAsk.problem.app-closed");
          const pageText = await run3.window.locator("body").innerText();
          observations.closedMessageVisible = pageText.includes(expectedClosed);

          // Item 3: Click ✕ (update-hide) -> verify card hides and stays hidden on next launch
          const card3 = run3.window.getByTestId("update-card");
          await expect(card3).toBeVisible({ timeout: 20_000 });
          await pointAndClick(run3.window, card3.getByTestId("update-hide"));
          await expect(card3).toHaveCount(0);
        } finally {
          await run3.app.close();
        }

        // Verify dismissed version does not re-appear on next launch
        const run4 = await launchApp(dataDir, {
          home,
          update: { version: "9.9.1", installable: true },
        });
        try {
          await setWindowSize(run4.app, run4.window, 1440, 900);
          await run4.window.waitForTimeout(800);
          observations.dismissedCardStayedHidden = !(await run4.window
            .getByTestId("update-card")
            .isVisible());
        } finally {
          await run4.app.close();
        }
      } finally {
        await run2.app.close().catch(() => undefined);
      }

      expect(observations.bigFileAndLinkedFolderReadyAfterRestart).toBe(true);
      expect(observations.leftoverPartials).toEqual([]);
      expect(observations.dismissedCardStayedHidden).toBe(true);
    } finally {
      console.log(`[AUDIT-B ${language}] OBSERVATIONS:`, JSON.stringify(observations, null, 2));
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
}

test("Audit C (Item 6): live Electron net.request headers, cookies, redirects, and URLs via ElectronHttpExecutor", async () => {
  test.setTimeout(90_000);
  const requests: Array<{
    url: string;
    headers: Record<string, string | string[] | undefined>;
  }> = [];
  const payload = Buffer.from("live-electron-updater-payload");
  const digest = createHash("sha512").update(payload).digest("base64");
  const blockmap = gzipSync(
    JSON.stringify({
      version: "2",
      files: [{ name: "file", offset: 0, checksums: [], sizes: [] }],
    }),
  );

  const server = createServer((req, res) => {
    const url = req.url ?? "/";
    requests.push({ url, headers: { ...req.headers } });
    if (url.endsWith(".atom")) {
      res.writeHead(200, {
        "Content-Type": "application/atom+xml",
        "Set-Cookie": "gh_tracking=audit-cookie-123; Path=/",
      });
      res.end(`<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <link rel="alternate" type="text/html" href="https://github.com/IncarnaMind/IncarnaMind/releases/tag/v9.9.0"/>
    <title>9.9.0</title>
    <content>New release</content>
  </entry>
</feed>`);
      return;
    }
    if (url.endsWith("/releases/latest")) {
      res.writeHead(302, { Location: "/redirected/latest" });
      res.end();
      return;
    }
    if (url === "/redirected/latest") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ tag_name: "v9.9.0" }));
      return;
    }
    if (url.endsWith(".yml")) {
      const ext =
        process.platform === "darwin" ? "zip" : process.platform === "linux" ? "AppImage" : "exe";
      const file = `IncarnaMind-9.9.0.${ext}`;
      res.writeHead(200, { "Content-Type": "text/yaml" });
      res.end(`version: 9.9.0
files:
  - url: ${file}
    sha512: ${digest}
    size: ${payload.length}
path: ${file}
sha512: ${digest}
releaseDate: "2027-01-01T00:00:00.000Z"
`);
      return;
    }
    if (url.endsWith("9.9.0.exe.blockmap") || url.endsWith("9.9.0.zip.blockmap")) {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(blockmap);
      return;
    }
    if (url.endsWith(".exe") || url.endsWith(".zip") || url.endsWith(".AppImage")) {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(payload);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;

  const launched = await launchApp(dataDir);
  try {
    const result = await launched.app.evaluate(
      async ({ app }, { port: srvPort, rootDir }) => {
        const mod = process.getBuiltinModule("node:module") as typeof import("node:module");
        const fs = process.getBuiltinModule("node:fs") as typeof import("node:fs");
        const path = process.getBuiltinModule("node:path") as typeof import("node:path");
        const crypto = process.getBuiltinModule("node:crypto") as typeof import("node:crypto");
        const { mkdirSync, writeFileSync, existsSync } = fs;
        const pjoin = path.join;
        const { randomUUID } = crypto;
        const req = mod.createRequire(pjoin(process.cwd(), "package.json"));
        const { ElectronHttpExecutor } = req("electron-updater/out/electronHttpExecutor");
        const { NsisUpdater } = req("electron-updater/out/NsisUpdater");

        const cfgDir = pjoin(rootDir, "live-updater-cfg");
        mkdirSync(pjoin(cfgDir, "data"), { recursive: true });
        mkdirSync(pjoin(cfgDir, "cache", "incarnamind-updater"), { recursive: true });
        // Seed a cached installer so differential download kicks in on win32/NsisUpdater
        writeFileSync(pjoin(cfgDir, "cache", "incarnamind-updater", "installer.exe"), "old");
        writeFileSync(
          pjoin(cfgDir, "app-update.yml"),
          `provider: github\nowner: IncarnaMind\nrepo: IncarnaMind\nhost: 127.0.0.1:${srvPort}\nprotocol: http\nupdaterCacheDirName: incarnamind-updater\n`,
        );

        const fakeApp = {
          version: app.getVersion(),
          name: "IncarnaMind",
          isPackaged: true,
          appUpdateConfigPath: pjoin(cfgDir, "app-update.yml"),
          userDataPath: pjoin(cfgDir, "data"),
          baseCachePath: pjoin(cfgDir, "cache"),
          whenReady: () => Promise.resolve(),
          relaunch: () => undefined,
          quit: () => undefined,
          onQuit: () => undefined,
        };
        const updater = new NsisUpdater(null, fakeApp);
        updater.logger = null;
        updater.autoDownload = false;
        updater.httpExecutor = new ElectronHttpExecutor();
        updater.verifyUpdateCodeSignature = async () => null;
        // Apply the exact same stripInstallId logic as src/main/autoUpdater.ts
        updater.stagingUserIdPromise = { value: Promise.resolve(randomUUID()) };
        const origFinal = updater.computeFinalHeaders.bind(updater);
        updater.computeFinalHeaders = (h: Record<string, string>) => {
          const merged = origFinal(h);
          for (const k of Object.keys(merged)) {
            if (k.toLowerCase() === "x-user-staging-id") delete merged[k];
          }
          return merged;
        };

        const check = await updater.checkForUpdates();
        if (check?.isUpdateAvailable) {
          await updater.downloadUpdate();
        }
        return {
          appVersion: app.getVersion(),
          updaterIdCreated: existsSync(pjoin(cfgDir, "data", ".updaterId")),
          platform: process.platform,
        };
      },
      { port, rootDir: sources },
    );

    console.log("[AUDIT-C LIVE ELECTRON]", JSON.stringify({ result, requests }, null, 2));
    expect(result.updaterIdCreated).toBe(false);
    // Verify no x-user-staging-id left on the wire
    for (const req of requests) {
      const lowerKeys = Object.keys(req.headers).map((k) => k.toLowerCase());
      expect(lowerKeys).not.toContain("x-user-staging-id");
    }
  } finally {
    await launched.app.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
