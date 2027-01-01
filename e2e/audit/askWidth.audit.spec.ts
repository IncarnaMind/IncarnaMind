import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { docxOf } from "../../tests/helpers/office";
import { openAll, openFromAllByKey, searchAll } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  openDocumentAt,
  removeDataFolder,
  writeNote,
} from "../app";
import { installProgram, programAt } from "../program";

async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

for (const scale of [1.25, 1.5]) {
  for (const level of [0, 1, 2]) {
    test(`ask width sweep scale ${scale} level ${level}`, async () => {
      test.setTimeout(300_000);
      const folders = await Promise.all(Array.from({ length: 4 }, () => createDataFolder()));
      const [data = "", home = "", bin = "", files = ""] = folders;
      await installProgram(
        programAt(bin, "claude"),
        join(process.cwd(), "e2e/fixtures/fakeClaudeCode.mjs"),
      );
      const word = join(files, "Harbour Word.docx");
      await writeFile(word, docxOf([{ text: "The harbour carried 412 passengers in June." }]));
      await writeFile(join(bin, "mode"), "ask-twenty");
      const { app, window } = await launchApp(data, {
        keepWindow: true,
        home,
        ownAi: programAt(bin, "claude"),
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
        switches: [`--force-device-scale-factor=${scale}`],
      });
      try {
        const initial = await app.browserWindow(window);
        await initial.evaluate((win) => win.setContentSize(1800, 800));
        await expect
          .poll(async () => {
            const size = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }));
            return Math.max(Math.abs(size.width - 1800), Math.abs(size.height - 800));
          })
          .toBeLessThanOrEqual(2);
        await dismissChatSetup(window);
        await acceptPlainTextKeys(window);
        await addDocuments(window, [word]);
        const folderId = await window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
          await core.setAgentsEnabled(true);
          await core.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [folder.id],
            propose: true,
          });
          return folder.id;
        });
        const note = await writeNote(
          window,
          "Ferry plans",
          [{ text: "The ferry is late most days." }],
          { folderId },
        );
        await openAll(window);
        await searchAll(window, "Ferry plans");
        await openFromAllByKey(window, `mind:${note}`);
        await openDocumentAt(window, { documentId: await documentIdOf(window, "Harbour Word") });
        await openFromAllByKey(window, `mind:${note}`);
        const group = window.locator('[data-testid="tab-group"][data-focused]');
        const card = window.getByTestId("own-ask-card").filter({ visible: true });
        const ask = async () => {
          await group.getByTestId("note-ask-input").click();
          await window.keyboard.type("Check the ferry plans");
          await window.keyboard.press("Enter");
          await card.waitFor({ state: "visible", timeout: 30_000 });
        };
        await ask();
        await card.getByTestId("own-ask-deny").click();
        await card.waitFor({ state: "hidden" });
        await ask();
        const browserWindow = await app.browserWindow(window);
        const id = await browserWindow.evaluate((win) => win.id);
        await app.evaluate(
          ({ BrowserWindow, Menu }, { windowId, level }) => {
            const win = BrowserWindow.fromId(windowId);
            const increase = Menu.getApplicationMenu()?.getMenuItemById("view.zoomIn");
            if (!win || !increase) throw new Error("The app's zoom menu is unavailable.");
            for (let step = 0; step < level * 2; step++)
              increase.click(undefined, win, win.webContents);
          },
          { windowId: id, level },
        );
        const setup = await within(
          window.evaluate(async () => {
            await new Promise<void>((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            );
            const groups = [...document.querySelectorAll<HTMLElement>('[data-testid="tab-group"]')];
            const group = groups.find((each) => each.hasAttribute("data-focused"));
            const divider = document.querySelector<HTMLElement>('[data-testid="group-divider"]');
            if (!group || !divider || groups.length !== 2)
              throw new Error("The two panes are not visible.");
            const rect = divider.getBoundingClientRect();
            const originalElement = Element.prototype.getBoundingClientRect;
            const originalRange = Range.prototype.getClientRects;
            let count = 0;
            Element.prototype.getBoundingClientRect = function () {
              count++;
              return originalElement.call(this);
            };
            Range.prototype.getClientRects = function () {
              count++;
              return originalRange.call(this);
            };
            (
              globalThis as typeof globalThis & { askMeasurementCount: () => number }
            ).askMeasurementCount = () => count;
            return {
              x: rect.x + rect.width / 2,
              y: rect.y + rect.height / 2,
              width: group.getBoundingClientRect().width,
            };
          }),
          8_000,
        );
        expect(setup, "The window stopped responding before the width sweep.").not.toBeNull();
        if (!setup) return;
        await window.mouse.move(setup.x, setup.y);
        await window.mouse.down();
        let previous = 0;
        let maxMeasurements = 0;
        for (let width = 306; width <= 700; width++) {
          const moved = await within(
            window.mouse.move(setup.x + setup.width - width, setup.y).then(() => true),
            8_000,
          );
          expect(moved, `The window stopped answering at ${width} CSS pixels.`).toBe(true);
          const sample = await within(
            window.evaluate(async () => {
              await new Promise<void>((done) =>
                requestAnimationFrame(() => requestAnimationFrame(() => done())),
              );
              const group = document.querySelector<HTMLElement>(
                '[data-testid="tab-group"][data-focused]',
              );
              return {
                width: group?.getBoundingClientRect().width ?? 0,
                count: (
                  globalThis as typeof globalThis & { askMeasurementCount: () => number }
                ).askMeasurementCount(),
              };
            }),
            8_000,
          );
          expect(sample, `The window stopped answering at ${width} CSS pixels.`).not.toBeNull();
          if (!sample) return;
          expect(
            Math.abs(sample.width - width),
            `The split did not reach ${width} CSS pixels.`,
          ).toBeLessThanOrEqual(2);
          const measurements = sample.count - previous;
          previous = sample.count;
          if (width > 306) {
            maxMeasurements = Math.max(maxMeasurements, measurements);
            expect(
              measurements,
              `Too many layout measurements after moving to ${width} CSS pixels.`,
            ).toBeLessThan(10_000);
          }
        }
        await window.mouse.up();
        console.log(`ASK_WIDTH_SWEEP ${JSON.stringify({ scale, level, maxMeasurements })}`);
      } finally {
        await within(app.close(), 5_000);
        await Promise.all(folders.map(removeDataFolder));
      }
    });
  }
}
