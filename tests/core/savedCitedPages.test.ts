/**
 * Cited pages saved when a live call Answer cites a Document (#133): row areas on sheets,
 * rejecting files changed before or during drawing, waiting when a file is moved away, collecting
 * unreferenced pages at start-up while keeping cited/checkpointed ones, and sweeping half-written
 * files.
 */
import { cpSync, readdirSync } from "node:fs";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
  type CapturePage,
  CITED_PAGE_SLICES_FOLDER,
  CITED_PAGES_FOLDER,
  type Core,
  DATABASE_FILE,
  type LogFields,
  type MarkedCitation,
  type PageCaptureRequest,
} from "../../src/core";
import { FileHeld, fileAccessError } from "../../src/core/citedPagePictures";
import { documentCitedPages } from "../../src/core/library/pageImages";
import { openDatabase } from "../../src/core/storage";
import { answerEnded, citingModel } from "../helpers/citations";
import { PNG, savedPage } from "../helpers/citedPages";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, sha256, writeSourceFile } from "../helpers/documents";
import { lock, standing } from "../helpers/lockedDatabase";
import { buildPdf } from "../helpers/pdf";
import { transcribingCore } from "../helpers/transcription";

const SPRING = "Spring tides happen at new moon and at full moon.";
const CSV = "Item,Amount\nRevenue,1200\nCost,800\n";

function fakeViewer() {
  const asked: PageCaptureRequest[] = [];
  const steps: string[] = [];
  let held: { promise: Promise<void>; release: () => void } | null = null;
  let failing = 0;
  const capturePage: CapturePage = async (request, signal) => {
    asked.push(request);
    steps.push("drawing");
    if (failing > 0) {
      failing--;
      steps.push("failed");
      throw new Error("UnknownVizError");
    }
    if (held) {
      const { promise } = held;
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener("abort", () => {
          steps.push("gave way");
          reject(signal.reason);
        });
        void promise.then(resolve);
      });
    }
    steps.push("drawn");
    return {
      data: PNG,
      type: "image/png",
      width: 1,
      height: 1,
      text: [{ text: request.document.name, box: { x: 0, y: 0, width: 1, height: 1 } }],
    };
  };
  return {
    asked,
    steps,
    capturePage,
    hold() {
      let release = () => {};
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      held = { promise, release };
    },
    release() {
      held?.release();
      held = null;
    },
    fail(count: number) {
      failing = count;
    },
  };
}

function keptLog() {
  const lines: { event: string; fields?: LogFields }[] = [];
  const keep = (event: string, fields?: LogFields) => {
    lines.push({ event, fields });
  };
  return {
    lines,
    log: { info: keep, warn: keep, error: keep },
    of: (prefix: string) => lines.filter((line) => line.event.startsWith(prefix)),
  };
}

const liveRows = (dataDir: string) =>
  queryDatabase<{ id: string; image_type: string | null; content_hash: string; tries: number }>(
    dataDir,
    `SELECT id, image_type, content_hash, tries FROM cited_pages WHERE deleted_at IS NULL
     UNION ALL
     SELECT id, image_type, content_hash, tries FROM cited_page_slices WHERE deleted_at IS NULL`,
  );

const pictures = (dataDir: string) => {
  const names: string[] = [];
  for (const name of [CITED_PAGES_FOLDER, CITED_PAGE_SLICES_FOLDER]) {
    try {
      names.push(...readdirSync(join(dataDir, name)));
    } catch {
      // Folder not created yet.
    }
  }
  return names.sort();
};

async function askInCall(
  core: Core,
  meetingId: string,
  text: string,
): Promise<{
  conversationId: string;
  citations: MarkedCitation[];
}> {
  const result = await core.askMeetingQuestion({ meetingId, text });
  if (!result.asked) throw new Error("Not asked.");
  expect((await answerEnded(core, result.answerId)).event).toBe("finished");
  await core.stopMeeting(meetingId);
  const { messages } = await core.getConversation(result.conversation.id);
  const answer = messages.find((m) => m.id === result.answerId);
  if (answer?.kind !== "answer") throw new Error("No Answer.");
  return { conversationId: result.conversation.id, citations: answer.citations };
}

async function setUp(
  model: MockLanguageModelV4,
  files: readonly { name: string; contents: string | Uint8Array }[],
  adapters: { capturePage?: CapturePage; log?: ReturnType<typeof keptLog>["log"] } = {},
) {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const { core } = await transcribingCore(dataDir, { model, adapters });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const paths = await Promise.all(
    files.map((file) => writeSourceFile(sources, file.name, file.contents)),
  );
  const documents = await addAndProcess(core, paths);
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id });
  return { core, dataDir, documents, meeting };
}

describe("Saved cited pages", { timeout: 60_000 }, () => {
  test("row areas parse and draw, collector drops unreferenced pages on restart while keeping cited ones, and sweep removes orphan files", async () => {
    const viewer = fakeViewer();
    const model = citingModel({
      query: "Revenue 1200",
      records: (passages) => [
        {
          marker: 1,
          passage: passages[0]?.id ?? "none",
          quote: "Revenue\t1200",
        },
      ],
      answer: "Revenue was 1200 [^1].",
    });
    const { core, dataDir, meeting } = await setUp(
      model,
      [{ name: "Numbers.csv", contents: CSV }],
      { capturePage: viewer.capturePage },
    );

    const { conversationId, citations } = await askInCall(core, meeting.id, "What was revenue?");
    const [cited] = citations;
    if (!cited) throw new Error("Nothing was cited.");
    expect(cited.check).toBe("found");
    const saved = await savedPage(core, cited);
    expect(saved.type).toBe("image/png");
    expect(viewer.asked[0]?.area).toEqual({
      kind: "rows",
      sheet: null,
      from: 2,
      to: 2,
      columns: { from: 0, to: 1 },
    });

    const folder = join(dataDir, CITED_PAGES_FOLDER);
    const slicesFolder = join(dataDir, CITED_PAGE_SLICES_FOLDER);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "orphan.png.7f3a.writing"), "half a picture");
    await mkdir(slicesFolder, { recursive: true });
    await writeFile(join(slicesFolder, "orphan-slice.png.7f3a.writing"), "half a slice");
    core.close();

    // Still referenced by the conversation: kept by collector, while orphan is swept.
    const kept = startCore(dataDir, { capturePage: viewer.capturePage });
    expect(await kept.citedPageImage(cited)).toEqual(saved);
    expect(pictures(dataDir)).toEqual([`${liveRows(dataDir)[0]?.id}.png`]);

    // Remove the conversation permanently: collector soft-deletes the unreferenced page on restart.
    await kept.deleteConversation(conversationId);
    await kept.deletePermanently([{ kind: "conversation", id: conversationId }]);
    kept.close();

    const cleaned = startCore(dataDir, { capturePage: viewer.capturePage });
    expect(liveRows(dataDir)).toEqual([]);
    expect(await cleaned.citedPageImage(cited)).toBeNull();
    expect(pictures(dataDir)).toEqual([]);
    cleaned.close();
  });

  test("a file changed while drawn or before drawing is rejected without counting as a failure", async () => {
    const viewer = fakeViewer();
    const logged = keptLog();
    const v1 = `# Tides\n\n${SPRING}\n`;
    const v2 = `# Tides\n\n${SPRING} Neap tides fall between them.\n`;
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [
        { marker: 1, passage: passages[0]?.id ?? "none", location: "§ Tides", quote: SPRING },
      ],
      answer: "Spring tides happen at new and full moon [^1].",
    });
    const { core, dataDir, documents, meeting } = await setUp(
      model,
      [{ name: "Notes.md", contents: v1 }],
      { capturePage: viewer.capturePage, log: logged.log },
    );
    const [document] = documents;
    if (!document?.path) throw new Error("Missing document.");

    // Changed while held in capturePage: rejected with "while its page was drawn".
    viewer.hold();
    const { citations } = await askInCall(core, meeting.id, "When are spring tides?");
    const [cited] = citations;
    if (!cited) throw new Error("Nothing was cited.");
    await vi.waitFor(() => expect(viewer.steps).toEqual(["drawing"]));
    await writeFile(document.path, v2);
    viewer.release();
    await vi.waitFor(() => expect(logged.of("citedPage.notSaved")).toHaveLength(1));
    expect(logged.of("citedPage.notSaved")[0]?.fields).toMatchObject({
      documentId: document.id,
      reason: "The Document changed while its page was drawn.",
      tries: 0,
      lasting: false,
    });
    expect(liveRows(dataDir)).toMatchObject([
      { image_type: null, content_hash: sha256(v1), tries: 0 },
    ]);

    // Asked again while file on disk still holds v2: rejected with "since it was cited".
    expect(await core.citedPageImage(cited)).toBeNull();
    await vi.waitFor(() => expect(logged.of("citedPage.notSaved")).toHaveLength(2));
    expect(logged.of("citedPage.notSaved")[1]?.fields).toMatchObject({
      documentId: document.id,
      reason: "The Document changed since it was cited.",
      tries: 0,
      lasting: false,
    });
    core.close();
  });

  test("a file moved away before drawing waits without counting a failure", async () => {
    const viewer = fakeViewer();
    const logged = keptLog();
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [
        { marker: 1, passage: passages[0]?.id ?? "none", location: "§ Tides", quote: SPRING },
      ],
      answer: "Spring tides happen at new and full moon [^1].",
    });
    viewer.fail(1);
    const { core, dataDir, documents, meeting } = await setUp(
      model,
      [{ name: "Notes.md", contents: `# Tides\n\n${SPRING}\n` }],
      { capturePage: viewer.capturePage, log: logged.log },
    );
    const [document] = documents;
    if (!document?.path) throw new Error("Missing document.");
    const { citations } = await askInCall(core, meeting.id, "When are spring tides?");
    const [cited] = citations;
    if (!cited) throw new Error("Nothing was cited.");
    await vi.waitFor(() => expect(liveRows(dataDir)).toMatchObject([{ tries: 1 }]));

    const moved = `${document.path}.moved`;
    await rename(document.path, moved);
    expect(await core.citedPageImage(cited)).toBeNull();
    await vi.waitFor(() => expect(logged.of("citedPage.notSaved")).toHaveLength(2));
    expect(logged.of("citedPage.notSaved").at(-1)?.fields).toMatchObject({
      reason: "The Document's file isn't there.",
      tries: 1,
      lasting: false,
    });
    core.close();
  });

  // protects=a cited page whose file couldn't be read when the app was last open is drawn in the next start, as the file is found again; fails_when=it is drawn one start later still, or only once the Citation is opened
  test("a page whose file is readable again is drawn in the same start (#5195)", async () => {
    const viewer = fakeViewer();
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [
        { marker: 1, passage: passages[0]?.id ?? "none", location: "§ Tides", quote: SPRING },
      ],
      answer: "Spring tides happen at new and full moon [^1].",
    });
    viewer.hold();
    const { core, dataDir, meeting } = await setUp(
      model,
      [{ name: "Notes.md", contents: `# Tides\n\n${SPRING}\n` }],
      { capturePage: viewer.capturePage },
    );
    await askInCall(core, meeting.id, "When are spring tides?");
    await vi.waitFor(() => expect(viewer.asked).toHaveLength(1));
    core.close();
    viewer.release();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run("UPDATE documents SET file_status = 'unavailable', file_mtime_ms = NULL");
    db.close();

    const next = startCore(dataDir, { capturePage: viewer.capturePage });
    await next.reconcileDocuments();
    await vi.waitFor(() => expect(liveRows(dataDir)).toMatchObject([{ image_type: "image/png" }]));
    next.close();
  });

  // protects=a cited page whose file has to be looked at again is drawn once another program lets go of the database, the app going on meanwhile; fails_when=each try to draw it holds the app for five seconds, or it isn't drawn in that start
  test("a page of a file looked at again waits for another program without holding the app (#5195)", async () => {
    const viewer = fakeViewer();
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [
        { marker: 1, passage: passages[0]?.id ?? "none", location: "§ Tides", quote: SPRING },
      ],
      answer: "Spring tides happen at new and full moon [^1].",
    });
    viewer.hold();
    const { core, dataDir, meeting } = await setUp(
      model,
      [{ name: "Notes.md", contents: `# Tides\n\n${SPRING}\n` }],
      { capturePage: viewer.capturePage },
    );
    await askInCall(core, meeting.id, "When are spring tides?");
    await vi.waitFor(() => expect(viewer.asked).toHaveLength(1));
    core.close();
    viewer.release();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run("UPDATE documents SET file_mtime_ms = NULL");
    db.close();

    const next = startCore(dataDir, { capturePage: viewer.capturePage });
    onTestFinished(() => next.close());
    const free = lock(join(dataDir, DATABASE_FILE));
    const stood = standing();
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(liveRows(dataDir)).toMatchObject([{ image_type: null }]);
    expect(stood()).toBeLessThan(3_000);
    free();
    await vi.waitFor(() => expect(liveRows(dataDir)).toMatchObject([{ image_type: "image/png" }]), {
      timeout: 20_000,
    });
  });

  // protects=a cited page whose drawing stops the app is drawn at one more start, and then its file waits for Retry; fails_when=its file is opened at every start
  test("a page whose drawing stops the app twice isn't drawn at the next start (#5195)", async () => {
    const viewer = fakeViewer();
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [
        { marker: 1, passage: passages[0]?.id ?? "none", location: "§ Tides", quote: SPRING },
      ],
      answer: "Spring tides happen at new and full moon [^1].",
    });
    viewer.hold();
    const { core, dataDir, meeting } = await setUp(
      model,
      [{ name: "Notes 笔记.md", contents: `# Tides\n\n${SPRING}\n` }],
      { capturePage: viewer.capturePage },
    );
    const { citations } = await askInCall(core, meeting.id, "When are spring tides?");
    const [cited] = citations;
    if (!cited) throw new Error("Nothing was cited.");
    await vi.waitFor(() => expect(viewer.asked).toHaveLength(1));
    /** What the next start finds if the process ends now. */
    const stopped = async (from: string) => {
      const next = await createTempDataFolder();
      cpSync(from, next, { recursive: true, filter: (each) => !each.endsWith("-shm") });
      return next;
    };
    const once = await stopped(dataDir);
    core.close();

    const second = startCore(once, { capturePage: viewer.capturePage });
    await vi.waitFor(() => expect(viewer.asked).toHaveLength(2));
    const twice = await stopped(once);
    second.close();
    const third = startCore(twice, { capturePage: viewer.capturePage });
    await third.reconcileDocuments();
    expect(await third.listDocuments()).toMatchObject([{ failure: { reason: "app-stopped" } }]);
    expect(await third.citedPageImage(cited)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(viewer.asked).toHaveLength(2);
    third.close();
    viewer.release();
  });

  // protects=a cited page that failed during sleep is drawn when the computer wakes, without a restart; fails_when=resting keeps it waiting until restart
  test("a page that timed out during sleep is drawn on systemAwake without a restart", async () => {
    const viewer = fakeViewer();
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [
        { marker: 1, passage: passages[0]?.id ?? "none", location: "§ Tides", quote: SPRING },
      ],
      answer: "Spring tides happen at new and full moon [^1].",
    });
    viewer.fail(1);
    const { core, dataDir, meeting } = await setUp(
      model,
      [{ name: "Notes.md", contents: `# Tides\n\n${SPRING}\n` }],
      { capturePage: viewer.capturePage },
    );
    onTestFinished(() => core.close());
    const { citations } = await askInCall(core, meeting.id, "When are spring tides?");
    const [cited] = citations;
    if (!cited) throw new Error("Nothing was cited.");
    await vi.waitFor(() =>
      expect(liveRows(dataDir)).toMatchObject([{ tries: 1, image_type: null }]),
    );

    core.systemAwake();
    await vi.waitFor(() => expect(liveRows(dataDir)).toMatchObject([{ image_type: "image/png" }]));
    expect(await core.citedPageImage(cited)).not.toBeNull();
  });

  // protects=a cited page whose file was briefly gone when drawn is drawn once the file comes back, without a restart; fails_when=documentChanged only clears outOfReach and leaves resting pages behind
  test("a page whose file went away and came back is drawn when the file returns", async () => {
    const viewer = fakeViewer();
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [
        { marker: 1, passage: passages[0]?.id ?? "none", location: "§ Tides", quote: SPRING },
      ],
      answer: "Spring tides happen at new and full moon [^1].",
    });
    viewer.fail(1);
    const { core, dataDir, documents, meeting } = await setUp(
      model,
      [{ name: "Notes.md", contents: `# Tides\n\n${SPRING}\n` }],
      { capturePage: viewer.capturePage },
    );
    onTestFinished(() => core.close());
    const [document] = documents;
    if (!document?.path) throw new Error("Missing document.");
    const { citations } = await askInCall(core, meeting.id, "When are spring tides?");
    const [cited] = citations;
    if (!cited) throw new Error("Nothing was cited.");
    await vi.waitFor(() =>
      expect(liveRows(dataDir)).toMatchObject([{ tries: 1, image_type: null }]),
    );

    // File moves away before the retry, lands in resting via NotTheVersionCited, then returns.
    const moved = `${document.path}.moved`;
    await rename(document.path, moved);
    expect(await core.citedPageImage(cited)).toBeNull();
    await core.reconcileDocuments();
    await rename(moved, document.path);
    await core.reconcileDocuments();

    await vi.waitFor(() => expect(liveRows(dataDir)).toMatchObject([{ image_type: "image/png" }]));
    expect(await core.citedPageImage(cited)).not.toBeNull();
  });

  // protects=a cited page whose file is held by another program (EBUSY) does not burn its tries and draws once the file is released; fails_when=EBUSY counts as a draw failure and rests until restart
  test("a page whose source file is held by another program (EBUSY) draws without counting a failure once released", async () => {
    let held = true;
    let attempts = 0;
    const capturePage: CapturePage = async () => {
      attempts += 1;
      if (held) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      return {
        data: PNG,
        type: "image/png",
        width: 1,
        height: 1,
        text: [{ text: "Notes", box: { x: 0, y: 0, width: 1, height: 1 } }],
      };
    };
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [
        { marker: 1, passage: passages[0]?.id ?? "none", location: "§ Tides", quote: SPRING },
      ],
      answer: "Spring tides happen at new and full moon [^1].",
    });
    const { core, dataDir, meeting } = await setUp(
      model,
      [{ name: "Notes.md", contents: `# Tides\n\n${SPRING}\n` }],
      { capturePage },
    );
    onTestFinished(() => core.close());
    const { citations } = await askInCall(core, meeting.id, "When are spring tides?");
    const [cited] = citations;
    if (!cited) throw new Error("Nothing was cited.");
    await vi.waitFor(() => expect(attempts).toBeGreaterThanOrEqual(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(liveRows(dataDir)).toMatchObject([{ tries: 0, image_type: null }]);

    held = false;
    await core.reconcileDocuments();
    await vi.waitFor(() =>
      expect(liveRows(dataDir)).toMatchObject([{ tries: 0, image_type: "image/png" }]),
    );
    expect(await core.citedPageImage(cited)).not.toBeNull();
  });

  // protects=a cited page that failed three times can still be drawn when opened after the obstacle clears, and emits citedPage.saved; fails_when=tries >= MAX_TRIES locks the page out of image() forever
  test("opening a Citation after three draw failures retries it once the obstacle is gone", async () => {
    const viewer = fakeViewer();
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [
        { marker: 1, passage: passages[0]?.id ?? "none", location: "§ Tides", quote: SPRING },
      ],
      answer: "Spring tides happen at new and full moon [^1].",
    });
    viewer.fail(3);
    const { core, dataDir, meeting } = await setUp(
      model,
      [{ name: "Notes.md", contents: `# Tides\n\n${SPRING}\n` }],
      { capturePage: viewer.capturePage },
    );
    onTestFinished(() => core.close());
    const { citations } = await askInCall(core, meeting.id, "When are spring tides?");
    const [cited] = citations;
    if (!cited) throw new Error("Nothing was cited.");
    await vi.waitFor(() => expect(liveRows(dataDir)).toMatchObject([{ tries: 1 }]));
    await core.citedPageImage(cited);
    await vi.waitFor(() => expect(liveRows(dataDir)).toMatchObject([{ tries: 2 }]));
    await core.citedPageImage(cited);
    await vi.waitFor(() =>
      expect(liveRows(dataDir)).toMatchObject([{ tries: 3, image_type: null }]),
    );

    // All 3 failures are now behind us; opening the Citation must retry and save the picture.
    expect(await core.citedPageImage(cited)).toBeNull();
    await vi.waitFor(() => expect(liveRows(dataDir)).toMatchObject([{ image_type: "image/png" }]));
    expect(await core.citedPageImage(cited)).not.toBeNull();
  });

  // protects=a cited page whose PNG file disappeared from disk redraws when opened while the Document still holds that version; fails_when=image() logs citedPage.missing and returns null forever
  test("a saved page whose file is missing from disk redraws when opened", async () => {
    const viewer = fakeViewer();
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [
        { marker: 1, passage: passages[0]?.id ?? "none", location: "§ Tides", quote: SPRING },
      ],
      answer: "Spring tides happen at new and full moon [^1].",
    });
    const { core, dataDir, meeting } = await setUp(
      model,
      [{ name: "Notes.md", contents: `# Tides\n\n${SPRING}\n` }],
      { capturePage: viewer.capturePage },
    );
    onTestFinished(() => core.close());
    const { citations } = await askInCall(core, meeting.id, "When are spring tides?");
    const [cited] = citations;
    if (!cited) throw new Error("Nothing was cited.");
    await savedPage(core, cited);
    const [row] = liveRows(dataDir);
    if (!row) throw new Error("Missing row.");
    await rm(join(dataDir, CITED_PAGES_FOLDER, `${row.id}.png`));

    expect(await core.citedPageImage(cited)).toBeNull();
    await vi.waitFor(async () => expect(await core.citedPageImage(cited)).not.toBeNull());
  });

  // protects=one unreadable source file (EACCES/EPERM) does not stall other cited pages via write refusal, keeps tries 0, and draws once readable again; fails_when=EACCES triggers refusal.begin() and starves Other
  test("an unreadable file (EACCES) does not hold up other cited pages, keeps tries 0, and draws once readable again", async () => {
    let blocked = true;
    const tried: string[] = [];
    let blockedDocName: string | null = null;
    const capturePage: CapturePage = async (request) => {
      tried.push(request.document.name);
      if (blocked && (blockedDocName === null || request.document.name === blockedDocName)) {
        blockedDocName = request.document.name;
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      }
      return {
        data: PNG,
        type: "image/png",
        width: 1,
        height: 1,
        text: [{ text: "Tides", box: { x: 0, y: 0, width: 1, height: 1 } }],
      };
    };
    const model = citingModel({
      query: "spring tides",
      records: (passages) =>
        [0, 1].map((at) => ({
          marker: at + 1,
          passage: passages[at]?.id ?? "none",
          location: "§ Tides",
          quote: SPRING,
        })),
      answer: "Spring tides happen at new and full moon [^1]. So they say [^2].",
    });
    const { core, dataDir, documents, meeting } = await setUp(
      model,
      [
        { name: "Notes.md", contents: `# Tides\n\n${SPRING}\n` },
        { name: "Other.md", contents: `# Tides\n\n${SPRING}\n\nMore words here.\n` },
      ],
      { capturePage },
    );
    onTestFinished(() => core.close());
    const { citations } = await askInCall(core, meeting.id, "When are spring tides?");
    expect(citations).toHaveLength(2);

    // Wait for the readable file to get its picture immediately while the EACCES one stays parked.
    await vi.waitFor(() => {
      const rows = liveRows(dataDir);
      expect(rows.filter((r) => r.image_type === "image/png")).toHaveLength(1);
    });
    const blockedDoc = documents.find((doc) => doc.name === blockedDocName);
    const otherDoc = documents.find((doc) => doc.name !== blockedDocName);
    if (!blockedDoc || !otherDoc) throw new Error("Missing documents.");
    const blockedCited = citations.find((c) => c.documentId === blockedDoc.id);
    const otherCited = citations.find((c) => c.documentId === otherDoc.id);
    if (!blockedCited || !otherCited) throw new Error("Missing citations.");

    expect(await core.citedPageImage(otherCited)).not.toBeNull();
    expect(
      queryDatabase<{ tries: number; image_type: string | null }>(
        dataDir,
        "SELECT tries, image_type FROM cited_pages WHERE document_id = ? AND deleted_at IS NULL",
        [blockedDoc.id],
      ),
    ).toEqual([{ tries: 0, image_type: null }]);
    expect(tried.filter((name) => name === blockedDoc.name)).toHaveLength(1);

    // Once readable again, reconciling draws the parked file with tries still 0.
    blocked = false;
    await core.reconcileDocuments();
    await vi.waitFor(async () => expect(await core.citedPageImage(blockedCited)).not.toBeNull());
    expect(
      queryDatabase<{ tries: number; image_type: string | null }>(
        dataDir,
        "SELECT tries, image_type FROM cited_pages WHERE document_id = ? AND deleted_at IS NULL",
        [blockedDoc.id],
      ),
    ).toEqual([{ tries: 0, image_type: "image/png" }]);
  });

  // protects=an unreadable PDF (EACCES propagated from the PDF page worker) does not hold up another PDF, keeps tries 0, and draws once readable again; fails_when=PDF worker EACCES triggers refusal backoff
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "an unreadable PDF (EACCES through the page worker) does not hold up another PDF and draws once readable",
    async () => {
      const model = citingModel({
        query: "spring tides",
        records: (passages) =>
          ["Locked", "Other"].map((name, at) => ({
            marker: at + 1,
            passage: passages.find((p) => p.document === name)?.id ?? "none",
            location: "p. 1",
            quote: SPRING,
          })),
        answer: "Spring tides happen at new and full moon [^1]. Also here [^2].",
      });
      const { core, dataDir, documents, meeting } = await setUp(model, [
        { name: "Locked.pdf", contents: buildPdf([{ lines: [SPRING] }]) },
        { name: "Other.pdf", contents: buildPdf([{ lines: [SPRING, "More words here."] }]) },
      ]);
      const lockedDoc = documents.find((d) => d.name === "Locked");
      const otherDoc = documents.find((d) => d.name === "Other");
      if (!lockedDoc?.path || !otherDoc?.path) throw new Error("Missing PDF documents.");
      const lockedPath = lockedDoc.path;
      onTestFinished(async () => {
        await chmod(lockedPath, 0o644).catch(() => {});
        core.close();
      });

      await chmod(lockedPath, 0o000);
      // Confirm the PDF page worker propagates EACCES and fileAccessError classifies it as FileHeld.
      const workerError = await documentCitedPages(
        lockedPath,
        lockedDoc.contentHash,
        [1],
        new AbortController().signal,
      ).catch((error: unknown) => error);
      expect(workerError).toMatchObject({ code: "EACCES" });
      expect(() => fileAccessError(lockedPath, workerError)).toThrow(FileHeld);

      const { citations } = await askInCall(core, meeting.id, "When are spring tides?");
      const lockedCited = citations.find((c) => c.documentId === lockedDoc.id);
      const otherCited = citations.find((c) => c.documentId === otherDoc.id);
      if (!lockedCited || !otherCited) throw new Error("Missing PDF citations.");

      // Other.pdf must still draw at once while Locked.pdf stays out of reach with tries 0.
      await vi.waitFor(async () => expect(await core.citedPageImage(otherCited)).not.toBeNull(), {
        timeout: 20_000,
      });
      expect(
        queryDatabase<{ tries: number; image_type: string | null }>(
          dataDir,
          "SELECT tries, image_type FROM cited_pages WHERE document_id = ? AND deleted_at IS NULL",
          [lockedDoc.id],
        ),
      ).toEqual([{ tries: 0, image_type: null }]);

      await chmod(lockedPath, 0o644);
      await core.reconcileDocuments();
      await vi.waitFor(async () => expect(await core.citedPageImage(lockedCited)).not.toBeNull(), {
        timeout: 20_000,
      });
    },
  );

  // protects=opening a Citation while another program holds the database still returns null instead of throwing on the retry-reset or missing-file writes; fails_when=image() throws SQLITE_BUSY
  test("opening a Citation while the database is locked returns null without throwing", async () => {
    const viewer = fakeViewer();
    const model = citingModel({
      query: "spring tides",
      records: (passages) => [
        { marker: 1, passage: passages[0]?.id ?? "none", location: "§ Tides", quote: SPRING },
      ],
      answer: "Spring tides happen at new and full moon [^1].",
    });
    const { core, dataDir, meeting } = await setUp(
      model,
      [{ name: "Notes.md", contents: `# Tides\n\n${SPRING}\n` }],
      { capturePage: viewer.capturePage },
    );
    onTestFinished(() => core.close());
    const { citations } = await askInCall(core, meeting.id, "When are spring tides?");
    const [cited] = citations;
    if (!cited) throw new Error("Nothing was cited.");
    await savedPage(core, cited);
    const [row] = liveRows(dataDir);
    if (!row) throw new Error("Missing row.");

    // 1. Missing saved PNG on disk while another process locks the database.
    await rm(join(dataDir, CITED_PAGES_FOLDER, `${row.id}.png`));
    const freeMissing = lock(join(dataDir, DATABASE_FILE));
    try {
      expect(await core.citedPageImage(cited)).toBeNull();
    } finally {
      freeMissing();
    }

    // 2. Row at MAX_TRIES (3) while another process locks the database.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run("UPDATE cited_pages SET image_type = NULL, tries = 3 WHERE id = ?", [row.id]);
    db.close();
    const freeTries = lock(join(dataDir, DATABASE_FILE));
    try {
      expect(await core.citedPageImage(cited)).toBeNull();
    } finally {
      freeTries();
    }
  });
});
