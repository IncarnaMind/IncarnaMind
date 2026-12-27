/** Recovery of background picture reading without a restart (#5038). */
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, rename, truncate, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, onTestFinished, type TestContext, test, vi } from "vitest";
import { DATABASE_FILE, type Document, type EmbeddingModelSource } from "../../src/core";
import {
  createChannelTextRecognizer,
  type TextRecognizerChannel,
  type TextRecognizerRequest,
  type TextRecognizerResponse,
} from "../../src/core/documents/scan/channel";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { BUILT_IN_TEXT_RECOGNITION_MODEL } from "../../src/core/documents/scan/model";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, NO_MODEL_FILES, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { picturedFile, tableLines } from "../helpers/picturedFiles";
import { pictureReader } from "../helpers/pictureReader";

const FEES = tableLines([["Quarterly storage", "$1,240"]]);
const OWN = ["The harbour office is open.", "The fees are in the table."] as const;

const picturesRead = (dataDir: string, { id }: Pick<Document, "id">) =>
  queryDatabase<{ pictures_read: string | null }>(
    dataDir,
    "SELECT pictures_read FROM documents WHERE id = ?",
    [id],
  )[0]?.pictures_read;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function localModelServer(failUntil: () => boolean): Promise<{
  source: EmbeddingModelSource;
  close(): Promise<void>;
}> {
  const det = new TextEncoder().encode("det-model");
  const rec = new TextEncoder().encode("rec-model");
  const files = new Map([
    [`/${BUILT_IN_TEXT_RECOGNITION_MODEL.files.detector}`, det],
    [`/${BUILT_IN_TEXT_RECOGNITION_MODEL.files.recognizer}`, rec],
  ]);
  const server = createServer((req, res) => {
    if (failUntil()) {
      res.writeHead(503);
      res.end();
      return;
    }
    const body = files.get(req.url ?? "");
    if (!body) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "content-length": String(body.length) });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    source: {
      baseUrl: `http://127.0.0.1:${port}/`,
      files: [
        {
          path: BUILT_IN_TEXT_RECOGNITION_MODEL.files.detector,
          size: det.length,
          sha256: sha256(det),
        },
        {
          path: BUILT_IN_TEXT_RECOGNITION_MODEL.files.recognizer,
          size: rec.length,
          sha256: sha256(rec),
        },
      ],
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** As OneDrive/iCloud leaves a file evicted from disk: same size and mtime, zero blocks. */
async function takeOffDisk(path: string, context: TestContext) {
  const { size, atime, mtime } = await lstat(path);
  await truncate(path, 0);
  await truncate(path, size);
  await utimes(path, atime, mtime);
  if ((await lstat(path)).blocks !== 0) context.skip("This disk keeps no sparse files.");
  return { atime, mtime };
}

describe("picture reading recovers without a restart", { timeout: 60_000 }, () => {
  // protects=a Document whose file was unavailable at startup has its pictures read once the file returns with unchanged bytes; fails_when=hooks.announce never wakes PictureQueue
  test("an offline file that returns with unchanged bytes has its pictures read without a restart", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const file = await writeSourceFile(sources, "Fees.pptx", picturedFile("pptx", OWN));
    const first = startCore(dataDir);
    const [doc] = await addAndProcess(first, [file]);
    if (!doc) throw new Error("not added");
    first.close();

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run("UPDATE documents SET file_status = 'unavailable', pictures_read = NULL WHERE id = ?", [
      doc.id,
    ]);
    db.close();

    // Hide the file while starting so startup reconcile keeps it unavailable (like an unplugged drive).
    const hidden = `${file}.offline`;
    await rename(file, hidden);
    const core = startCore(dataDir, pictureReader(FEES).adapters);
    onTestFinished(async () => {
      await rename(hidden, file).catch(() => {});
      core.close();
    });
    await core.reconcileDocuments();
    expect(picturesRead(dataDir, doc)).toBeNull();

    await rename(hidden, file);
    await core.reconcileDocuments();
    await vi.waitFor(() => expect(picturesRead(dataDir, doc)).toContain("PP-OCR"), 15_000);
    expect(await core.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(1);
  });

  // protects=an online-only cloud placeholder that becomes locally available with unchanged bytes has its pictures read without a restart; fails_when=skipped keeps the Document out until restart
  test("a cloud placeholder downloaded locally with unchanged bytes has its pictures read without a restart", async (context) => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const bytes = picturedFile("pptx", OWN);
    const file = await writeSourceFile(sources, "Fees.pptx", bytes);
    const first = startCore(dataDir);
    const [doc] = await addAndProcess(first, [file]);
    if (!doc) throw new Error("not added");
    first.close();

    const { atime, mtime } = await takeOffDisk(file, context);
    const { adapters } = pictureReader(FEES);
    const core = startCore(dataDir, {
      ...adapters,
      linkedFolders: { detectDatalessFiles: true },
    });
    onTestFinished(() => core.close());
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(picturesRead(dataDir, doc)).toBeNull();

    // Restore the exact same bytes and mtime so the Document isn't re-processed.
    await writeFile(file, bytes);
    await utimes(file, atime, mtime);
    await core.reconcileDocuments();
    await vi.waitFor(() => expect(picturesRead(dataDir, doc)).toContain("PP-OCR"), 15_000);
    expect(await core.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(1);
  });

  // protects=when the text recognition utility process exits mid-picture, it restarts once and reads the picture instead of marking the Document done with missing words; fails_when=the crash is swallowed and pictures_read becomes ready without the words
  test("a text recognition process crash mid-picture restarts once and still reads the words", async () => {
    let starts = 0;
    let crashed = false;
    const fake = createFakeTextRecognizer({
      script: { pages: { 1: { lines: [...FEES] }, 2: { lines: [...FEES] } } },
    });
    const recognizer = createChannelTextRecognizer(() => {
      starts++;
      let onResponse: ((res: TextRecognizerResponse) => void) | null = null;
      let onExit: ((code: number | null) => void) | null = null;
      const channel: TextRecognizerChannel = {
        send(req: TextRecognizerRequest) {
          void (async () => {
            if (req.type === "load") {
              await fake.load(req.files);
              onResponse?.({ id: req.id });
              return;
            }
            if (!crashed) {
              crashed = true;
              onExit?.(137);
              return;
            }
            if (req.type === "readFile") {
              const res = await fake.readFile(req.file, req.page);
              onResponse?.({
                id: req.id,
                lines: res.lines,
                size: { width: res.width, height: res.height },
              });
              return;
            }
            onResponse?.({ id: req.id, lines: await fake.read(req.picture, req.page) });
          })();
        },
        onResponse(listener) {
          onResponse = listener;
        },
        onExit(listener) {
          onExit = listener;
        },
        stop() {},
      };
      return channel;
    });
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const file = await writeSourceFile(sources, "Fees.pptx", picturedFile("pptx", OWN));
    const core = startCore(dataDir, {
      textRecognizer: recognizer,
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    onTestFinished(() => core.close());
    const [doc] = await addAndProcess(core, [file]);
    if (!doc) throw new Error("not added");

    await vi.waitFor(() => expect(picturesRead(dataDir, doc)).toContain("PP-OCR"), 15_000);
    expect(starts).toBe(2);
    expect(await core.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(1);
  });

  // protects=when the text recognition utility process is killed during load() (before the first picture request is sent), it restarts once instead of stopping the picture queue for the rest of the session; fails_when=loadOnce marks the model failed and PictureQueue returns no-reader leaving picture words empty
  test("a text recognition process crash during load restarts once and still reads the words", async () => {
    let starts = 0;
    let crashed = false;
    const fake = createFakeTextRecognizer({
      script: { pages: { 1: { lines: [...FEES] }, 2: { lines: [...FEES] } } },
    });
    const recognizer = createChannelTextRecognizer(() => {
      starts++;
      let onResponse: ((res: TextRecognizerResponse) => void) | null = null;
      let onExit: ((code: number | null) => void) | null = null;
      const channel: TextRecognizerChannel = {
        send(req: TextRecognizerRequest) {
          void (async () => {
            if (req.type === "load") {
              if (!crashed) {
                crashed = true;
                onExit?.(9);
                return;
              }
              await fake.load(req.files);
              onResponse?.({ id: req.id });
              return;
            }
            if (req.type === "readFile") {
              const res = await fake.readFile(req.file, req.page);
              onResponse?.({
                id: req.id,
                lines: res.lines,
                size: { width: res.width, height: res.height },
              });
              return;
            }
            onResponse?.({ id: req.id, lines: await fake.read(req.picture, req.page) });
          })();
        },
        onResponse(listener) {
          onResponse = listener;
        },
        onExit(listener) {
          onExit = listener;
        },
        stop() {},
      };
      return channel;
    });
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const file = await writeSourceFile(sources, "Fees.pptx", picturedFile("pptx", OWN));
    const core = startCore(dataDir, {
      textRecognizer: recognizer,
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    onTestFinished(() => core.close());
    const [doc] = await addAndProcess(core, [file]);
    if (!doc) throw new Error("not added");

    await vi.waitFor(() => expect(picturesRead(dataDir, doc)).toContain("PP-OCR"), 15_000);
    expect(starts).toBe(2);
    expect(await core.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(1);
  });

  // protects=when the text recognition process exits right after load resolves and before readFile runs, readFile throws TextRecognitionProcessError so runWithRestart restarts once instead of marking the Document done with empty picture words; fails_when=plain Error is caught by PictureQueue and skipped permanently
  test("a text recognition process exit between load and readFile restarts once and still reads the words", async () => {
    let starts = 0;
    let crashed = false;
    const fake = createFakeTextRecognizer({
      script: { pages: { 1: { lines: [...FEES] }, 2: { lines: [...FEES] } } },
    });
    const recognizer = createChannelTextRecognizer(() => {
      starts++;
      let onResponse: ((res: TextRecognizerResponse) => void) | null = null;
      let onExit: ((code: number | null) => void) | null = null;
      const channel: TextRecognizerChannel = {
        send(req: TextRecognizerRequest) {
          void (async () => {
            if (req.type === "load") {
              await fake.load(req.files);
              onResponse?.({ id: req.id });
              if (!crashed) {
                crashed = true;
                // Exit synchronously right after load resolves, before readFile runs on the next tick.
                onExit?.(9);
              }
              return;
            }
            if (req.type === "readFile") {
              const res = await fake.readFile(req.file, req.page);
              onResponse?.({
                id: req.id,
                lines: res.lines,
                size: { width: res.width, height: res.height },
              });
              return;
            }
            onResponse?.({ id: req.id, lines: await fake.read(req.picture, req.page) });
          })();
        },
        onResponse(listener) {
          onResponse = listener;
        },
        onExit(listener) {
          onExit = listener;
        },
        stop() {},
      };
      return channel;
    });
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const file = await writeSourceFile(sources, "Fees.pptx", picturedFile("pptx", OWN));
    const core = startCore(dataDir, {
      textRecognizer: recognizer,
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    onTestFinished(() => core.close());
    const [doc] = await addAndProcess(core, [file]);
    if (!doc) throw new Error("not added");

    await vi.waitFor(() => expect(picturesRead(dataDir, doc)).toContain("PP-OCR"), 15_000);
    expect(starts).toBe(2);
    expect(await core.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(1);
  });

  // protects=when load() fails twice in a row, the Document is not marked done with unread pictures, and either a later Document or systemAwake tries again and reads every pending Document without a restart; fails_when=PictureQueue stays ended for the session or marks the Document done without picture words
  test.each(["next-document", "system-awake"] as const)(
    "when load() fails twice in a row, %s retries and reads unread pictures without a restart",
    async (trigger) => {
      let starts = 0;
      let loadFailsLeft = 2;
      const fake = createFakeTextRecognizer({
        script: { pages: { 1: { lines: [...FEES] }, 2: { lines: [...FEES] } } },
      });
      const recognizer = createChannelTextRecognizer(() => {
        starts++;
        let onResponse: ((res: TextRecognizerResponse) => void) | null = null;
        let onExit: ((code: number | null) => void) | null = null;
        const channel: TextRecognizerChannel = {
          send(req: TextRecognizerRequest) {
            void (async () => {
              if (req.type === "load") {
                if (loadFailsLeft > 0) {
                  loadFailsLeft--;
                  onExit?.(9);
                  return;
                }
                await fake.load(req.files);
                onResponse?.({ id: req.id });
                return;
              }
              if (req.type === "readFile") {
                const res = await fake.readFile(req.file, req.page);
                onResponse?.({
                  id: req.id,
                  lines: res.lines,
                  size: { width: res.width, height: res.height },
                });
                return;
              }
              onResponse?.({ id: req.id, lines: await fake.read(req.picture, req.page) });
            })();
          },
          onResponse(listener) {
            onResponse = listener;
          },
          onExit(listener) {
            onExit = listener;
          },
          stop() {},
        };
        return channel;
      });
      const dataDir = await createTempDataFolder();
      const sources = await createSourceFolder();
      const first = await writeSourceFile(sources, "Fees 1.pptx", picturedFile("pptx", OWN));
      const core = startCore(dataDir, {
        textRecognizer: recognizer,
        textRecognitionModelSource: NO_MODEL_FILES,
      });
      onTestFinished(() => core.close());
      const [doc1] = await addAndProcess(core, [first]);
      if (!doc1) throw new Error("not added");

      await vi.waitFor(() => expect(starts).toBe(2), 15_000);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(picturesRead(dataDir, doc1)).toBeNull();
      expect(await core.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(0);

      if (trigger === "next-document") {
        const second = await writeSourceFile(
          sources,
          "Fees 2.pptx",
          picturedFile("pptx", ["The second harbour office is open.", "More fees are below."]),
        );
        const [doc2] = await addAndProcess(core, [second]);
        if (!doc2) throw new Error("second not added");
        await vi.waitFor(() => {
          expect(picturesRead(dataDir, doc1)).toContain("PP-OCR");
          expect(picturesRead(dataDir, doc2)).toContain("PP-OCR");
        }, 15_000);
        expect(starts).toBe(3);
        expect(await core.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(2);
      } else {
        core.systemAwake();
        await vi.waitFor(() => expect(picturesRead(dataDir, doc1)).toContain("PP-OCR"), 15_000);
        expect(starts).toBe(3);
        expect(await core.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(1);
      }
    },
  );

  // protects=when the text recognition model fails quietly to download while offline, systemAwake retries and reads the pictures without a restart; fails_when=PictureQueue stays idle after no-reader until restart
  test("a quiet model download failure while offline recovers on systemAwake without a restart", async () => {
    let offline = true;
    const server = await localModelServer(() => offline);
    onTestFinished(() => server.close());
    const { adapters } = pictureReader(FEES);
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const file = await writeSourceFile(sources, "Fees.pptx", picturedFile("pptx", OWN));
    const core = startCore(dataDir, {
      textRecognizer: adapters.textRecognizer,
      textRecognitionModelSource: server.source,
    });
    onTestFinished(() => core.close());
    const [doc] = await addAndProcess(core, [file]);
    if (!doc) throw new Error("not added");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(picturesRead(dataDir, doc)).toBeNull();
    expect(await core.getTextRecognitionModel()).toMatchObject({ state: "not-downloaded" });

    offline = false;
    core.systemAwake();
    await vi.waitFor(() => expect(picturesRead(dataDir, doc)).toContain("PP-OCR"), 15_000);
    expect(await core.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(1);
  });

  // protects=a file that cannot be opened by the picture worker (unreadable/held) is not stuck in skipped once permissions/lock clear; fails_when=filePicturesWorker treats unreadable files as changed and never retries without a restart
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a file unreadable while pictures are read recovers once readable again without a restart",
    async () => {
      const dataDir = await createTempDataFolder();
      const sources = await createSourceFolder();
      await mkdir(sources, { recursive: true });
      const file = await writeSourceFile(sources, "Fees.pptx", picturedFile("pptx", OWN));
      const first = startCore(dataDir);
      const [doc] = await addAndProcess(first, [file]);
      if (!doc) throw new Error("not added");
      first.close();

      await chmod(file, 0o000);
      const core = startCore(dataDir, pictureReader(FEES).adapters);
      onTestFinished(async () => {
        await chmod(file, 0o644).catch(() => {});
        core.close();
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(picturesRead(dataDir, doc)).toBeNull();

      await chmod(file, 0o644);
      await core.reconcileDocuments();
      await vi.waitFor(() => expect(picturesRead(dataDir, doc)).toContain("PP-OCR"), 15_000);
      expect(await core.searchPassages("quarterly storage", { mode: "keyword" })).toHaveLength(1);
    },
  );
});
