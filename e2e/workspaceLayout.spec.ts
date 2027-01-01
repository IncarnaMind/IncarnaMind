import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { allItem, openAll, openFromAll, searchAll, showAllAs } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openExportOptions,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

async function centre(control: Locator) {
  return control.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return (box.top + box.bottom) / 2;
  });
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=Search fits beside the filters at the minimum window, choosing a long match keeps the same words visible and export arrows line up with their fields; fails_when=opening Search breaks the toolbar into two rows, the Return hint pushes the name aside or an arrow drifts below its centre.
  test(`All, Search and Export keep their controls aligned (${language})`, async () => {
    const dataDir = await createDataFolder();
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 900, 560);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const key = language === "en" ? "Harbour" : "海港";
      const name =
        key +
        (language === "en"
          ? " renewal timeline and outstanding survey costs"
          : "更新项目时间表及成本变化情况"
        ).repeat(4);
      await (await coreOf(window)).evaluate(
        async (core, { key, name }) => {
          await core.createMind({ title: key, headed: true });
          await core.createMind({ title: name, headed: true });
        },
        { key, name },
      );
      const all = await openAll(window);
      await searchAll(window, key);
      const input = all.getByTestId("all-search");
      await expect(input).toBeVisible();
      expect
        .soft(
          Math.abs((await centre(input)) - (await centre(all.getByTestId("all-filter").first()))),
        )
        .toBeLessThan(4);
      await window.getByTestId("sidebar-search").click();
      const search = window.getByTestId("palette-search");
      await search.fill(key);
      // The Notes' names come first; the words in the Notes, found a moment later, hold them again.
      const hits = window.locator('[data-testid="palette-item"][data-key^="mind:"]');
      await expect(hits).toHaveCount(2);
      const long = hits.filter({ hasText: name });
      const title = long.getByTitle(name, { exact: true });
      const initial = await title.evaluate((el) => el.clientWidth);
      const selected = await long.getAttribute("aria-selected");
      await search.press("ArrowDown");
      await expect(long).toHaveAttribute("aria-selected", selected === "true" ? "false" : "true");
      expect.soft(await title.evaluate((el) => el.clientWidth)).toBe(initial);
      await search.press("Escape");
      await openFromAll(window, key);
      await openExportOptions(window);
      const select = window.getByTestId("export-format");
      await expect(select).toBeVisible();
      const arrow = select.locator("..").locator(":scope > svg");
      expect(Math.abs((await centre(select)) - (await centre(arrow)))).toBeLessThan(1);
    } finally {
      await app.close();
      await removeDataFolder(dataDir);
    }
  });
}

// protects=an imported Document shows its first words in the grid as soon as reading finishes, without reopening All; fails_when=an early empty read sticks to the file's version.
test("new Documents show their first words without reopening All", async () => {
  const dataDir = await createDataFolder();
  const files = await createDataFolder();
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 760);
    await dismissChatSetup(window);
    await (await coreOf(window)).evaluate((core) =>
      core.createMind({ title: "Review", headed: true }),
    );
    await openAll(window);
    await showAllAs(window, "grid");
    const path = join(files, "Dock plan.md");
    const words = "Repairs start on Monday.";
    await writeFile(path, `# Dock plan\n\n${words}\n`);
    await addDocuments(window, [path]);
    await expect(allItem(window, "Dock plan")).toContainText(words);
    await showAllAs(window, "list");
    await showAllAs(window, "grid");
    await expect(allItem(window, "Dock plan")).toContainText(words);
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(files);
  }
});
