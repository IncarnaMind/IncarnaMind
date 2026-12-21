/**
 * Check subsystem edge cases: decision-first reading (`checks/index.ts :: readFirst`), check time
 * limit expiry (`heldTime.ts :: run`), plan-limit and consent-revoked failures (`checkResults.ts ::
 * failureOf`), call marks in `setUpRun` and `sentenceBatch.ts :: callAttributes`, and preempting a
 * local background contradiction watch (`watch.ts :: checkInBackground`).
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { DATABASE_FILE, type MarkedCitation } from "../../src/core";
import { OLLAMA_CLOUD } from "../../src/core/providers/ollamaCloud";
import { openDatabase } from "../../src/core/storage";
import { FAKE_LINES } from "../../src/core/transcription/fake";
import { contradictionWatchOf } from "../../src/shared/contradictionWatch";
import { checkGenerate, checkReply, isCheckRun } from "../helpers/checks";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { judgesNothing, scriptedModel } from "../helpers/models";
import { transcribingCore, until } from "../helpers/transcription";

const AT = "2026-10-01T00:00:00.000Z";
const SECOND = 1000;

async function fakeDecisionHost() {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      model: string;
      state: {
        sentence: string;
        passage?: { text: string };
        passages?: Record<string, { text: string }>;
      };
      questions?: Record<string, unknown> | ({ id?: string; name?: string } | string)[];
    };
    const qs = Array.isArray(body.questions)
      ? body.questions.map((q) => (typeof q === "string" ? q : (q.id ?? q.name ?? "")))
      : Object.keys(body.questions ?? {});
    const answers: Record<string, { type: "noul"; noul: number }> = {};
    for (const q of qs) {
      const [kind] = q.split("_");
      if (kind === "B") {
        answers[q] = { type: "noul", noul: body.state.sentence.includes("tides") ? 0.995 : 0.85 };
      } else if (kind === "C") {
        answers[q] = { type: "noul", noul: 0.01 };
      } else {
        answers[q] = { type: "noul", noul: 0.95 };
      }
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ model: body.model, answers, usage: { input_tokens: 10, output_tokens: 0 } }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("Check subsystem edge cases", { timeout: 60_000 }, () => {
  test("decision-first reader decides a sentence without calling the AI model and passes leaning readings on", async () => {
    const url = await fakeDecisionHost();
    let aiCalls = 0;
    const model = scriptedModel(
      (call) => {
        aiCalls++;
        if (isCheckRun(call)) {
          return checkReply(call, {
            "The crane lifts twenty tonnes.": {
              verdict: "supported",
              says: "Manual confirms twenty tonnes.",
              quote: "The harbour crane lifts twenty tonnes.",
            },
          });
        }
        return { text: "" };
      },
      { generate: checkGenerate({}) },
    );
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir, {
      createChatModel: () => model,
      keychain: createMemoryKeychain(),
      decisionOrigins: { openrouter: url },
      decisionReadsByDefault: true,
    });
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
    const provider = await core.saveChatProvider({
      kind: "openrouter",
      apiKey: "sk-or-test-key",
      modelId: "anthropic/claude-haiku-5-5",
    });
    if (provider.service) await core.allowDataFlow("checks", provider.service.id);
    await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Manual.md",
        "Spring tides occur at full moon.\n\nThe harbour crane lifts twenty tonnes.\n",
      ),
    ]);

    const direct = await core.checkClaim({ claim: "Spring tides occur at full moon." });
    expect(direct.verdict).toBe("supported");
    expect(aiCalls).toBe(0);

    const leaned = await core.checkClaim({ claim: "The crane lifts twenty tonnes." });
    expect(leaned.verdict).toBe("supported");
    expect(aiCalls).toBeGreaterThan(0);
    core.close();
  });

  test("heldTime aborts a check that exceeds claimTimeLimitMs", async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const model = scriptedModel(
      () => ({ text: "still thinking", pause: { after: 0, until: hold } }),
      { generate: judgesNothing },
    );
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir, {
      createChatModel: () => model,
      contradictionWatch: { delayMs: 60_000, claimTimeLimitMs: 80 },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    await addAndProcess(core, [
      await writeSourceFile(sources, "Facts.md", "Revenue was £400 million in 2026.\n"),
    ]);

    const result = await core.checkClaim({ claim: "Revenue was £400 million in 2026." });
    release();

    expect(result).toMatchObject({ verdict: "not-checked", reason: "timed-out" });
    core.close();
  });

  test("failureOf maps plan-limit and consent-revoked on a claim check", async () => {
    // 1. plan-limit (Ollama Cloud 402 weekly usage limit)
    {
      const dataDir = await createTempDataFolder();
      const sources = await createTempDataFolder();
      const model = scriptedModel(
        () => ({ error: { status: 402, message: "You have reached your weekly usage limit" } }),
        { generate: judgesNothing },
      );
      const core = startCore(dataDir, { createChatModel: () => model });
      await core.saveChatProvider({ kind: "ollama", modelId: "glm-5.3:cloud" });
      await core.allowDataFlow("checks", OLLAMA_CLOUD.id);
      await addAndProcess(core, [
        await writeSourceFile(sources, "Report.md", "Revenue rose 15% in 2026.\n"),
      ]);
      const result = await core.checkClaim({ claim: "Revenue rose 15% in 2026." });
      expect(result).toMatchObject({ verdict: "not-checked", reason: "plan-limit" });
      core.close();
    }

    // 2. consent-revoked (consent turned off mid-check before the next request)
    {
      const dataDir = await createTempDataFolder();
      const sources = await createTempDataFolder();
      let coreRef: ReturnType<typeof startCore> | null = null;
      let serviceId: string | null = null;
      let step = 0;
      const model = scriptedModel(
        () => {
          step++;
          if (step === 1) {
            const revoked =
              coreRef && serviceId ? coreRef.revokeConsent("checks", serviceId) : Promise.resolve();
            return {
              calls: [{ tool: "search_documents", input: { query: "revenue" } }],
              pause: { after: 0, until: revoked.then(() => undefined) },
            };
          }
          return { text: "" };
        },
        { generate: judgesNothing },
      );
      const core = startCore(dataDir, { createChatModel: () => model });
      coreRef = core;
      const saved = await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-ant-test",
        modelId: "claude-haiku-5-5",
      });
      serviceId = saved.service?.id ?? null;
      if (serviceId) await core.allowDataFlow("checks", serviceId);
      await addAndProcess(core, [
        await writeSourceFile(sources, "Report.md", "Revenue rose 15% in 2026.\n"),
      ]);
      const result = await core.checkClaim({ claim: "Revenue rose 15% in 2026." });
      expect(result).toMatchObject({ verdict: "not-checked", reason: "consent-revoked" });
      core.close();
    }
  });

  test("callAttributes and setUpRun mark this call vs earlier call Transcripts when checking a stored call Answer", async () => {
    const batchPrompts: string[] = [];
    const lookPrompts: string[] = [];
    let searchWord = "";
    const model = scriptedModel(
      (call) => {
        if (isCheckRun(call)) {
          lookPrompts.push(JSON.stringify(call.options.prompt));
          if (call.results.length === 0 && searchWord) {
            return { calls: [{ tool: "search_documents", input: { query: searchWord } }] };
          }
          return checkReply(call, {});
        }
        return { text: "" };
      },
      {
        generate: (call) => {
          if (call.question === "restate") return checkGenerate({})(call);
          if (call.question !== "sentence-batch") return judgesNothing(call);
          batchPrompts.push(call.prompt);
          const asked = [
            ...call.prompt.matchAll(/<sentence number="(\d+)">\n([\s\S]*?)\n<\/sentence>/g),
          ];
          return {
            text: JSON.stringify({
              sentences: asked.map(([, number]) => ({
                number: Number(number),
                kind: "fact",
                verdict: "not found",
                roles: "same",
                time: "same",
                quoted: "states",
                says: "Needs a wider look.",
              })),
            }),
          };
        },
      },
    );
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir, { model });
    const provider = await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });

    const earlier = await core.createMeeting();
    await core.startMeeting({ meetingId: earlier.id });
    record(10 * SECOND, ["microphone"]);
    await until(core, earlier.id, (t) => t.lines >= 4);
    await core.stopMeeting(earlier.id);
    const earlierT = await until(core, earlier.id, (t) => t.state === "saved");

    const current = await core.createMeeting();
    await core.startMeeting({ meetingId: current.id });
    record(10 * SECOND, ["microphone"]);
    await until(core, current.id, (t) => t.lines >= 4);
    await core.stopMeeting(current.id);
    const currentT = await until(core, current.id, (t) => t.state === "saved");
    const earlierDocId = earlierT.documentId;
    const currentDocId = currentT.documentId;
    if (!earlierDocId || !currentDocId) throw new Error("Missing transcript document IDs.");
    await waitForProcessing(core, [earlierDocId, currentDocId]);

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const passages = (docId: string) =>
        db.all<{ id: string; text: string; content_hash: string }>(
          `SELECT p.id, p.text, coalesce(p.content_hash, d.content_hash) AS content_hash
           FROM passages p JOIN documents d ON d.id = p.document_id
           WHERE p.document_id = ? AND p.deleted_at IS NULL AND coalesce(p.content_hash, d.content_hash) = d.content_hash
           ORDER BY p.position LIMIT 1`,
          [docId],
        )[0];
      const p1 = passages(currentDocId);
      const p2 = passages(earlierDocId);
      if (!p1 || !p2) throw new Error("Missing transcript passages.");
      searchWord = FAKE_LINES[0] as string;
      const c1: MarkedCitation = {
        marker: 1,
        documentId: currentDocId,
        documentName: "Current Call",
        contentHash: p1.content_hash,
        passageId: p1.id,
        location: null,
        pageFrom: 1,
        pageTo: 1,
        quote: p1.text.slice(0, 30),
        check: "not-checked",
        checkReason: null,
      };
      const c2: MarkedCitation = {
        ...c1,
        marker: 2,
        documentId: earlierDocId,
        documentName: "Earlier Call",
        contentHash: p2.content_hash,
        passageId: p2.id,
        quote: p2.text.slice(0, 30),
      };
      db.run(
        "INSERT INTO conversations (id, auto_title, created_at, updated_at) VALUES ('conv-call', 'Call', ?, ?)",
        [AT, AT],
      );
      db.run(
        `INSERT INTO conversation_messages
          (id, conversation_id, position, kind, text, asked_from_mind_id, folder_asked_in, status, created_at, updated_at)
         VALUES ('q-call', 'conv-call', 0, 'question', 'Compare calls', ?, '', NULL, ?, ?)`,
        [current.mindId, AT, AT],
      );
      db.run(
        `INSERT INTO conversation_messages
          (id, conversation_id, position, kind, question_id, text, citations, provider_id, model_id, status, created_at, updated_at)
         VALUES ('a-call', 'conv-call', 1, 'answer', 'q-call', ?, ?, ?, 'local-model', 'done', ?, ?)`,
        [
          "Both calls discussed the payment schedule [^1][^2].",
          JSON.stringify([c1, c2]),
          provider.id,
          AT,
          AT,
        ],
      );
    } finally {
      db.close();
    }

    await core.checkAnswerAgain({ conversationId: "conv-call", answerId: "a-call" });

    expect(batchPrompts[0]).toContain('call="this"');
    expect(batchPrompts[0]).toContain('call="earlier"');
    expect(lookPrompts.length).toBeGreaterThan(0);
    expect(lookPrompts.some((p) => p.includes('started=\\"'))).toBe(true);
    core.close();
  });

  test("an Answer preempts a local background contradiction watch and records a cancelled stop (watch.ts :: checkInBackground)", async () => {
    let entered = () => {};
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const model = scriptedModel(
      (call) => {
        if (isCheckRun(call)) {
          entered();
          return { text: "checking", pause: { after: 0, until: new Promise(() => {}) } };
        }
        return { text: "Call answer finished." };
      },
      { generate: judgesNothing },
    );
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const { core } = await transcribingCore(dataDir, {
      model,
      adapters: { contradictionWatch: { delayMs: 0, claimTimeLimitMs: 10_000 } },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const folder = await core.createLibraryGroup({ name: "Loans", description: "Loan files" });
    const ratePath = await writeSourceFile(
      sources,
      "Rate.md",
      "The bank charges an interest rate of 4% per year on standard loans.\n",
    );
    const amendPath = await writeSourceFile(
      sources,
      "Amendment.md",
      "The bank charges an interest rate of 6% per year under the amendment.\n",
    );
    const [rateDoc, amendDoc] = await addAndProcess(core, [ratePath, amendPath]);
    if (!rateDoc || !amendDoc) throw new Error("Missing docs.");
    await core.moveToFolder({ documentIds: [rateDoc.id, amendDoc.id], folderId: folder.id });
    const found = await core.searchPassages("interest rate of 4%", { mode: "keyword" });
    const passageId = found.find((p) => p.documentId === rateDoc.id)?.passageId;
    if (!passageId) throw new Error("Missing passage.");

    const mind = await core.createMind({ title: "Loan" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "loan-claim" },
        content: [
          {
            type: "text",
            text: "The bank charges an interest rate of 4% per year on standard loans.",
          },
          {
            type: "citation",
            attrs: {
              passageId,
              documentId: rateDoc.id,
              documentName: rateDoc.name,
              contentHash: rateDoc.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: null,
              quote: "The bank charges an interest rate of 4% per year on standard loans.",
              check: "found",
              checkReason: null,
            },
          },
        ],
      },
    ]);
    await client.settled();

    // Joining the Folder starts the background watch immediately (`delayMs: 0`).
    await core.moveToFolder({ mindIds: [mind.id], folderId: folder.id });
    expect(await core.planContradictionCheck(mind.id)).toMatchObject({ kind: "ready" });

    await started;
    // Asking a call question yields the local background watch, aborting its signal and recording cancelled.
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    const asked = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "Quick check during the call.",
    });
    if (!asked.asked) throw new Error("Not asked.");

    await vi.waitFor(
      () => {
        const watch = contradictionWatchOf(client.doc);
        expect(watch?.stop).toEqual({ reason: "cancelled" });
      },
      { timeout: 10_000 },
    );
    core.close();
  });

  test("contradictionWatchOf reads a stored plan-limit stop from a Note", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const model = scriptedModel(
      () => ({ error: { status: 402, message: "You have reached your weekly usage limit" } }),
      { generate: judgesNothing },
    );
    const core = startCore(dataDir, {
      createChatModel: () => model,
      contradictionWatch: { delayMs: 0 },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "glm-5.3:cloud" });
    await core.allowDataFlow("checks", OLLAMA_CLOUD.id);
    const folder = await core.createLibraryGroup({ name: "Rates", description: "" });
    const [rateDoc, amendDoc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Rate.md",
        "The bank charges an interest rate of 4% per year on standard loans.\n",
      ),
      await writeSourceFile(
        sources,
        "Amend.md",
        "From July 2026 the bank charges an interest rate of 6% per year on standard loans.\n",
      ),
    ]);
    if (!rateDoc || !amendDoc) throw new Error("Missing docs.");
    await core.moveToFolder({ documentIds: [rateDoc.id, amendDoc.id], folderId: folder.id });
    const found = await core.searchPassages("interest rate of 4%", { mode: "keyword" });
    const passageId = found.find((p) => p.documentId === rateDoc.id)?.passageId;
    if (!passageId) throw new Error("Missing passage.");

    const mind = await core.createMind({ title: "Loan plan limit" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "loan-claim" },
        content: [
          {
            type: "text",
            text: "The bank charges an interest rate of 4% per year on standard loans.",
          },
          {
            type: "citation",
            attrs: {
              passageId,
              documentId: rateDoc.id,
              documentName: rateDoc.name,
              contentHash: rateDoc.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: null,
              quote: "The bank charges an interest rate of 4% per year on standard loans.",
              check: "found",
              checkReason: null,
            },
          },
        ],
      },
    ]);
    await client.settled();
    await core.moveToFolder({ mindIds: [mind.id], folderId: folder.id });

    await vi.waitFor(
      () => {
        const watch = contradictionWatchOf(client.doc);
        expect(watch?.stop).toEqual({ reason: "plan-limit", resetsAt: null });
      },
      { timeout: 10_000 },
    );
    core.close();
  });
});
