import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { documentInAll, openAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  removeDataFolder,
  saveProvider,
  setWindowSize,
  splitFromTabMenu,
} from "./app";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("a Document dragged from All onto the composer beside it joins the Question's scope, once", async () => {
  const sources = await realpath(await createDataFolder());
  try {
    await writeFile(join(sources, "Tides.txt"), "Spring tides happen at new moon.");
    await writeFile(join(sources, "Moons.txt"), "The Moon orbits the Earth.");
    const { app, window } = await launchApp(dataDir, { assistantPanel: true });
    await dismissChatSetup(window);
    // With no model and no AI there is no composer to drop on (#3767).
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
    await setWindowSize(app, window, 1280, 760);
    await addDocuments(window, [join(sources, "Tides.txt"), join(sources, "Moons.txt")]);
    await newMind(window);
    // All beside the Note, as a split puts it: the Note on the left, All on the right.
    await splitFromTabMenu(window);
    await openAll(window);
    const composer = window.getByTestId("composer").filter({ visible: true });
    const chips = composer.getByTestId("scope-chip");
    const before = await chips.count();
    const row = documentInAll(window, "Tides").getByTestId("all-open");
    const drag = async (lights: boolean) => {
      const from = await row.boundingBox();
      const to = await composer.boundingBox();
      if (!from || !to) throw new Error("Not laid out.");
      await window.mouse.move(from.x + 20, from.y + from.height / 2, { steps: 6 });
      await window.mouse.down();
      // A few pixels first, so the browser starts the drag, then across to the composer.
      await window.mouse.move(from.x + 30, from.y + from.height / 2 + 6, { steps: 3 });
      await window.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 20 });
      await window.mouse.move(to.x + to.width / 2 + 4, to.y + to.height / 2 + 2, { steps: 3 });
      // The composer shows it takes it while the Document is over it, and never when it would add nothing.
      if (lights) await expect(composer).toHaveAttribute("data-dropping", "true");
      else await expect(composer).not.toHaveAttribute("data-dropping", "true");
      await window.mouse.up();
      await expect(composer).not.toHaveAttribute("data-dropping", "true");
    };
    await drag(true);
    await expect(chips).toHaveCount(before + 1);
    await expect(chips.filter({ hasText: "Tides" })).toHaveCount(1);
    // The same Document again: already in the scope, so the composer doesn't light, and nothing is added.
    await drag(false);
    await expect(chips).toHaveCount(before + 1);
  } finally {
    await removeDataFolder(sources);
  }
});
