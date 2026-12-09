import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  addToNote,
  askInAssistant,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  placeAssistant,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  useLocalChatModel,
} from "./app";

/*
 * Assistant-panel-only tests split from `e2e/citationRoom.spec.ts` (#4256, List 2):
 * clicking a Citation in the Note with the old assistant panel docked right, bottom, or floating
 * at 1,100 × 760, and clicking a Citation inside an Answer in the right-docked assistant panel.
 */

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

async function screenshot(window: Page, name: string): Promise<void> {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (folder) await window.screenshot({ path: join(folder, `${name}.png`) });
}

async function draftCiting(window: Page, lines: number): Promise<void> {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await newMind(window);
  await nameMind(window, "Draft");
  await window.getByTestId("mind-editor").click();
  if (lines > 0) {
    const text = Array.from({ length: lines }, (_, n) => `Paragraph ${n + 1} of the draft.`);
    await window.keyboard.type(`${text.join("\n")}\n`);
  }
  await addToNote(window, await askInAssistant(window, "When do spring tides happen?"));
}

const editorOf = (window: Page) => window.getByTestId("mind-editor").filter({ visible: true });

for (const dock of ["right", "bottom", "float"] as const) {
  for (const language of ["en", "zh-CN"] as const) {
    test(`at 1,100 × 760 with the assistant ${dock === "float" ? "floating" : `docked ${dock}`}, a click on a Citation in the note shows its card and the note stays in view (${language})`, async () => {
      const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
      await dismissChatSetup(window);
      await useLocalChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1100, 760);
      await draftCiting(window, 3);
      await placeAssistant(window, { dock, folded: false });
      await motionSettled(window);
      const editor = editorOf(window);
      const chip = editor.getByTestId("citation-chip");

      await pointAndClick(window, chip);

      const card = window.getByTestId("citation-card");
      await expect(card).toBeVisible();
      await expect(card).toHaveAttribute("data-check", "found");
      await expect(card).toContainText("Tides");
      await expect(editor).toBeVisible();
      await expect(chip).toBeInViewport({ ratio: 1 });
      await expect(card).toBeInViewport({ ratio: 1 });
      await expect(window.getByTestId("assistant")).toBeVisible();
      await motionSettled(window);
      await screenshot(window, `citation-room-${dock}-${language}`);
      await app.close();
    });
  }
}

test("at 1,100 × 760 with the assistant docked right, a Citation in an Answer shows its card in the panel, and the note stays", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await setWindowSize(app, window, 1100, 760);
  await draftCiting(window, 3);
  await placeAssistant(window, { dock: "right", folded: false });
  await motionSettled(window);
  await expect(window.getByTestId("tab-groups")).toHaveAttribute("data-merged", "true");
  const answer = window.getByTestId("assistant").getByTestId("citation-chip").last();

  await pointAndClick(window, answer);

  const card = window.getByTestId("citation-card");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Tides");
  await expect(card).toBeInViewport({ ratio: 1 });
  await expect(editorOf(window)).toBeVisible();
  await expect(window.getByTestId("viewer")).toHaveCount(0);

  // Its Open brings the page.
  await pointAndClick(window, card.getByTestId("citation-open"));
  await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
  await app.close();
});
