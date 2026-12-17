/**
 * Live-call help always reads the Transcript as it stands at the press (#462):
 * never an older snapshot handed over as if current, never "Speaker ?" for
 * lines the app has already named, even during a Library pass, a 2,000-file
 * Linked folder scan, or slow extraction.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Core, Meeting, MeetingHelpKind, TextRecognizer } from "../../src/core";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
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
const PRICE_LINE = "European plan stores every customer record and audit log in Frankfurt.";

const ZH_TURN_0 = "感谢今天一起讨论第四季度企业版续约方案。";
const ZH_TURN_1 = "请问欧洲版的数据实际会保存在哪里？";
const ZH_TURN_2 = "所有客户数据都保存在法兰克福，并使用客户自管密钥。";
const ZH_TURN_3 = "审计日志和每周加密备份也都在法兰克福吗？";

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

function recordingModel(calls: ModelCall[], citeFound = false) {
  return scriptedModel((call) => {
    calls.push(call);
    if (citeFound && !call.results.some((result) => result.tool === "cite")) {
      const [found] = shownPassages(block(call.prompt, "found-in-documents") ?? "");
      if (found) {
        return {
          calls: [
            {
              tool: "cite",
              input: {
                citations: [
                  { marker: 1, passage: found.id, quote: PRICE_LINE },
                  // Attempt to cite a non-existent Passage id: must be rejected by citing.
                  { marker: 2, passage: "P99", quote: TURN_1 },
                ],
              },
            },
          ],
        };
      }
    }
    return {
      text: citeFound
        ? "★ Customer records and audit logs stay in Frankfurt [^1].\n→ answers directly"
        : "★ Customer records stay in Frankfurt.\n→ answers directly",
    };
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

async function askInNote(core: Core, mindId: string, text: string) {
  const result = await core.askInConversation({ conversationId: null, mindId, text });
  if (!result.asked) throw new Error(`Not asked: ${JSON.stringify(result)}`);
  expect((await answerEnded(core, result.answerId)).event).toBe("finished");
  const { messages } = await core.getConversation(result.conversation.id);
  const answer = messages.find((message) => message.id === result.answerId);
  if (answer?.kind !== "answer") throw new Error("No Answer.");
  return { result, answer };
}

async function populateFolder(count: number): Promise<string> {
  const folder = await createSourceFolder();
  const batch = 50;
  for (let start = 0; start < count; start += batch) {
    const end = Math.min(count, start + batch);
    await Promise.all(
      Array.from({ length: end - start }, (_, offset) => {
        const index = start + offset;
        return writeFile(
          join(folder, `note-${String(index).padStart(4, "0")}.txt`),
          `Background document ${index} for library scan coverage.\n`.repeat(10),
        );
      }),
    );
  }
  return folder;
}

function expectFourNamedTurns(prompt: string, turns = [TURN_0, TURN_1, TURN_2, TURN_3]) {
  const transcript = block(prompt, "live-transcript") ?? "";
  for (const line of turns) expect(transcript).toContain(line);
  expect(transcript).toMatch(/\[\d+:\d{2} Me\] /);
  expect(transcript).toMatch(/\[\d+:\d{2} Them\] /);
  expect(prompt).not.toContain("Speaker ?");
  return transcript;
}

describe("Live-call help reads what was just said (#462)", { timeout: 60_000 }, () => {
  test("Case 1: idle Library delivers all four named turns as citable Passages without behind", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [TURN_0, TURN_2], theirLines: [TURN_1, TURN_3] },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });

    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(3 * SECOND, ["microphone"]);
    const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
    await waitForProcessing(core, [first.documentId as string]);

    record(5 * SECOND, ["system", "microphone"]);
    await until(core, meeting.id, (t) => t.lines >= 4);

    const { answer } = await press(core, meeting, "answer");
    const transcript = expectFourNamedTurns(calls[0]?.prompt ?? "");
    expect(shownPassages(transcript).length).toBeGreaterThan(0);
    expect(answer.steps?.textBehind).toBeUndefined();
  });

  test("Case 2: a Library pass under way while turns 1 to 3 arrive still hands the press all four named turns", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [TURN_0, TURN_2], theirLines: [TURN_1, TURN_3] },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const scanFolder = await populateFolder(500);

    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(3 * SECOND, ["microphone"]);
    const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
    await waitForProcessing(core, [first.documentId as string]);

    await core.addLinkedFolder(scanFolder);
    record(5 * SECOND, ["system", "microphone"]);
    await until(core, meeting.id, (t) => t.lines >= 4);

    const { answer } = await press(core, meeting, "answer");
    const transcript = expectFourNamedTurns(calls[0]?.prompt ?? "");
    expect(shownPassages(transcript).length).toBeGreaterThan(0);
    expect(answer.steps?.textBehind).toBeUndefined();
  });

  test("Case 3: extraction busy 1 s waits for the refreshed Passages and finishes without behind", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    let enteredDecode!: () => void;
    const decodeEntered = new Promise<void>((resolve) => {
      enteredDecode = resolve;
    });
    let releaseDecode!: () => void;
    const decodeHold = new Promise<void>((resolve) => {
      releaseDecode = resolve;
    });

    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [TURN_0, TURN_2], theirLines: [TURN_1, TURN_3] },
      adapters: {
        textRecognizer: pictureRecognizer(["Slow picture"]),
        textRecognitionModelSource: NO_MODEL_FILES,
        decodePicture: async () => {
          enteredDecode();
          await decodeHold;
          return null;
        },
      },
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      record(3 * SECOND, ["microphone"]);
      const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
      await waitForProcessing(core, [first.documentId as string]);

      await core.pauseMeeting(meeting.id);
      const sources = await createSourceFolder();
      await core.addDocuments([await writeSourceFile(sources, "Slow1s.heic", heifBytes())]);
      await decodeEntered;
      await core.resumeMeeting(meeting.id);

      record(5 * SECOND, ["system", "microphone"]);
      await until(core, meeting.id, (t) => t.lines >= 4);

      timer = setTimeout(releaseDecode, 1_000);
      const { answer } = await press(core, meeting, "answer");

      const transcript = expectFourNamedTurns(calls[0]?.prompt ?? "");
      expect(shownPassages(transcript).length).toBeGreaterThan(0);
      expect(answer.steps?.textBehind).toBeUndefined();
    } finally {
      if (timer) clearTimeout(timer);
      releaseDecode();
    }
  });

  test("Case 4: extraction busy past 3 s falls back to written turns, sets behind, keeps stale snapshot out of document-text, and cites only existing Passages", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls, true));
    let enteredDecode!: () => void;
    const decodeEntered = new Promise<void>((resolve) => {
      enteredDecode = resolve;
    });
    let releaseDecode!: () => void;
    const decodeHold = new Promise<void>((resolve) => {
      releaseDecode = resolve;
    });

    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [TURN_0, TURN_2], theirLines: [TURN_1, TURN_3] },
      adapters: {
        textRecognizer: pictureRecognizer(["Slow picture"]),
        textRecognitionModelSource: NO_MODEL_FILES,
        decodePicture: async () => {
          enteredDecode();
          await decodeHold;
          return null;
        },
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
      await waitForProcessing(core, [first.documentId as string]);

      await core.pauseMeeting(meeting.id);
      await core.addDocuments([await writeSourceFile(sources, "Blocker.heic", heifBytes())]);
      await decodeEntered;
      await core.resumeMeeting(meeting.id);

      record(5 * SECOND, ["system", "microphone"]);
      await until(core, meeting.id, (t) => t.lines >= 4);

      const { answer } = await press(core, meeting, "answer");

      const prompt = calls[0]?.prompt ?? "";
      const transcript = expectFourNamedTurns(prompt);
      // Written fallback lines carry no Passage ids so nothing can mint a fake Citation to them.
      expect(shownPassages(transcript)).toEqual([]);
      // Stale Turn-0 snapshot never leaks into <document-text> or <found-in-documents>.
      const docText = block(prompt, "document-text") ?? "";
      expect(docText).toContain(PRICE_LINE);
      expect(docText).not.toContain("Speaker ?");
      expect(docText).not.toContain(TURN_0);
      expect(answer.steps?.textBehind).toBe(true);
      expect(answer.text).toMatch(
        /^The live text is behind, so this rests on the lines so far\.\n\n/,
      );
      // Only the real Policy Document Citation survived; the non-existent P99 Citation was rejected.
      expect(answer.citations).toHaveLength(1);
      expect(answer.citations[0]?.documentId).toBe(policyDoc.id);
    } finally {
      releaseDecode();
    }
  });

  test("Case 5: a Linked folder scan of 2,000 files under way does not block or stale live-call help", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [TURN_0, TURN_2], theirLines: [TURN_1, TURN_3] },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const scanFolder = await populateFolder(2_000);

    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(3 * SECOND, ["microphone"]);
    const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
    await waitForProcessing(core, [first.documentId as string]);

    await core.addLinkedFolder(scanFolder);
    record(5 * SECOND, ["system", "microphone"]);
    await until(core, meeting.id, (t) => t.lines >= 4);

    const { answer } = await press(core, meeting, "answer");
    const transcript = expectFourNamedTurns(calls[0]?.prompt ?? "");
    expect(shownPassages(transcript).length).toBeGreaterThan(0);
    expect(answer.steps?.textBehind).toBeUndefined();
  });

  test("Case 6: first two turns only reflect the Speaker ? to Me rename immediately", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [TURN_0], theirLines: [TURN_1] },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const scanFolder = await populateFolder(300);

    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(3 * SECOND, ["microphone"]);
    const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
    await waitForProcessing(core, [first.documentId as string]);

    await core.addLinkedFolder(scanFolder);
    record(3 * SECOND, ["system"]);
    await until(core, meeting.id, (t) => t.lines >= 2);

    const { answer } = await press(core, meeting, "answer");
    const prompt = calls[0]?.prompt ?? "";
    const transcript = block(prompt, "live-transcript") ?? "";
    expect(transcript).toContain(TURN_0);
    expect(transcript).toContain(TURN_1);
    expect(transcript).toMatch(/\[\d+:\d{2} Me\] /);
    expect(transcript).toMatch(/\[\d+:\d{2} Them\] /);
    expect(prompt).not.toContain("Speaker ?");
    expect(answer.steps?.textBehind).toBeUndefined();
  });

  test("Case 7: paused call still prioritizes and refreshes its Transcript ahead of queued Library files", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [TURN_0, TURN_2], theirLines: [TURN_1, TURN_3] },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const scanFolder = await populateFolder(500);

    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(3 * SECOND, ["microphone"]);
    const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
    await waitForProcessing(core, [first.documentId as string]);

    await core.addLinkedFolder(scanFolder);
    record(5 * SECOND, ["system", "microphone"]);
    await until(core, meeting.id, (t) => t.lines >= 4);
    await core.pauseMeeting(meeting.id);

    const { answer } = await press(core, meeting, "answer");
    expectFourNamedTurns(calls[0]?.prompt ?? "");
    expect(answer.steps?.textBehind).toBeUndefined();
  });

  test("Case 8: a question typed in the call's Note reads all four named turns during a Library pass", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [TURN_0, TURN_2], theirLines: [TURN_1, TURN_3] },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const scanFolder = await populateFolder(500);

    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(3 * SECOND, ["microphone"]);
    const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
    await waitForProcessing(core, [first.documentId as string]);

    await core.addLinkedFolder(scanFolder);
    record(5 * SECOND, ["system", "microphone"]);
    await until(core, meeting.id, (t) => t.lines >= 4);

    const { answer } = await askInNote(
      core,
      meeting.mindId,
      "What did they ask about European data storage and backups?",
    );
    expectFourNamedTurns(calls[0]?.prompt ?? "");
    expect(answer.steps?.textBehind).toBeUndefined();
  });

  test("Case 9: Chinese call reads all four named turns during a Library pass and shows Chinese behind notice on extraction timeout", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    let enteredDecode!: () => void;
    const decodeEntered = new Promise<void>((resolve) => {
      enteredDecode = resolve;
    });
    let releaseDecode!: () => void;
    const decodeHold = new Promise<void>((resolve) => {
      releaseDecode = resolve;
    });

    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [ZH_TURN_0, ZH_TURN_2], theirLines: [ZH_TURN_1, ZH_TURN_3] },
      adapters: {
        textRecognizer: pictureRecognizer(["慢图"]),
        textRecognitionModelSource: NO_MODEL_FILES,
        decodePicture: async () => {
          enteredDecode();
          await decodeHold;
          return null;
        },
      },
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await core.updateSettings({ user: { language: "zh-CN" } });
      const scanFolder = await populateFolder(300);

      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      record(3 * SECOND, ["microphone"]);
      const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
      await waitForProcessing(core, [first.documentId as string]);

      await core.addLinkedFolder(scanFolder);
      record(3 * SECOND, ["system"]);
      await until(core, meeting.id, (t) => t.lines >= 2);
      const firstPress = await press(core, meeting, "answer");
      expect(block(calls[0]?.prompt ?? "", "live-transcript") ?? "").toContain(ZH_TURN_1);
      expect(calls[0]?.prompt ?? "").not.toContain("Speaker ?");
      expect(firstPress.answer.steps?.textBehind).toBeUndefined();

      await core.pauseMeeting(meeting.id);
      const sources = await createSourceFolder();
      await core.addDocuments([await writeSourceFile(sources, "BlockerZh.heic", heifBytes())]);
      await decodeEntered;
      await core.resumeMeeting(meeting.id);

      const beforeResume =
        (await core.listMeetings()).find((each) => each.id === meeting.id)?.transcript?.lines ?? 0;
      record(4 * SECOND, ["microphone", "system"]);
      await until(core, meeting.id, (t) => t.lines >= Math.max(4, beforeResume + 2));

      const secondPress = await press(core, meeting, "answer");
      expectFourNamedTurns(calls.at(-1)?.prompt ?? "", [
        ZH_TURN_0,
        ZH_TURN_1,
        ZH_TURN_2,
        ZH_TURN_3,
      ]);
      expect(secondPress.answer.steps?.textBehind).toBe(true);
      expect(secondPress.answer.text).toMatch(/^实时转写跟不上，以下只依据已转写的内容。\n\n/);
    } finally {
      releaseDecode();
    }
  });

  test("Case 10: a Linked-folder Transcript stays in FIFO order while a live call and its Stop save jump ahead", async () => {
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
      engine: { lines: [TURN_0, TURN_2], theirLines: [TURN_1, TURN_3] },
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
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const sources = await createSourceFolder();

      // (a) A .vtt Transcript file in a Linked folder stays in normal FIFO order.
      const blocker1Entered = armBlocker();
      const [blocker1] = (
        await core.addDocuments([await writeSourceFile(sources, "Blocker1.heic", heifBytes())])
      ).documents;
      if (!blocker1) throw new Error("No blocker1");
      await blocker1Entered;

      const [firstTxt] = (
        await core.addDocuments([await writeSourceFile(sources, "First.txt", "First note.\n")])
      ).documents;
      const linkedDir = await createSourceFolder();
      await writeSourceFile(
        linkedDir,
        "Imported.vtt",
        "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n<v Alice>Imported transcript line.\n",
      );
      await core.addLinkedFolder(linkedDir);
      let linkedVttId: string | null = null;
      await expect
        .poll(
          async () => {
            const found = (await core.listDocuments()).find((d) => d.path.endsWith("Imported.vtt"));
            linkedVttId = found?.id ?? null;
            return linkedVttId;
          },
          { timeout: 15_000 },
        )
        .not.toBeNull();
      const [secondTxt] = (
        await core.addDocuments([await writeSourceFile(sources, "Second.txt", "Second note.\n")])
      ).documents;
      if (!firstTxt || !linkedVttId || !secondTxt) throw new Error("Missing queued docs");

      extractingOrder.length = 0;
      releaseDecode();
      await waitForProcessing(core, [blocker1.id, firstTxt.id, linkedVttId, secondTxt.id]);
      expect(
        extractingOrder.filter((id) => [firstTxt.id, linkedVttId, secondTxt.id].includes(id)),
      ).toEqual([firstTxt.id, linkedVttId, secondTxt.id]);

      // (b) A live paused call's Transcript jumps ahead of queued Documents.
      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      record(3 * SECOND, ["microphone"]);
      const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
      const liveDocId = first.documentId as string;
      await waitForProcessing(core, [liveDocId]);

      await core.pauseMeeting(meeting.id);
      const blocker2Entered = armBlocker();
      const [blocker2] = (
        await core.addDocuments([await writeSourceFile(sources, "Blocker2.heic", heifBytes())])
      ).documents;
      if (!blocker2) throw new Error("No blocker2");
      await blocker2Entered;
      await core.resumeMeeting(meeting.id);
      record(3 * SECOND, ["system"]);
      await until(core, meeting.id, (t) => t.lines >= 2);
      await core.pauseMeeting(meeting.id);

      const [beforeLive] = (
        await core.addDocuments([
          await writeSourceFile(sources, "BeforeLive.txt", "Queued before live refresh.\n"),
        ])
      ).documents;
      if (!beforeLive) throw new Error("No beforeLive");

      extractingOrder.length = 0;
      const livePress = press(core, meeting, "answer");
      await expect
        .poll(async () => (await core.listDocuments()).find((d) => d.id === liveDocId)?.status, {
          timeout: 15_000,
        })
        .toBe("queued");
      releaseDecode();
      await livePress;
      await waitForProcessing(core, [blocker2.id, beforeLive.id, liveDocId]);
      expect(extractingOrder.filter((id) => [liveDocId, beforeLive.id].includes(id))).toEqual([
        liveDocId,
        beforeLive.id,
      ]);

      // (c) Once Stop saves the meeting's own Transcript, that one read jumps ahead of earlier Documents.
      const blocker3Entered = armBlocker();
      const [blocker3] = (
        await core.addDocuments([await writeSourceFile(sources, "Blocker3.heic", heifBytes())])
      ).documents;
      if (!blocker3) throw new Error("No blocker3");
      await blocker3Entered;

      const [beforeSaved] = (
        await core.addDocuments([
          await writeSourceFile(sources, "BeforeSaved.txt", "Queued before saved transcript.\n"),
        ])
      ).documents;
      if (!beforeSaved) throw new Error("No beforeSaved");

      await core.resumeMeeting(meeting.id);
      record(3 * SECOND, ["microphone"]);
      await until(core, meeting.id, (t) => t.lines >= 3);
      const stopping = core.stopMeeting(meeting.id);
      await until(core, meeting.id, (t) => t.state === "saved");
      await expect
        .poll(async () => (await core.listDocuments()).find((d) => d.id === liveDocId)?.status, {
          timeout: 15_000,
        })
        .toBe("queued");

      extractingOrder.length = 0;
      releaseDecode();
      await stopping;
      await waitForProcessing(core, [blocker3.id, beforeSaved.id, liveDocId]);
      // Only the order counts: on a busy runner the Transcript can report "extracting" twice.
      expect([
        ...new Set(extractingOrder.filter((id) => [beforeSaved.id, liveDocId].includes(id))),
      ]).toEqual([liveDocId, beforeSaved.id]);
    } finally {
      stopOrder();
      releaseDecode();
    }
  });

  test("Case 11: extraction failing on the new Transcript version falls back to written turns with behind and recovers on a later valid write", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls, true));
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: {
        lines: [TURN_0, TURN_2, "We will send the signed addendum tomorrow."],
        theirLines: [TURN_1, TURN_3],
      },
    });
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

    record(5 * SECOND, ["system", "microphone"]);
    await until(core, meeting.id, (t) => t.lines >= 4);

    // Corrupt the live Transcript file on disk so extraction of the new version fails with "binary".
    const transcriptDoc = (await core.listDocuments()).find((d) => d.id === transcriptId);
    if (!transcriptDoc) throw new Error("No transcript doc");
    await writeFile(transcriptDoc.path, Uint8Array.from([0x00, 0x01, 0x02, 0x03, 0x00, 0xff]));

    const { answer } = await press(core, meeting, "answer");
    const failedDoc = (await core.listDocuments()).find((d) => d.id === transcriptId);
    expect(failedDoc?.failure?.reason).toBe("binary");

    const prompt = calls[0]?.prompt ?? "";
    const transcript = expectFourNamedTurns(prompt);
    expect(shownPassages(transcript)).toEqual([]);
    const docText = block(prompt, "document-text") ?? "";
    expect(docText).toContain(PRICE_LINE);
    expect(docText).not.toContain("Speaker ?");
    expect(docText).not.toContain(TURN_0);
    expect(answer.steps?.textBehind).toBe(true);
    expect(answer.text).toMatch(
      /^The live text is behind, so this rests on the lines so far\.\n\n/,
    );
    expect(answer.citations).toHaveLength(1);
    expect(answer.citations[0]?.documentId).toBe(policyDoc.id);

    // A later turn rewrites a valid WebVTT file; the next press recovers citable Passages cleanly.
    record(3 * SECOND, ["microphone"]);
    await until(core, meeting.id, (t) => t.lines >= 5);
    const recovered = await press(core, meeting, "answer");
    const recoveredDoc = (await core.listDocuments()).find((d) => d.id === transcriptId);
    expect(recoveredDoc?.failure).toBeNull();
    const recoveredTranscript = expectFourNamedTurns(calls.at(-1)?.prompt ?? "");
    expect(recoveredTranscript).toContain("We will send the signed addendum tomorrow.");
    expect(shownPassages(recoveredTranscript).length).toBeGreaterThan(0);
    expect(recovered.answer.steps?.textBehind).toBeUndefined();
  });

  test("Case 12: extraction failing on the very first Transcript version still hands over written turns with behind", async () => {
    const calls: ModelCall[] = [];
    const models = scriptedModels(recordingModel(calls));
    let enteredDecode!: () => void;
    const decodeEntered = new Promise<void>((resolve) => {
      enteredDecode = resolve;
    });
    let releaseDecode!: () => void;
    const decodeHold = new Promise<void>((resolve) => {
      releaseDecode = resolve;
    });

    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
      engine: { lines: [TURN_0], theirLines: [TURN_1] },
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
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const sources = await createSourceFolder();
      await core.addDocuments([await writeSourceFile(sources, "BlockerFirst.heic", heifBytes())]);
      await decodeEntered;

      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      record(3 * SECOND, ["microphone"]);
      const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
      const transcriptId = first.documentId as string;
      const transcriptDoc = (await core.listDocuments()).find((d) => d.id === transcriptId);
      if (!transcriptDoc) throw new Error("No transcript doc");

      // Corrupt the file before its first extraction runs so the Document ends status "failed".
      await writeFile(transcriptDoc.path, Uint8Array.from([0x00, 0x01, 0x02, 0x03, 0x00, 0xff]));
      releaseDecode();
      await expect
        .poll(async () => (await core.listDocuments()).find((d) => d.id === transcriptId)?.status, {
          timeout: 15_000,
        })
        .toBe("failed");

      const { answer } = await press(core, meeting, "answer");
      const transcript = block(calls[0]?.prompt ?? "", "live-transcript") ?? "";
      expect(transcript).toContain(TURN_0);
      expect(shownPassages(transcript)).toEqual([]);
      expect(answer.steps?.textBehind).toBe(true);
      expect(answer.text).toMatch(
        /^The live text is behind, so this rests on the lines so far\.\n\n/,
      );
    } finally {
      releaseDecode();
    }
  });
});
