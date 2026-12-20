/**
 * Weekly `model_spend_week` reporting (`core/modelSpend.ts`), per-run spend lookup (`meter.runSpent`)
 * and `chat.modelShape` reached through live call help (`core.askMeetingQuestion`),
 * `core.estimateAnswerCheck`, `core.checkAnswerAgain` and `core.prepareChatModel`.
 */
import { join } from "node:path";
import { generateText } from "ai";
import { describe, expect, onTestFinished, test } from "vitest";
import { DATABASE_FILE, type UsageDataSender, type UsageEventMessage } from "../../src/core";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { openDatabase } from "../../src/core/storage";
import { answerEnded, shownPassages } from "../helpers/citations";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { type ReportedUsage, scriptedModel } from "../helpers/models";
import { inProcessTranscriber, NO_TRANSCRIPTION_FILES, until } from "../helpers/transcription";

const TUESDAY = "2026-11-10T10:00:00.000Z";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const USAGE: ReportedUsage = {
  inputTokens: { total: 1_000, noCache: 1_000, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 500, text: 500, reasoning: undefined },
};

function fakeSender() {
  const sent: UsageEventMessage[] = [];
  const sender: UsageDataSender = {
    service: { id: "https://analytics.example.com", name: "PostHog" },
    testerBuild: false,
    appVersion: "1.0.0",
    setEnabled: () => {},
    capture: (message) => {
      sent.push(message);
    },
    captureOnce: () => {},
  };
  return { sender, sent };
}

describe("model spend weekly report, runSpent and modelShape via call help", () => {
  test("tallies call help answers, reports mixed weekly model_spend_week, and estimates/checks Answer spend", async () => {
    const clock = manualClock(TUESDAY);
    const dataDir = await createTempDataFolder();
    const first = fakeSender();
    const capture = createFakeCapture({ now: () => clock.now().getTime() });
    const engine = inProcessTranscriber({
      lines: ["What is the contract renewal notice period?"],
      theirLines: ["It is sixty days before the term ends."],
    });
    const quote = "The renewal notice period is sixty days.";

    let judgedBatches = 0;
    const model = scriptedModel(
      (call) => {
        const searches = call.results.filter((result) => result.tool === "search_documents");
        if (searches.length === 0) {
          return {
            calls: [{ tool: "search_documents", input: { query: "renewal notice period" } }],
            usage: USAGE,
          };
        }
        if (!call.results.some((result) => result.tool === "cite")) {
          const passages = searches.flatMap((each) => shownPassages(each.text));
          const hit = passages.find((each) => each.text.includes(quote));
          if (hit) {
            return {
              calls: [
                { tool: "cite", input: { citations: [{ marker: 1, passage: hit.id, quote }] } },
              ],
              usage: USAGE,
            };
          }
        }
        return { text: "The notice period is sixty days[^1].", usage: USAGE };
      },
      {
        generate: (call) => {
          if (call.question === "sentence-batch") {
            judgedBatches++;
            return {
              text: JSON.stringify({
                sentences: [
                  {
                    number: 1,
                    kind: "fact",
                    verdict: "supported",
                    roles: "same",
                    time: "same",
                    quoted: "states",
                    says: "The document states sixty days.",
                  },
                ],
              }),
              usage: USAGE,
            };
          }
          return { text: '{"tagged":[]}', usage: USAGE };
        },
      },
    );

    const core = startCore(dataDir, {
      now: clock.now,
      createChatModel: () => model,
      usageData: first.sender,
      audioCapture: capture,
      transcriber: engine.transcriber,
      transcriptionModelSource: NO_TRANSCRIPTION_FILES,
      transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
    });
    onTestFinished(() => core.close());
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
    await core.updatePrivacySettings({ usageData: true });
    await core.updateSettings({ device: { meetingNoticeAccepted: true } });

    const openai = await core.saveChatProvider({
      kind: "openai",
      apiKey: "sk-test",
      modelId: "gpt-4-turbo",
    });
    if (openai.service) {
      await core.allowDataFlow("chat", openai.service.id);
      await core.allowDataFlow("checks", openai.service.id);
    }

    const sources = await createSourceFolder();
    await addAndProcess(core, [
      await writeSourceFile(sources, "Contract.md", `# Contract\n\n${quote}\n`),
    ]);

    // Start a live call and ask two call help questions (emits answer.started twice ->
    // answerStarted + answersIn increment 0 -> 1 -> 2, and writes per-token model_spend).
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    for (let t = 0; t < 4000; t += 500) {
      clock.advance(500);
      capture.push("microphone", 500, t < 2000);
      capture.push("system", 500, t >= 2000);
    }
    await until(core, meeting.id, (transcript) => transcript.lines >= 1);

    const asked1 = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What is the renewal notice period?",
    });
    if (!asked1.asked) throw new Error("First call help question was not asked.");
    await answerEnded(core, asked1.answerId);

    const asked2 = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "Repeat the notice period.",
    });
    if (!asked2.asked) throw new Error("Second call help question was not asked.");
    await answerEnded(core, asked2.answerId);

    // Mark the stored Answer's citation as needing a re-check (as an earlier Conversation left it)
    // so estimateAnswerCheck (chat.modelShape) and checkAnswerAgain (meter.runSpent) both run.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const row = db.get<{ citations: string }>(
        "SELECT citations FROM conversation_messages WHERE id = ?",
        [asked1.answerId],
      );
      const parsed = JSON.parse(row?.citations ?? "[]") as Record<string, unknown>[];
      expect(parsed.length).toBeGreaterThan(0);
      const unchecked = parsed.map((each) => ({
        ...each,
        check: "not-checked",
        checkReason: "check-failed",
      }));
      db.run("UPDATE conversation_messages SET citations = ? WHERE id = ?", [
        JSON.stringify(unchecked),
        asked1.answerId,
      ]);
    } finally {
      db.close();
    }

    const estimate = await core.estimateAnswerCheck({
      conversationId: asked1.conversation.id,
      answerId: asked1.answerId,
    });
    expect(estimate).not.toBeNull();
    if (estimate?.billing !== "per-token" || !estimate.upTo?.cost) {
      throw new Error(`Expected per-token estimate with upTo cost: ${JSON.stringify(estimate)}`);
    }
    // gpt-4-turbo's maxOutput (4,096) comes from chat.modelShape(); without it sentence-batch asks 5,300 output tokens (raising the estimate above $0.52).
    expect(estimate.upTo.cost.amount).toBeGreaterThan(0.4);
    expect(estimate.upTo.cost.amount).toBeLessThanOrEqual(0.52);

    await core.checkAnswerAgain({
      conversationId: asked1.conversation.id,
      answerId: asked1.answerId,
      limit: estimate.upTo.cost,
    });
    expect(judgedBatches).toBe(1);
    const afterCheck = await core.getConversation(asked1.conversation.id);
    const checkedAnswer = afterCheck.messages.find((each) => each.id === asked1.answerId);
    expect(checkedAnswer?.kind === "answer" && checkedAnswer.citations[0]?.check).toBe("found");

    // Also make one local Ollama call in the same week so route becomes "mixed".
    const ollama = await core.saveChatProvider({ kind: "ollama", modelId: "qwen3.5:4b" });
    const prepared = await core.prepareChatModel({
      providerId: ollama.id,
      modelId: "qwen3.5:4b",
    });
    await generateText({ model: prepared.model, prompt: "Hello", maxRetries: 0 });
    await core.close();

    // Advance one full week and reopen: modelSpend emits model_spend_week with mixed route and 2 questions.
    clock.advance(WEEK_MS);
    const nextWeek = fakeSender();
    const core2 = startCore(dataDir, {
      now: clock.now,
      createChatModel: () => model,
      usageData: nextWeek.sender,
    });
    onTestFinished(() => core2.close());

    const spendEvents = nextWeek.sent
      .filter((each) => each.event === "model_spend_week")
      .map((each) => each.properties);
    expect(spendEvents).toEqual([
      expect.objectContaining({
        route: "mixed",
        provider_kind: "openai",
        questions: 2,
      }),
    ]);
  });
});
