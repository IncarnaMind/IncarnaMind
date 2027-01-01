import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { readVtt } from "../../src/core/documents/formats/vtt";
import { addTranscriptDocument } from "../../src/core/meetings/transcriptFiles";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder } from "../helpers/core";
import {
  meetingNow,
  savedCues,
  transcribingCore,
  transcriptRead,
  until,
} from "../helpers/transcription";

const SECOND = 1000;

function runSql(dataDir: string, sql: string): void {
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

describe("a Transcript whose Document cannot be added or checked at Stop", {
  timeout: 60_000,
}, () => {
  // protects=when adding the Transcript Document fails at Stop, the Transcript fails with a save problem (not marked saved), keeps its written words across a restart, and finishes with its Document on Retry; fails_when=the Transcript is marked saved with documentId null and no Retry is offered
  test("documents.add failing at Stop leaves the Transcript failed and retryable, now and after a restart", async () => {
    const dataDir = await createTempDataFolder();
    const first = await transcribingCore(dataDir);
    const meeting = await first.core.createMeeting();

    runSql(
      dataDir,
      `CREATE TRIGGER block_transcript_add BEFORE INSERT ON documents
       WHEN NEW.kind = 'transcript'
       BEGIN SELECT RAISE(ABORT, 'disk full'); END;`,
    );

    await first.core.startMeeting({ meetingId: meeting.id });
    first.record(6 * SECOND);
    await until(first.core, meeting.id, (transcript) => transcript.lines >= 2);
    const vttPath = join(dataDir, "Transcripts", `${meeting.id}.vtt`);
    const linesBeforeStop = readVtt(readFileSync(vttPath, "utf8")).cues;
    expect(linesBeforeStop.length).toBeGreaterThanOrEqual(2);

    await first.core.stopMeeting(meeting.id);
    const failedNow = await until(
      first.core,
      meeting.id,
      (transcript) => transcript.state === "failed" || transcript.state === "saved",
    );
    expect(failedNow.state).toBe("failed");
    expect(failedNow.problem?.kind).toBe("save");
    expect(failedNow.savedPath).toBeNull();
    expect(failedNow.documentId).toBeNull();
    expect(
      (await first.core.listDocuments()).filter((doc) => doc.kind === "transcript"),
    ).toHaveLength(0);
    const writtenAtStop = readVtt(readFileSync(vttPath, "utf8")).cues;
    expect(writtenAtStop.slice(0, linesBeforeStop.length)).toEqual(linesBeforeStop);
    expect(
      (
        JSON.parse(readFileSync(join(dataDir, "Transcripts", `${meeting.id}.json`), "utf8")) as {
          savedPath: string | null;
        }
      ).savedPath,
    ).toBeNull();
    await first.core.close();

    // After a restart while the failure persists: still failed with Retry, words still kept.
    const second = await transcribingCore(dataDir);
    try {
      const failedAfterRestart = await until(
        second.core,
        meeting.id,
        (transcript) => transcript.state === "failed" || transcript.state === "saved",
      );
      expect(failedAfterRestart.state).toBe("failed");
      expect(failedAfterRestart.problem?.kind).toBe("save");
      expect(failedAfterRestart.savedPath).toBeNull();
      expect(failedAfterRestart.documentId).toBeNull();
      expect(readVtt(readFileSync(vttPath, "utf8")).cues.length).toBeGreaterThanOrEqual(
        linesBeforeStop.length,
      );

      // Once adding the Document works again, Retry finishes the Transcript and creates its Document.
      runSql(dataDir, "DROP TRIGGER block_transcript_add;");
      await second.core.retryTranscript(meeting.id);
      const saved = await until(second.core, meeting.id, ({ state }) => state === "saved");
      expect(saved.documentId).not.toBeNull();
      expect(saved.savedPath).toBe(vttPath);
      expect(saved.problem).toBeNull();
      const docs = (await second.core.listDocuments()).filter((doc) => doc.kind === "transcript");
      expect(docs.map((doc) => doc.id)).toEqual([saved.documentId]);
      const cues = await savedCues(second.core, meeting.id);
      expect(cues.slice(0, linesBeforeStop.length)).toEqual(linesBeforeStop);
      await transcriptRead(second.core, dataDir, meeting.id, saved.documentId as string);
    } finally {
      await second.core.close();
    }
  });

  // protects=when documents.checkNow fails at Stop, savedPath is not kept so the Transcript stays failed across a restart and Retry indexes the final file; fails_when=savedPath persists after checkNow rejects, marking the Transcript saved after restart without indexing the final lines
  test("documents.checkNow failing at Stop leaves the Transcript failed across a restart until Retry succeeds", async () => {
    const dataDir = await createTempDataFolder();
    const first = await transcribingCore(dataDir);
    const meeting = await first.core.createMeeting();
    await first.core.startMeeting({ meetingId: meeting.id });
    first.record(6 * SECOND);
    const live = await until(
      first.core,
      meeting.id,
      (transcript) => transcript.lines >= 2 && transcript.documentId !== null,
    );
    const documentId = live.documentId as string;

    await transcriptRead(first.core, dataDir, meeting.id, documentId);

    // Record more speech so Stop writes a newer version that refreshSnapshot must update in SQLite.
    first.record(4 * SECOND);
    await until(first.core, meeting.id, (transcript) => transcript.lines > live.lines);

    runSql(
      dataDir,
      `CREATE TRIGGER block_transcript_update BEFORE UPDATE OF size, file_mtime_ms ON documents
       WHEN NEW.kind = 'transcript'
       BEGIN SELECT RAISE(ABORT, 'database is full'); END;`,
    );

    await first.core.stopMeeting(meeting.id);
    const failedNow = await until(
      first.core,
      meeting.id,
      (transcript) => transcript.state === "failed",
    );
    expect(failedNow.problem?.kind).toBe("save");
    expect(failedNow.savedPath).toBeNull();
    expect(failedNow.documentId).toBe(documentId);
    const vttPath = join(dataDir, "Transcripts", `${meeting.id}.vtt`);
    const writtenCues = readVtt(readFileSync(vttPath, "utf8")).cues;
    expect(writtenCues.length).toBeGreaterThan(live.lines);
    expect(
      (
        JSON.parse(readFileSync(join(dataDir, "Transcripts", `${meeting.id}.json`), "utf8")) as {
          savedPath: string | null;
        }
      ).savedPath,
    ).toBeNull();
    await first.core.close();

    // After a restart while checkNow still fails: NOT falsely marked saved.
    const second = await transcribingCore(dataDir);
    try {
      const failedAfterRestart = await until(
        second.core,
        meeting.id,
        (transcript) => transcript.state === "failed",
      );
      expect(failedAfterRestart.problem?.kind).toBe("save");
      expect(failedAfterRestart.savedPath).toBeNull();
      expect(failedAfterRestart.documentId).toBe(documentId);

      // Once checkNow can update the Document again, Retry finishes and reads the final file.
      runSql(dataDir, "DROP TRIGGER block_transcript_update;");
      await second.core.retryTranscript(meeting.id);
      const saved = await until(second.core, meeting.id, ({ state }) => state === "saved");
      expect(saved.savedPath).toBe(vttPath);
      expect(saved.documentId).toBe(documentId);
      expect(saved.problem).toBeNull();
      expect((await meetingNow(second.core, meeting.id)).transcript?.state).toBe("saved");
      const cues = await savedCues(second.core, meeting.id);
      expect(cues).toEqual(writtenCues);
      await transcriptRead(second.core, dataDir, meeting.id, documentId);
    } finally {
      await second.core.close();
    }
  });

  // protects=when documents.add commits a Document row and a later step throws, Retry recovers the committed ID via ofMeeting instead of inserting a duplicate; fails_when=state.documentId stays null and Retry calls documents.add with a new UUID
  test("addTranscriptDocument reuses a committed Document ID instead of inserting a duplicate on Retry", () => {
    let committed: string | null = null;
    let addCalls = 0;
    const state = { meetingId: "meeting-1", documentId: null as string | null, lastIndexed: 0 };
    const file = { path: "/tmp/meeting-1.vtt", contentHash: "h1", size: 10, mtimeMs: 1 };

    expect(() =>
      addTranscriptDocument(
        state,
        file,
        (_meetingId, id) => {
          addCalls++;
          committed = id;
          throw new Error("Post-commit announcement failed.");
        },
        () => committed,
        () => 123,
        () => {},
        () => {},
      ),
    ).toThrow("Post-commit announcement failed.");
    expect(state.documentId).toBe(committed);

    // Even if state.documentId were null on a retry, ofMeeting recovers the committed ID without re-inserting.
    state.documentId = null;
    let persisted = 0;
    addTranscriptDocument(
      state,
      file,
      () => {
        addCalls++;
      },
      () => committed,
      () => 456,
      () => {
        persisted++;
      },
      () => {},
    );
    expect(state.documentId).toBe(committed);
    expect(addCalls).toBe(1);
    expect(persisted).toBe(1);
  });
});
