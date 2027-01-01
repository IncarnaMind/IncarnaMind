import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { xlsxOf } from "../tests/helpers/office";
import { buildPdf } from "../tests/helpers/pdf";
import { gradientPng } from "../tests/helpers/png";
import { plainDeck } from "../tests/helpers/pptx";
import { allItemByKey, openAll, openFromAllByKey, showAllAs } from "./all";
import {
  acceptPlainTextKeys,
  afterEditorFocus,
  createDataFolder,
  dismissChatSetup,
  expectHomeInFront,
  expectReadyDocuments,
  frontMind,
  interceptOpenDialog,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setWindowSize,
} from "./app";
import { installProgram, programAt } from "./program";

/*
 * Window E2E walk of Library files, Note pictures, and AI-made conversation files (Word, handed
 * deck v1->v2, Canvas) across restart:
 * - Add files by button and by drop (including a standalone PNG picture with OCR)
 * - Scope 4 files on Home, remove 1 before sending, and send with 3 files
 * - Paste and drop pictures into the Note, then ask about the picture while the AI makes a Word
 *   file, a two-version handed deck, and a Canvas
 * - Quit while the AI works on a follow-up file update
 * - Restart and open every file from the conversation plus the standalone picture
 */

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

const WORDS = {
  en: {
    firstAsk: "Summarize the three scoped harbour files.",
    pictureAsk: "Describe the harbour pictures and prepare the Word brief, deck, and canvas.",
    interruptedAsk: "Update the harbour deck with the revised April counts.",
    reply: "Described the harbour pictures and prepared your Word brief, deck v2, and canvas.",
    deckTitle: "Harbour deck",
    canvasTitle: "Harbour overview",
    ocrText: "Harbour beacon photo counted 412 vessels.",
  },
  "zh-CN": {
    firstAsk: "总结这三个选中的港口文件。",
    pictureAsk: "说明笔记里的港口图片，并准备 Word 简报、演示文稿和画布。",
    interruptedAsk: "用四月的新数据更新港口演示文稿。",
    reply: "已说明港口图片，并准备好 Word 简报、第 2 版演示文稿与画布。",
    deckTitle: "港口演示",
    canvasTitle: "港口概览",
    ocrText: "港口灯塔照片记录了 412 艘船只。",
  },
} as const;

/** Drops real files from disk onto the window's tab-groups drop zone. */
async function dropFilesOnWindow(window: Page, paths: string[]): Promise<void> {
  await window.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.dataset.testid = "conv-walk-drop-input";
    input.hidden = true;
    document.body.append(input);
  });
  await window.getByTestId("conv-walk-drop-input").setInputFiles(paths);
  await expect(async () => {
    await window.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>(
        '[data-testid="conv-walk-drop-input"]',
      );
      const target = document.querySelector('[data-testid="tab-groups"]');
      if (!input?.files || !target) throw new Error("Missing drop input or tab-groups target.");
      const transfer = new DataTransfer();
      for (const file of Array.from(input.files)) transfer.items.add(file);
      const box = target.getBoundingClientRect();
      const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
      for (const type of ["dragenter", "dragover"]) {
        target.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer, ...at }),
        );
      }
      (globalThis as { __convWalkDrop?: DataTransfer }).__convWalkDrop = transfer;
    });
    await expect(window.getByTestId("drop-overlay")).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await window.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="conv-walk-drop-input"]');
    const target = document.querySelector('[data-testid="tab-groups"]');
    const transfer = (globalThis as { __convWalkDrop?: DataTransfer }).__convWalkDrop;
    if (!target || !transfer) throw new Error("Missing held drop transfer.");
    target.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }),
    );
    delete (globalThis as { __convWalkDrop?: DataTransfer }).__convWalkDrop;
    input?.remove();
  });
  await expect(window.getByTestId("drop-overlay")).toHaveCount(0);
}

/** Pastes a picture file from disk into the active Note editor via synthetic ClipboardEvent. */
async function pastePictureInEditor(window: Page, path: string): Promise<void> {
  await window.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.dataset.testid = "conv-walk-paste-pic";
    input.hidden = true;
    document.body.append(input);
  });
  await window.getByTestId("conv-walk-paste-pic").setInputFiles([path]);
  await window.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="conv-walk-paste-pic"]');
    const editor = document.querySelector('[data-testid="mind-editor"]');
    if (!input?.files || !editor) throw new Error("Missing paste picture input or mind-editor.");
    const transfer = new DataTransfer();
    for (const file of Array.from(input.files)) transfer.items.add(file);
    editor.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
    );
    input.remove();
  });
}

/** Drops a picture file from disk into the active Note editor via synthetic DragEvent. */
async function dropPictureInEditor(window: Page, path: string): Promise<void> {
  await window.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.dataset.testid = "conv-walk-drop-pic";
    input.hidden = true;
    document.body.append(input);
  });
  await window.getByTestId("conv-walk-drop-pic").setInputFiles([path]);
  await window.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="conv-walk-drop-pic"]');
    const editor = document.querySelector('[data-testid="mind-editor"]');
    if (!input?.files || !editor) throw new Error("Missing drop picture input or mind-editor.");
    const transfer = new DataTransfer();
    for (const file of Array.from(input.files)) transfer.items.add(file);
    const box = editor.getBoundingClientRect();
    editor.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
        clientX: box.x + 120,
        clientY: box.y + 60,
      }),
    );
    input.remove();
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`add by button and drop, scope 3 of 4, paste and drop pictures, quit mid-work, restart and open every file (${language})`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const scansPath = join(home, "scans.json");
    await writeFile(scansPath, JSON.stringify({ pages: { "1": { lines: [words.ocrText] } } }));

    const mdFile = join(sources, "Harbour-notes.md");
    const pdfFile = join(sources, "Harbour-report.pdf");
    const xlsxFile = join(sources, "Harbour-ledger.xlsx");
    const pngFile = join(sources, "Harbour-beacon.png");
    const pastedPicFile = join(sources, "Pasted-chart.png");
    const droppedPicFile = join(sources, "Dropped-jetty.png");
    const deckV1 = join(sources, `${words.deckTitle}-v1.pptx`);
    const deckV2 = join(sources, `${words.deckTitle}-v2.pptx`);

    await writeFile(mdFile, "# Harbour notes\n\nNorth quay logged 412 boats in March.\n");
    await writeFile(
      pdfFile,
      buildPdf([{ lines: ["Harbour report confirms 412 boats in March."] }]),
    );
    await writeFile(
      xlsxFile,
      xlsxOf([
        {
          name: "Counts",
          rows: [
            ["Month", "Boats"],
            ["March", 412],
          ],
        },
      ]),
    );
    await writeFile(pngFile, gradientPng(64, 20));
    await writeFile(pastedPicFile, gradientPng(48, 60));
    await writeFile(droppedPicFile, gradientPng(48, 120));
    await writeFile(
      deckV1,
      plainDeck([{ title: words.deckTitle }, { lines: ["Initial count: 400 boats."] }]),
    );
    await writeFile(
      deckV2,
      plainDeck([{ title: words.deckTitle }, { lines: ["Updated count: 412 boats."] }]),
    );

    let mindId = "";
    let pngDocId = "";

    // Session 1: add files (button + drop), scope 4 -> remove 1 -> send with 3, paste & drop pictures,
    // ask about picture (creates Word + Handed deck v1->v2 + Canvas), start Turn 3 and quit mid-work.
    {
      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: programAt(bin, "claude"),
        scans: scansPath,
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        if (language === "zh-CN") await setLanguage(window, "zh-CN");
        await setWindowSize(app, window, 1440, 900);

        await window.evaluate(async (allShared) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.setAgentsEnabled(true);
          await bridge.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [allShared],
            propose: true,
          });
        }, ALL_SHARED_ID);
        await setOutputLocation(window, sources);

        // 1. Go to Home and add two files by Home's "Add files…" button.
        await pointAndClick(window, window.getByTestId("sidebar-home"));
        await expectHomeInFront(window);
        await interceptOpenDialog(app, [mdFile, pdfFile]);
        await pointAndClick(window, window.getByTestId("home-add-files"));
        await expectReadyDocuments(window, 2);

        // 2. Add two more files (Excel + standalone PNG picture) by drop onto the window.
        await dropFilesOnWindow(window, [xlsxFile, pngFile]);
        await expectReadyDocuments(window, 4);

        const docIds = await window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const docs = await bridge.listDocuments();
          return docs.map((d) => ({ id: d.id, kind: d.kind, name: d.name }));
        });
        expect(docIds).toHaveLength(4);
        const pngDoc = docIds.find((d) => d.kind === "image");
        if (!pngDoc) throw new Error("Standalone PNG Document not found.");
        pngDocId = pngDoc.id;

        // Wait for standalone PNG OCR text to finish.
        await expect
          .poll(
            () =>
              window.evaluate(async (id) => {
                const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
                return (await bridge.readDocumentText(id)).pages.map((p) => p.text).join("\n");
              }, pngDocId),
            { timeout: 30_000 },
          )
          .toContain(words.ocrText);

        // 3. Select all 4 files in All -> "Ask about…" -> opens Home with 3 chips + "+1 more",
        //    remove one chip before sending, and send with 3 files!
        await openAll(window);
        await showAllAs(window, "list");
        for (const doc of docIds) {
          const item = allItemByKey(window, `document:${doc.id}`).getByTestId("all-open");
          await expect(item).toBeVisible();
          await pointAndClick(window, item, { modifiers: ["ControlOrMeta"] });
        }
        const firstDoc = docIds[0];
        if (!firstDoc) throw new Error("No Documents found in Library.");
        const firstItem = allItemByKey(window, `document:${firstDoc.id}`).getByTestId("all-open");
        await pointAndClick(window, firstItem, { button: "right" });
        await window
          .getByTestId("document-file-actions")
          .filter({ visible: true })
          .getByTestId("document.ask")
          .click();
        await expectHomeInFront(window);
        await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(3);
        await expect(window.getByTestId("home-ask-scope-more")).toBeVisible();

        // Remove the first scoped file (not the PNG, or whichever is first) -> leaves 3 scoped files!
        await pointAndClick(window, window.getByTestId("home-ask-scope-remove").first());
        await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(3);
        await expect(window.getByTestId("home-ask-scope-more")).toHaveCount(0);

        await writeFile(join(bin, "mode"), "explain");
        await pointAndClick(window, window.getByTestId("home-ask-input"));
        await window.keyboard.type(words.firstAsk);
        await window.keyboard.press("Enter");

        await expect(frontMind(window)).toBeVisible({ timeout: 20_000 });
        mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
        expect(mindId).not.toBe("");
        await expect
          .poll(
            () =>
              window.evaluate(async (id) => {
                const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
                return (await bridge.noteTurnsForMind(id)).at(-1)?.outcome ?? null;
              }, mindId),
            { timeout: 45_000 },
          )
          .toBe("landed");

        // 4. Paste one picture and drop one picture into the Note.
        const editor = window.getByTestId("mind-editor");
        await pointAndClick(window, editor);
        await afterEditorFocus(window);
        await pastePictureInEditor(window, pastedPicFile);
        await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
        await dropPictureInEditor(window, droppedPicFile);
        await expect(editor.getByTestId("mind-picture")).toHaveCount(2);

        // 5. Ask about the picture: AI creates Word file + handed deck (v1->v2) + Canvas.
        await writeFile(join(bin, "mode"), "artifact-turn");
        await writeFile(
          join(bin, "mode.plan.json"),
          JSON.stringify({
            word: true,
            files: [
              { name: `${words.deckTitle}.pptx`, source: deckV1 },
              { name: `${words.deckTitle}.pptx`, source: deckV2 },
            ],
            publishCanvases: [
              {
                title: words.canvasTitle,
                html: `<!doctype html><html><body><h1>${words.canvasTitle}</h1><p>412 boats</p></body></html>`,
              },
            ],
            reply: words.reply,
          }),
        );
        const group = window.locator('[data-testid="tab-group"][data-focused]');
        await pointAndClick(window, group.getByTestId("note-ask-input"));
        await window.keyboard.type(words.pictureAsk);
        await window.keyboard.press("Enter");

        await expect
          .poll(
            () =>
              window.evaluate(async (id) => {
                const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
                const turns = await bridge.noteTurnsForMind(id);
                return turns.length >= 2 ? (turns.at(-1)?.outcome ?? null) : null;
              }, mindId),
            { timeout: 45_000 },
          )
          .toBe("landed");

        // 6. Start a 3rd turn that works on a file ("wait") and quit while the AI is working!
        await writeFile(join(bin, "mode"), "wait");
        await pointAndClick(window, group.getByTestId("note-ask-input"));
        await window.keyboard.type(words.interruptedAsk);
        await window.keyboard.press("Enter");
        await expect(
          group.locator('[data-testid="note-ask-pill"][data-state="working"]'),
        ).toBeVisible({ timeout: 20_000 });
      } finally {
        await app.close();
      }
    }

    // Session 2: restart on the same dataDir & home, verify interrupted turn settled cleanly,
    // verify Note pictures survived, and open EVERY file from the conversation + standalone PNG.
    {
      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: programAt(bin, "claude"),
        scans: scansPath,
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
      });
      try {
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);

        await openFromAllByKey(window, `mind:${mindId}`);
        await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
        await expect(window.getByTestId("mind-editor").getByTestId("mind-picture")).toHaveCount(2);

        // Interrupted Turn 3 settled as stopped (app-closed), never stuck working.
        await expect
          .poll(
            () =>
              window.evaluate(async (id) => {
                const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
                return (await bridge.noteTurnsForMind(id)).at(-1)?.outcome ?? null;
              }, mindId),
            { timeout: 15_000 },
          )
          .toBe("stopped");

        // Helper: focus the Note and return whichever conversation surface (docked column or
        // pull-up panel) shows its reply cards.
        const showConversationCards = async () => {
          const noteTab = window.locator(`[role="tab"][data-mind-id="${mindId}"]`).first();
          if ((await noteTab.count()) > 0) {
            await pointAndClick(window, noteTab);
          } else {
            await openFromAllByKey(window, `mind:${mindId}`);
          }
          await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
          const col = window.getByTestId("note-column");
          if (await col.isVisible()) return col;
          const noteGroup = window
            .locator('[data-testid="tab-group"]')
            .filter({ has: window.locator(`article[data-mind-id="${mindId}"]`) })
            .first();
          const panel = noteGroup.getByTestId("note-ask-panel");
          if (!(await panel.isVisible())) {
            await pointAndClick(window, noteGroup.getByTestId("note-ask-handle-toggle"));
            await expect(panel).toBeVisible({ timeout: 15_000 });
          }
          return panel;
        };

        const cardsHost = await showConversationCards();
        await expect(cardsHost.getByTestId("note-column-saved")).toHaveCount(2, {
          timeout: 15_000,
        });
        await expect(
          cardsHost.locator('[data-testid="note-column-made"][data-canvas-id]').first(),
        ).toBeVisible();

        // 1) Open Handed deck (v2) from the conversation
        const deckHost = await showConversationCards();
        const deckCard = deckHost
          .locator('[data-testid="note-column-saved"][data-artifact-kind="file"]')
          .first();
        await pointAndClick(window, deckCard.getByTestId("note-column-saved-open"));
        await expect(
          window.getByTestId("viewer").filter({ hasText: "412 boats" }).first(),
        ).toBeVisible({ timeout: 20_000 });
        const deckDocId = await window
          .locator('[role="tab"][data-kind="document"][aria-selected="true"]')
          .first()
          .getAttribute("data-document-id");

        // 2) Open Word file from the conversation (card body opens its tab in IncarnaMind)
        const wordHost = await showConversationCards();
        const wordCard = wordHost
          .locator('[data-testid="note-column-saved"][data-artifact-kind="word"]')
          .first();
        await pointAndClick(window, wordCard.getByTestId("note-column-saved-main"));
        await expect
          .poll(
            () =>
              window
                .locator('[role="tab"][data-kind="document"][aria-selected="true"]')
                .first()
                .getAttribute("data-document-id"),
            { timeout: 20_000 },
          )
          .not.toBe(deckDocId);
        await expect(window.getByTestId("viewer").first()).toBeVisible({ timeout: 20_000 });

        // 3) Open Canvas from the conversation
        const canvasHost = await showConversationCards();
        const canvasCard = canvasHost
          .locator('[data-testid="note-column-made"][data-canvas-id]')
          .first();
        await pointAndClick(window, canvasCard.getByTestId("note-column-made-open"));
        await expect(window.getByTestId("canvas-view").first()).toBeVisible({ timeout: 20_000 });

        // 4) Open the standalone PNG picture Document from All
        await openFromAllByKey(window, `document:${pngDocId}`);
        await expect(
          window.locator(`[role="tab"][data-document-id="${pngDocId}"][aria-selected="true"]`),
        ).toBeVisible({ timeout: 20_000 });
        await expect(window.getByTestId("viewer").first()).toBeVisible({ timeout: 20_000 });
      } finally {
        await app.close();
      }
    }
  });
}
