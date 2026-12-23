import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { Core, Document } from "../../src/core";
import { type StatIdentity, statIdentity } from "../../src/core/documents/files";
import { readVtt } from "../../src/core/documents/formats/vtt";
import type { WatchFolder, WatchListener } from "../../src/core/documents/watcher";
import { answerEnded } from "../helpers/citations";
import { createMemoryKeychain, createTempDataFolder, queryDatabase } from "../helpers/core";
import { addAndProcess, createSourceFolder, sha256, writeSourceFile } from "../helpers/documents";
import { heldClock } from "../helpers/heldClock";
import { type ModelCall, scriptedModel } from "../helpers/models";
import { stopsDuring } from "../helpers/stops";
import { stoppedMeeting, transcribingCore, transcriptRead, until } from "../helpers/transcription";

const SECOND = 1000;
/** How long a recording call's Transcript goes between reads while it is short (docs/adr/0011). */
const FIRST_SPACING = 20 * SECOND;
const MINE = Array.from({ length: 60 }, (_, at) => `Line ${at + 1} said here.`);
const THEIRS = Array.from({ length: 60 }, (_, at) => `Line ${at + 1} said there.`);
const ADDED_BY_HAND = "\n00:00:30.000 --> 00:00:32.000\n<v Them>Added by hand afterwards.\n";

/** A watcher the test reports changes through, as the file system would, at once. */
function reportedChanges() {
  const listeners = new Map<string, WatchListener>();
  const watch: WatchFolder = (root, listener) => {
    listeners.set(root, listener);
    return {
      close: () => {
        if (listeners.get(root) === listener) listeners.delete(root);
      },
    };
  };
  return {
    watch,
    watched: (folder: string) => listeners.has(folder),
    /** Each watcher whose folder holds a path hears it changed. */
    report(...paths: string[]) {
      for (const path of paths) {
        for (const [root, listener] of listeners) {
          if (path.startsWith(`${root}${sep}`)) listener.onChange([path]);
        }
      }
    },
  };
}

async function documentOf(core: Core, documentId: string): Promise<Document> {
  const document = (await core.listDocuments()).find((each) => each.id === documentId);
  if (!document) throw new Error(`No Document ${documentId}.`);
  return document;
}

async function textOf(core: Core, documentId: string): Promise<string> {
  return (await core.readDocumentText(documentId)).pages.map((page) => page.text).join("\n");
}

/**
 * A core recording calls with the fake engine, its watcher's reports and the waits between a
 * Transcript's reads in the test's hands, and a Document added on its own: reported changed in
 * the same pass as a Transcript's file, it shows that pass has looked at the file.
 */
async function recordingCalls(
  dataDir?: string,
  engine: { lines: string[]; theirLines: string[] } = { lines: MINE, theirLines: THEIRS },
) {
  const data = dataDir ?? (await createTempDataFolder());
  const changes = reportedChanges();
  const clock = heldClock();
  const calls: ModelCall[] = [];
  const { core, record } = await transcribingCore(data, {
    model: scriptedModel((call) => {
      calls.push(call);
      return { text: "They said so." };
    }),
    engine,
    linkedFolders: { watch: changes.watch },
    paceTimers: clock.timers,
  });
  const statuses: { id: string; status: Document["status"] }[] = [];
  core.on("document.status", (document) => {
    statuses.push({ id: document.id, status: document.status });
  });
  const barrierPath = await writeSourceFile(
    await createSourceFolder(),
    "Barrier.md",
    "# Barrier\n\n0\n",
  );
  const [barrier] = await addAndProcess(core, [barrierPath]);
  if (!barrier) throw new Error("The barrier Document wasn't added.");
  let barriers = 0;

  const vttOf = (meetingId: string) => join(data, "Transcripts", `${meetingId}.vtt`);
  const start = async () => {
    const meeting = await core.createMeeting({ folderId: null });
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    await until(core, meeting.id, (transcript) => transcript.state === "live");
    return meeting;
  };
  const ready = (documentId: string, read: (document: Document) => boolean) =>
    vi.waitFor(
      async () => {
        const document = await documentOf(core, documentId);
        if (document.status !== "ready" || !read(document)) {
          throw new Error(`Not read yet: ${document.status} ${document.contentHash}`);
        }
        return document;
      },
      { timeout: 10_000, interval: 20 },
    );

  return {
    core,
    record,
    clock,
    calls,
    changes,
    dataDir: data,
    transcripts: join(data, "Transcripts"),
    vttOf,
    start,
    /** Reports `paths` changed with the barrier's file, and waits until that pass has looked at them. */
    reported: async (...paths: string[]) => {
      const before = await documentOf(core, barrier.id);
      writeFileSync(barrierPath, `# Barrier\n\n${++barriers}\n`);
      changes.report(...paths, barrierPath);
      await vi.waitFor(
        async () => {
          const now = await documentOf(core, barrier.id);
          expect(now.status === "ready" && now.contentHash === before.contentHash).toBe(false);
        },
        { timeout: 10_000, interval: 20 },
      );
    },
    /** The call's Transcript Document as its first line made it, read. */
    firstRead: async (meetingId: string) => {
      const { documentId } = await until(core, meetingId, (each) => each.documentId !== null);
      return ready(documentId as string, () => true);
    },
    /** The Document read again: a version after `document`'s. */
    readAgain: (document: Document) =>
      ready(document.id, (now) => now.contentHash !== document.contentHash),
    /** How many times the Document has been read: each time it started being processed. */
    reads: (documentId: string) =>
      statuses.filter((each) => each.id === documentId && each.status === "extracting").length,
    /** A call recorded and stopped, its Transcript saved and read. */
    recorded: async () => {
      const meeting = await start();
      record(9 * SECOND);
      await until(core, meeting.id, (transcript) => transcript.lines >= 8);
      await stoppedMeeting(core, data, meeting.id);
      return meeting;
    },
  };
}

const lastLineOf = (path: string) => readVtt(readFileSync(path, "utf8")).cues.at(-1)?.text ?? "";

describe("A recording call's Transcript is read at its own spacing (#3055)", {
  timeout: 60_000,
}, () => {
  // protects=the window hears that a recording ended though its last line was read already, so what a check found nowhere in it is asked again (#5048); fails_when=nothing says so until the next start
  test("the end of a recording is told though it brings no new version", async () => {
    const quietAfter = (lines: string[]) => lines.map((line, at) => (at === 0 ? line : ""));
    const calls = await recordingCalls(undefined, {
      lines: quietAfter(MINE),
      theirLines: quietAfter(THEIRS),
    });
    const told: Document[] = [];
    calls.core.on("document.status", (document) => told.push(document));
    const live = await calls.start();
    calls.record(6 * SECOND);
    const first = await calls.firstRead(live.id);
    await until(calls.core, live.id, (transcript) => transcript.lines >= 2);
    await calls.core.openDocumentFile(first.id);
    const last = await vi.waitFor(() => {
      const read = told.at(-1);
      expect(read).toMatchObject({
        status: "ready",
        contentHash: sha256(readFileSync(calls.vttOf(live.id))),
        transcript: { recording: true },
      });
      return read;
    });
    told.length = 0;
    await stoppedMeeting(calls.core, calls.dataDir, live.id);
    expect(told.at(-1)).toMatchObject({ id: first.id, contentHash: last?.contentHash });
    expect(told.at(-1)?.transcript).toMatchObject({ recording: false });
  });

  // protects=a recording call's Transcript is read at its first line and at the spacing the Transcripts module keeps, however its folder is watched, and whole at Stop; fails_when=a change the watcher reports to the recording file is read, so each line written is a read and a version kept; no_claim=the spacing past 20 s, which this doesn't change.
  test("with another call's Transcript kept, a change reported to the recording file is left to the call: read at its first line, 20 s on and at Stop", async () => {
    const calls = await recordingCalls();
    await calls.recorded();
    expect(calls.changes.watched(calls.transcripts)).toBe(true);

    const live = await calls.start();
    calls.record(3 * SECOND);
    const first = await calls.firstRead(live.id);
    calls.record(6 * SECOND);
    await until(calls.core, live.id, (transcript) => transcript.lines >= 6);
    await calls.reported(calls.vttOf(live.id));
    expect(await documentOf(calls.core, first.id)).toMatchObject({
      status: "ready",
      contentHash: first.contentHash,
    });

    calls.clock.advance(FIRST_SPACING);
    await calls.readAgain(first);
    expect(calls.reads(first.id)).toBe(2);
    await stoppedMeeting(calls.core, calls.dataDir, live.id);
  });

  test("a first call is read the same way, before its folder is watched and after", async () => {
    const calls = await recordingCalls();
    const live = await calls.start();
    calls.record(3 * SECOND);
    const first = await calls.firstRead(live.id);
    calls.record(3 * SECOND);
    await until(calls.core, live.id, (transcript) => transcript.lines >= 4);
    calls.clock.advance(FIRST_SPACING);
    const twenty = await calls.readAgain(first);
    expect(calls.changes.watched(calls.transcripts)).toBe(true);

    calls.record(6 * SECOND);
    await until(calls.core, live.id, (transcript) => transcript.lines >= 8);
    await calls.reported(calls.vttOf(live.id));
    expect(await documentOf(calls.core, first.id)).toMatchObject({
      status: "ready",
      contentHash: twenty.contentHash,
    });
    expect(calls.reads(first.id)).toBe(2);
    await stoppedMeeting(calls.core, calls.dataDir, live.id);
  });

  test("another call's Note deleted before this call, and brought back with Undo during it, changes nothing", async () => {
    const calls = await recordingCalls();
    const earlier = await calls.recorded();
    await calls.core.deleteMind(earlier.mindId);

    const live = await calls.start();
    calls.record(3 * SECOND);
    const first = await calls.firstRead(live.id);
    calls.record(4 * SECOND);
    await until(calls.core, live.id, (transcript) => transcript.lines >= 4);
    // A pass first, as any would, so the folder's watcher is as it is during the call.
    await calls.reported();
    await calls.reported(calls.vttOf(live.id));
    expect(await documentOf(calls.core, first.id)).toMatchObject({
      status: "ready",
      contentHash: first.contentHash,
    });

    await calls.core.restore([{ kind: "mind", id: earlier.mindId }]);
    calls.record(4 * SECOND);
    await until(calls.core, live.id, (transcript) => transcript.lines >= 8);
    await calls.reported(calls.vttOf(live.id));
    expect(await documentOf(calls.core, first.id)).toMatchObject({
      status: "ready",
      contentHash: first.contentHash,
    });

    calls.clock.advance(FIRST_SPACING);
    await calls.readAgain(first);
    expect(calls.reads(first.id)).toBe(2);
    await stoppedMeeting(calls.core, calls.dataDir, live.id);
  });

  test("a typed Question and a press for help read the call up to its last line", async () => {
    const calls = await recordingCalls();
    await calls.recorded();
    await calls.core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const live = await calls.start();
    calls.record(3 * SECOND);
    const { id: documentId } = await calls.firstRead(live.id);

    calls.record(6 * SECOND);
    await until(calls.core, live.id, (transcript) => transcript.lines >= 6);
    let newest = lastLineOf(calls.vttOf(live.id));
    let from = calls.calls.length;
    const asked = await calls.core.askMeetingQuestion({
      meetingId: live.id,
      text: "What did they just say?",
    });
    if (!asked.asked) throw new Error("Not asked.");
    await answerEnded(calls.core, asked.answerId);
    expect(calls.calls.slice(from).some((call) => call.prompt.includes(newest))).toBe(true);
    expect(await textOf(calls.core, documentId)).toContain(newest);

    calls.record(6 * SECOND);
    await until(calls.core, live.id, (transcript) => transcript.lines >= 12);
    newest = lastLineOf(calls.vttOf(live.id));
    from = calls.calls.length;
    const pressed = await calls.core.askMeetingHelp({
      meetingId: live.id,
      kind: "say",
      conversationId: null,
    });
    if (!pressed.asked) throw new Error("Not pressed.");
    await answerEnded(calls.core, pressed.answerId);
    expect(calls.calls.slice(from).some((call) => call.prompt.includes(newest))).toBe(true);
    expect(await textOf(calls.core, documentId)).toContain(newest);
  });

  test("the call's own Note deleted during it stops it; brought back with Undo, its Transcript is read whole", async () => {
    const calls = await recordingCalls();
    const live = await calls.start();
    calls.record(3 * SECOND);
    const first = await calls.firstRead(live.id);
    calls.record(6 * SECOND);
    await until(calls.core, live.id, (transcript) => transcript.lines >= 6);

    await calls.core.deleteMind(live.mindId);
    await calls.core.restore([{ kind: "mind", id: live.mindId }]);
    const saved = await until(calls.core, live.id, (transcript) => transcript.state === "saved");
    expect(saved.documentId).toBe(first.id);
    await transcriptRead(calls.core, calls.dataDir, live.id, first.id);
    expect(await textOf(calls.core, first.id)).toContain(lastLineOf(calls.vttOf(live.id)));
  });

  test("wherever the app stops during a Stop, a Transcript named by its newest file isn't ready with older words (#4952)", async () => {
    const calls = await recordingCalls();
    const live = await calls.start();
    calls.record(3 * SECOND);
    const first = await calls.firstRead(live.id);
    calls.record(6 * SECOND);
    await until(calls.core, live.id, (transcript) => transcript.lines >= 6);

    const stops = await stopsDuring(calls.dataDir, createMemoryKeychain(), () =>
      stoppedMeeting(calls.core, calls.dataDir, live.id),
    );
    let newest = 0;
    for (const { dataDir } of stops) {
      const file = readFileSync(join(dataDir, "Transcripts", basename(calls.vttOf(live.id))));
      const [row] = queryDatabase<{ size: number; status: string; content_hash: string }>(
        dataDir,
        "SELECT size, status, content_hash FROM documents WHERE id = ?",
        [first.id],
      );
      if (row?.size !== file.byteLength || row.status !== "ready") continue;
      newest += 1;
      expect(row.content_hash).toBe(sha256(file));
    }
    expect(newest).toBeGreaterThan(0);
  });

  test("a Transcript saved at Stop is read again when its file changes outside IncarnaMind", async () => {
    const calls = await recordingCalls();
    const meeting = await calls.recorded();
    const { documentId } = await until(calls.core, meeting.id, (each) => each.state === "saved");
    appendFileSync(calls.vttOf(meeting.id), ADDED_BY_HAND);
    calls.changes.report(calls.vttOf(meeting.id));
    await transcriptRead(calls.core, calls.dataDir, meeting.id, documentId as string);
    expect(await textOf(calls.core, documentId as string)).toContain("Added by hand afterwards.");
  });

  test("while a call records, another call's finished Transcript changed outside is read at once", async () => {
    const calls = await recordingCalls();
    const earlier = await calls.recorded();
    const { documentId } = await until(calls.core, earlier.id, (each) => each.state === "saved");
    const live = await calls.start();
    calls.record(3 * SECOND);
    await calls.firstRead(live.id);

    appendFileSync(calls.vttOf(earlier.id), ADDED_BY_HAND);
    calls.changes.report(calls.vttOf(earlier.id));
    await transcriptRead(calls.core, calls.dataDir, earlier.id, documentId as string);
    expect(await textOf(calls.core, documentId as string)).toContain("Added by hand afterwards.");
  });

  test("a Linked folder that holds the data folder leaves the recording file to the call too", async () => {
    const outer = await createSourceFolder();
    const dataDir = join(outer, "data");
    mkdirSync(dataDir);
    const calls = await recordingCalls(dataDir);
    await calls.core.addLinkedFolder(outer);
    await calls.core.reconcileDocuments();
    expect(calls.changes.watched(outer)).toBe(true);

    const live = await calls.start();
    calls.record(3 * SECOND);
    const first = await calls.firstRead(live.id);
    calls.record(6 * SECOND);
    await until(calls.core, live.id, (transcript) => transcript.lines >= 6);
    await calls.reported(calls.vttOf(live.id));
    expect(await documentOf(calls.core, first.id)).toMatchObject({
      status: "ready",
      contentHash: first.contentHash,
    });
  });

  test("a call IncarnaMind quit during is read as it was at the next start, and whole at its Stop", async () => {
    const dataDir = await createTempDataFolder();
    const before = await recordingCalls(dataDir);
    const live = await before.start();
    before.record(3 * SECOND);
    const { id: documentId } = await before.firstRead(live.id);
    before.record(6 * SECOND);
    await until(before.core, live.id, (transcript) => transcript.lines >= 6);
    await before.core.close();

    // The call waits, paused, for the User; the next start reads what its file holds.
    const after = await recordingCalls(dataDir);
    await transcriptRead(after.core, dataDir, live.id, documentId);
    const { meeting } = await stoppedMeeting(after.core, dataDir, live.id);
    expect(meeting.status).toBe("stopped");
    expect(readVtt(readFileSync(after.vttOf(live.id), "utf8")).cues.length).toBeGreaterThanOrEqual(
      6,
    );
  });

  test("many lines written while a live Transcript is still being read do not trigger back-to-back rereads (#3055, #462)", async () => {
    const calls = await recordingCalls();
    const live = await calls.start();
    // Feed 20 s worth of speech rapidly while the first Transcript read is running so the file's
    // size and mtime change on disk during extraction.
    calls.record(3 * SECOND);
    const { documentId } = await until(calls.core, live.id, (each) => each.documentId !== null);
    const tid = documentId as string;
    for (let i = 0; i < 6; i += 1) {
      calls.record(3 * SECOND);
    }
    await until(calls.core, live.id, (transcript) => transcript.lines >= 15);
    await calls.reported(calls.vttOf(live.id));
    await vi.waitFor(
      async () => {
        expect((await documentOf(calls.core, tid)).status).toBe("ready");
      },
      { timeout: 10_000, interval: 20 },
    );
    // Only the initial read ran before FIRST_SPACING elapsed (never one read per written line).
    expect(calls.reads(tid)).toBe(1);

    calls.clock.advance(FIRST_SPACING);
    await calls.readAgain(await documentOf(calls.core, tid));
    expect(calls.reads(tid)).toBe(2);

    await stoppedMeeting(calls.core, calls.dataDir, live.id);
    expect(calls.reads(tid)).toBe(3);
  });

  // protects=adding a Transcript snapshot starts watching its folder without waiting for an asynchronous library pass, so Stop's fast refreshSnapshot path never leaves the Transcripts folder unwatched while a library pass is busy (#3055); fails_when=the folder stays unwatched until a queued library pass completes.
  test("a saved Transcript's folder is watched immediately even while a library pass is busy", async () => {
    const data = await createTempDataFolder();
    const changes = reportedChanges();
    const clock = heldClock();
    const folder = await createSourceFolder();
    await writeSourceFile(folder, "Slow.md", "# Slow\n\nStill scanning.\n");
    const holdPass = Promise.withResolvers<void>();
    const passEntered = Promise.withResolvers<void>();
    let holdStat = false;
    const gatedStat: StatIdentity = async (path) => {
      if (holdStat && basename(path) === "Slow2.md") {
        holdStat = false;
        passEntered.resolve();
        await holdPass.promise;
      }
      return statIdentity(path);
    };
    const { core, record } = await transcribingCore(data, {
      engine: { lines: MINE, theirLines: THEIRS },
      linkedFolders: { watch: changes.watch, stat: gatedStat },
      paceTimers: clock.timers,
    });
    await core.addLinkedFolder(folder);
    await core.reconcileDocuments();

    await writeSourceFile(folder, "Slow2.md", "# Slow 2\n\nStill scanning.\n");
    holdStat = true;
    const busyPass = core.reconcileDocuments();
    await passEntered.promise;

    try {
      const meeting = await core.createMeeting({ folderId: null });
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      await until(core, meeting.id, (transcript) => transcript.state === "live");
      record(9 * SECOND);
      await until(core, meeting.id, (transcript) => transcript.lines >= 8);
      await stoppedMeeting(core, data, meeting.id);

      expect(changes.watched(join(data, "Transcripts"))).toBe(true);
    } finally {
      holdPass.resolve();
      await busyPass;
      core.close();
    }
  });
});
