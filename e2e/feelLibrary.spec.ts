import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { allPage, documentInAll, documentsInAll, openFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  mindWrittenBefore,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  useOutputLocation,
} from "./app";
import { endFeel, startFeel } from "./feel";

let dataDir: string;
let sources: string;
let out: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  out = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(out);
});

const COUNT = 2000;

async function profileScroll(window: Page, scroll: () => Promise<void>): Promise<void> {
  if (process.env.INCARNAMIND_PROFILE_LIBRARY_SCROLL !== "1") return scroll();
  const session = await window.context().newCDPSession(window);
  try {
    await session.send("Profiler.enable");
    await session.send("Profiler.start");
    try {
      await scroll();
    } finally {
      const { profile } = await session.send("Profiler.stop");
      await test.info().attach("library-scroll-down.cpuprofile", {
        body: Buffer.from(JSON.stringify(profile)),
        contentType: "application/json",
      });
    }
  } finally {
    await session.detach();
  }
}

test("scrolling the Library with 2,000 Documents", async () => {
  test.setTimeout(300_000);
  const folder = join(sources, "Archive");
  await mkdir(folder);
  const paths = await Promise.all(
    Array.from({ length: COUNT }, async (_, index) => {
      const path = join(folder, `Report ${String(index + 1).padStart(4, "0")}.txt`);
      await writeFile(path, `Report ${index + 1}. The harbour handled ${index * 7} tonnes.\n`);
      return path;
    }),
  );
  const run = await startFeel(dataDir, "library-2000");
  const { app, window, feel } = run;
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await feel.step("add 2,000 Documents", async () => {
    await window.evaluate(async (files) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.addDocuments(files);
    }, paths);
    await expect
      .poll(
        () =>
          window.evaluate(
            async () =>
              (
                await (
                  globalThis as unknown as { incarnamind: CoreBridge }
                ).incarnamind.listDocuments()
              ).filter((each) => each.status === "ready").length,
          ),
        { timeout: 240_000 },
      )
      .toBe(COUNT);
  });

  const library = allPage(window);
  await feel.step("open All", async () => {
    await pointAndClick(window, window.getByTestId("sidebar-all"));
    await expect(documentsInAll(window).first()).toBeVisible();
  });
  const firstName =
    (await documentsInAll(window).first().getByTestId("all-open").textContent()) ?? "";
  const firstRow = documentInAll(window, firstName).first();
  await profileScroll(window, () =>
    feel.step("scroll down", async () => {
      const box = await library.boundingBox();
      if (!box) throw new Error("All isn't showing.");
      await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let turn = 0; turn < 30; turn++) await window.mouse.wheel(0, 1200);
      await expect(firstRow).not.toBeInViewport();
    }),
  );
  await feel.step("scroll back up", async () => {
    for (let turn = 0; turn < 30; turn++) await window.mouse.wheel(0, -1200);
    await expect(firstRow).toBeInViewport();
  });

  await endFeel(run);
});

test("Export as Word", async () => {
  const run = await startFeel(dataDir, "export");
  const { app, window, feel } = run;
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useOutputLocation(window, out);
  await mindWrittenBefore(window, "Harbour log", [
    { heading: "Arrivals" },
    { note: "Three ships came in on Monday, and two left on Tuesday." },
  ]);
  await openFromAll(window, "Harbour log", false);
  await expect(window.locator('[data-testid="mind-editor"]:visible')).toContainText("Three ships");

  await feel.step("export as Word", async () => {
    await exportFromMenu(window, "docx");
    await expect(window.getByTestId("export-result").getByTestId("export-done")).toContainText(
      "Saved “Harbour log.docx”",
      { timeout: 30_000 },
    );
  });
  await feel.expectFocus("export as Word", window.getByTestId("export-mind"));

  await endFeel(run);
});
