/**
 * Cited page pictures and picture text recognition recover without a restart in the built app:
 * 1. A cited page whose first draw fails recovers on wake (`powerMonitor` resume) and notifies the
 *    open window via `citedPage.saved`; a missing PNG on disk redraws when opened.
 * 2. Killing the text recognition utility process mid-picture restarts it once automatically so
 *    the picture's words are indexed in the same session without a restart.
 */
import { existsSync } from "node:fs";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openDatabase } from "../src/core/storage";
import { CITED_PAGE_CHANNELS } from "../src/shared/citedPage";
import { picturedFile, tableLines } from "../tests/helpers/picturedFiles";
import { tablePicture } from "../tests/helpers/tablePicture";
import { expectDocumentCount, expectDocumentStatus } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  linkFolderFromSidebar,
  newMind,
  removeDataFolder,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

const FEES = [
  ["Fee", "Amount"],
  ["Quarterly storage", "$1,240"],
  ["Crane hire", "$315"],
] as const;

let dirs: string[];
const makeDir = async () => {
  const dir = await realpath(await createDataFolder());
  dirs.push(dir);
  return dir;
};

test.beforeEach(() => {
  dirs = [];
});
test.afterEach(async () => {
  for (const dir of dirs) await removeDataFolder(dir);
});

interface PageRow {
  id: string;
  document_id: string;
  content_hash: string;
  page_from: number;
  page_to: number;
  image_type: string | null;
  tries: number;
}

const pageRows = (dataDir: string): PageRow[] => {
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    return db.all<PageRow>(
      `SELECT id, document_id, content_hash, page_from, page_to, image_type, tries
       FROM cited_pages WHERE deleted_at IS NULL`,
    );
  } finally {
    db.close();
  }
};

// protects=a cited page whose first draw fails recovers on wake without restarting, emits citedPage.saved to the renderer, and redraws if its PNG file disappears from disk; fails_when=the picture waits until restart or stays missing
test("a cited page recovers on wake after a draw failure and redraws when its PNG is removed, without a restart", async () => {
  test.setTimeout(120_000);
  const [dataDir, sources, binDir, scenarioDir] = await Promise.all([1, 2, 3, 4].map(makeDir));
  if (!dataDir || !sources || !binDir || !scenarioDir) throw new Error("no dirs");
  const claudeBin = await installOwnAiDriverShim(binDir);
  const library = join(sources, "Library");
  await mkdir(library, { recursive: true });
  await writeFile(
    join(library, "Tide Notes.md"),
    "# Tides\n\nSpring tides happen at new moon and at full moon.\n",
  );

  const { app, window } = await launchApp(dataDir, {
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    // Make the first cited-page capture fail once, simulating a transient obstacle (e.g. sleep).
    await app.evaluate(
      ({ ipcMain }, channels) => {
        let failedOnce = false;
        const on = ipcMain.on.bind(ipcMain);
        let failListener: ((event: Electron.IpcMainEvent, reason: unknown) => void) | null = null;
        ipcMain.on = (channel, listener) => {
          if (channel === channels.failed) {
            failListener = listener;
            return on(channel, listener);
          }
          if (channel === channels.drawn) {
            return on(channel, (event, layout) => {
              if (!failedOnce) {
                failedOnce = true;
                failListener?.(event, "Simulated transient draw failure");
                return;
              }
              listener(event, layout);
            });
          }
          return on(channel, listener);
        };
      },
      { drawn: CITED_PAGE_CHANNELS.drawn, failed: CITED_PAGE_CHANNELS.failed },
    );

    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await linkFolderFromSidebar(app, window, library);
    await expectDocumentCount(window, 1);
    await expectDocumentStatus(window, undefined, "ready", { timeout: 30_000 });
    const docId = await documentIdOf(window, "Tide Notes");

    await window.evaluate(() => {
      const saved: unknown[] = [];
      (globalThis as { __savedPages?: unknown[] }).__savedPages = saved;
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      core.on("citedPage.saved", (event) => saved.push(event));
    });

    await newMind(window);
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "note",
      entries: [{ docId, quoteMatch: "Spring tides", text: "Spring tides note {{H}}." }],
    });
    await askNoteOwnAi(window, "When are spring tides?");

    await expect
      .poll(() => pageRows(dataDir).map(({ tries, image_type }) => ({ tries, image_type })), {
        timeout: 30_000,
      })
      .toEqual([{ tries: 1, image_type: null }]);

    // Wake from sleep without restarting: the page must draw and notify the open window.
    await app.evaluate(({ powerMonitor }) => {
      powerMonitor.emit("resume");
    });
    await expect
      .poll(() => pageRows(dataDir)[0]?.image_type ?? null, { timeout: 30_000 })
      .toBe("image/png");
    const savedRow = pageRows(dataDir)[0];
    if (!savedRow) throw new Error("missing saved page row");
    const pngPath = join(dataDir, "Cited pages", `${savedRow.id}.png`);
    expect(existsSync(pngPath)).toBe(true);
    await expect
      .poll(() =>
        window.evaluate(
          () => ((globalThis as { __savedPages?: unknown[] }).__savedPages ?? []).length,
        ),
      )
      .toBe(1);

    // Remove the PNG from disk and ask for it via the window bridge: it must redraw without restart.
    await rm(pngPath);
    expect(existsSync(pngPath)).toBe(false);
    const firstRead = await window.evaluate(async (row) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return core.readCitedPage({
        documentId: row.document_id,
        contentHash: row.content_hash,
        pageFrom: row.page_from,
        pageTo: row.page_to,
        location: { kind: "section", heading: "Tides" },
      });
    }, savedRow);
    expect(firstRead).toBeNull();
    await expect
      .poll(
        () =>
          window.evaluate(
            () => ((globalThis as { __savedPages?: unknown[] }).__savedPages ?? []).length,
          ),
        { timeout: 30_000 },
      )
      .toBe(2);
    expect(existsSync(pngPath)).toBe(true);
  } finally {
    await app.close();
  }
});

// protects=killing the text recognition utility process mid-picture restarts it once and indexes the picture words in the same session without a restart; fails_when=the crash is swallowed and the Document is marked done with missing words
test("killing the text recognition process mid-picture still indexes the picture words without a restart", async () => {
  test.setTimeout(120_000);
  const [dataDir, home, sources] = await Promise.all([1, 2, 3].map(makeDir));
  if (!dataDir || !home || !sources) throw new Error("no dirs");
  const script = join(home, "scans.json");
  const lines = tableLines(FEES);
  await writeFile(script, JSON.stringify({ pages: { "1": { lines }, "2": { lines } } }));
  const files = await Promise.all(
    [1, 2, 3].map(async (n) => {
      const file = join(sources, `Harbour fees ${n}.pptx`);
      await writeFile(
        file,
        picturedFile(
          "pptx",
          [`Harbour office schedule ${n}.`, `The fees for part ${n} are in the table below.`],
          { drawn: (type) => tablePicture(FEES, type) },
        ),
      );
      return file;
    }),
  );

  const { app, window } = await launchApp(dataDir, { home, scans: script });
  try {
    await dismissChatSetup(window);
    await addDocuments(window, files);

    // Wait for the text recognition utility process to spawn, let load() finish, then kill it mid-picture.
    let killedPid: number | null = null;
    await expect
      .poll(
        async () => {
          const pid = await app.evaluate(({ app: electronApp }) => {
            const proc = electronApp
              .getAppMetrics()
              .find(
                (each) =>
                  each.name === "IncarnaMind text recognition" ||
                  each.serviceName === "IncarnaMind text recognition",
              );
            return proc?.pid ?? null;
          });
          if (pid === null) return null;
          await new Promise((resolve) => setTimeout(resolve, 100));
          const killed = await app.evaluate((_, targetPid) => {
            try {
              process.kill(targetPid, "SIGKILL");
              return true;
            } catch {
              return false;
            }
          }, pid);
          if (!killed) return null;
          killedPid = pid;
          return killedPid;
        },
        { timeout: 30_000, intervals: [25, 50, 100] },
      )
      .not.toBeNull();

    // Without restarting the app, the engine must restart on a new PID and index every file's picture words.
    for (const n of [1, 2, 3]) {
      await expectDocumentStatus(window, `Harbour fees ${n}`, "ready", { timeout: 30_000 });
      const docId = await documentIdOf(window, `Harbour fees ${n}`);
      await expect
        .poll(
          () =>
            window.evaluate(async (id) => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              const read = await core.readScannedText(id);
              return read.pages.map(({ text }) => text).join("\n");
            }, docId),
          { timeout: 30_000 },
        )
        .toContain("Quarterly storage");
    }

    const restartedPid = await app.evaluate(({ app: electronApp }) => {
      const proc = electronApp
        .getAppMetrics()
        .find(
          (each) =>
            each.name === "IncarnaMind text recognition" ||
            each.serviceName === "IncarnaMind text recognition",
        );
      return proc?.pid ?? null;
    });
    expect(restartedPid).not.toBeNull();
    expect(restartedPid).not.toBe(killedPid);
  } finally {
    await app.close();
  }
});
