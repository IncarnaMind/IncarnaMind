import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CitationAttributes, CoreAdapters } from "../../src/core";
import { dropPurgedFiles, type PurgedCleanupContext } from "../../src/core/core/purgedCleanup";
import type { LibraryCopiesAdapter, LibraryCopy } from "../../src/core/libraryCopies";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { createRequestTraceStore } from "../../src/main/requestTraceStore";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, manualClock, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";

const DAY = 24 * 60 * 60 * 1000;
const ARTICLE_HTML = readFileSync(new URL("../fixtures/web/article.html", import.meta.url), "utf8");
const SPRING = "Spring tides happen at new moon and at full moon.";
const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", SPRING] },
]);

afterEach(() => {
  vi.useRealTimers();
});

async function start(overrides: Partial<CoreAdapters> = {}) {
  const clock = manualClock("2026-10-06T09:00:00.000Z");
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, { now: clock.now, ...overrides });
  return { core, clock, dataDir };
}

describe("Recently deleted daily cleanup while the app stays open", { timeout: 30_000 }, () => {
  test("purges items and their files on disk after 30 days while open for 31 days", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const dataDir = await createTempDataFolder();
    const clock = manualClock("2026-10-06T09:00:00.000Z");
    const requestTraces = createRequestTraceStore(dataDir, {
      info: () => {},
      warn: () => {},
      error: () => {},
    });
    const core = startCore(dataDir, {
      now: clock.now,
      requestTraces,
    });
    const purged = Promise.withResolvers<void>();
    const deletedChanged = vi.fn(() => purged.resolve());
    core.on("deleted.changed", deletedChanged);

    const openNote = await core.createMind({ title: "Open note" });
    const openClient = await connectToMind(core, openNote.id);
    writeMind(openClient, [note("Still writing here.")]);
    await openClient.settled();

    const oldNote = await core.createMind({ title: "Old note" });
    const oldClient = await connectToMind(core, oldNote.id);
    writeMind(oldClient, [note("Will expire in 30 days.")]);
    await oldClient.settled();
    await core.closeMind(oldNote.id);

    const traceDir = join(dataDir, "request-traces", oldNote.id);
    await mkdir(traceDir, { recursive: true });
    const traceFile = join(traceDir, "11111111-1111-4111-8111-111111111111.jsonl");
    await writeFile(traceFile, "{}\n");

    const saved = await core.saveWebPage({
      address: "https://example.com/tides",
      html: ARTICLE_HTML,
    });
    if (saved.outcome !== "saved") throw new Error("Web page was not saved.");
    const snapshotPath = saved.document.path;
    expect(existsSync(snapshotPath)).toBe(true);

    await core.deleteMind(oldNote.id);
    await core.deleteDocument(saved.document.id);

    // Stay open for 30 days: at the exact 30-day mark both items are still restorable.
    for (let day = 1; day <= 30; day += 1) {
      clock.advance(DAY);
      await vi.advanceTimersByTimeAsync(DAY);
    }
    expect((await core.listDeleted()).map((each) => each.id).sort()).toEqual(
      [oldNote.id, saved.document.id].sort(),
    );
    expect(existsSync(snapshotPath)).toBe(true);

    // Day 31 while still open: the daily cleanup purges both items and removes their files.
    clock.advance(DAY);
    await vi.advanceTimersByTimeAsync(DAY);
    await purged.promise;

    expect(await core.listDeleted()).toEqual([]);
    expect(
      queryDatabase<{ id: string; purged: number }>(
        dataDir,
        "SELECT id, purged_at IS NOT NULL AS purged FROM minds WHERE id = ?",
        [oldNote.id],
      ),
    ).toEqual([{ id: oldNote.id, purged: 1 }]);
    expect(
      queryDatabase(dataDir, "SELECT 1 FROM mind_updates WHERE mind_id = ?", [oldNote.id]),
    ).toEqual([]);
    expect(
      queryDatabase<{ id: string; purged: number }>(
        dataDir,
        "SELECT id, purged_at IS NOT NULL AS purged FROM documents WHERE id = ?",
        [saved.document.id],
      ),
    ).toEqual([{ id: saved.document.id, purged: 1 }]);
    await expect.poll(() => existsSync(snapshotPath)).toBe(false);
    await expect.poll(() => existsSync(traceFile)).toBe(false);
    expect(deletedChanged).toHaveBeenCalled();
    expect(readMind(openClient).textContent).toBe("Still writing here.");
  });

  test("purges expired items on system wake when more than a day passed asleep", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { core, clock, dataDir } = await start();
    const expired = await core.createMind({ title: "Slept past 30 days" });
    await core.deleteMind(expired.id);

    clock.advance(31 * DAY);
    core.systemAwake();
    await vi.advanceTimersByTimeAsync(0);

    expect(await core.listDeleted()).toEqual([]);
    expect(
      queryDatabase<{ purged: number }>(
        dataDir,
        "SELECT purged_at IS NOT NULL AS purged FROM minds WHERE id = ?",
        [expired.id],
      ),
    ).toEqual([{ purged: 1 }]);
  });

  test("keeps cited pages of an open Note and leaves a recording Meeting untouched", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { core, clock, dataDir } = await start({ audioCapture: createFakeCapture() });
    const path = await writeSourceFile(await createSourceFolder(), "Tides.pdf", TIDES);
    const [doc] = await addAndProcess(core, [path]);
    if (!doc) throw new Error("Document was not added.");

    const openNote = await core.createMind({ title: "Open note citing tides" });
    const client = await connectToMind(core, openNote.id);
    const cited = note("Spring tides");
    const citation: CitationAttributes = {
      passageId: "passage",
      documentId: doc.id,
      documentName: doc.name,
      contentHash: doc.contentHash,
      pageFrom: 2,
      pageTo: 2,
      location: null,
      quote: SPRING,
      check: "found",
      checkReason: null,
    };
    cited.content?.push({ type: "citation", attrs: citation });
    writeMind(client, [cited]);
    await client.settled();

    const meeting = await core.createMeeting({});
    await core.startMeeting({ meetingId: meeting.id, systemAudio: false });

    await core.deleteDocument(doc.id);
    clock.advance(31 * DAY);
    await vi.advanceTimersByTimeAsync(DAY);

    expect(
      queryDatabase<{ purged: number }>(
        dataDir,
        "SELECT purged_at IS NOT NULL AS purged FROM documents WHERE id = ?",
        [doc.id],
      ),
    ).toEqual([{ purged: 1 }]);
    expect(await core.listKeptCitationTexts()).toEqual([
      { documentId: doc.id, contentHash: doc.contentHash, units: [2] },
    ]);
    const live = (await core.listMeetings()).find((each) => each.id === meeting.id);
    expect(live?.status).toBe("recording");
    await core.stopMeeting(meeting.id);
  });

  test("an automatic 30-day purge while open does not trigger an immediate Library copy", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock = manualClock("2026-10-06T09:00:00.000Z");
    const copies: LibraryCopy[] = [
      { id: "recent", madeAt: clock.now().toISOString(), bytes: 1000, beforeUpdate: false },
    ];
    let madeCount = 0;
    const libraryCopies: LibraryCopiesAdapter = {
      quietMs: 60_000,
      store: {
        list: async () => [...copies],
        make: async () => {
          madeCount += 1;
          return "made";
        },
        remove: async () => {},
        newestGood: async () => copies[0] ?? null,
        changedAt: async () => "2000-01-01T00:00:00.000Z",
      },
    };
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { now: clock.now, libraryCopies });
    const mind = await core.createMind({ title: "Will expire" });
    await core.deleteMind(mind.id);

    // Put a fresh copy dated right now (Day 31) before expiry so only a forced replace-all would make a copy.
    clock.advance(31 * DAY);
    copies[0] = {
      id: "fresh",
      madeAt: clock.now().toISOString(),
      bytes: 1000,
      beforeUpdate: false,
    };
    core.systemAwake();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(
      queryDatabase<{ purged: number }>(
        dataDir,
        "SELECT purged_at IS NOT NULL AS purged FROM minds WHERE id = ?",
        [mind.id],
      ),
    ).toEqual([{ purged: 1 }]);
    expect(madeCount).toBe(0);
  });

  test("a restore just before the daily run keeps the item while expired items are purged", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { core, clock, dataDir } = await start();
    const saved = await core.createMind({ title: "Restored just in time" });
    const doomed = await core.createMind({ title: "Left to expire" });
    await core.deleteMind(saved.id);
    await core.deleteMind(doomed.id);

    // At the 30-day mark, restore `saved` right before the next daily run crosses 30 days.
    clock.advance(30 * DAY);
    await core.restore([{ kind: "mind", id: saved.id }]);

    clock.advance(DAY);
    await vi.advanceTimersByTimeAsync(DAY);

    expect((await core.listMinds()).map((each) => each.id)).toEqual([saved.id]);
    expect(
      queryDatabase<{ id: string; deleted: number; purged: number }>(
        dataDir,
        "SELECT id, deleted_at IS NOT NULL AS deleted, purged_at IS NOT NULL AS purged FROM minds ORDER BY title",
      ),
    ).toEqual([
      { id: doomed.id, deleted: 1, purged: 1 },
      { id: saved.id, deleted: 0, purged: 0 },
    ]);
  });

  test("daily file cleanup logs throws from sync steps and finishes the rest, while manual delete rethrows", async () => {
    const errors: unknown[] = [];
    const called: string[] = [];
    const makeCtx = (overrides: {
      meetingsThrows?: boolean;
      transcriptsThrows?: boolean;
      dbThrows?: boolean;
    }): PurgedCleanupContext =>
      ({
        adapters: {
          requestTraces: {
            remove: async () => {
              called.push("requestTraces");
            },
          },
        },
        canvases: {
          dropPurged: async () => {
            called.push("canvases");
          },
        },
        closingWork: {
          track: <T>(promise: Promise<T>) => promise,
        },
        db: {
          all: () => {
            if (overrides.dbThrows) throw new Error("db-boom");
            called.push("forgetGonePlaces");
            return [];
          },
          run: () => {},
          transaction: <T>(fn: () => T) => fn(),
        },
        documentLive: () => false,
        documents: {
          dropPurged: async () => {
            called.push("documents");
          },
        },
        keptDecks: {
          dropGone: async () => {
            called.push("keptDecks");
          },
        },
        lifetime: new AbortController(),
        meetings: {
          dropPurged: () => {
            if (overrides.meetingsThrows) throw new Error("meetings-boom");
            called.push("meetings");
            return [];
          },
        },
        now: () => "2026-11-10T09:00:00.000Z",
        ownAiConversations: {
          dropPurged: async () => {
            called.push("ownAiConversations");
          },
        },
        sources: {
          dropPurged: async () => {
            called.push("sources");
          },
        },
        transcripts: {
          dropPurged: () => {
            if (overrides.transcriptsThrows) throw new Error("transcripts-boom");
            called.push("transcripts");
          },
        },
        webPages: {
          dropPurged: async () => {
            called.push("webPages");
          },
        },
        wordImports: {
          dropPurged: async () => {
            called.push("wordImports");
          },
        },
      }) as unknown as PurgedCleanupContext;

    await expect(
      dropPurgedFiles(
        makeCtx({ meetingsThrows: true, transcriptsThrows: true, dbThrows: true }),
        ["m1"],
        {
          ignoreErrors: true,
          reportError: (error) => errors.push(error),
        },
      ),
    ).resolves.toEqual([]);
    expect(called).toEqual([
      "webPages",
      "sources",
      "wordImports",
      "documents",
      "canvases",
      "ownAiConversations",
      "requestTraces",
      "keptDecks",
    ]);
    expect(errors.map((error) => (error as Error).message)).toEqual([
      "meetings-boom",
      "transcripts-boom",
      "db-boom",
    ]);

    await expect(dropPurgedFiles(makeCtx({ meetingsThrows: true }), ["m1"])).rejects.toThrow(
      "meetings-boom",
    );
  });

  test("forgets disconnected agent activity rows after 30 days while open", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { clock, dataDir } = await start();
    const at = clock.now().toISOString();
    queryDatabase(
      dataDir,
      `INSERT INTO agent_pairings (id, name, folder_ids, client, propose, created_at, updated_at, deleted_at)
       VALUES ('p-old', 'Old Agent', '[]', 'claude-code', 0, ?, ?, ?)`,
      [at, at, at],
    );
    queryDatabase(
      dataDir,
      `INSERT INTO agent_activity (id, pairing_id, tool, summary, effects, outcome, duration_ms, created_at, updated_at, deleted_at)
       VALUES ('a-old', 'p-old', 'search_documents', 'harbour', '[]', 'ok', 10, ?, ?, ?)`,
      [at, at, at],
    );

    clock.advance(31 * DAY);
    await vi.advanceTimersByTimeAsync(DAY);

    expect(queryDatabase(dataDir, "SELECT id FROM agent_activity WHERE id = 'a-old'")).toEqual([]);
  });

  test("purges expired items cleanly while a Check is running on a live Note", async () => {
    const claim = "Spring tides happen at new moon and at full moon.";
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let armed = false;
    const base = checkingModel({
      [claim]: { verdict: "supported", quote: SPRING, says: "Tides states this." },
    });
    const hold = async () => {
      if (!armed) return;
      entered.resolve();
      await release.promise;
    };
    const origGenerate = base.doGenerate.bind(base);
    base.doGenerate = async (options) => {
      await hold();
      return origGenerate(options);
    };
    const origStream = base.doStream.bind(base);
    base.doStream = async (options) => {
      await hold();
      return origStream(options);
    };
    const { core, clock, dataDir } = await start({
      createChatModel: scriptedModels(base).createChatModel,
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    await addAndProcess(core, [
      await writeSourceFile(await createSourceFolder(), "Tides.md", `# Tides\n\n${SPRING}\n`),
    ]);

    const liveNote = await core.createMind({ title: "Live note" });
    const client = await connectToMind(core, liveNote.id);
    writeMind(client, [note(claim)]);
    await client.settled();

    const expired = await core.createMind({ title: "Expired during check" });
    await core.deleteMind(expired.id);

    armed = true;
    const checking = core.checkMind({
      requestId: "check-during-expiry",
      mindId: liveNote.id,
      mode: "all",
    });
    await entered.promise;

    clock.advance(31 * DAY);
    core.systemAwake();

    expect(
      queryDatabase<{ purged: number }>(
        dataDir,
        "SELECT purged_at IS NOT NULL AS purged FROM minds WHERE id = ?",
        [expired.id],
      ),
    ).toEqual([{ purged: 1 }]);

    release.resolve();
    await checking;

    expect(await core.checkStates([{ kind: "note", mindId: liveNote.id }])).toMatchObject([
      { kind: "checked", total: 1, look: 0, targetId: liveNote.id },
    ]);
  });
});
