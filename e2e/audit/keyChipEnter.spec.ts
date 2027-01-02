import { realpath } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { openFromAllByKey } from "../all";
import { createDataFolder, dismissChatSetup, frontMind, launchApp, removeDataFolder } from "../app";
import { readContent, seedKeyNote } from "./editorKeyHelpers";

test("Enter on inline pieces records where focus goes", async ({
  browserName: _browserName,
}, info) => {
  test.setTimeout(180_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  const rows: unknown[] = [];
  try {
    await dismissChatSetup(window);
    const id = await seedKeyNote(window, sources);
    for (const place of [
      { name: "Document chip", paragraph: "chip", prefix: "Document " },
      { name: "Citation", paragraph: "cited", prefix: "" },
      { name: "footnote", paragraph: "footnote", prefix: "Footnote before" },
      { name: "calculated figure", paragraph: "figure", prefix: "Figure " },
    ]) {
      await openFromAllByKey(window, `mind:${id}`);
      const editor = frontMind(window).getByTestId("mind-editor");
      const line = editor.locator(`p[data-id="${place.paragraph}"]`);
      await line.click();
      await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
      for (let i = 0; i < place.prefix.length; i++) await window.keyboard.press("ArrowRight");
      await window.keyboard.press("ArrowRight");
      await window.waitForTimeout(300);
      const selection = await editor.evaluate((dom) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        return note.state.selection.toJSON();
      });
      const before = await readContent(window, id);
      await window.keyboard.press("Enter");
      await window.waitForTimeout(500);
      const focus = await window.evaluate(() => {
        const active = document.activeElement;
        return {
          tag: active?.tagName,
          testId: active?.getAttribute("data-testid"),
          role: active?.getAttribute("role"),
          label: active?.getAttribute("aria-label"),
          parentTestId: active?.closest("[data-testid]")?.getAttribute("data-testid"),
          text: active?.textContent?.slice(0, 120),
          citationCard: !!document.querySelector('[data-testid="citation-card"]'),
        };
      });
      rows.push({
        place: place.name,
        selection,
        focus,
        before,
        after: await readContent(window, id),
      });
      await window.keyboard.press("Escape");
    }
    expect(rows).toHaveLength(4);
  } finally {
    await info.attach("chip-enter-focus", {
      body: JSON.stringify(rows),
      contentType: "application/json",
    });
    await app.close();
    for (const folder of [data, home, sources]) await removeDataFolder(folder);
  }
});
