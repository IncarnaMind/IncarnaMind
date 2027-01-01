import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { buildPdf } from "../../tests/helpers/pdf";
import { openAll, openFromAllByKey, searchAll } from "../all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  openDocumentAt,
  removeDataFolder,
  writeNote,
} from "../app";

for (const motion of ["on", "off"] as const) {
  for (const level of [3, 4]) {
    test(`PDF split settles at zoom ${level} with motion ${motion}`, async () => {
      test.setTimeout(120_000);
      const data = await createDataFolder();
      const files = await createDataFolder();
      const pdf = join(files, "Harbour.pdf");
      await writeFile(pdf, buildPdf([{ lines: ["The harbour carried 412 passengers in June."] }]));
      const { app, window } = await launchApp(data, { keepWindow: true });
      try {
        const native = await app.browserWindow(window);
        await native.evaluate((win) => win.setContentSize(1280, 800));
        await dismissChatSetup(window);
        await window.evaluate(async (value) => {
          await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
            device: { motion: value },
          });
        }, motion);
        await expect(window.locator("html")).toHaveAttribute("data-motion", motion);
        const note = await writeNote(window, "Harbour notes", [{ text: "Ferry plans." }]);
        await openAll(window);
        await searchAll(window, "Harbour notes");
        await openFromAllByKey(window, `mind:${note}`);
        await addDocuments(window, [pdf]);
        await openDocumentAt(window, { documentId: await documentIdOf(window, "Harbour") });
        await expect(window.getByTestId("viewer")).toBeVisible();
        await window.getByTestId("viewer").locator('[data-drawn="true"]').first().waitFor();
        const id = await native.evaluate((win) => win.id);
        const zoom = async (steps: number) =>
          app.evaluate(
            ({ BrowserWindow, Menu }, value) => {
              const win = BrowserWindow.fromId(value.id);
              const item = Menu.getApplicationMenu()?.getMenuItemById("view.zoomIn");
              if (!win || !item) throw new Error("The app's zoom menu is unavailable.");
              for (let step = 0; step < value.steps; step++)
                item.click(undefined, win, win.webContents);
            },
            { id, steps },
          );
        await zoom(2);
        await expect(window.getByTestId("tab-group")).toHaveCount(2);
        await zoom((level - 1) * 2);
        await expect
          .poll(
            () =>
              window.evaluate(async () => {
                const rectangles = () =>
                  [
                    ...document.querySelectorAll<HTMLElement>(
                      '[data-testid="sidebar-panel"], [data-testid="tab-group"]',
                    ),
                  ].map((element) => {
                    const r = element.getBoundingClientRect();
                    return [r.x, r.y, r.width, r.height];
                  });
                await new Promise<void>((done) => requestAnimationFrame(() => done()));
                const before = rectangles();
                await new Promise<void>((done) => requestAnimationFrame(() => done()));
                const after = rectangles();
                return (
                  document
                    .getAnimations()
                    .every((animation) => animation.playState !== "running") &&
                  JSON.stringify(before) === JSON.stringify(after)
                );
              }),
            { timeout: 20_000 },
          )
          .toBe(true);
        await window.waitForTimeout(500);
        const result = await window.evaluate(() => {
          const sidebar = document.querySelector<HTMLElement>('[data-testid="sidebar-panel"]');
          const group = document.querySelector<HTMLElement>('[data-testid="tab-group"]');
          if (!sidebar || !group) throw new Error("The sidebar or tab group is missing.");
          const scroll = [];
          for (let node: HTMLElement | null = group; node; node = node.parentElement) {
            scroll.push({
              tag: node.tagName,
              testId: node.dataset.testid ?? "",
              left: node.scrollLeft,
            });
          }
          return {
            sidebarLeft: sidebar.getBoundingClientRect().left,
            documentScroll: document.scrollingElement?.scrollLeft ?? 0,
            ancestors: scroll,
            groupRight: group.getBoundingClientRect().right,
            windowWidth: innerWidth,
          };
        });
        const picture = await native.evaluate(async (win) => [
          ...(await win.webContents.capturePage()).toPNG(),
        ]);
        await writeFile(
          test.info().outputPath(`level-${level}-motion-${motion}.png`),
          Buffer.from(picture),
        );
        await writeFile(
          test.info().outputPath(`level-${level}-motion-${motion}.json`),
          JSON.stringify(result, null, 2),
        );
        console.log(`ZOOM_SLIDE ${JSON.stringify({ level, motion, ...result })}`);
        expect(
          Math.abs(result.sidebarLeft),
          "The sidebar moves past the window's left edge.",
        ).toBeLessThan(0.1);
        expect(result.documentScroll).toBe(0);
        expect(result.ancestors.map((ancestor) => ancestor.left)).toEqual(
          result.ancestors.map(() => 0),
        );
      } finally {
        await app.close();
        await Promise.all([removeDataFolder(data), removeDataFolder(files)]);
      }
    });
  }
}
