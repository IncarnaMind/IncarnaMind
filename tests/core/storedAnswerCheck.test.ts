/**
 * Checking an earlier version's stored Conversation Answer again (`core.estimateAnswerCheck` and
 * `core.checkAnswerAgain`): estimating batches and looks, looking in the Answer's scope when a
 * cited Passage doesn't back a sentence, judging uncited sentences against read Passages, and
 * holding batches within the checking limit and monthly cap.
 */
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  type ConversationAnswer,
  createOllamaModels,
  DATABASE_FILE,
  type MarkedCitation,
} from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { checkGenerate, checkReply, isCheckRun, sentenceOf } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import {
  type GenerateCall,
  judgesNothing,
  type ReportedUsage,
  scriptedModel,
  unscripted,
} from "../helpers/models";
import { startOllamaServer } from "../helpers/ollama";

const AT = "2026-10-01T00:00:00.000Z";
const BATCH_USAGE: ReportedUsage = {
  inputTokens: { total: 1_000, noCache: 1_000, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1_500, text: 1_500, reasoning: undefined },
};

function passageRows(dataDir: string, documentId: string) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    return db.all<{ id: string; text: string; page_from: number | null; page_to: number | null }>(
      "SELECT id, text, page_from, page_to FROM passages WHERE document_id = ? ORDER BY position",
      [documentId],
    );
  } finally {
    db.close();
  }
}

function seedStoredAnswer(
  dataDir: string,
  input: {
    conversationId: string;
    answerId: string;
    questionText: string;
    answerText: string;
    providerId: string;
    modelId: string;
    citations: MarkedCitation[];
    readPassages?: string[];
  },
) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const questionId = `${input.answerId}-q`;
    db.run(
      "INSERT INTO conversations (id, auto_title, created_at, updated_at) VALUES (?, ?, ?, ?)",
      [input.conversationId, input.questionText, AT, AT],
    );
    db.run(
      `INSERT INTO conversation_messages
        (id, conversation_id, position, kind, text, folder_asked_in, status, created_at, updated_at)
       VALUES (?, ?, 0, 'question', ?, '', NULL, ?, ?)`,
      [questionId, input.conversationId, input.questionText, AT, AT],
    );
    const steps = input.readPassages ? JSON.stringify({ readPassages: input.readPassages }) : null;
    db.run(
      `INSERT INTO conversation_messages
        (id, conversation_id, position, kind, question_id, text, citations, provider_id, model_id, steps, status, created_at, updated_at)
       VALUES (?, ?, 1, 'answer', ?, ?, ?, ?, ?, ?, 'done', ?, ?)`,
      [
        input.answerId,
        input.conversationId,
        questionId,
        input.answerText,
        JSON.stringify(input.citations),
        input.providerId,
        input.modelId,
        steps,
        AT,
        AT,
      ],
    );
  } finally {
    db.close();
  }
}

function uncheckedCitation(
  marker: number,
  doc: { id: string; name: string; contentHash: string },
  passage: { id: string; page_from: number | null; page_to: number | null },
  quote: string,
): MarkedCitation {
  return {
    marker,
    documentId: doc.id,
    documentName: doc.name,
    contentHash: doc.contentHash,
    passageId: passage.id,
    location: null,
    pageFrom: passage.page_from,
    pageTo: passage.page_to,
    quote,
    check: "not-checked",
    checkReason: null,
  };
}

async function readAnswer(
  core: ReturnType<typeof startCore>,
  conversationId: string,
  answerId: string,
): Promise<ConversationAnswer> {
  const { messages } = await core.getConversation(conversationId);
  const answer = messages.find((message) => message.id === answerId);
  if (answer?.kind !== "answer") throw new Error("Missing stored Answer.");
  return answer;
}

describe("Stored Conversation Answer checks", { timeout: 60_000 }, () => {
  test("checkAnswerAgain looks in scope for an unsupported sentence and keeps unbacked verdicts", async () => {
    const AGE = "Our two kilns are fourteen years old.";
    const SUPPLIER = "Supplier: Hartwell Kilns";
    const OTHER = "The kilns run on natural gas.";
    const looked: string[] = [];
    const plans = {
      "The kilns are supplied by Hartwell Kilns.": {
        query: "Hartwell Kilns",
        verdict: "supported" as const,
        says: "Supply names Hartwell Kilns.",
        quote: SUPPLIER,
      },
      "The kilns run on electric power.": {
        query: "electric power",
        verdict: "contradicted" as const,
        says: "Supply states the kilns run on natural gas.",
        quote: OTHER,
      },
    };
    const model = scriptedModel(
      (call) => {
        if (isCheckRun(call)) {
          looked.push(sentenceOf(call));
          return checkReply(call, plans);
        }
        return { text: "" };
      },
      {
        generate: (call) => {
          if (call.question === "restate") return checkGenerate(plans)(call);
          if (call.question !== "sentence-batch") return judgesNothing(call);
          const asked = [
            ...call.prompt.matchAll(/<sentence number="(\d+)">\n([\s\S]*?)\n<\/sentence>/g),
          ];
          return {
            text: JSON.stringify({
              sentences: asked.map(([, number, sentence = ""]) => ({
                number: Number(number),
                kind: "fact",
                verdict: sentence.includes("fourteen") ? "supported" : "not found",
                roles: "same",
                time: "same",
                quoted: "states",
                says: sentence.includes("fourteen")
                  ? "Kilns states the age."
                  : "The cited Passage doesn't say so.",
              })),
            }),
          };
        },
      },
    );
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { createChatModel: () => model });
    const provider = await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createTempDataFolder();
    const [kilnsDoc, supplyDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Kilns.md", `${AGE}\n`),
      await writeSourceFile(sources, "Supply.md", `${SUPPLIER}\n\n${OTHER}\n`),
    ]);
    if (!kilnsDoc || !supplyDoc) throw new Error("Documents not added.");
    const [kilnsPassage] = passageRows(dataDir, kilnsDoc.id);
    if (!kilnsPassage) throw new Error("Passage not indexed.");

    seedStoredAnswer(dataDir, {
      conversationId: "conv-look",
      answerId: "ans-look",
      questionText: "What do the files say about the kilns?",
      answerText:
        "The kilns are fourteen years old[^1]. The kilns are supplied by Hartwell Kilns[^2]. The kilns run on electric power[^3].",
      providerId: provider.id,
      modelId: "local-model",
      citations: [
        uncheckedCitation(1, kilnsDoc, kilnsPassage, AGE),
        uncheckedCitation(2, kilnsDoc, kilnsPassage, AGE),
        uncheckedCitation(3, kilnsDoc, kilnsPassage, AGE),
      ],
    });

    await core.checkAnswerAgain({ conversationId: "conv-look", answerId: "ans-look" });
    const checked = await readAnswer(core, "conv-look", "ans-look");

    expect([...new Set(looked)]).toEqual([
      "The kilns are supplied by Hartwell Kilns.",
      "The kilns run on electric power.",
    ]);
    expect(checked.citations.find((c) => c.marker === 1)?.check).toBe("found");
    expect(checked.citations.find((c) => c.marker === 2)?.check).toBe("found");
    expect(checked.citations.find((c) => c.marker === 4)).toMatchObject({
      documentName: "Supply",
      quote: SUPPLIER,
      check: "found",
      foundByCheck: true,
    });
    expect(checked.citations.find((c) => c.marker === 3)).toMatchObject({
      check: "contradicted",
      searchedScope: true,
      verdict: "Supply states the kilns run on natural gas.",
      verdictDocuments: expect.arrayContaining([kilnsDoc.id, supplyDoc.id]),
    });
    core.close();
  });

  test("checkAnswerAgain judges uncited sentences against read Passages and cites backed ones", async () => {
    const REPAIR = "The Landlord must repair the roof within 30 days of written notice.";
    const DEPOSIT = "The deposit of £4,800 is returned within 14 days after the lease ends.";
    const OPINION = "Here is the summary for the client.";
    const WRONG = "The Tenant must repair the roof within 30 days.";
    const OVER = "The deposit is returned immediately on the day the lease ends.";
    const BACKED = "The £4,800 deposit comes back within two weeks after the lease ends.";
    const model = scriptedModel(() => ({ text: "" }), {
      generate: (call) => {
        if (call.question !== "sentence-batch") return judgesNothing(call);
        const asked = [
          ...call.prompt.matchAll(
            /<sentence number="(\d+)"( uncited="true")?>\n([\s\S]*?)\n<\/sentence>/g,
          ),
        ];
        return {
          text: JSON.stringify({
            sentences: asked.map(([, number, uncited, sentence = ""]) => {
              const base = {
                number: Number(number),
                roles: "same",
                time: "same",
                quoted: "states",
              };
              if (!uncited) return { ...base, kind: "fact", verdict: "supported", says: null };
              if (sentence === WRONG)
                return {
                  ...base,
                  kind: "fact",
                  verdict: "contradicted",
                  says: "The Landlord repairs the roof.",
                };
              if (sentence === OVER)
                return {
                  ...base,
                  kind: "fact",
                  verdict: "overstated",
                  says: "Returned within 14 days.",
                };
              if (sentence === BACKED)
                return {
                  ...base,
                  kind: "fact",
                  verdict: "supported",
                  says: null,
                  passage: 1,
                  quote: DEPOSIT,
                };
              return { ...base, kind: "opinion", verdict: "supported", says: null };
            }),
          }),
        };
      },
    });
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { createChatModel: () => model });
    const provider = await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createTempDataFolder();
    const [leaseDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Lease.md", `${REPAIR}\n\n${DEPOSIT}\n`),
    ]);
    if (!leaseDoc) throw new Error("Lease not added.");
    const [leasePassage] = passageRows(dataDir, leaseDoc.id);
    if (!leasePassage) throw new Error("Passage not indexed.");

    seedStoredAnswer(dataDir, {
      conversationId: "conv-uncited",
      answerId: "ans-uncited",
      questionText: "What does the lease say?",
      answerText: `${OPINION} ${REPAIR}[^1] ${WRONG} ${OVER} ${BACKED}`,
      providerId: provider.id,
      modelId: "local-model",
      citations: [uncheckedCitation(1, leaseDoc, leasePassage, REPAIR)],
      readPassages: [leasePassage.id],
    });

    await core.checkAnswerAgain({ conversationId: "conv-uncited", answerId: "ans-uncited" });
    const checked = await readAnswer(core, "conv-uncited", "ans-uncited");

    expect(checked.steps?.uncitedChecks).toEqual([
      {
        sentence: WRONG,
        check: "contradicted",
        verdict: "The Landlord repairs the roof.",
        judgedAt: expect.any(String),
      },
      {
        sentence: OVER,
        check: "unsupported",
        verdict: "Returned within 14 days.",
        judgedAt: expect.any(String),
      },
    ]);
    expect(checked.citations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ marker: 2, quote: DEPOSIT, check: "found", foundByCheck: true }),
      ]),
    );
    expect(checked.text).toContain(`${BACKED.slice(0, -1)}[^2].`);
    core.close();
  });

  test("estimateAnswerCheck and checkAnswerAgain enforce the checking limit and monthly cap across batches", async () => {
    const count = 20;
    const lines = Array.from({ length: count }, (_, i) => `Kiln ${i + 1} is due in 2027`);
    const batches: GenerateCall[] = [];
    const model = scriptedModel(() => ({ text: "" }), {
      generate: (call) => {
        if (call.question !== "sentence-batch") return unscripted(call.question, call.system);
        batches.push(call);
        const asked = [
          ...call.prompt.matchAll(/<sentence number="(\d+)">\n([\s\S]*?)\n<\/sentence>/g),
        ];
        return {
          text: JSON.stringify({
            sentences: asked.map(([, number]) => ({
              number: Number(number),
              kind: "fact",
              verdict: "supported",
              roles: "same",
              time: "same",
              quoted: "states",
              says: "The schedule states it.",
            })),
          }),
          usage: BATCH_USAGE,
        };
      },
    });
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { createChatModel: () => model });
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-opus-5-5",
    });
    if (provider.service) await core.allowDataFlow("chat", provider.service.id);
    const sources = await createTempDataFolder();
    const [scheduleDoc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Kiln schedule.md",
        `${lines.map((l) => `${l}.`).join("\n\n")}\n`,
      ),
    ]);
    if (!scheduleDoc) throw new Error("Schedule not added.");
    const passages = passageRows(dataDir, scheduleDoc.id);
    const citations = lines.map((quote, index) => {
      const passage = passages.find((p) => p.text.includes(quote));
      if (!passage) throw new Error(`Missing passage for ${quote}`);
      return uncheckedCitation(index + 1, scheduleDoc, passage, quote);
    });

    seedStoredAnswer(dataDir, {
      conversationId: "conv-limit",
      answerId: "ans-limit",
      questionText: "When are the kilns due?",
      answerText: lines.map((line, i) => `${line}[^${i + 1}].`).join("\n\n"),
      providerId: provider.id,
      modelId: "claude-opus-5-5",
      citations,
    });

    const estimate = await core.estimateAnswerCheck({
      conversationId: "conv-limit",
      answerId: "ans-limit",
    });
    expect(estimate?.billing).toBe("per-token");
    if (estimate?.billing !== "per-token") throw new Error("Expected per-token estimate.");
    expect(estimate.upTo?.cost?.amount).toBeGreaterThan(0);
    expect(batches).toHaveLength(0);

    await core.updateSettings({ user: { monthlyCap: { amount: 0.4, currency: "USD" } } });
    await core.checkAnswerAgain({
      conversationId: "conv-limit",
      answerId: "ans-limit",
      limit: { amount: 0.08, currency: "USD" },
    });
    const checked = await readAnswer(core, "conv-limit", "ans-limit");
    const checks = [...checked.citations].sort((a, b) => a.marker - b.marker);

    expect(batches.length).toBeGreaterThan(0);
    // spareUnder reserves room above the minimum records room when the monthly cap has spare capacity.
    expect(batches[0]?.options.maxOutputTokens ?? 0).toBeGreaterThan(2_200);
    expect(checks[0]?.check).toBe("found");
    const stopped = checks.filter((c) => c.check === "not-checked");
    expect(stopped.length).toBeGreaterThan(0);
    expect(
      stopped.every((c) => c.checkReason === "answer-limit" || c.checkReason === "monthly-limit"),
    ).toBe(true);

    // With a generous monthly cap and no tight per-answer limit, spareUnder reserves thinking room above recordsRoom.
    seedStoredAnswer(dataDir, {
      conversationId: "conv-room",
      answerId: "ans-room",
      questionText: "When are the kilns due?",
      answerText: lines
        .slice(0, 10)
        .map((line, i) => `${line}[^${i + 1}].`)
        .join("\n\n"),
      providerId: provider.id,
      modelId: "claude-opus-5-5",
      citations: citations.slice(0, 10),
    });
    const beforeRoomBatches = batches.length;
    await core.updateSettings({ user: { monthlyCap: { amount: 5, currency: "USD" } } });
    await core.checkAnswerAgain({ conversationId: "conv-room", answerId: "ans-room" });
    expect(batches[beforeRoomBatches]?.options.maxOutputTokens ?? 0).toBeGreaterThan(2_400);

    // With an answer limit below the minimum records room (and generous monthly cap), admit stops before sending any batch.
    seedStoredAnswer(dataDir, {
      conversationId: "conv-cap",
      answerId: "ans-cap",
      questionText: "When are the kilns due?",
      answerText: lines.map((line, i) => `${line}[^${i + 1}].`).join("\n\n"),
      providerId: provider.id,
      modelId: "claude-opus-5-5",
      citations,
    });
    const beforeCapBatches = batches.length;
    await core.updateSettings({ user: { monthlyCap: { amount: 10, currency: "USD" } } });
    await core.checkAnswerAgain({
      conversationId: "conv-cap",
      answerId: "ans-cap",
      limit: { amount: 0.0001, currency: "USD" },
    });
    const capped = await readAnswer(core, "conv-cap", "ans-cap");
    expect(batches.length).toBe(beforeCapBatches);
    expect(
      capped.citations.every((c) => c.check === "not-checked" && c.checkReason === "answer-limit"),
    ).toBe(true);
    core.close();
  });

  test("checkAnswerAgain handles unreadable JSON, cut-short batches, provider errors, small models, and check time limits", async () => {
    const QUOTE = "Our two kilns are fourteen years old.";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      // 1. Unreadable batch reply (`send` L549-550) + provider error (`send` L557) + cut-short under tight limit (`send` L556 + `judgeBatch` L746-747).
      let mode: "unreadable" | "cut-short" | "error" | "hang" = "unreadable";
      const model = scriptedModel(() => ({ text: "" }), {
        generate: (call) => {
          if (call.question !== "sentence-batch") return judgesNothing(call);
          if (mode === "unreadable") return { text: "not json at all" };
          if (mode === "cut-short") return { text: "", cutOff: true };
          if (mode === "error") return { error: { status: 500, message: "judge unavailable" } };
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
                  says: "Confirmed.",
                },
              ],
            }),
            until: new Promise<void>((resolve) => setTimeout(resolve, 250)),
          };
        },
      });
      const dataDir = await createTempDataFolder();
      const sources = await createTempDataFolder();
      const core = startCore(dataDir, {
        createChatModel: () => model,
        contradictionWatch: { delayMs: 60_000, claimTimeLimitMs: 80 },
      });
      const provider = await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-ant-test",
        modelId: "claude-opus-5-5",
      });
      if (provider.service) {
        await core.allowDataFlow("chat", provider.service.id);
        await core.allowDataFlow("checks", provider.service.id);
      }
      const [kilnsDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Kilns.md", `${QUOTE}\n`),
      ]);
      if (!kilnsDoc) throw new Error("Missing doc.");
      const [passage] = passageRows(dataDir, kilnsDoc.id);
      if (!passage) throw new Error("Missing passage.");

      const seedOne = (id: string) =>
        seedStoredAnswer(dataDir, {
          conversationId: `conv-${id}`,
          answerId: `ans-${id}`,
          questionText: "How old are the kilns?",
          answerText: "The kilns are fourteen years old[^1].",
          providerId: provider.id,
          modelId: "claude-opus-5-5",
          citations: [uncheckedCitation(1, kilnsDoc, passage, QUOTE)],
        });

      seedOne("unreadable");
      await core.checkAnswerAgain({
        conversationId: "conv-unreadable",
        answerId: "ans-unreadable",
      });
      expect(
        warnSpy.mock.calls.some((args) => String(args[0]).includes("had no readable reply")),
      ).toBe(true);

      mode = "cut-short";
      seedOne("cut");
      await core.checkAnswerAgain({
        conversationId: "conv-cut",
        answerId: "ans-cut",
        limit: { amount: 0.05, currency: "USD" },
      });
      const cutAns = await readAnswer(core, "conv-cut", "ans-cut");
      expect(cutAns.citations[0]).toMatchObject({
        check: "not-checked",
        checkReason: "answer-limit-unfinished",
      });

      mode = "error";
      seedOne("err");
      await core.checkAnswerAgain({ conversationId: "conv-err", answerId: "ans-err" });
      const errAns = await readAnswer(core, "conv-err", "ans-err");
      expect(errAns.citations[0]?.check).toBe("not-checked");

      // Timeout fires inside heldTime.ts :: run (L102-105) via answerCheck.ts `behind.timeout`.
      mode = "hang";
      seedOne("hang");
      await core.checkAnswerAgain({ conversationId: "conv-hang", answerId: "ans-hang" });
      const hangAns = await readAnswer(core, "conv-hang", "ans-hang");
      expect(hangAns.citations[0]?.check).toBe("not-checked");
      core.close();

      // 2. Small local model (< 20B parameters) stops at checkAnswer L451 with "small-model".
      const ollama = await startOllamaServer({
        models: [
          {
            name: "qwen3:4b",
            size: 2_500_000_000,
            capabilities: ["completion", "tools"],
            modelInfo: { "general.parameter_count": 4_000_000_000 },
          },
        ],
        reply: () => ({ content: "" }),
      });
      const smallDir = await createTempDataFolder();
      const smallSources = await createTempDataFolder();
      let smallJudgeCalls = 0;
      const smallModel = scriptedModel(() => ({ text: "" }), {
        generate: (call) => {
          if (call.question === "sentence-batch") smallJudgeCalls++;
          return judgesNothing(call);
        },
      });
      const smallCore = startCore(smallDir, {
        createChatModel: () => smallModel,
        ollamaModels: createOllamaModels(),
      });
      const smallProvider = await smallCore.saveChatProvider({
        kind: "ollama",
        baseUrl: ollama.baseUrl,
        modelId: "qwen3:4b",
      });
      const [smallDoc] = await addAndProcess(smallCore, [
        await writeSourceFile(smallSources, "Kilns.md", `${QUOTE}\n`),
      ]);
      if (!smallDoc) throw new Error("Missing smallDoc.");
      const [smallPassage] = passageRows(smallDir, smallDoc.id);
      if (!smallPassage) throw new Error("Missing smallPassage.");
      seedStoredAnswer(smallDir, {
        conversationId: "conv-small",
        answerId: "ans-small",
        questionText: "How old are the kilns?",
        answerText: "The kilns are fourteen years old[^1].",
        providerId: smallProvider.id,
        modelId: "qwen3:4b",
        citations: [uncheckedCitation(1, smallDoc, smallPassage, QUOTE)],
      });
      await smallCore.checkAnswerAgain({ conversationId: "conv-small", answerId: "ans-small" });
      expect(smallJudgeCalls).toBe(0);
      const smallAns = await readAnswer(smallCore, "conv-small", "ans-small");
      expect(smallAns.citations[0]).toMatchObject({
        check: "not-checked",
        checkReason: "small-model",
      });
      smallCore.close();
    } finally {
      warnSpy.mockRestore();
    }
  });
});
