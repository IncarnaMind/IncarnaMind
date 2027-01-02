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
  test(`version in Settings, half-typed IME and two-window edits, and post-restart restore (${language})`, async () => {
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

    const appVersion = await first.app.evaluate(({ app }) => app.getVersion());
    const settings = await openSettings(w1, "general");
    const versionRow = settings.getByTestId("about-version");
    await expect(versionRow).toBeVisible();
    await expect(versionRow).toContainText(translate(language, "settings.about.version"));
    await expect(versionRow).toContainText(appVersion);
    await pointAndClick(w1, settings.getByTestId("settings-close"));
    await expect(settings).not.toBeVisible();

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

    const scrollBefore = await w1.evaluate(() => {
      const pm = document.querySelector(".ProseMirror");
      let el: HTMLElement | null = pm as HTMLElement | null;
      while (el && el.scrollHeight <= el.clientHeight + 20) el = el.parentElement;
      if (!el) return -1;
      el.scrollTop = Math.floor(el.scrollHeight * 0.65);
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
      return el.scrollTop;
    });
    expect(scrollBefore).toBeGreaterThan(200);
    await w1.waitForTimeout(450);

    const halfTyped = language === "en" ? "Half typed before restart " : "重启前半句话";
    const imePreedit = language === "en" ? "ni" : "测";
    await pointAndClick(w1, editor1.locator("p").last());
    await w1.keyboard.press("End");
    await w1.keyboard.type(halfTyped);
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

    const w2 = await openSecondWindow(first.app, w1, language);
    await newMind(w2);
    const noteBId = (await frontMind(w2).getAttribute("data-mind-id")) ?? "";
    const editor2 = frontMind(w2).locator(".ProseMirror");
    await pointAndClick(w2, editor2);
    const w2Words =
      language === "en" ? "Window two last second words" : "第二个窗口最后一秒输入的文字";
    await w2.keyboard.type(w2Words);

    await pointAndClick(w1, card.getByTestId("update-action"));
    await waitForAppExit(first.app);

    expect(await readFile(join(dataDir, "update-installed"), "utf8")).toBe("9.9.0");
    await rm(join(dataDir, "instance-update.json"), { force: true });

    const after = await launchApp(dataDir);
    try {
      await expect
        .poll(() => after.app.windows().length, { timeout: 20_000 })
        .toBeGreaterThanOrEqual(2);
      const appWins = after.app.windows();
      let foundNoteA = false;
      for (const win of appWins) {
        await expect(win.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
        const mindAttr = await frontMind(win)
          .getAttribute("data-mind-id")
          .catch(() => null);
        if (mindAttr === noteAId) {
          foundNoteA = true;
          const sidebarWidthAfter = await win
            .getByTestId("sidebar")
            .evaluate((el) => Math.round(el.getBoundingClientRect().width));
          expect(sidebarWidthAfter).toBe(280);
          expect(await win.locator('[role="tab"]').count()).toBe(2);
          await expect
            .poll(async () =>
              win.evaluate(() => {
                const pm = document.querySelector(".ProseMirror");
                let el: HTMLElement | null = pm as HTMLElement | null;
                while (el && el.scrollHeight <= el.clientHeight + 20) el = el.parentElement;
                return el ? el.scrollTop : -1;
              }),
            )
            .toBeGreaterThan(200);
        }
      }
      expect(foundNoteA).toBe(true);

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
      expect(texts.a).toContain(halfTyped.trim());
      expect(texts.a).toContain(imePreedit);
      expect(texts.b).toContain(w2Words);
    } finally {
      await after.app.close();
    }
  });

  test(`update card waits during meeting fill, checks, and AI ask cards, and recovers reading and exports across Restart (${language})`, async () => {
    test.setTimeout(180_000);

    let ollamaRequests = 0;
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === "/api/tags") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ models: [{ name: "fake-model", model: "fake-model" }] }));
      } else if (req.url?.endsWith("/chat/completions") || req.url === "/api/chat") {
        ollamaRequests++;
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const ollamaUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const library = join(sources, "LinkedUpdates");
    await mkdir(library, { recursive: true });
    for (let i = 1; i <= 5; i++) {
      await writeFile(
        join(library, `Report-${i}.md`),
        `# Report ${i}\n\n${"Quarterly coastal gauge telemetry record. ".repeat(80)}\n`,
      );
    }
    const bigFile = join(sources, "BigUpdateFile.md");
    await writeFile(
      bigFile,
      `# Big Update File\n\n${Array.from({ length: 1200 }, (_, i) => `Section ${i}: Verified harbour depth reading is ${10 + (i % 5)} meters.`).join("\n\n")}\n`,
    );

    try {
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

      // Settings modal blocks clicks on update-card behind it
      const settings = await openSettings(run1.window, "general");
      const clickableBehindSettings = await card1
        .getByTestId("update-action")
        .click({ trial: true, timeout: 1000 })
        .then(
          () => true,
          () => false,
        );
      expect(clickableBehindSettings).toBe(false);
      await pointAndClick(run1.window, settings.getByTestId("settings-close"));
      await expect(settings).not.toBeVisible();

      // Card hides while recording AND stays hidden while meeting notes are written (fill), then returns when stopped
      await recordMeeting(run1.window);
      await firstTranscriptLine(run1.window);
      await expect(card1).toHaveCount(0);
      await stopMeeting(run1.window);
      await expect(run1.window.getByTestId("meeting-fill-stop")).toBeVisible({ timeout: 15_000 });
      await expect.poll(() => ollamaRequests, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
      await expect(card1).toHaveCount(0);
      await pointAndClick(run1.window, run1.window.getByTestId("meeting-fill-stop"));
      await expect(card1).toBeVisible({ timeout: 15_000 });

      // Card hides while a built-in Check runs, and returns once stopped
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
      const checkRequestId = await run1.window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const reqId = crypto.randomUUID();
        void core.checkMind({ mindId: id, mode: "all", requestId: reqId }).catch(() => undefined);
        return reqId;
      }, checkNoteId);
      await expect.poll(() => ollamaRequests, { timeout: 15_000 }).toBeGreaterThan(checkReqsBefore);
      await expect(card1).toHaveCount(0);
      await run1.window.evaluate(async (reqId) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.cancelCheck(reqId);
      }, checkRequestId);
      await expect(card1).toBeVisible({ timeout: 15_000 });

      // Start Linked folder read and .docx export, then click Restart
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
      await pointAndClick(run1.window, card1.getByTestId("update-action"));
      await waitForAppExit(run1.app);
      expect(existsSync(join(dataDir, "update-installed"))).toBe(true);
      await rm(join(dataDir, "instance-update.json"), { force: true });

      // Relaunch: big file, Linked folder, and export recover cleanly; test AI turn + ask card hiding update card
      const run2 = await launchApp(dataDir, {
        home,
        ollama: ollamaUrl,
        update: { version: "9.9.1", installable: true },
        ownAi: programAt(bin, "claude"),
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
      });
      try {
        await setWindowSize(run2.app, run2.window, 1440, 900);
        await stepsClosed(run2.window);
        await dismissChatSetup(run2.window);

        await expectDocumentStatus(run2.window, "BigUpdateFile", "ready", { timeout: 30_000 });
        await expectDocumentStatus(run2.window, "Report-5", "ready", { timeout: 30_000 });
        const outEntries = existsSync(exportOut) ? await readdir(exportOut) : [];
        expect(outEntries.filter((f) => f.endsWith(".partial"))).toEqual([]);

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

        const card2 = run2.window.getByTestId("update-card");
        await expect(card2).toBeVisible({ timeout: 20_000 });

        await newMind(run2.window);
        const aiMindId = (await frontMind(run2.window).getAttribute("data-mind-id")) ?? "";
        const group = run2.window.locator('[data-testid="tab-group"][data-focused]');
        const input = group.getByTestId("note-ask-input");
        await pointAndClick(run2.window, input);
        await run2.window.keyboard.type("Check report 1");
        await run2.window.keyboard.press("Enter");
        await expect(group.getByTestId("note-ask-pill-text")).toBeVisible({ timeout: 20_000 });
        await expect(card2).toHaveCount(0);

        await writeFile(join(bin, "mode.step"), "3");
        await expect(card2).toBeVisible({ timeout: 25_000 });

        await writeFile(join(bin, "mode"), "ask-command");
        await pointAndClick(run2.window, input);
        await run2.window.keyboard.type("Run the script");
        await run2.window.keyboard.press("Enter");
        await expect(group.getByTestId("own-ask-card")).toBeVisible({ timeout: 20_000 });
        await expect(card2).toHaveCount(0);

        await run2.app.close();
        await rm(join(dataDir, "instance-update.json"), { force: true });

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
          expect(turns.at(-1)).toEqual({
            outcome: "stopped",
            problem: "app-closed",
            questions: 0,
            closed: 1,
          });

          // Dismiss card and verify it stays hidden on next launch
          const card3 = run3.window.getByTestId("update-card");
          await expect(card3).toBeVisible({ timeout: 20_000 });
          await pointAndClick(run3.window, card3.getByTestId("update-hide"));
          await expect(card3).toHaveCount(0);
        } finally {
          await run3.app.close();
        }
        await rm(join(dataDir, "instance-update.json"), { force: true });

        const run4 = await launchApp(dataDir, {
          home,
          update: { version: "9.9.1", installable: true },
        });
        try {
          await setWindowSize(run4.app, run4.window, 1440, 900);
          await run4.window.waitForTimeout(800);
          await expect(run4.window.getByTestId("update-card")).toHaveCount(0);
        } finally {
          await run4.app.close();
        }
      } finally {
        await run2.app.close().catch(() => undefined);
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
}

test("live Electron update check and download send no installed version, no install ID, no cookies, and no Accept-Language", async () => {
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
        "Set-Cookie": "gh_tracking=update-cookie-123; Path=/",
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
      const ext = url.endsWith("latest-mac.yml")
        ? "zip"
        : url.endsWith("latest-linux.yml")
          ? "AppImage"
          : "exe";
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
    if (url.endsWith(".blockmap")) {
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
        const { mkdirSync, writeFileSync, existsSync, readdirSync } = fs;
        const pjoin = path.join;
        const req = mod.createRequire(pjoin(process.cwd(), "package.json"));
        const { ElectronHttpExecutor } = req("electron-updater/out/electronHttpExecutor");
        const { NsisUpdater } = req("electron-updater/out/NsisUpdater");

        const outMain = pjoin(process.cwd(), "out", "main");
        const autoUpdaterChunk = readdirSync(outMain).find((name) =>
          /^autoUpdater-.*\.js$/.test(name),
        );
        if (!autoUpdaterChunk) throw new Error("Built autoUpdater chunk not found in out/main");
        const builtAutoUpdater = req(pjoin(outMain, autoUpdaterChunk)) as {
          autoUpdater: {
            autoDownload: boolean;
            disableDifferentialDownload: boolean;
            forceDevUpdateConfig: boolean;
            updateConfigPath: string | null;
            logger: unknown;
            checkForUpdates: () => Promise<{ isUpdateAvailable?: boolean } | null>;
          };
          stripInstallId: (updater: unknown) => boolean;
          updateCheckSendsNoInstallId: boolean;
        };

        const cfgDir = pjoin(rootDir, "live-updater-cfg");
        mkdirSync(pjoin(cfgDir, "data"), { recursive: true });
        mkdirSync(pjoin(cfgDir, "cache", "incarnamind-updater"), { recursive: true });
        writeFileSync(pjoin(cfgDir, "cache", "incarnamind-updater", "installer.exe"), "old");
        const cfgPath = pjoin(cfgDir, "app-update.yml");
        writeFileSync(
          cfgPath,
          `provider: github\nowner: IncarnaMind\nrepo: IncarnaMind\nhost: 127.0.0.1:${srvPort}\nprotocol: http\nupdaterCacheDirName: incarnamind-updater\n`,
        );

        // 1. Exercise the real platform singleton wired by src/main/autoUpdater.ts.
        const real = builtAutoUpdater.autoUpdater;
        real.logger = null;
        real.autoDownload = false;
        real.forceDevUpdateConfig = true;
        real.updateConfigPath = cfgPath;
        await real.checkForUpdates();

        // 2. Exercise full download (with a cached previous installer that would request a
        // .blockmap if disableDifferentialDownload were off), reusing the app's own stripInstallId
        // and the shared electron-updater netSession already configured by out/main/autoUpdater.
        const fakeApp = {
          version: app.getVersion(),
          name: "IncarnaMind",
          isPackaged: true,
          appUpdateConfigPath: cfgPath,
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
        const stripped = builtAutoUpdater.stripInstallId(updater);

        const check = await updater.checkForUpdates();
        if (check?.isUpdateAvailable) {
          await updater.downloadUpdate();
        }
        return {
          appVersion: app.getVersion(),
          updateCheckSendsNoInstallId: builtAutoUpdater.updateCheckSendsNoInstallId,
          realDisableDifferential: real.disableDifferentialDownload,
          stripped,
          updaterIdCreated:
            existsSync(pjoin(cfgDir, "data", ".updaterId")) ||
            existsSync(pjoin(app.getPath("userData"), ".updaterId")),
        };
      },
      { port, rootDir: sources },
    );

    expect(result.updateCheckSendsNoInstallId).toBe(true);
    expect(result.realDisableDifferential).toBe(true);
    expect(result.stripped).toBe(true);
    expect(result.updaterIdCreated).toBe(false);
    expect(requests.length).toBeGreaterThanOrEqual(4);
    expect(requests.some((r) => /IncarnaMind-9\.9\.0\.(exe|zip|AppImage)$/.test(r.url))).toBe(true);
    for (const req of requests) {
      expect(req.url).not.toContain(result.appVersion);
      expect(req.url).not.toContain(".blockmap");
      const lowerKeys = Object.keys(req.headers).map((k) => k.toLowerCase());
      expect(lowerKeys).not.toContain("x-user-staging-id");
      expect(lowerKeys).not.toContain("accept-language");
      expect(lowerKeys).not.toContain("cookie");
      expect(req.headers["user-agent"]).toBe("electron-builder");
    }
  } finally {
    await launched.app.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
