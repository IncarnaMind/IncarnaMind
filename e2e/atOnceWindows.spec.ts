import { randomUUID } from "node:crypto";
import { realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import { openDatabase } from "../src/core/storage";
import { setMindScope } from "../src/shared/mindScope";
import { paragraph, run, tracked, wordFile } from "../tests/helpers/word";
import { allItem, allPage, openAll, openFromAll } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMindName,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * Two-window at-once checks (English and Simplified Chinese):
 * 1. Same Note typed in both windows while the AI writes into it.
 * 2. All list, tabs, Folder names, Tags, language and theme following in the other window.
 * 3. Deleting in Window 1 what is open, being renamed, or being dragged in Window 2.
 * 4. Closing one window while it holds an unfinished question, an open dialog, or a waiting Proposal.
 * 5. Quitting with both windows open and starting again restores both windows cleanly.
 */

const COPY = {
  en: {
    folder: "Harbour Ops",
    folderRenamed: "North Quay Ops",
    shared: "Shared Memo",
    sharedRenamed: "Shared Memo Updated",
    extraNote: "Extra Note",
    delOpen: "Delete While Open",
    delRename: "Delete While Renaming",
    delDrag: "Delete While Dragging",
    keepNote: "Keep Open Note",
    tagOne: "UrgentTag",
    tagOneRenamed: "PriorityTag",
    tagTwo: "FollowUpTag",
    w1Typed: "W1TYPED",
    w2Typed: "W2TYPED",
    askPrompt: "Add a short status line to this Note.",
    aiExpected: "First request 101",
    otherLang: "zh-CN" as const,
    langAria: /sidebar/i,
    otherLangAria: /边栏/,
  },
  "zh-CN": {
    folder: "港口运营",
    folderRenamed: "北码头运营",
    shared: "共享备忘录",
    sharedRenamed: "共享备忘录已更新",
    extraNote: "新增笔记",
    delOpen: "打开时删除",
    delRename: "重命名时删除",
    delDrag: "拖拽时删除",
    keepNote: "保留打开笔记",
    tagOne: "紧急标签",
    tagOneRenamed: "优先标签",
    tagTwo: "跟进标签",
    w1Typed: "窗口一内容",
    w2Typed: "窗口二内容",
    askPrompt: "在笔记末尾补充一行状态说明。",
    aiExpected: "第一条请求 101",
    otherLang: "en" as const,
    langAria: /边栏/,
    otherLangAria: /sidebar/i,
  },
} as const;

let dataDir: string;
let sources: string;
let home: string;
let driverBin: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  driverBin = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, driverBin, scenarioDir]) {
    await removeDataFolder(folder);
  }
});

const windowIdOf = (page: Page): string => new URL(page.url()).searchParams.get("window") ?? "main";

const appPages = (app: ElectronApplication): Page[] =>
  app.windows().filter((page) => !page.isClosed() && page.url().includes("window="));

async function openSecondWindow(app: ElectronApplication): Promise<Page> {
  const before = new Set(app.windows());
  const created = app.waitForEvent("window");
  await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById("window.new");
    if (!item) throw new Error("window.new menu item missing.");
    item.click();
  });
  const next = await created;
  if (before.has(next)) throw new Error("Expected a newly created window.");
  await next.waitForLoadState("domcontentloaded");
  await expect(next.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
  return next;
}

async function closeNativeWindow(app: ElectronApplication, windowId: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, id) => {
    const target = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes(`window=${id}`),
    );
    if (!target) throw new Error(`Window ${id} not found.`);
    target.close();
  }, windowId);
}

async function focusNativeWindow(app: ElectronApplication, windowId: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, id) => {
    const target = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes(`window=${id}`),
    );
    if (!target) throw new Error(`Window ${id} not found.`);
    target.show();
    target.focus();
  }, windowId);
}

async function placeSideBySide(app: ElectronApplication, win1: Page, win2: Page): Promise<void> {
  await setWindowSize(app, win1, 760, 720);
  await setWindowSize(app, win2, 760, 720);
  await app.evaluate(
    ({ BrowserWindow }, ids) => {
      const w1 = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes(`window=${ids.id1}`),
      );
      const w2 = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes(`window=${ids.id2}`),
      );
      w1?.setBounds({ x: 20, y: 40, width: 760, height: 720 });
      w2?.setBounds({ x: 800, y: 40, width: 760, height: 720 });
    },
    { id1: windowIdOf(win1), id2: windowIdOf(win2) },
  );
}

function trackPageErrors(page: Page, bucket: string[], tag: string): void {
  page.on("pageerror", (error) => {
    bucket.push(`${tag}: ${error.message}`);
  });
}

for (const language of ["en", "zh-CN"] as const) {
  const copy = COPY[language];

  test(`Two windows (${language}): shared Note typed in both while AI writes; All, tabs, Folders, Tags, language and theme sync; delete while open, renaming or dragging`, async () => {
    test.setTimeout(240_000);
    const pageErrors: string[] = [];
    const shim = await installOwnAiDriverShim(driverBin);
    const docPath = join(sources, "Harbour.md");
    await writeFile(docPath, "# Harbour\n\nBerth four is clear for the evening tide.\n");

    const { app, window: win1 } = await launchApp(dataDir, {
      home,
      ownAi: shim,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    trackPageErrors(win1, pageErrors, "win1");
    try {
      await dismissChatSetup(win1);
      await assertNoBuiltInChatModel(win1);
      await setLanguage(win1, language);
      await expect(win1.locator("html")).toHaveAttribute("lang", language);
      await connectOwnAiStandIn(win1);

      const seeded = await (await coreOf(win1)).evaluate(
        async (api, names) => {
          const folder = await api.createLibraryGroup({ name: names.folder, description: "" });
          const shared = await api.createMind({ title: names.shared, folderId: folder.id });
          const delOpen = await api.createMind({ title: names.delOpen, folderId: folder.id });
          const delRename = await api.createMind({ title: names.delRename, folderId: folder.id });
          const delDrag = await api.createMind({ title: names.delDrag, folderId: folder.id });
          return {
            folderId: folder.id,
            sharedId: shared.id,
            delOpenId: delOpen.id,
            delRenameId: delRename.id,
            delDragId: delDrag.id,
          };
        },
        {
          folder: copy.folder,
          shared: copy.shared,
          delOpen: copy.delOpen,
          delRename: copy.delRename,
          delDrag: copy.delDrag,
        },
      );
      await addDocuments(win1, [docPath]);
      await expectReadyDocuments(win1, 1);

      // Seed a soft-deleted Tag and put it in Shared's Search scope so restoring it in Window 1
      // visibly updates Window 2's live Tag chip via `tags.changed`.
      const tagOneId = randomUUID();
      const nowIso = new Date().toISOString();
      const db = openDatabase(join(dataDir, "incarnamind.db"));
      try {
        db.run(
          `INSERT INTO tags (id, name, description, preset, kind, made_by_user, colour, created_at, updated_at, deleted_at)
           VALUES (?, ?, '', NULL, NULL, 1, 'blue', ?, ?, ?)`,
          [tagOneId, copy.tagOne, nowIso, nowIso, nowIso],
        );
      } finally {
        db.close();
      }
      const scopeUpdate = (() => {
        const doc = new Y.Doc();
        setMindScope(doc, { folderIds: [], tagIds: [tagOneId], documentIds: [] });
        const bytes = Array.from(Y.encodeStateAsUpdate(doc));
        doc.destroy();
        return bytes;
      })();
      await (await coreOf(win1)).evaluate(
        async (api, input) => {
          await api.applyMindUpdate(input.mindId, Uint8Array.from(input.bytes));
        },
        { mindId: seeded.sharedId, bytes: scopeUpdate },
      );

      const win2 = await openSecondWindow(app);
      trackPageErrors(win2, pageErrors, "win2");
      await placeSideBySide(app, win1, win2);

      // 1. Same Note open in both windows: type in both while the AI writes into it.
      await openFromAll(win1, copy.shared);
      await expect(frontMindName(win1)).toHaveText(copy.shared);
      await openFromAll(win2, copy.shared);
      await expect(frontMindName(win2)).toHaveText(copy.shared);

      await writeOwnAiScenario(scenarioDir, {
        mode: "walk",
        kind: "second-while-running",
        seed: 101,
        lang: language === "zh-CN" ? "zh" : "en",
        delayMs: 1200,
      });

      const askBox1 = win1
        .locator('[data-testid="tab-group"][data-focused]')
        .getByTestId("note-ask-input");
      await pointAndClick(win1, askBox1);
      await win1.keyboard.type(copy.askPrompt);
      await win1.keyboard.press("Enter");

      const stopBtn1 = win1
        .locator('[data-testid="tab-group"][data-focused]')
        .getByTestId("note-ask-stop");
      await expect(stopBtn1).toBeVisible({ timeout: 20_000 });

      const endKey = process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End";
      const ed1 = win1.getByTestId("mind-editor");
      const ed2 = win2.getByTestId("mind-editor");

      await focusNativeWindow(app, windowIdOf(win1));
      await pointAndClick(win1, ed1);
      await win1.keyboard.press(endKey);
      await win1.keyboard.press("Enter");
      await win1.keyboard.type(copy.w1Typed);

      await focusNativeWindow(app, windowIdOf(win2));
      await pointAndClick(win2, ed2);
      await win2.keyboard.press(endKey);
      await win2.keyboard.press("Enter");
      await win2.keyboard.type(copy.w2Typed);

      // Wait for AI write to finish and both windows to converge with all three sides' words.
      await expect(stopBtn1).toBeHidden({ timeout: 30_000 });
      for (const word of [copy.w1Typed, copy.w2Typed, copy.aiExpected]) {
        await expect(ed1).toContainText(word, { timeout: 20_000 });
        await expect(ed2).toContainText(word, { timeout: 20_000 });
      }
      const noteTextOf = (page: Page) =>
        page.evaluate(() => {
          const dom = document.querySelector<HTMLElement>('[data-testid="mind-editor"]');
          const editor = (
            dom as unknown as {
              editor?: {
                state: {
                  doc: {
                    content: { size: number };
                    textBetween: (a: number, b: number, sep: string) => string;
                  };
                };
              };
            } | null
          )?.editor;
          if (!editor) return "";
          const { doc } = editor.state;
          return doc.textBetween(0, doc.content.size, "\n").replace(/\s+/g, " ").trim();
        });
      await expect
        .poll(
          async () => {
            const [t1, t2] = await Promise.all([noteTextOf(win1), noteTextOf(win2)]);
            return t1 !== "" && t1 === t2 ? t1 : "";
          },
          { timeout: 15_000 },
        )
        .toContain(copy.aiExpected);
      const converged = await noteTextOf(win1);
      expect(converged).toContain(copy.w1Typed);
      expect(converged).toContain(copy.w2Typed);

      // 2. All list, tabs, Folder names, Tags, language and theme follow in Window 2.
      await openAll(win2);
      await (await coreOf(win1)).evaluate(
        async (api, input) => {
          await api.updateLibraryGroup(input.folderId, {
            name: input.folderRenamed,
            description: "",
          });
          await api.renameMind(input.sharedId, input.sharedRenamed);
          await api.createMind({ title: input.extraNote, folderId: input.folderId });
          await api.restore([{ kind: "tag", id: input.tagOneId }]);
        },
        {
          folderId: seeded.folderId,
          folderRenamed: copy.folderRenamed,
          sharedId: seeded.sharedId,
          sharedRenamed: copy.sharedRenamed,
          extraNote: copy.extraNote,
          tagOneId,
        },
      );

      // Folder name, renamed Note, and newly added Note appear in Window 2's sidebar & All list.
      await expect(win2.getByTestId("sidebar-folders").getByText(copy.folderRenamed)).toBeVisible({
        timeout: 15_000,
      });
      await expect(allItem(win2, copy.sharedRenamed)).toBeVisible({ timeout: 15_000 });
      await expect(allItem(win2, copy.extraNote)).toBeVisible({ timeout: 15_000 });
      // Tab title in Window 1 also reflects the renamed Note.
      await expect(frontMindName(win1)).toHaveText(copy.sharedRenamed, { timeout: 15_000 });

      // Restored Tag follows in Window 2's live Note scope chip (no longer shown as deleted).
      await openFromAll(win2, copy.sharedRenamed);
      await expect(frontMindName(win2)).toHaveText(copy.sharedRenamed);
      const win2ScopeChip = win2
        .locator('[data-testid="tab-group"][data-focused]')
        .getByTestId("note-ask-scope-chip");
      await expect(win2ScopeChip).toContainText(copy.tagOne, { timeout: 15_000 });

      // Theme follows in Window 2 when changed in Window 1.
      for (const theme of ["dark", "light"] as const) {
        await (await coreOf(win1)).evaluate(async (api, appearance) => {
          await api.updateSettings({ device: { appearance } });
        }, theme);
        await expect(win1.locator("html")).toHaveAttribute("data-theme", theme, {
          timeout: 10_000,
        });
        await expect(win2.locator("html")).toHaveAttribute("data-theme", theme, {
          timeout: 10_000,
        });
      }

      // Language follows in Window 2 when changed in Window 1, then switches back.
      await setLanguage(win1, copy.otherLang);
      await expect(win1.locator("html")).toHaveAttribute("lang", copy.otherLang, {
        timeout: 10_000,
      });
      await expect(win2.locator("html")).toHaveAttribute("lang", copy.otherLang, {
        timeout: 10_000,
      });
      await expect(win2.getByTestId("sidebar-toggle")).toHaveAttribute(
        "aria-label",
        copy.otherLangAria,
        { timeout: 10_000 },
      );
      await setLanguage(win1, language);
      await expect(win2.locator("html")).toHaveAttribute("lang", language, { timeout: 10_000 });
      await expect(win2.getByTestId("sidebar-toggle")).toHaveAttribute(
        "aria-label",
        copy.langAria,
        { timeout: 10_000 },
      );

      // 3a. Delete in Window 1 a Note that is open in Window 2.
      await openFromAll(win2, copy.delOpen);
      await expect(frontMindName(win2)).toHaveText(copy.delOpen);
      await (await coreOf(win1)).evaluate(async (api, id) => {
        await api.deleteMind(id);
      }, seeded.delOpenId);
      await expect(win2.getByTestId("mind-tab").filter({ hasText: copy.delOpen })).toHaveCount(0, {
        timeout: 15_000,
      });

      // 3b. Delete in Window 1 a Note whose tab is actively being renamed in Window 2.
      await openFromAll(win2, copy.delRename);
      await expect(frontMindName(win2)).toHaveText(copy.delRename);
      await focusNativeWindow(app, windowIdOf(win2));
      await win2
        .getByTestId("mind-tab")
        .filter({ hasText: copy.delRename })
        .getByTestId("tab-title")
        .dblclick();
      await expect(win2.getByTestId("tab-rename")).toBeFocused({ timeout: 10_000 });
      await (await coreOf(win1)).evaluate(async (api, id) => {
        await api.deleteMind(id);
      }, seeded.delRenameId);
      await expect(win2.getByTestId("tab-rename")).toHaveCount(0, { timeout: 15_000 });
      await expect(win2.getByTestId("mind-tab").filter({ hasText: copy.delRename })).toHaveCount(
        0,
        { timeout: 15_000 },
      );

      // 3c. Delete in Window 1 a Note whose tab is actively being dragged in Window 2.
      await openFromAll(win2, copy.delDrag);
      await expect(frontMindName(win2)).toHaveText(copy.delDrag);
      await win2.evaluate(async (title) => {
        const tabs = [...document.querySelectorAll<HTMLElement>("[data-tab-id]")];
        const tab = tabs.find((el) => el.textContent?.includes(title));
        if (!tab) throw new Error(`Tab ${title} not found for drag.`);
        const dataTransfer = new DataTransfer();
        tab.dispatchEvent(
          new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }),
        );
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }, copy.delDrag);
      await expect(win2.locator("[data-tab-id][data-dragging]")).toHaveCount(1, {
        timeout: 10_000,
      });
      await (await coreOf(win1)).evaluate(async (api, id) => {
        await api.deleteMind(id);
      }, seeded.delDragId);
      await expect(win2.getByTestId("mind-tab").filter({ hasText: copy.delDrag })).toHaveCount(0, {
        timeout: 15_000,
      });
      await expect(win2.locator("[data-tab-id][data-dragging]")).toHaveCount(0, {
        timeout: 10_000,
      });
      await expect(win2.getByTestId("drag-picture")).toHaveCount(0);
      await expect(win2.getByTestId("drop-overlay")).toHaveCount(0);

      // Window 2 stays responsive after all three mid-action deletes.
      await openAll(win2);
      await expect(allPage(win2)).toBeVisible();
      expect(pageErrors).toEqual([]);
    } finally {
      await app.close();
    }
  });

  test(`Two windows (${language}): closing one with unfinished question, dialog or proposal; quitting with both open and starting again`, async () => {
    test.setTimeout(240_000);
    const pageErrors: string[] = [];
    const shim = await installOwnAiDriverShim(driverBin);
    const { app, window: win1 } = await launchApp(dataDir, {
      home,
      ownAi: shim,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    trackPageErrors(win1, pageErrors, "win1");
    try {
      await dismissChatSetup(win1);
      await assertNoBuiltInChatModel(win1);
      await setLanguage(win1, language);
      await connectOwnAiStandIn(win1);

      // Create a Note with a waiting tracked change (Proposal) via Word import.
      const docxPath = join(sources, "HoldProposal.docx");
      await writeFile(
        docxPath,
        wordFile({
          body: paragraph(
            `${run("Spring tides happen twice ")}${tracked("del", 1, "Dana Kim", "the")}${tracked("ins", 2, "Dana Kim", "a")}${run(" month.")}`,
          ),
        }),
      );
      await interceptOpenDialog(app, docxPath);
      const importDialog = await importWordFromMenu(win1);
      await importDialog.getByTestId("word-import-add-original").uncheck();
      await importDialog.getByTestId("word-import-confirm").click();
      await expect(importDialog).toBeHidden();
      await expect(win1.getByTestId("mind-editor").locator("ins.proposal-insert")).toHaveText([
        "a",
      ]);
      const proposalTitle = (await frontMindName(win1).textContent())?.trim() ?? "HoldProposal";

      await (await coreOf(win1)).evaluate(async (api, title) => {
        await api.createMind({ title });
      }, copy.keepNote);
      await openFromAll(win1, copy.keepNote);
      await expect(frontMindName(win1)).toHaveText(copy.keepNote);

      // 4a. Close Window 2 while it holds an unfinished running question.
      const winQ = await openSecondWindow(app);
      trackPageErrors(winQ, pageErrors, "winQ");
      await openFromAll(winQ, proposalTitle);
      await writeOwnAiScenario(scenarioDir, {
        mode: "walk",
        kind: "stop",
        seed: 102,
        lang: language === "zh-CN" ? "zh" : "en",
        delayMs: 12_000,
      });
      const askQ = winQ
        .locator('[data-testid="tab-group"][data-focused]')
        .getByTestId("note-ask-input");
      await focusNativeWindow(app, windowIdOf(winQ));
      await pointAndClick(winQ, askQ);
      await winQ.keyboard.type(copy.askPrompt);
      await winQ.keyboard.press("Enter");
      await expect(
        winQ.locator('[data-testid="tab-group"][data-focused]').getByTestId("note-ask-stop"),
      ).toBeVisible({ timeout: 20_000 });
      await closeNativeWindow(app, windowIdOf(winQ));
      await expect.poll(() => appPages(app).length, { timeout: 15_000 }).toBe(1);
      await expect(frontMindName(win1)).toHaveText(copy.keepNote);

      // Clear hold scenario so subsequent steps don't wait on it.
      await rm(join(scenarioDir, "scenario.json"), { force: true });

      // 4b. Close Window 3 while it holds an open modal dialog (Settings).
      const winD = await openSecondWindow(app);
      trackPageErrors(winD, pageErrors, "winD");
      await openSettings(winD, "general");
      await expect(winD.getByTestId("settings")).toBeVisible();
      await closeNativeWindow(app, windowIdOf(winD));
      await expect.poll(() => appPages(app).length, { timeout: 15_000 }).toBe(1);
      await expect(win1.getByTestId("settings")).toHaveCount(0);

      // 4c. Close Window 4 while it holds a waiting Proposal and an unsent draft in the ask box.
      const winP = await openSecondWindow(app);
      trackPageErrors(winP, pageErrors, "winP");
      await openFromAll(winP, proposalTitle);
      await expect(winP.getByTestId("proposals-bar")).toBeVisible({ timeout: 15_000 });
      const askP = winP
        .locator('[data-testid="tab-group"][data-focused]')
        .getByTestId("note-ask-input");
      await focusNativeWindow(app, windowIdOf(winP));
      await pointAndClick(winP, askP);
      await winP.keyboard.type("Unsent draft before close");
      await closeNativeWindow(app, windowIdOf(winP));
      await expect.poll(() => appPages(app).length, { timeout: 15_000 }).toBe(1);

      // 5. Open Window 2 again beside Window 1, hide its sidebar, quit with BOTH open, and start again.
      const win2 = await openSecondWindow(app);
      const win2Id = windowIdOf(win2);
      trackPageErrors(win2, pageErrors, "win2-restart");
      await openFromAll(win2, proposalTitle);
      await expect(win2.getByTestId("proposals-bar")).toBeVisible({ timeout: 15_000 });
      await win2.getByTestId("sidebar-toggle").click();
      await expect(win2.getByTestId("sidebar-panel")).toHaveAttribute("data-hidden", "true");
      await expect.poll(() => appPages(app).length).toBe(2);

      // Quit with both windows open.
      await app.close();

      // Start again: both windows restore with their tabs, sidebar state, language, and waiting Proposal intact!
      const restarted = await launchApp(dataDir, {
        home,
        ownAi: shim,
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
      });
      try {
        await expect.poll(() => appPages(restarted.app).length, { timeout: 25_000 }).toBe(2);
        const pages = appPages(restarted.app);
        for (const page of pages) {
          trackPageErrors(page, pageErrors, `restarted-${windowIdOf(page)}`);
          await expect(page.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
          await expect(page.locator("html")).toHaveAttribute("lang", language, { timeout: 15_000 });
        }
        const restored1 = pages.find((p) => windowIdOf(p) === "main");
        const restored2 = pages.find((p) => windowIdOf(p) === win2Id);
        expect(restored1).toBeDefined();
        expect(restored2).toBeDefined();
        if (!restored1 || !restored2) throw new Error("Both windows did not restore.");
        await expect(frontMindName(restored1)).toHaveText(copy.keepNote, { timeout: 15_000 });
        await expect(restored1.getByTestId("sidebar-panel")).not.toHaveAttribute(
          "data-hidden",
          "true",
        );
        await expect(frontMindName(restored2)).toHaveText(proposalTitle, { timeout: 15_000 });
        await expect(restored2.getByTestId("sidebar-panel")).toHaveAttribute("data-hidden", "true");
        // Waiting Proposal survived closing windows and restarting the app!
        await expect(restored2.getByTestId("proposals-bar")).toBeVisible({ timeout: 15_000 });
        await expect(
          restored2.getByTestId("mind-editor").locator("ins.proposal-insert"),
        ).toHaveText(["a"]);
        expect(pageErrors).toEqual([]);
      } finally {
        await restarted.app.close();
      }
    } finally {
      await app.close().catch(() => undefined);
    }
  });
}
