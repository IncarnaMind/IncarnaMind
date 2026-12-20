/**
 * Edit-with-AI wider-than-asked holds (`shared/askedChanges.ts` `whyItWaits`), keeping User-typed
 * words on Proposal reject (`shared/typedWords.ts` `holdsAiWords`), contradiction watch stop
 * persistence (`shared/contradictionWatch.ts` `stopOf`), and ChatGPT plan limit expiry
 * (`core/providers/chatgpt/planLimits.ts` `expire`).
 */
import { generateText } from "ai";
import { describe, expect, onTestFinished, test } from "vitest";
import { createAiSdkChatModel, GENERATED_MARK, PROPOSAL_ATTRIBUTE } from "../../src/core";
import { whyItWaits } from "../../src/shared/askedChanges";
import { contradictionWatchOf } from "../../src/shared/contradictionWatch";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { createFakeBrowser, startFakeOpenAI } from "../helpers/chatgpt";
import {
  createMemoryKeychain,
  createTempDataFolder,
  manualClock,
  startCore,
} from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { editingModel } from "../helpers/editing";
import { connectToMind, typeInto } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";

const FILLER =
  "The harbour keeps a register of every vessel that ties up at the north quay during the season.";

describe("editWithAi wider-than-asked hold and typed-word rollback", () => {
  test("holds an editWithAi removal that goes wider than the instruction asked", async () => {
    const firstText = "Boats leave at high water. The office opens at nine.";
    const model = editingModel(() => `¶1 <removed>${firstText}</removed>`, [], { removal: "no" });
    const core = startCore(await createTempDataFolder(), {
      createChatModel: () => model,
    });
    onTestFinished(() => core.close());
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const mind = await core.createMind({ title: "Draft" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: firstText }] },
      { type: "paragraph", attrs: { id: "p2" }, content: [{ type: "text", text: FILLER }] },
    ]);
    await client.settled();

    const result = await core.editWithAi({
      requestId: "req-wider",
      mindId: mind.id,
      action: "instruction",
      instruction: "Delete the sentence about the ferry.",
      text: firstText,
      from: { blockId: "p1", offset: 0 },
      to: { blockId: "p1", offset: firstText.length },
    });
    expect(result.kind).toBe("proposed");
    if (result.kind !== "proposed") return;
    expect(result.held).toBe(true);

    const reader = await connectToMind(core, mind.id);
    const requests = new Set(pendingProposals(reader.blocks).map((each) => each.request));
    expect(whyItWaits(reader.doc, requests, mind.id)).toEqual({ why: "wider-than-asked" });
  });

  test("rejecting a legacy targetless proposed Block keeps words the User typed into it while removing AI words", async () => {
    const core = startCore(await createTempDataFolder());
    onTestFinished(() => core.close());
    const mind = await core.createMind({ title: "Rollback" });
    const client = await connectToMind(core, mind.id);
    const request = "req-legacy";
    writeMind(client, [
      note("Existing line"),
      {
        type: "paragraph",
        attrs: {
          id: "legacy-block",
          [PROPOSAL_ATTRIBUTE]: { id: "prop-legacy", request, kind: "insert" },
        },
        content: [
          {
            type: "text",
            text: "AI proposed words.",
            marks: [{ type: GENERATED_MARK }],
          },
        ],
      },
    ]);
    await client.settled();

    const editor = await connectToMind(core, mind.id);
    typeInto(editor, 1, 0, "User prefix. ");
    await editor.settled();

    const waiting = pendingProposals(editor.blocks);
    expect(waiting.length).toBeGreaterThan(0);
    editor.doc.transact(() => {
      resolveProposals(editor.blocks, (ref) => ref.request === request, "reject");
    });
    await editor.settled();

    const read = readMind(editor);
    const texts = Array.from({ length: read.childCount }, (_, i) => read.child(i).textContent);
    expect(texts).toContain("User prefix. ");
    expect(texts.join(" ")).not.toContain("AI proposed words.");
  });
});

describe("contradiction watch stop persistence and ChatGPT plan limit expiry", () => {
  test("persists a spending-cap stop on contradiction watch and reads it back via contradictionWatchOf", async () => {
    const model = scriptedModel(
      () => ({ text: "Verdict: supported\nExplanation: ok.\nEvidence: []" }),
      {
        generate: () => ({
          text: JSON.stringify({ claims: [{ number: 1, kind: "fact" }] }),
        }),
      },
    );
    const core = startCore(await createTempDataFolder(), {
      createChatModel: () => model,
    });
    onTestFinished(() => core.close());
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-test",
      modelId: "claude-opus-5-5",
    });
    if (provider.service) {
      await core.allowDataFlow("chat", provider.service.id);
      await core.allowDataFlow("checks", provider.service.id);
    }
    await core.updateSettings({ user: { monthlyCap: { currency: "USD", amount: 0 } } });

    const sources = await createSourceFolder();
    const [doc, other] = await addAndProcess(core, [
      await writeSourceFile(sources, "Facts.md", "# Facts\n\nRevenue reached $10 million.\n"),
      await writeSourceFile(sources, "Audit.md", "# Audit\n\nRevenue was actually $8 million.\n"),
    ]);
    if (!doc || !other) throw new Error("Documents were not added.");
    const folder = await core.createLibraryGroup({ name: "Finance", description: "Finance docs" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.assignDocumentGroup(other.id, folder.id);
    const mind = await core.createMind({ title: "Cap watch", folderId: folder.id });
    const editor = await connectToMind(core, mind.id);
    writeMind(editor, [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Revenue reached $10 million." },
          {
            type: "citation",
            attrs: {
              passageId: "p1",
              documentId: doc.id,
              documentName: doc.name,
              contentHash: doc.contentHash,
              pageFrom: null,
              pageTo: null,
              quote: "Revenue reached $10 million.",
              check: "found",
              checkReason: null,
            },
          },
        ],
      },
    ]);
    await editor.settled();

    const outcome = await core.checkContradictions({ requestId: "cap-watch", mindId: mind.id });
    expect(outcome.kind).toBe("checked");
    const reader = await connectToMind(core, mind.id);
    const stored = contradictionWatchOf(reader.doc);
    expect(stored?.stop).toEqual({ reason: "cost-cap" });
  });

  test("clears an expired ChatGPT plan model limit once the clock passes resetsAt", async () => {
    const clock = manualClock("2026-11-10T10:00:00.000Z");
    const fake = await startFakeOpenAI({ now: () => clock.now().getTime() });
    const browser = createFakeBrowser(fake);
    const keychain = createMemoryKeychain();
    const core = startCore(await createTempDataFolder(), {
      keychain,
      browser,
      now: clock.now,
      createChatModel: createAiSdkChatModel,
      chatGptPlan: fake.endpoints,
    });
    onTestFinished(() => core.close());
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));

    const signedIn = await core.signInToChatGpt();
    expect(signedIn.ok).toBe(true);
    const planProvider = await core.saveChatProvider({ kind: "chatgpt", modelId: "gpt-6.1-sol" });
    if (planProvider.service) await core.allowDataFlow("chat", planProvider.service.id);

    // Next request hits a 429 usage limit that resets in 60 seconds.
    const resetsAtMs = clock.now().getTime() + 60_000;
    fake.replyFor["gpt-6.1-sol"] = {
      kind: "error",
      status: 429,
      body: {
        error: {
          code: "subscription_sharing_usage_limit_exceeded",
          message: "Limit reached.",
          resets_at: resetsAtMs / 1000,
        },
      },
    };

    const prepared = await core.prepareChatModel({
      providerId: planProvider.id,
      modelId: "gpt-6.1-sol",
    });
    await expect(
      generateText({ model: prepared.model, prompt: "Hello", maxRetries: 0 }),
    ).rejects.toThrow();

    const duringLimit = await core.getChatGptPlan();
    expect(duringLimit.limits.usedUp.some((each) => each.modelId === "gpt-6.1-sol")).toBe(true);

    // Advancing past resetsAt causes expire() to drop the expired model limit.
    clock.advance(65_000);
    const afterReset = await core.getChatGptPlan();
    expect(afterReset.limits.usedUp).toEqual([]);
  });
});
