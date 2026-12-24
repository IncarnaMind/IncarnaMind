import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { paragraph, run, wordFile } from "../tests/helpers/word";
import { openFirstNote } from "./all";
import {
  acceptPlainTextKeys,
  closeSettings,
  connectClaudeCode,
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  frontMind,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  motionSettled,
  newMind,
  noteAskBox,
  openKestrelNote,
  openSettings,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  slideSelect,
  writeNote,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";
import { installProgram, programAt } from "./program";

/**
 * Comments on selected text (#328): made from the selection menu, ⌥⌘M or ⌘K;
 * shown beside their words and in the Mind's list; replied to, edited,
 * resolved, reopened and deleted with Undo; folded into a count under a narrow
 * Mind; kept through a restart; and never over the Citation checks' gutter. A Word
 * file's comments on the same words each keep theirs (#2585).
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

/** Where screenshots go, when the run was given a folder for them. */
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function screenshot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const card = (window: Page) => window.locator('[data-testid^="comment-card-"]');

/** The User's name, in Settings, so the screenshots don't show the account the build machine runs as. */
async function nameYourself(window: Page, name: string) {
  const settings = await openSettings(window, "general");
  const field = settings.getByTestId("author-name");
  await field.fill(name);
  await field.press("Enter");
  await expect(field).toHaveValue(name);
  await closeSettings(window);
}

async function mindWith(window: Page, text: string) {
  await dismissChatSetup(window);
  await newMind(window);
  await window.keyboard.type(text);
  await motionSettled(window);
}

/** Selects the whole line the cursor is on with the keyboard. */
async function selectLine(window: Page) {
  await window.keyboard.press("Home");
  await window.keyboard.press("Shift+End");
}

test("a comment is added, answered, resolved, reopened and deleted, each with Undo, and stays through a restart", async () => {
  const { app, window } = await launchApp(dataDir);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1800, 900);
  await nameYourself(window, "Priya Raman");
  await mindWith(window, "The tides here are strong.");
  const editor = window.getByTestId("mind-editor");

  // From the selection menu, with the mouse: Comment leaves a quiet underline and opens the card to type.
  await slideSelect(window, editor.locator("p").first(), "tides here");
  await pointAndClick(window, window.getByTestId("selection-comment"));
  await expect(card(window)).toHaveCount(1);
  await expect(window.locator(".comment-field").first()).toBeFocused();
  // The draft isn't in the Mind yet: Save leaves the quiet underline on its words (#328).
  await expect(editor.locator(".comment-mark")).toHaveCount(0);
  await window.keyboard.type("Is this still true?");
  await pointAndClick(window, window.getByTestId("comment-save"));
  await expect(card(window)).toContainText("Is this still true?");
  await expect(editor.locator(".comment-mark")).toHaveText("tides here");

  // Edit your own comment: ⌘Z puts its first words back.
  await pointAndClick(window, window.locator('[data-testid^="comment-menu-"]').first());
  await pointAndClick(window, window.getByRole("menuitem", { name: "Edit" }));
  await expect(window.locator(".comment-field").first()).toBeFocused();
  await window.keyboard.press("ControlOrMeta+a");
  await window.keyboard.type("Is this still accurate?");
  await pointAndClick(window, window.getByTestId("comment-edit-save"));
  await expect(card(window)).toContainText("Is this still accurate?");
  await window.keyboard.press("ControlOrMeta+z");
  await expect(card(window)).toContainText("Is this still true?");

  // Cancel leaves the words as they were, for an edit and for a reply begun.
  await pointAndClick(window, window.locator('[data-testid^="comment-menu-"]').first());
  await pointAndClick(window, window.getByRole("menuitem", { name: "Edit" }));
  await expect(window.locator(".comment-field").first()).toBeFocused();
  await window.keyboard.type("Not this.");
  await pointAndClick(window, card(window).getByRole("button", { name: "Cancel" }));
  await expect(window.locator(".comment-field")).toHaveCount(0);
  await expect(card(window)).toContainText("Is this still true?");
  await expect(card(window)).not.toContainText("Not this.");
  await pointAndClick(window, window.locator('[data-testid^="comment-reply-"]').first());
  await window.keyboard.type("Nor this.");
  await pointAndClick(window, card(window).getByRole("button", { name: "Cancel" }));
  await expect(window.locator(".comment-field")).toHaveCount(0);
  await expect(card(window)).not.toContainText("Nor this.");

  await screenshot(window, "comments-en-wide");

  // Typing before its words leaves it on them.
  await editor.click();
  await window.keyboard.press("Home");
  await window.keyboard.type("Note: ");
  await expect(editor.locator(".comment-mark")).toHaveText("tides here");
  await expect(card(window)).toHaveCount(1);

  // The card stands beside the text, clear of the 48px gutter the Citation checks use, and
  // wholly inside the page: never cut at its right edge.
  const frame = await window.locator(".mind-editor-frame").boundingBox();
  const page = await window.locator(".mind-column").boundingBox();
  const place = await window.locator("[data-comment-card]").boundingBox();
  if (!frame || !page || !place) throw new Error("The card isn't visible.");
  expect(place.width).toBeCloseTo(264, 0);
  expect(place.x).toBeGreaterThanOrEqual(frame.x + frame.width + 63.5);
  expect(place.x + place.width).toBeLessThanOrEqual(page.x + page.width - 15.5);

  // Reply, then resolve: the card leaves the margin, and the list says it is resolved.
  await pointAndClick(window, window.locator('[data-testid^="comment-reply-"]').first());
  await expect(window.locator(".comment-field").first()).toBeFocused();
  await window.keyboard.type("Yes, checked.");
  await pointAndClick(window, window.locator('[data-testid^="comment-reply-send-"]').first());
  await expect(card(window)).toContainText("Yes, checked.");
  // Undo takes the reply back, and Redo puts it back.
  await window.keyboard.press("ControlOrMeta+z");
  await expect(card(window)).not.toContainText("Yes, checked.");
  await window.keyboard.press("ControlOrMeta+Shift+z");
  await expect(card(window)).toContainText("Yes, checked.");
  // A reply of yours can be edited in place; ⌘Z puts its words back.
  await pointAndClick(window, card(window).getByRole("button", { name: "Edit" }));
  await expect(window.locator(".comment-field").first()).toBeFocused();
  await window.keyboard.press("ControlOrMeta+a");
  await window.keyboard.type("Yes, checked twice.");
  await pointAndClick(window, window.getByTestId("comment-edit-save"));
  await expect(card(window)).toContainText("Yes, checked twice.");
  await window.keyboard.press("ControlOrMeta+z");
  await expect(card(window)).toContainText("Yes, checked.");
  await pointAndClick(window, window.locator('[data-testid^="comment-resolve-"]').first());
  await expect(card(window)).toHaveCount(0);
  // Undo brings it back open; resolving again closes it.
  await window.keyboard.press("ControlOrMeta+z");
  await expect(card(window)).toHaveCount(1);
  await pointAndClick(window, window.locator('[data-testid^="comment-resolve-"]').first());
  await expect(card(window)).toHaveCount(0);
  await pointAndClick(window, window.getByTestId("comments-count"));
  const list = window.getByTestId("comments-list");
  await expect(list).toBeVisible();
  await expect(list).toContainText("Resolved");
  await expect(list).toContainText("Is this still true?");

  // A click in the list goes to the text and opens the card; Reopen brings it back beside it.
  await pointAndClick(window, window.locator('[data-testid^="comments-row-"]').first());
  await expect(card(window)).toHaveCount(1);
  await pointAndClick(window, window.locator('[data-testid^="comment-resolve-"]').first());
  await expect(card(window)).toHaveCount(1);
  await pointAndClick(window, window.locator('[data-testid^="comment-resolve-"]').first());
  await expect(card(window)).toHaveCount(0);
  // ⌘K opens the list as the count does.
  await runCommand(window, "comment.list", "Comments");
  await pointAndClick(window, window.locator('[data-testid^="comments-row-"]').first());
  await pointAndClick(window, window.locator('[data-testid^="comment-resolve-"]').first());
  await expect(card(window)).toHaveCount(1);

  // Delete, with Undo from the line and from ⌘Z: the comment goes and comes back.
  await pointAndClick(window, window.locator('[data-testid^="comment-menu-"]').first());
  await pointAndClick(window, window.getByRole("menuitem", { name: "Delete" }));
  await expect(card(window)).toHaveCount(0);
  await pointAndClick(window, window.getByRole("button", { name: "Undo" }).first());
  await expect(card(window)).toHaveCount(1);

  // A restart keeps it on its words.
  await app.close();
  const restarted = await launchApp(dataDir);
  await setWindowSize(restarted.app, restarted.window, 1800, 900);
  await openFirstNote(restarted.window);
  await expect(restarted.window.locator(".comment-mark")).toHaveText("tides here");
  await expect(card(restarted.window)).toContainText("Is this still true?");
  await restarted.app.close();
});

test("after a comment is deleted, Comment on its words makes a new one", async () => {
  const { app, window } = await launchApp(dataDir);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1800, 900);
  await mindWith(window, "The margin moved.");
  const editor = window.getByTestId("mind-editor");
  await pointAndClick(window, editor.locator("p").first());
  await selectLine(window);
  await pointAndClick(window, window.getByTestId("selection-comment"));
  await expect(window.locator(".comment-field").first()).toBeFocused();
  await window.keyboard.type("First remark.");
  await window.keyboard.press("ControlOrMeta+Enter");
  await expect(card(window)).toContainText("First remark.");

  // Its record goes, its mark stays as the anchor Undo would restore it to.
  await pointAndClick(window, window.locator('[data-testid^="comment-menu-"]').first());
  await pointAndClick(window, window.getByRole("menuitem", { name: "Delete" }));
  await expect(card(window)).toHaveCount(0);

  // Commenting the same words again makes a new comment, rather than finding the deleted one.
  await pointAndClick(window, editor.locator("p").first());
  await focusSettled(window, editor);
  await selectLine(window);
  // A key pressed before the editor's own state has the selection acts on the one before it.
  await expect(window.getByTestId("selection-menu")).toBeVisible();
  await pointAndClick(window, window.getByTestId("selection-comment"));
  await expect(window.locator(".comment-field").first()).toBeFocused();
  await window.keyboard.type("Second remark.");
  await window.keyboard.press("ControlOrMeta+Enter");
  await expect(card(window)).toContainText("Second remark.");
  await app.close();
});

test("a Word file's comments on the same words each keep theirs: through typing, Resolve with Undo, and a restart (#2585)", async () => {
  const files = await createDataFolder();
  try {
    const path = join(files, "Overlap.docx");
    const reference = (id: number) =>
      `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${id}"/></w:r>`;
    const comment = (id: number, author: string, text: string) =>
      `<w:comment w:id="${id}" w:author="${author}" w:date="2026-10-02T09:00:00Z"><w:p><w:r><w:annotationRef/></w:r>${run(text)}</w:p></w:comment>`;
    await writeFile(
      path,
      wordFile({
        body: paragraph(
          `<w:commentRangeStart w:id="0"/>${run("Revenue grew ")}` +
            `<w:commentRangeStart w:id="1"/>${run("12% in May")}` +
            `<w:commentRangeEnd w:id="0"/>${reference(0)}` +
            `${run(" and June.")}<w:commentRangeEnd w:id="1"/>${reference(1)}`,
        ),
        comments: comment(0, "Dana Kim", "Which year?") + comment(1, "Luis Ortega", "Say June."),
      }),
    );
    const words = (window: Page, id: string) =>
      expect.poll(async () =>
        (
          await window
            .getByTestId("mind-editor")
            .locator(`.comment-mark[data-comment-id="${id}"]`)
            .allTextContents()
        ).join(""),
      );
    const { app, window } = await launchApp(dataDir);
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1800, 900);
    await dismissChatSetup(window);
    await interceptOpenDialog(app, path);
    const dialog = await importWordFromMenu(window);
    await pointAndClick(window, dialog.getByTestId("word-import-confirm"));
    await expect(dialog).toBeHidden();

    await words(window, "word-comment-0").toBe("Revenue grew 12% in May");
    await words(window, "word-comment-1").toBe("12% in May and June.");
    await expect(card(window)).toHaveCount(2);
    await screenshot(window, "comments-overlapping");

    // A card's menu is drawn as a menu, on the sheet with the popover's shadow, not as bare text.
    await pointAndClick(window, window.getByTestId("comment-menu-word-comment-1"));
    const menu = window.locator(".comment-menu");
    await expect(menu).toBeVisible();
    expect(await menu.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe("none");
    await screenshot(window, "comment-menu");
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    // Typing writes the paragraph back from the editor, and both comments keep their words.
    const editor = window.getByTestId("mind-editor");
    await pointAndClick(window, editor.locator("p").first());
    await window.keyboard.press("End");
    await window.keyboard.type(" Later.");
    await expect(editor.locator("p").first()).toHaveText(
      "Revenue grew 12% in May and June. Later.",
    );
    await words(window, "word-comment-0").toBe("Revenue grew 12% in May");
    await words(window, "word-comment-1").toBe("12% in May and June.");

    // Resolving Luis's comment leaves Dana's card beside the text; Undo brings his back.
    await pointAndClick(window, window.getByTestId("comment-resolve-word-comment-1"));
    await expect(card(window)).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(card(window)).toHaveCount(2);
    await app.close();

    const restarted = await launchApp(dataDir);
    await setWindowSize(restarted.app, restarted.window, 1800, 900);
    await openFirstNote(restarted.window);
    await expect(restarted.window.getByTestId("mind-editor").locator("p").first()).toHaveText(
      "Revenue grew 12% in May and June. Later.",
    );
    await words(restarted.window, "word-comment-0").toBe("Revenue grew 12% in May");
    await words(restarted.window, "word-comment-1").toBe("12% in May and June.");
    await restarted.app.close();
  } finally {
    await removeDataFolder(files);
  }
});

test("the keys add a comment, a narrow Mind folds the cards into a count, and deleted words say Text removed with Undo", async () => {
  const { app, window } = await launchApp(dataDir);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1800, 900);
  await nameYourself(window, "Priya Raman");
  await mindWith(window, "Margins recovered this quarter.");
  const editor = window.getByTestId("mind-editor");
  await pointAndClick(window, editor.locator("p").first());
  await window.keyboard.press("End");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Costs fell.");
  await motionSettled(window);
  await expect(editor.locator("p")).toHaveText(["Margins recovered this quarter.", "Costs fell."]);

  // ⌥⌘M on macOS, Ctrl+Alt+M elsewhere, as Word and Google Docs add a comment.
  await selectLine(window);
  await expect(window.getByTestId("selection-menu")).toBeVisible();
  await window.keyboard.press(process.platform === "darwin" ? "Alt+Meta+m" : "Control+Alt+m");
  await expect(card(window)).toHaveCount(1);
  await expect(window.locator(".comment-field").first()).toBeFocused();
  await window.keyboard.type("Check the margin.");
  await window.keyboard.press("ControlOrMeta+Enter");
  await expect(card(window)).toContainText("Check the margin.");

  // The command list finds Comment too (⌘K on selected text is the link's, so Search opens it);
  // Esc leaves the draft unadded.
  await pointAndClick(window, editor.locator("p").first());
  await focusSettled(window, editor);
  await selectLine(window);
  await expect(window.getByTestId("selection-menu")).toBeVisible();
  await pointAndClick(window, window.getByTestId("sidebar-search"));
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type("Comment");
  await pointAndClick(
    window,
    window.getByTestId("palette").locator('[data-key="command:comment.add"]'),
  );
  await expect(card(window)).toHaveCount(2);
  await window.keyboard.press("Escape");
  await expect(card(window)).toHaveCount(1);

  // At 1440 with the assistant folded the text column moves left and the card sits beside it;
  // only at 900, where even that isn't enough, do the cards fold into the count (#328).
  await setWindowSize(app, window, 1440, 900);
  await expect(window.locator("[data-comment-card]")).toHaveCount(1);
  const frame = await window.locator(".mind-editor-frame").boundingBox();
  const page = await window.locator(".mind-column").boundingBox();
  if (!frame || !page) throw new Error("The page isn't visible.");
  expect(page.x + page.width - (frame.x + frame.width)).toBeGreaterThanOrEqual(343);
  await screenshot(window, "comments-en-1440");
  await setWindowSize(app, window, 900, 900);
  await screenshot(window, "comments-en-narrow");
  await expect(window.locator("[data-comment-card]")).toHaveCount(0);
  await expect(window.getByTestId("comments-count")).toBeVisible();
  await pointAndClick(window, window.getByTestId("comments-count"));
  await expect(window.getByTestId("comments-list")).toContainText("Check the margin.");

  // All the words deleted: the comment stays in the list as Text removed, and Undo brings both back.
  await setWindowSize(app, window, 1800, 900);
  await pointAndClick(window, editor.locator("p").nth(1));
  await focusSettled(window, editor);
  await selectLine(window);
  await expect(window.getByTestId("selection-menu")).toBeVisible();
  await window.keyboard.press("Backspace");
  // The list draws each comment's words from the editor's document: the mark gone is its Text removed.
  await expect(editor.locator(".comment-mark")).toHaveCount(0);
  await expect(card(window)).toHaveCount(0);
  await pointAndClick(window, window.getByTestId("comments-count"));
  await expect(window.getByTestId("comments-list")).toContainText("Text removed");
  await window.keyboard.press("Escape");
  await pointAndClick(window, editor.locator("p").first());
  await window.keyboard.press("ControlOrMeta+Z");
  await expect(editor.locator(".comment-mark")).toBeVisible();
  await expect(card(window)).toContainText("Check the margin.");
  await app.close();
});

test("the interface is Chinese: 批注, 回复, 解决 and 原文已删除", async () => {
  const { app, window } = await launchApp(dataDir);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1800, 900);
  await nameYourself(window, "林安");
  await mindWith(window, "本季度的利润率回升了。");
  await setLanguage(window, "zh-CN");
  const editor = window.getByTestId("mind-editor");
  await slideSelect(window, editor.locator("p").first(), "利润率");
  await pointAndClick(window, window.getByTestId("selection-comment"));
  await expect(window.getByTestId("comment-save")).toBeVisible();
  await expect(window.locator(".comment-field").first()).toBeFocused();
  await window.keyboard.type("请核对这个数字。");
  await pointAndClick(window, window.getByTestId("comment-save"));
  await expect(card(window)).toContainText("请核对这个数字。");
  await expect(window.locator('[data-testid^="comment-reply-"]').first()).toHaveText("回复");
  await expect(window.locator('[data-testid^="comment-resolve-"]').first()).toHaveText("解决");
  await expect(window.getByTestId("comments-count")).toHaveAccessibleName(/^批注（\d+）$/);
  await screenshot(window, "comments-zh-wide");
  await pointAndClick(window, window.getByTestId("comments-count"));
  await expect(window.getByTestId("comments-list")).toContainText("批注");
  await window.keyboard.press("Escape");
  await setWindowSize(app, window, 1440, 900);
  await expect(window.locator("[data-comment-card]")).toHaveCount(1);
  await screenshot(window, "comments-zh-1440");
  await setWindowSize(app, window, 900, 900);
  await screenshot(window, "comments-zh-narrow");
  await expect(window.locator("[data-comment-card]")).toHaveCount(0);

  // All the words deleted: the list says 原文已删除.
  await setWindowSize(app, window, 1800, 900);
  await pointAndClick(window, editor.locator("p").first());
  await focusSettled(window, editor);
  await selectLine(window);
  await expect(window.getByTestId("selection-menu")).toBeVisible();
  await window.keyboard.press("Backspace");
  await expect(editor.locator(".comment-mark")).toHaveCount(0);
  await expect(card(window)).toHaveCount(0);
  await pointAndClick(window, window.getByTestId("comments-count"));
  await expect(window.getByTestId("comments-list")).toContainText("原文已删除");
  await app.close();
});

// protects=a comment's Address with AI asks the User's connected AI in the Note's own conversation, the comment's words as its quote, and the change is written in place, in English and Chinese; fails_when=another app is opened, the row does nothing, or other words are changed
test("a comment is addressed by the connected AI in the Note itself", async () => {
  test.setTimeout(120_000);
  const [home, sources, bin] = await Promise.all(
    [0, 1, 2].map(async () => realpath(await createDataFolder())),
  );
  if (!home || !sources || !bin) throw new Error("No folders for the test.");
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
  await writeFile(join(bin, "mode"), "change");
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await acceptPlainTextKeys(window);
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    const { folderId } = await connectClaudeCode(window, sources);
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      const mindId = await writeNote(
        window,
        `Quay notes ${language}`,
        [{ text: "The north quay opens at six." }, { text: "The south quay opens at nine." }],
        { folderId },
      );
      await openKestrelNote(window, mindId);
      const lines = frontMind(window).locator(".ProseMirror > p");
      await slideSelect(window, lines.first(), "north");
      await pointAndClick(window, window.getByTestId("selection-comment"));
      await expect(window.locator(".comment-field").first()).toBeFocused();
      await window.keyboard.type("Which quay is this?");
      await pointAndClick(window, window.getByTestId("comment-save"));
      await pointAndClick(window, card(window).locator('[data-testid^="comment-menu-"]'));
      const address = window.locator('[data-testid^="comment-address-"]');
      await expect(address).toHaveText(translate(language, "comments.address"));
      await screenshot(window, `comment-address-menu-${language}`);
      await pointAndClick(window, address);
      await expect(lines.first()).toHaveText("The NORTH quay opens at six.", { timeout: 30_000 });
      await expect(lines.nth(1)).toHaveText("The south quay opens at nine.");
      await expect(noteAskBox(window).getByTestId("note-ask-pill")).toHaveAttribute(
        "data-state",
        "landed",
        { timeout: 30_000 },
      );
      await expect(card(window)).toContainText("Which quay is this?");
      await screenshot(window, `comment-addressed-${language}`);
    }
  } finally {
    await app.close();
    for (const folder of [home, sources, bin]) await removeDataFolder(folder);
  }
});
