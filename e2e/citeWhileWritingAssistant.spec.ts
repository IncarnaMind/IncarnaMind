import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  saveProvider,
  setWindowSize,
  useLocalChatModel,
} from "./app";

/**
 * Assistant-panel-only assertions split from `e2e/citeWhileWriting.spec.ts` (#4256, List 2):
 * the old composer's "@" picker offering Folders & Tags, "/" offering Compare Documents… when
 * a built-in model is set up, and setting/clearing the Mind's Search scope through the old
 * composer's "@" chip.
 */
const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Tide tables", "Harbours publish the times of high water every year."] },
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

test('the assistant composer "@" picker offers Folders and Tags', async () => {
  await writeFile(
    join(sources, "Harbour times.txt"),
    "Harbours publish the times of high water.\n",
  );
  const { app, window } = await launchApp(dataDir, { assistantPanel: true });
  try {
    await dismissChatSetup(window);
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
    await setWindowSize(app, window, 1600, 760);
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.createLibraryGroup({ name: "Thesis", description: "" });
      await bridge.createTag({ name: "Review" });
    });
    await addDocuments(window, [join(sources, "Harbour times.txt")]);
    await newMind(window);
    await pointAndClick(window, window.getByTestId("mind-editor"));

    await window.keyboard.press("ControlOrMeta+j");
    await window.keyboard.type("@");
    const all = window.getByTestId("scope-picker");
    await expect(all).toBeVisible();
    expect(await all.locator('[data-kind="folder"]').count()).toBeGreaterThan(0);
    expect(await all.locator('[data-kind="tag"]').count()).toBeGreaterThan(0);
    await window.keyboard.press("Escape");
    await expect(all).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('"/document" lists Compare Documents… after Link a Document when a built-in model is set up', async () => {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir, { assistantPanel: true });
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1600, 760);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await newMind(window);
    await pointAndClick(window, window.getByTestId("mind-editor"));
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });

    await window.keyboard.type("/document");
    await expect(window.getByTestId("slash-item-link-document")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(window.getByTestId("slash-item-compare")).toHaveAttribute(
      "aria-selected",
      "false",
    );
    await window.keyboard.press("Escape");
  } finally {
    await app.close();
  }
});

test("the assistant composer sets and removes the Mind's Search scope for Cite…", async () => {
  await writeFile(
    join(sources, "Harbour times.txt"),
    "Harbours publish the times of high water.\n",
  );
  await writeFile(
    join(sources, "Seabirds.txt"),
    "Penguins nest on the harbour cliffs every spring.\n",
  );
  const { app, window } = await launchApp(dataDir, { assistantPanel: true });
  await useLocalChatModel(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1600, 760);
    await addDocuments(window, [join(sources, "Harbour times.txt"), join(sources, "Seabirds.txt")]);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await pointAndClick(window, editor);

    await window.keyboard.press("ControlOrMeta+j");
    await window.keyboard.type("@Seabirds");
    await expect(window.getByTestId("scope-picker")).toBeVisible();
    await window.keyboard.press("Enter");
    const composer = window.getByTestId("composer");
    await expect(composer.getByTestId("scope-chip")).toHaveText("Seabirds");
    await window.keyboard.press("Escape");

    await pointAndClick(window, editor);
    await window.keyboard.type("Harbours publish the times of high water. /");
    await window.getByTestId("slash-item-cite").click();
    const search = window.getByTestId("cite-search");
    await expect(search.getByTestId("cite-scope")).toHaveText("Searches Seabirds");
    await expect(search.getByTestId("cite-nothing")).toHaveText(
      "Nothing close. Try other words, or remove the scope.",
    );
    await window.keyboard.press("Escape");
    await expect(search).toHaveCount(0);
    for (let key = 0; key < 2; key++) await window.keyboard.press("Backspace");

    await window.keyboard.press("ControlOrMeta+j");
    await pointAndClick(window, composer.getByTestId("scope-chip-remove"));
    await expect(composer.getByTestId("composer-scope-all")).toContainText("All Documents");
    await window.keyboard.press("Escape");
    await pointAndClick(window, editor.locator(":scope > p").first());
    await window.keyboard.press("End");
    await window.keyboard.type(" /");
    await window.getByTestId("slash-item-cite").click();
    const widened = window.getByTestId("cite-search");
    await expect(widened.getByTestId("cite-scope")).toHaveText("Searches All Documents");
    await expect(widened.getByTestId("cite-result").first()).toContainText("Harbours publish");
  } finally {
    await app.close();
  }
});
