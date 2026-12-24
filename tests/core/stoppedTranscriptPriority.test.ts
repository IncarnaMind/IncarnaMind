/**
 * Stopped and edited meeting Transcripts keep priority for one read per save, while a Linked-folder
 * .vtt keeps its place in line; deleting a live call's Transcript file mid-call hands over the
 * written turns marked as behind until the next write recreates it (#462).
 */
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Core, Meeting, MeetingHelpKind, TextRecognizer } from "../../src/core";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import type { WatchFolder } from "../../src/core/documents/watcher";
import { answerEnded, shownPassages } from "../helpers/citations";
import { createTempDataFolder, NO_MODEL_FILES } from "../helpers/core";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { transcribingCore, until } from "../helpers/transcription";

const SECOND = 1_000;

const TURN_0 = "Thanks for joining today to review the Q4 enterprise renewal.";
const TURN_1 = "Where would our data actually be stored under the European plan?";
const TURN_2 = "Every customer record stays in Frankfurt with customer-managed keys.";
const TURN_3 = "Does that include audit logs and weekly encrypted backups too?";
const TURN_4 = "We will send the signed addendum tomorrow.";
const PRICE_LINE = "European plan stores every customer record and audit log in Frankfurt.";

const block = (text: string, tag: string) =>
  new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(text)?.[1] ?? null;

function heifBytes(): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes.set([0, 0, 0, 0x18], 0);
  bytes.set([0x66, 0x74, 0x79, 0x70], 4);
  bytes.set([0x68, 0x65, 0x69, 0x63], 8);
  return bytes;
}

function pictureRecognizer(lines: string[]): TextRecognizer {
  const fake = createFakeTextRecognizer({ script: { pages: { "1": { lines } } } });
  return {
    load: (files) => fake.load(files),
    read: (picture, page) => fake.read(picture, page),
    readFile: (file, page) => fake.readFile(file, page),
    close: () => fake.close(),
  };
}

async function populateFolder(count: number): Promise<string> {
  const folder = await createSourceFolder();
  const batch = 100;
  for (let start = 0; start < count; start += batch) {
    await Promise.all(
      Array.from({ length: Math.min(batch, count - start) }, (_, offset) => {
        const i = start + offset;
        return writeFile(
          join(folder, `File ${String(i).padStart(4, "0")}.txt`),
          `Quarterly archive item ${i}.\n`,
        );
      }),
    );
  }
  return folder;
}

function createManualWatcher() {
  const watchers = new Map<string, (paths: string[]) => void>();
  const watch: WatchFolder = (folder, events) => {
    watchers.set(folder, events.onChange);
    return {
      close() {
        if (watchers.get(folder) === events.onChange) watchers.delete(folder);
      },
    };
  };
  return {
    watch,
    notify(filePath: string) {
      const onChange = watchers.get(dirname(filePath));
      if (!onChange) throw new Error(`No watcher registered for ${dirname(filePath)}`);
      onChange([filePath]);
    },
    hasFolder(folder: string) {
      return watchers.has(folder);
    },
  };
}

function recordingModel(calls: ModelCall[], onFill?: (call: ModelCall) => void) {
  return scriptedModel((call) => {
    calls.push(call);
    if (call.system.includes("meeting notes") || block(call.prompt, "live-transcript") !== null) {
      onFill?.(call);
    }
    return { text: "★ Customer records stay in Frankfurt.\n→ answers directly" };
  });
}

async function press(core: Core, meeting: Meeting, kind: MeetingHelpKind = "answer") {
  const result = await core.askMeetingHelp({ meetingId: meeting.id, kind });
  if (!result.asked) throw new Error(`Not asked: ${JSON.stringify(result)}`);
  expect((await answerEnded(core, result.answerId)).event).toBe("finished");
  const { messages } = await core.getConversation(result.conversation.id);
  const answer = messages.find((message) => message.id === result.answerId);
  if (answer?.kind !== "answer") throw new Error("No Answer.");
  return { result, answer };
}

function expectFourNamedTurns(prompt: string) {
  const transcript = block(prompt, "live-transcript") ?? "";
  for (const line of [TURN_0, TURN_1, TURN_2, TURN_3]) {
    expect(transcript).toContain(line);
  }
  expect(transcript).toMatch(/\[\d+:\d{2} Me\] /);
  expect(transcript).toMatch(/\[\d+:\d{2} Them\] /);
  expect(prompt).not.toContain("Speaker ?");
  return transcript;
}

const POLL_GUARD_MS = 15_000;
const LINKED_QUEUE_COUNT = 300;

describe("stopped and edited meeting Transcript priority and mid-call missing file (#462)", () => {
  test("after Stop with hundreds of Linked files queued, the meeting's saved Transcript is read within the first few jobs and its summary starts without waiting for the folder", async () => {
    const calls: ModelCall[] = [];
    let summaryCall: ModelCall | null = null;
    let linkedReadyAtSummaryStart = -1;
    let linkedReadyAtSave = 0;
    const linkedReady = new Set<string>();
    // How many files were read between each save of the Transcript and its own read. Counted from
    // the save, not from Stop: what Stop writes first takes as long as the machine needs (#4184).
    let transcriptId: string | null = null;
    let readSinceSave: number | null = null;
    const readBeforeTranscript: number[] = [];

    const models = scriptedModels(
      recordingModel(calls, (call) => {
        if (!summaryCall) {
          summaryCall = call;
          linkedReadyAtSummaryStart = linkedReady.size;
        }
      }),
    );

    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [TURN_0, TURN_2], theirLines: [TURN_1, TURN_3] },
    });
    const scanFolder = await populateFolder(LINKED_QUEUE_COUNT);

    const stopEvents = core.on("document.status", (doc) => {
      if (doc.linkedFolderId !== null && doc.status === "ready") linkedReady.add(doc.id);
      if (doc.id === transcriptId && doc.status === "queued" && readSinceSave === null) {
        readSinceSave = 0;
        linkedReadyAtSave = linkedReady.size;
      }
      if (doc.status !== "extracting" || readSinceSave === null) return;
      if (doc.id === transcriptId) {
        readBeforeTranscript.push(readSinceSave);
        readSinceSave = null;
      } else readSinceSave += 1;
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });

      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      record(3 * SECOND, ["microphone"]);
      const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
      transcriptId = first.documentId as string;
      await waitForProcessing(core, [transcriptId]);

      await core.addLinkedFolder(scanFolder);
      await expect
        .poll(
          async () => (await core.listDocuments()).filter((d) => d.linkedFolderId !== null).length,
          {
            timeout: 60_000,
          },
        )
        .toBe(LINKED_QUEUE_COUNT);

      record(5 * SECOND, ["system", "microphone"]);
      await until(core, meeting.id, (t) => t.lines >= 4);

      readBeforeTranscript.length = 0;
      await core.stopMeeting(meeting.id);

      await expect.poll(() => summaryCall, { timeout: 60_000 }).not.toBeNull();

      expect(readBeforeTranscript).not.toEqual([]);
      expect(Math.max(...readBeforeTranscript)).toBeLessThanOrEqual(5);
      expect(linkedReadyAtSummaryStart - linkedReadyAtSave).toBeLessThan(50);

      const prompt = (summaryCall as unknown as ModelCall).prompt;
      for (const line of [TURN_0, TURN_1, TURN_2, TURN_3]) {
        expect(prompt).toContain(line);
      }
    } finally {
      stopEvents();
      core.close();
    }
  }, 60_000);

  test("a saved meeting Transcript edited by the User later jumps ahead of queued Linked files once, and a non-save retry waits in FIFO order", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    const manualWatch = createManualWatcher();
    let enteredDecode = () => {};
    let decodeHold = Promise.resolve();
    let releaseDecode = () => {};
    const armBlocker = () => {
      const entered = new Promise<void>((resolve) => {
        enteredDecode = resolve;
      });
      decodeHold = new Promise<void>((resolve) => {
        releaseDecode = resolve;
      });
      return entered;
    };

    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [TURN_0, TURN_2], theirLines: [TURN_1] },
      adapters: {
        linkedFolders: { watch: manualWatch.watch },
        textRecognizer: pictureRecognizer(["Blocker picture"]),
        textRecognitionModelSource: NO_MODEL_FILES,
        decodePicture: async () => {
          enteredDecode();
          await decodeHold;
          return null;
        },
      },
    });
    const extractingOrder: string[] = [];
    const stopOrder = core.on("document.status", (doc) => {
      if (doc.status === "extracting") extractingOrder.push(doc.id);
    });
    try {
      const sources = await createSourceFolder();
      const linkedDir = await populateFolder(20);

      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      record(3 * SECOND, ["microphone"]);
      const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
      const transcriptId = first.documentId as string;
      await waitForProcessing(core, [transcriptId]);
      await core.stopMeeting(meeting.id);
      await until(core, meeting.id, (t) => t.state === "saved");
      await waitForProcessing(core, [transcriptId]);

      const transcriptDoc = (await core.listDocuments()).find((d) => d.id === transcriptId);
      if (!transcriptDoc) throw new Error("No transcript doc");

      // Block the worker and queue 20 Linked files (this pass also registers the single watcher).
      const blocker1Entered = armBlocker();
      const [blocker1] = (
        await core.addDocuments([await writeSourceFile(sources, "Blocker1.heic", heifBytes())])
      ).documents;
      if (!blocker1) throw new Error("No blocker1");
      await blocker1Entered;

      await core.addLinkedFolder(linkedDir);
      await expect
        .poll(
          async () => (await core.listDocuments()).filter((d) => d.linkedFolderId !== null).length,
          { timeout: POLL_GUARD_MS },
        )
        .toBe(20);
      await expect
        .poll(() => manualWatch.hasFolder(dirname(transcriptDoc.path)), { timeout: POLL_GUARD_MS })
        .toBe(true);

      // Edit the saved Transcript file on disk: this one save jumps ahead of all 20 Linked files.
      const editedLine = "Edited after stop: send the revised pricing sheet on Friday.";
      const editedVtt = [
        "WEBVTT",
        "",
        "00:00:00.000 --> 00:00:02.000",
        `<v Me>${TURN_0}`,
        "",
        "00:00:03.000 --> 00:00:05.000",
        `<v Me>${editedLine}`,
        "",
      ].join("\n");
      await writeFile(transcriptDoc.path, editedVtt, "utf8");
      manualWatch.notify(transcriptDoc.path);
      await expect
        .poll(async () => (await core.listDocuments()).find((d) => d.id === transcriptId)?.status, {
          timeout: POLL_GUARD_MS,
        })
        .toBe("queued");

      extractingOrder.length = 0;
      releaseDecode();
      await waitForProcessing(core, [transcriptId]);
      expect(extractingOrder[0]).toBe(transcriptId);

      // Drain remaining Linked files before testing a non-save retry.
      const allIds = (await core.listDocuments()).map((d) => d.id);
      await waitForProcessing(core, allIds);

      // Force a failure on the Transcript so core.retryDocument can re-queue it without a new save.
      await writeFile(transcriptDoc.path, Uint8Array.from([0x00, 0x01, 0x02, 0x03, 0x00, 0xff]));
      manualWatch.notify(transcriptDoc.path);
      await expect
        .poll(
          async () =>
            (await core.listDocuments()).find((d) => d.id === transcriptId)?.failure?.reason,
          { timeout: POLL_GUARD_MS },
        )
        .toBe("binary");

      const blocker2Entered = armBlocker();
      const [blocker2] = (
        await core.addDocuments([await writeSourceFile(sources, "Blocker2.heic", heifBytes())])
      ).documents;
      if (!blocker2) throw new Error("No blocker2");
      await blocker2Entered;

      const [beforeRetry] = (
        await core.addDocuments([
          await writeSourceFile(sources, "BeforeRetry.txt", "Queued before transcript retry.\n"),
        ])
      ).documents;
      if (!beforeRetry) throw new Error("No beforeRetry");

      await core.retryDocument(transcriptId);
      await expect
        .poll(async () => (await core.listDocuments()).find((d) => d.id === transcriptId)?.status, {
          timeout: POLL_GUARD_MS,
        })
        .toBe("queued");

      extractingOrder.length = 0;
      releaseDecode();
      await waitForProcessing(core, [blocker2.id, beforeRetry.id, transcriptId]);
      expect(extractingOrder.filter((id) => [beforeRetry.id, transcriptId].includes(id))).toEqual([
        beforeRetry.id,
        transcriptId,
      ]);
    } finally {
      stopOrder();
      releaseDecode();
      core.close();
    }
  });

  test("two meetings stopped one after the other are both read before queued Linked files, in the order saved", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    let enteredDecode = () => {};
    let decodeHold = Promise.resolve();
    let releaseDecode = () => {};
    const armBlocker = () => {
      const entered = new Promise<void>((resolve) => {
        enteredDecode = resolve;
      });
      decodeHold = new Promise<void>((resolve) => {
        releaseDecode = resolve;
      });
      return entered;
    };

    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: {
        lines: [TURN_0, TURN_2, "Second meeting opening line.", "Second meeting closing line."],
        theirLines: [TURN_1, TURN_3],
      },
      adapters: {
        textRecognizer: pictureRecognizer(["Blocker picture"]),
        textRecognitionModelSource: NO_MODEL_FILES,
        decodePicture: async () => {
          enteredDecode();
          await decodeHold;
          return null;
        },
      },
    });
    const extractingOrder: string[] = [];
    const stopOrder = core.on("document.status", (doc) => {
      if (doc.status === "extracting") extractingOrder.push(doc.id);
    });
    try {
      const sources = await createSourceFolder();
      const linkedDir = await populateFolder(30);

      // Meeting 1 records turn 1, pauses, and finishes indexing its flushed lines before the blocker.
      const meeting1 = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting1.id, systemAudio: true });
      record(3 * SECOND, ["microphone"]);
      const first1 = await until(core, meeting1.id, (t) => t.lines >= 1 && t.documentId !== null);
      const doc1Id = first1.documentId as string;
      await waitForProcessing(core, [doc1Id]);
      await core.pauseMeeting(meeting1.id);
      await until(core, meeting1.id, (t) => t.lines >= 2);
      await expect
        .poll(
          async () =>
            (await core.readDocumentText(doc1Id)).pages.map((page) => page.text).join("\n"),
          { timeout: POLL_GUARD_MS },
        )
        .toContain(TURN_2);
      await waitForProcessing(core, [doc1Id]);

      // Meeting 2 records turn 1, pauses, and finishes indexing its flushed lines before the blocker.
      const meeting2 = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting2.id, systemAudio: true });
      record(3 * SECOND, ["microphone"]);
      const first2 = await until(core, meeting2.id, (t) => t.lines >= 1 && t.documentId !== null);
      const doc2Id = first2.documentId as string;
      await waitForProcessing(core, [doc2Id]);
      await core.pauseMeeting(meeting2.id);
      await until(core, meeting2.id, (t) => t.lines >= 2);
      await expect
        .poll(
          async () =>
            (await core.readDocumentText(doc2Id)).pages.map((page) => page.text).join("\n"),
          { timeout: POLL_GUARD_MS },
        )
        .toContain("Second meeting closing line.");
      await waitForProcessing(core, [doc2Id]);

      // Hold the worker with a blocker and queue 30 Linked files.
      const blockerEntered = armBlocker();
      const [blocker] = (
        await core.addDocuments([await writeSourceFile(sources, "Blocker.heic", heifBytes())])
      ).documents;
      if (!blocker) throw new Error("No blocker");
      await blockerEntered;

      await core.addLinkedFolder(linkedDir);
      await expect
        .poll(
          async () => (await core.listDocuments()).filter((d) => d.linkedFolderId !== null).length,
          { timeout: POLL_GUARD_MS },
        )
        .toBe(30);

      // Record a new turn on Meeting 1 and Stop it, then record a new turn on Meeting 2 and Stop it.
      await core.resumeMeeting(meeting1.id);
      record(3 * SECOND, ["system"]);
      await until(core, meeting1.id, (t) => t.lines >= 3);
      const stop1 = core.stopMeeting(meeting1.id);
      await until(core, meeting1.id, (t) => t.state === "saved");
      await expect
        .poll(async () => (await core.listDocuments()).find((d) => d.id === doc1Id)?.status, {
          timeout: POLL_GUARD_MS,
        })
        .toBe("queued");

      await core.resumeMeeting(meeting2.id);
      record(3 * SECOND, ["system"]);
      await until(core, meeting2.id, (t) => t.lines >= 3);
      const stop2 = core.stopMeeting(meeting2.id);
      await until(core, meeting2.id, (t) => t.state === "saved");
      await expect
        .poll(async () => (await core.listDocuments()).find((d) => d.id === doc2Id)?.status, {
          timeout: POLL_GUARD_MS,
        })
        .toBe("queued");

      extractingOrder.length = 0;
      releaseDecode();
      await Promise.all([stop1, stop2]);
      await waitForProcessing(core, [doc1Id, doc2Id]);

      expect(extractingOrder.slice(0, 2)).toEqual([doc1Id, doc2Id]);
    } finally {
      stopOrder();
      releaseDecode();
      core.close();
    }
  });

  test("deleting the call's Transcript file mid-call hands over all written turns marked as behind on repeated presses, then recovers after the next write recreates it", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: {
        lines: [TURN_0, TURN_2, TURN_4],
        theirLines: [TURN_1, TURN_3],
      },
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const folder = await core.createLibraryGroup({ name: "Renewal", description: "" });
      const sources = await createSourceFolder();
      const added = await core.addDocuments([
        await writeSourceFile(sources, "European plan.txt", `${PRICE_LINE}\n`),
      ]);
      const policyDoc = added.documents[0];
      if (!policyDoc) throw new Error("No policy doc");
      await waitForProcessing(core, [policyDoc.id]);
      await core.moveToFolder({ documentIds: [policyDoc.id], folderId: folder.id });

      const meeting = await core.createMeeting({ folderId: folder.id });
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      record(3 * SECOND, ["microphone"]);
      const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
      const transcriptId = first.documentId as string;
      await waitForProcessing(core, [transcriptId]);

      record(5 * SECOND, ["system"]);
      const beforeDelete = await until(core, meeting.id, (t) => t.lines >= 4);

      const transcriptDoc = (await core.listDocuments()).find((d) => d.id === transcriptId);
      if (!transcriptDoc) throw new Error("No transcript doc");
      await rm(transcriptDoc.path);
      expect(existsSync(transcriptDoc.path)).toBe(false);

      // Press 1: file is deleted on disk -> hands over all written turns with behind mark.
      const firstPress = await press(core, meeting, "answer");
      const firstPrompt = calls[0]?.prompt ?? "";
      const firstTranscript = expectFourNamedTurns(firstPrompt);
      expect(shownPassages(firstTranscript)).toEqual([]);
      expect(block(firstPrompt, "document-text") ?? "").not.toContain(TURN_0);
      expect(firstPress.answer.steps?.textBehind).toBe(true);
      expect(firstPress.answer.text).toMatch(
        /^The live text is behind, so this rests on the lines so far\.\n\n/,
      );

      // Press 2: file is still deleted on disk -> still hands over all written turns with behind mark.
      expect(existsSync(transcriptDoc.path)).toBe(false);
      const secondPress = await press(core, meeting, "answer");
      const secondPrompt = calls[1]?.prompt ?? "";
      const secondTranscript = expectFourNamedTurns(secondPrompt);
      expect(shownPassages(secondTranscript)).toEqual([]);
      expect(secondPress.answer.steps?.textBehind).toBe(true);
      expect(secondPress.answer.text).toMatch(
        /^The live text is behind, so this rests on the lines so far\.\n\n/,
      );

      // Next write recreates the file; the press after it is current with indexed Passages.
      record(3 * SECOND, ["microphone"]);
      await until(core, meeting.id, (t) => t.lines > beforeDelete.lines);
      expect(existsSync(transcriptDoc.path)).toBe(true);
      const thirdPress = await press(core, meeting, "answer");
      const thirdPrompt = calls[2]?.prompt ?? "";
      const thirdTranscript = expectFourNamedTurns(thirdPrompt);
      expect(thirdTranscript).toContain(TURN_4);
      expect(shownPassages(thirdTranscript).length).toBeGreaterThan(0);
      expect(thirdPress.answer.steps?.textBehind).toBeUndefined();
      const recoveredDoc = (await core.listDocuments()).find((d) => d.id === transcriptId);
      expect(recoveredDoc?.fileStatus).toBe("available");
    } finally {
      core.close();
    }
  });
});
