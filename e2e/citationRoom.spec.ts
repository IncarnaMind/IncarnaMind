import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  frontMindName,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * A Citation where the window is too narrow for two groups (960 × 760): the
 * window shows one, so a click keeps the note and shows the Citation's card (#963); the card's
 * Open brings the page to the front, and closing it brings the note back with the Citation in
 * view and its card open. Where the groups sit side by side the page opens beside the note.
 * Set INCARNAMIND_SCREENSHOTS to a folder to also keep screenshots.
 */

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);

const OTHERS = {
  en: ["Weather log", "Moon notes", "Untitled draft"],
  "zh-CN": ["天气记录", "月相笔记", "未命名草稿"],
} as const;

let dataDir: string;
let sources: string;
let binDir: string;
let scenarioDir: string;
let claudeBin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
  claudeBin = await installOwnAiDriverShim(binDir);
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

const ownAiOptions = () => ({
  ownAi: claudeBin,
  extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
});

async function screenshot(window: Page, name: string): Promise<void> {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (folder) await window.screenshot({ path: join(folder, `${name}.png`) });
}

/** A Mind "Draft" with `lines` paragraphs, then a Citation written at its end by the User's own AI. */
async function draftCiting(window: Page, lines: number): Promise<void> {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  const tidesId = await documentIdOf(window, "Tides");
  await newMind(window);
  await nameMind(window, "Draft");
  const editor = editorOf(window);
  await editor.click();
  if (lines > 0) {
    const text = Array.from({ length: lines }, (_, n) => `Paragraph ${n + 1} of the draft.`);
    await window.keyboard.type(`${text.join("\n")}\n`);
    await expect(editor.locator(":scope > p")).toHaveCount(lines + 1);
  }
  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    ...(lines > 0 ? { paragraph: "¶end+" } : {}),
    entries: [
      {
        docId: tidesId,
        quoteMatch: "Spring tides happen",
        text: "Spring tides happen at new moon and at full moon {{H}}.",
      },
    ],
  });
  await askNoteOwnAi(window, "When do spring tides happen?");
}

const editorOf = (window: Page) => window.getByTestId("mind-editor").filter({ visible: true });

for (const language of ["en", "zh-CN"] as const) {
  for (const width of [900, 1440]) {
    test(`Citation card at ${width} (${language})`, async () => {
      const { app, window } = await launchApp(dataDir, ownAiOptions());
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, width, 900);
      await draftCiting(window, 0);
      const editor = editorOf(window);
      await pointAndClick(window, editor.getByTestId("citation-chip"));
      const card = window.getByTestId("citation-card");
      await expect(card).toHaveAttribute("data-check", "found");
      await expect(card.getByTestId("citation-badge")).toHaveAttribute("aria-description", /.+/);
      expect(
        await card.locator(".citation-card-actions > button:not([data-object-menu])").count(),
      ).toBeLessThanOrEqual(2);
      await motionSettled(window);
      await test.info().attach(`citation-found-${width}-${language}`, {
        body: await window.screenshot(),
        contentType: "image/png",
      });
      await editor.evaluate((dom) => {
        const { view } = (dom as unknown as { editor: Editor }).editor;
        view.state.doc.descendants((node, pos) => {
          if (node.type.name !== "citation") return true;
          view.dispatch(
            view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, check: "not-found" }),
          );
          return false;
        });
      });
      await expect(card).toHaveAttribute("data-check", "not-found");
      expect(
        await card.locator(".citation-card-actions > button:not([data-object-menu])").count(),
      ).toBeLessThanOrEqual(2);
      await motionSettled(window);
      await test.info().attach(`citation-not-found-${width}-${language}`, {
        body: await window.screenshot(),
        contentType: "image/png",
      });
      await app.close();
    });
  }
}

async function openOthers(window: Page, names: readonly string[]): Promise<void> {
  for (const name of names) {
    await newMind(window);
    await nameMind(window, name);
  }
  await window.getByRole("tab", { name: "Draft", exact: true }).click();
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a Citation clicked at 960 × 760 shows its card over the note; its Open shows the cited page, the tabs keep their names, and the note comes back with the card open (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, ownAiOptions());
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 960, 760);
    await draftCiting(window, 0);
    await openOthers(window, OTHERS[language]);
    const editor = editorOf(window);
    await expect(editor.getByTestId("citation")).toHaveCount(1);

    await pointAndClick(window, editor.getByTestId("citation-chip"));

    await expect(window.getByTestId("tab-groups")).toHaveAttribute("data-merged", "true");
    const card = window.getByTestId("citation-card");
    await expect(card).toBeVisible();
    await expect(editor).toBeVisible();
    await expect(window.getByTestId("viewer")).toHaveCount(0);
    await expect(window.getByRole("tab")).toHaveCount(4);
    await motionSettled(window);
    await screenshot(window, `citation-room-card-${language}`);

    await pointAndClick(window, card.getByTestId("citation-open"));
    await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
    await expect(
      window.getByTestId("viewer").locator('[data-page-number="2"] [data-quote-highlight]').first(),
    ).toBeVisible();
    const widths = await window
      .getByRole("tab")
      .evaluateAll((tabs) =>
        tabs.map((tab) => [tab.getAttribute("aria-selected"), tab.getBoundingClientRect().width]),
      );
    expect(widths).toHaveLength(5);
    for (const [selected, width] of widths) {
      expect(Number(width)).toBeGreaterThanOrEqual(selected === "true" ? 132 : 100);
    }
    await screenshot(window, `citation-room-document-${language}`);

    await pointAndClick(
      window,
      window.getByRole("tab", { selected: true }).locator("..").getByTestId("tab-close"),
    );

    await expect(editor).toBeVisible();
    await expect(frontMindName(window)).toHaveText("Draft");
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-check", "found");
    await expect(card).toContainText("Tides");
    await motionSettled(window);
    await screenshot(window, `citation-room-note-${language}`);

    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await app.close();
  });
}

test("a Citation far down a long note is in view, with its card, when the note comes back from its page at 960 × 760", async () => {
  const { app, window } = await launchApp(dataDir, ownAiOptions());
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await setWindowSize(app, window, 960, 760);
  await draftCiting(window, 40);
  const editor = editorOf(window);
  const chip = editor.getByTestId("citation-chip");
  await window
    .locator(".mind-scroller:visible")
    .evaluate((scroller) => scroller.scrollTo({ top: 0 }));
  await expect(chip).not.toBeInViewport();
  await chip.scrollIntoViewIfNeeded();

  await pointAndClick(window, chip);
  const card = window.getByTestId("citation-card");
  await pointAndClick(window, card.getByTestId("citation-open"));
  await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
  await pointAndClick(
    window,
    window.getByRole("tab", { selected: true }).locator("..").getByTestId("tab-close"),
  );

  await expect(card).toBeVisible();
  await expect(chip).toBeInViewport({ ratio: 1 });
  await expect(card).toBeInViewport({ ratio: 1 });
  await screenshot(window, "citation-room-long-note");
  await app.close();
});

test("a Citation opened at 1,440 px opens its page beside the note, which stays", async () => {
  const { app, window } = await launchApp(dataDir, ownAiOptions());
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await setWindowSize(app, window, 1440, 900);
  await draftCiting(window, 0);
  const editor = editorOf(window);

  await pointAndClick(window, editor.getByTestId("citation-chip"));

  await expect(window.getByTestId("tab-groups")).not.toHaveAttribute("data-merged", "true");
  await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
  await expect(editor).toBeVisible();
  await expect(window.getByTestId("citation-card")).toBeVisible();
  await motionSettled(window);
  await screenshot(window, "citation-room-wide");
  await app.close();
});
