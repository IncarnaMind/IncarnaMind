import { spawn } from "node:child_process";
import { appendFile, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import { coreOf, createDataFolder, dismissChatSetup, launchApp, removeDataFolder } from "./app";

/*
 * A copy into a Linked folder that stalls is read once it has finished, not partway, so it
 * leaves no extra version (#4407). On Windows the program writing a file holds it locked, and a
 * locked file waits too.
 */

test.skip(process.platform === "linux", "The stalled-copy cases are proven on macOS and Windows.");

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

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const linked = async (window: Page) =>
  (await (await coreOf(window)).evaluate((core) => core.listDocuments())).filter(
    (each) => each.linkedFolderId !== null,
  );

const versionsOf = async (window: Page, id: string) =>
  (
    await (
      await coreOf(window)
    ).evaluate((core, documentId) => core.listVersions({ kind: "document", id: documentId }), id)
  ).versions.length;

test("a PDF copy that stalls for five seconds is read once it has finished, as one version", async () => {
  const folder = join(await realpath(sources), "Papers");
  await mkdir(folder, { recursive: true });
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await (await coreOf(window)).evaluate(async (core, path) => core.addLinkedFolder(path), folder);
    await sleep(2_500);

    const bytes = Buffer.from(
      buildPdf(
        Array.from({ length: 40 }, (_, page) => ({
          lines: [`Page ${page + 1} says the harbour opened in spring.`],
        })),
      ),
    );
    const path = join(folder, "Harbour.pdf");
    const half = Math.floor(bytes.length / 2);
    await writeFile(path, bytes.subarray(0, half));
    await sleep(5_000);
    expect(await linked(window)).toEqual([]);

    await appendFile(path, bytes.subarray(half));
    await expect
      .poll(async () => (await linked(window)).map((each) => each.name))
      .toEqual(["Harbour"]);
    const [document] = await linked(window);
    await expect.poll(() => document && versionsOf(window, document.id)).toBe(1);
    await sleep(3_000);
    expect(await linked(window)).toHaveLength(1);
    expect(document && (await versionsOf(window, document.id))).toBe(1);
  } finally {
    await app.close();
  }
});

test.describe(() => {
  test.skip(process.platform !== "win32", "Only Windows locks a file while it is written.");

  test("a text file held locked while it is written is read once the program lets it go", async () => {
    const folder = join(await realpath(sources), "Notes");
    await mkdir(folder, { recursive: true });
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await (await coreOf(window)).evaluate(
        async (core, path) => core.addLinkedFolder(path),
        folder,
      );
      await sleep(2_500);

      const path = join(folder, "Minutes.txt");
      // As a copying program does: the file open with no sharing, half written, then a stall.
      const script = [
        `$f = [System.IO.File]::Open('${path}', 'Create', 'Write', 'None')`,
        "$a = [Text.Encoding]::UTF8.GetBytes('The board met on Tuesday. ')",
        "$f.Write($a, 0, $a.Length); $f.Flush()",
        "Start-Sleep -Seconds 5",
        "$b = [Text.Encoding]::UTF8.GetBytes('It agreed the budget.')",
        "$f.Write($b, 0, $b.Length); $f.Close()",
      ].join("; ");
      const writer = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        {
          stdio: "ignore",
        },
      );
      const written = new Promise<number | null>((done) => writer.once("close", done));
      await sleep(4_000);
      expect(await linked(window)).toEqual([]);
      expect(await written).toBe(0);

      await expect
        .poll(async () => (await linked(window)).map((each) => each.name))
        .toEqual(["Minutes"]);
      const [document] = await linked(window);
      await sleep(3_000);
      expect(document && (await versionsOf(window, document.id))).toBe(1);
    } finally {
      await app.close();
    }
  });
});
