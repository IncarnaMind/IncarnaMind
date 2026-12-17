import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, test } from "@playwright/test";
import { coreOf, createDataFolder, dismissChatSetup, launchApp, removeDataFolder } from "./app";

/*
 * A quit has a limit of its own on the folder-watch worker (#4407). On macOS closing a folder watch
 * waits on `fseventsd`, and the process can't exit before it. A named pipe nobody writes to stands
 * in for a busy daemon: the quit ends within about three seconds, the next start says nothing
 * about an unexpected end, and a change the watch held is read again then.
 */

test.skip(process.platform !== "darwin", "Only macOS waits on its folder watch to quit.");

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

const logOf = () => readFile(join(dataDir, "logs", "incarnamind.log"), "utf8");
const lastRunOf = async () => (await logOf()).split(/^(?=.* app\.start )/m).at(-1) ?? "";

/** Chooses Quit in the app's menu and the time until the app has closed, in ms. */
async function quitTimed(app: ElectronApplication): Promise<number> {
  const closed = new Promise<void>((resolve) => app.once("close", () => resolve()));
  const started = performance.now();
  await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById("app.quit");
    if (!item) throw new Error("The menu has no Quit.");
    item.click({ triggeredByAccelerator: false });
  });
  await closed;
  return performance.now() - started;
}

const documentNames = async (window: Parameters<typeof coreOf>[0]) =>
  (await (await coreOf(window)).evaluate((core) => core.listDocuments()))
    .map((each) => each.name)
    .sort();

test("a watch worker stuck closing: the quit ends within three seconds, the next start is clean and reads the change", async () => {
  const folder = join(await realpath(sources), "Notes");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "First.txt"), "First notes.\n");
  const pipe = join(await realpath(sources), "stall");
  execFileSync("mkfifo", [pipe]);

  const stuck = await launchApp(dataDir, {
    extraEnv: { INCARNAMIND_TEST_WATCH_CLOSE_STALL: pipe },
  });
  await dismissChatSetup(stuck.window);
  await (await coreOf(stuck.window)).evaluate(
    async (core, path) => core.addLinkedFolder(path),
    folder,
  );
  await expect.poll(() => documentNames(stuck.window)).toEqual(["First"]);
  await writeFile(join(folder, "Pending.txt"), "Written as the app quits.\n");

  const stuckQuitMs = await quitTimed(stuck.app);
  console.log(`quit with the worker stuck: ${Math.round(stuckQuitMs)} ms`);
  expect(stuckQuitMs).toBeLessThan(3_500);
  const stuckRun = await lastRunOf();
  const line = stuckRun.split("\n").find((each) => each.includes("app.watchWorkerStuck"));
  expect(line).toMatch(/ WARN {2}app\.watchWorkerStuck waitedMs=\d+$/);
  expect(line).not.toContain(folder);

  const again = await launchApp(dataDir);
  await expect.poll(() => documentNames(again.window)).toEqual(["First", "Pending"]);
  await expect(again.window.getByTestId("unexpected-end")).toHaveCount(0);
  const cleanRun = await lastRunOf();
  expect(cleanRun).not.toContain("app.lastRunEndedUnexpectedly");
  expect(cleanRun).not.toMatch(/ ERROR /);

  // With nothing stuck, the quit is the usual one: the app exits by itself, nothing is ended.
  const usualQuitMs = await quitTimed(again.app);
  console.log(`quit with the worker closing at once: ${Math.round(usualQuitMs)} ms`);
  const usualRun = await lastRunOf();
  expect(usualRun).not.toContain("app.watchWorkerStuck");
  expect(usualRun).toMatch(/ INFO {2}app\.exited pid=\d+ code=0\n/);
});
