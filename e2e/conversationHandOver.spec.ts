import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { WorkbookBuilder } from "../tests/helpers/financeWorkbooks";
import { plainDeck } from "../tests/helpers/pptx";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  frontMind,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  sidebarFolder,
  writeNote,
} from "./app";

/*
 * Files the User's own AI hands over from a Note's conversation (#3653, #3963):
 * - A handed-over file (.pptx with a check Note, and an >1,000-number .xlsx with mindId null)
 *   shares SavedFileCard beside today's save_as_word .docx card in the same turn.
 * - Clicking Open opens the Library Document in the viewer; clicking Check (when mindId !== null)
 *   opens the check Note tab.
 * - When no check was made (mindId === null, e.g. workbook over 1,000 typed numbers), the card
 *   offers Open only and explains why in one plain-words line matching the Tool's answer.
 * - Polling / handing over v2 updates the single card in place without stacking duplicates.
 * - Set INCARNAMIND_STILLS_DIR to capture all 8 full-window stills (1440x900 & 900x720, light &
 *   dark, EN & zh-CN).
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
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const STILLS_DIR = process.env.INCARNAMIND_STILLS_DIR;

async function captureStill(window: Page, name: string) {
  if (!STILLS_DIR) return;
  await mkdir(STILLS_DIR, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(STILLS_DIR, `${name}.png`), animations: "disabled" });
}

function largeWorkbook(typedNumbers: number): Buffer {
  const book = new WorkbookBuilder();
  const sheet = book.sheet("Model");
  sheet.text("A1", "Row").text("B1", "Value");
  for (let row = 2; row <= typedNumbers + 1; row += 1) {
    sheet.text(`A${row}`, `R${row}`).number(`B${row}`, row);
  }
  return book.xlsx();
}

const WORDS = {
  en: {
    folder: "Harbour",
    title: "Harbour brief",
    lines: ["The north quay holds 42 boats.", "The south quay holds 19 boats."],
    ask: "Save the Word brief and hand over the deck and workbook",
    reply: "I saved your note as a Word file and added the deck and workbook to your Library.",
    deckTitle: "Board review",
    deckKind: "PowerPoint · Version 2",
    wbTitle: "Large model",
    open: "Open",
    check: "Check",
    whyExact: "Not checked: more than 1,000 typed numbers.",
  },
  "zh-CN": {
    folder: "港口",
    title: "港口简报",
    lines: ["北码头停泊着 42 艘渔船。", "南码头停泊着 19 艘渔船。"],
    ask: "保存 Word 简报，并把演示文稿和工作簿加入资料库",
    reply: "已把这篇笔记保存为 Word 文件，并将演示文稿和工作簿加入了资料库。",
    deckTitle: "董事会汇报",
    deckKind: "PowerPoint · 第 2 版",
    wbTitle: "财务模型",
    open: "打开",
    check: "核对",
    whyExact: "未核对：手动输入的数字超过 1,000 个。",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`handed-over files share SavedFileCard beside save_as_word, open Document/Check, show why when unchecked, and deduplicate (${language})`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    try {
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      if (language === "zh-CN") await setLanguage(window, "zh-CN");
      await setWindowSize(app, window, 1440, 900);

      const survey = join(sources, "Harbour survey.md");
      await writeFile(
        survey,
        "# Harbour survey\n\nThe north quay holds 42 boats and the south quay holds 19 boats.\n",
      );
      const folderId = await window.evaluate(
        async ({ file, name }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const folder = await bridge.createLibraryGroup({ name, description: "" });
          await bridge.addDocuments([file], { groupId: folder.id });
          await bridge.setAgentsEnabled(true);
          await bridge.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [folder.id],
            propose: true,
          });
          return folder.id;
        },
        { file: survey, name: words.folder },
      );
      await expectReadyDocuments(window, 1);

      const mindId = await writeNote(
        window,
        words.title,
        words.lines.map((text) => ({ text })),
        { folderId },
      );
      const folderRow = sidebarFolder(window, words.folder).getByTestId("folder-row");
      if ((await folderRow.getAttribute("aria-expanded")) !== "true") {
        await pointAndClick(window, folderRow);
      }
      await pointAndClick(
        window,
        window.locator(`[data-testid="mind-row"][data-mind-id="${mindId}"]`).first(),
      );
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);

      // Prepare deck (v1 then v2 on the same filename to verify deduplication!) and large workbook.
      const deckV1 = join(sources, `${words.deckTitle}-v1.pptx`);
      const deckV2 = join(sources, `${words.deckTitle}-v2.pptx`);
      const wbSrc = join(sources, `${words.wbTitle}.xlsx`);
      await writeFile(
        deckV1,
        plainDeck([{ title: words.deckTitle }, { lines: ["The north quay holds 99 boats."] }]),
      );
      await writeFile(
        deckV2,
        plainDeck([{ title: words.deckTitle }, { lines: ["The north quay holds 42 boats."] }]),
      );
      await writeFile(wbSrc, largeWorkbook(1005));

      await writeFile(join(bin, "mode"), "hand-over-cards");
      await writeFile(join(bin, "mode.reply"), words.reply);
      await writeFile(
        join(bin, "mode.handover.json"),
        JSON.stringify({
          word: true,
          files: [
            { name: `${words.deckTitle}.pptx`, source: deckV1 },
            // Same filename, updated bytes (v2) -> deduplicates into ONE card!
            { name: `${words.deckTitle}.pptx`, source: deckV2 },
            { name: `${words.wbTitle}.xlsx`, source: wbSrc },
          ],
        }),
      );

      const group = window.locator('[data-testid="tab-group"][data-focused]');
      await pointAndClick(window, group.getByTestId("note-ask-input"));
      await window.keyboard.type(words.ask);
      await window.keyboard.press("Enter");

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

      await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
      await fromConversationMenu(window, group, "conversation-move-left");

      const column = window.getByTestId("note-column");
      const cards = column.getByTestId("note-column-saved");
      // Exactly 3 cards: .docx (save_as_word) + .pptx (deduplicated v2) + .xlsx (mindId null).
      await expect(cards).toHaveCount(3);

      const wordCard = cards.nth(0);
      await expect(wordCard.locator(".note-column-made-title")).toHaveText(words.title);
      await expect(wordCard.locator(".note-column-made-title")).not.toContainText(".docx");
      await expect(wordCard.getByTestId("note-column-saved-kind")).toHaveText("Word");
      await expect(wordCard.getByTestId("note-column-saved-open")).toHaveText(words.open);
      await expect(wordCard.getByTestId("note-column-saved-check")).toHaveText(words.check);
      await expect(wordCard.getByTestId("note-column-saved-more")).toBeVisible();

      const deckCard = cards.nth(1);
      await expect(deckCard).toContainText(words.deckTitle);
      await expect(deckCard.getByTestId("note-column-saved-kind")).toHaveText(words.deckKind);
      await expect(deckCard.getByTestId("note-column-saved-open")).toHaveText(words.open);
      await expect(deckCard.getByTestId("note-column-saved-check")).toHaveText(words.check);
      await expect(deckCard.getByTestId("note-column-saved-more")).toBeVisible();
      await expect(deckCard.getByTestId("note-column-saved-why")).toHaveCount(0);

      const wbCard = cards.nth(2);
      await expect(wbCard).toContainText(words.wbTitle);
      await expect(wbCard.getByTestId("note-column-saved-kind")).toHaveText("Excel");
      await expect(wbCard.getByTestId("note-column-saved-open")).toHaveText(words.open);
      await expect(wbCard.getByTestId("note-column-saved-check")).toHaveCount(0);
      await expect(wbCard.getByTestId("note-column-saved-more")).toBeVisible();
      await expect(wbCard.getByTestId("note-column-saved-why")).toHaveText(words.whyExact);

      // Every card keeps its actions on the title's row in the 360px column.
      for (const index of [0, 1, 2]) {
        const card = cards.nth(index);
        const titleBox = await card.locator(".note-column-made-title").boundingBox();
        const actionsBox = await card.locator(".note-column-saved-actions").boundingBox();
        expect(titleBox).not.toBeNull();
        expect(actionsBox).not.toBeNull();
        if (titleBox && actionsBox) {
          expect(actionsBox.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width - 1);
          expect(Math.abs(actionsBox.y - titleBox.y)).toBeLessThan(16);
        }
      }

      // Capture stills at both sizes and both themes when INCARNAMIND_STILLS_DIR is set.
      if (STILLS_DIR) {
        for (const [width, height] of [
          [1440, 900],
          [900, 720],
        ] as const) {
          await setWindowSize(app, window, width, height);
          for (const theme of ["light", "dark"] as const) {
            await window.evaluate(async (appearance) => {
              const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              await bridge.updateSettings({ device: { appearance } });
            }, theme);
            await expect(window.locator("html")).toHaveAttribute("data-theme", theme);
            await captureStill(window, `${width}x${height}-${theme}-${language}`);
          }
        }
        await window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.updateSettings({ device: { appearance: "light" } });
        });
        await setWindowSize(app, window, 1440, 900);
      }

      // Clicking Check on the handed-over deck opens its Check Note tab.
      const deckCheck = window
        .getByTestId("note-column-saved")
        .nth(1)
        .getByTestId("note-column-saved-check");
      await pointAndClick(window, deckCheck);
      await expect(frontMind(window)).not.toHaveAttribute("data-mind-id", mindId);

      // Return to the original Note tab, then click Open on the handed-over deck to open the Library Document.
      await pointAndClick(
        window,
        window.locator('[role="tab"]').filter({ hasText: words.title }).first(),
      );
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
      const deckOpen = window
        .getByTestId("note-column-saved")
        .nth(1)
        .getByTestId("note-column-saved-open");
      await pointAndClick(window, deckOpen);
      await expect(window.getByTestId("viewer")).toBeVisible();
    } finally {
      await app.close();
    }
  });
}

test("short, 60-character, and Chinese file names keep one single-row card shape in the 360px column", async () => {
  test.setTimeout(180_000);
  const shortName = "Q3";
  const longName = "Quarterly Harbour Traffic and North Quay Maintenance Plan 26";
  expect(longName).toHaveLength(60);
  const chineseName = "港口三季度简报";

  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);

    const survey = join(sources, "Harbour survey.md");
    await writeFile(survey, "# Harbour survey\n\nThe north quay holds 42 boats.\n");
    const folderId = await window.evaluate(async (file) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Harbour", description: "" });
      await bridge.addDocuments([file], { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      return folder.id;
    }, survey);
    await expectReadyDocuments(window, 1);

    const mindId = await writeNote(
      window,
      "Harbour brief",
      [{ text: "The north quay holds 42 boats." }],
      { folderId },
    );
    const folderRow = sidebarFolder(window, "Harbour").getByTestId("folder-row");
    if ((await folderRow.getAttribute("aria-expanded")) !== "true") {
      await pointAndClick(window, folderRow);
    }
    await pointAndClick(
      window,
      window.locator(`[data-testid="mind-row"][data-mind-id="${mindId}"]`).first(),
    );
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);

    const shortDeck = join(sources, `${shortName}.pptx`);
    const longDeck = join(sources, `${longName}.pptx`);
    const zhDeck = join(sources, `${chineseName}.pptx`);
    await writeFile(shortDeck, plainDeck([{ title: shortName }, { lines: ["42 boats."] }]));
    await writeFile(longDeck, plainDeck([{ title: longName }, { lines: ["42 boats."] }]));
    await writeFile(zhDeck, plainDeck([{ title: chineseName }, { lines: ["42 艘渔船。"] }]));

    await writeFile(join(bin, "mode"), "hand-over-cards");
    await writeFile(join(bin, "mode.reply"), "Added all three decks alongside the Word brief.");
    await writeFile(
      join(bin, "mode.handover.json"),
      JSON.stringify({
        word: true,
        files: [
          { name: `${shortName}.pptx`, source: shortDeck },
          { name: `${longName}.pptx`, source: longDeck },
          { name: `${chineseName}.pptx`, source: zhDeck },
        ],
      }),
    );

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Hand over the three decks and save Word");
    await window.keyboard.press("Enter");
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

    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await fromConversationMenu(window, group, "conversation-move-left");

    const column = window.getByTestId("note-column");
    const cards = column.getByTestId("note-column-saved");
    await expect(cards).toHaveCount(4);

    for (const index of [0, 1, 2, 3]) {
      const card = cards.nth(index);
      const titleBox = await card.locator(".note-column-made-title").boundingBox();
      const actionsBox = await card.locator(".note-column-saved-actions").boundingBox();
      expect(titleBox).not.toBeNull();
      expect(actionsBox).not.toBeNull();
      if (titleBox && actionsBox) {
        expect(actionsBox.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width - 1);
        expect(Math.abs(actionsBox.y - titleBox.y)).toBeLessThan(16);
      }
    }

    if (STILLS_DIR) {
      for (const theme of ["light", "dark"] as const) {
        await window.evaluate(async (appearance) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.updateSettings({ device: { appearance } });
        }, theme);
        await expect(window.locator("html")).toHaveAttribute("data-theme", theme);
        await captureStill(window, `360px-names-${theme}`);
      }
    }
  } finally {
    await app.close();
  }
});
