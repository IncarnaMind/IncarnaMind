/**
 * Live streaming of Note conversation chat replies with verified-only Citation chips:
 * - Incomplete trailing citation handles (`[`, `[:`, `[:1.2a`, `[cite:abc`) are held back so raw
 *   handles never appear on screen, while non-citation brackets and code stay literal.
 * - Complete verified handles (`[:P.Sxx]`, legacy `[cite:h.n]`, minted `[cite:xxxxxxxx]`, lists)
 *   render as verified Citation chips immediately while streaming, without writing to SQLite.
 * - Unverified / wrong-check / unknown handles are stripped cleanly while streaming.
 * - Final `landed` reply + Citations produce identical ProseMirror blocks to the streamed preview
 *   (zero jump), in both English and Simplified Chinese.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { trimIncompleteCitationTail } from "../../src/core/agents/inlineCitations";
import { createOwnAiConversations } from "../../src/core/agents/ownAiConversations";
import type { AgentPairing, NoteTurnEvent } from "../../src/core/api";
import { migrate, openDatabase } from "../../src/core/storage";
import { replyBlocks } from "../../src/shared/replyBlocks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

const NESTED_AND_CODE = [
  "Steps:",
  "",
  "- Plan",
  "  - Draft the memo",
  "  - Send it",
  "",
  "Write `rows[:2]` or `[:1.2ab]` as is.",
  "",
  "```python",
  "def total(rows):",
  "    return sum(rows)  # [cite:deadbeef]",
  "```",
].join("\n");

function extractSearchHandle(raw: unknown): string {
  const text =
    (raw as { content?: Array<{ text?: string }> })?.content
      ?.map((item) => item.text ?? "")
      .join("\n") ?? "";
  const match = text.match(/\[:[1-9]\d*\.[1-9]\d*[a-z]{2}\]/);
  if (!match?.[0]) {
    throw new Error(`Expected [:P.Sxx] handle in tool result, got: ${text.slice(0, 400)}`);
  }
  return match[0];
}

describe("trimIncompleteCitationTail", () => {
  it("holds back incomplete short and legacy citation prefixes and trims one preceding space", () => {
    const cases: readonly [string, string][] = [
      ["Harborview had 19 excursions [", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1.", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1.2", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1.2a", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1.2ab", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1.2ab, .3c", "Harborview had 19 excursions"],
      ["青湾冷库发生27次偏差[:2.1", "青湾冷库发生27次偏差"],
      ["青湾冷库发生27次偏差[:2.1ab，.2", "青湾冷库发生27次偏差"],
      ["Harborview had 19 excursions [c", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [ci", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [cit", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [cite", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [cite:abcde.1", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [cite:p1: exact quote", "Harborview had 19 excursions"],
    ];
    for (const [input, expected] of cases) {
      expect(trimIncompleteCitationTail(input), input).toBe(expected);
    }
  });

  it("releases non-citation brackets, complete handles, and code spans/fences immediately", () => {
    expect(trimIncompleteCitationTail("See [Table")).toBe("See [Table");
    expect(trimIncompleteCitationTail("See [case A")).toBe("See [case A");
    expect(trimIncompleteCitationTail("Regex [:alpha")).toBe("Regex [:alpha");
    expect(trimIncompleteCitationTail("Smile [:) ")).toBe("Smile [:) ");
    expect(trimIncompleteCitationTail("Fact [:1.2ab]")).toBe("Fact [:1.2ab]");
    expect(trimIncompleteCitationTail("Code `[:1.2a`")).toBe("Code `[:1.2a`");
    expect(trimIncompleteCitationTail("Code `[:1.2a")).toBe("Code");
    expect(trimIncompleteCitationTail("Code `[:1.2a", { landed: true })).toBe("Code `[:1.2a");
    expect(trimIncompleteCitationTail("Python slices like `[:3", { landed: true })).toBe(
      "Python slices like `[:3",
    );
    expect(trimIncompleteCitationTail("Write the letter `[c", { landed: true })).toBe(
      "Write the letter `[c",
    );
    expect(trimIncompleteCitationTail("Use `[cite", { landed: true })).toBe("Use `[cite");
    expect(trimIncompleteCitationTail("Done `[:", { landed: true })).toBe("Done `[:");
    expect(trimIncompleteCitationTail("Two `` [:1.2fy", { landed: true })).toBe("Two `` [:1.2fy");
    expect(trimIncompleteCitationTail("Code `[:999.1ab]", { landed: true })).toBe(
      "Code `[:999.1ab]",
    );
    expect(trimIncompleteCitationTail("Code `[:1.2ab] + x")).toBe("Code `[:1.2ab] + x");
    expect(trimIncompleteCitationTail("Code `a[:1]")).toBe("Code `a[:1]");
    expect(trimIncompleteCitationTail("```txt\n[:1.2a")).toBe("```txt\n[:1.2a");
    expect(trimIncompleteCitationTail("Line one  [:1.2a")).toBe("Line one  ");
  });

  it("keeps a literal trailing [ on landing while still trimming cut-off [cite prefixes", () => {
    expect(trimIncompleteCitationTail("Use `[cite:deadbeef]` then [", { landed: true })).toBe(
      "Use `[cite:deadbeef]` then [",
    );
    expect(
      trimIncompleteCitationTail("```txt\n[cite:deadbeef]\n```\nList [", { landed: true }),
    ).toBe("```txt\n[cite:deadbeef]\n```\nList [");
    expect(trimIncompleteCitationTail("First sentence. [cite", { landed: true })).toBe(
      "First sentence.",
    );
    expect(trimIncompleteCitationTail("First sentence. [:1", { landed: true })).toBe(
      "First sentence.",
    );
  });
});

describe("Note conversation chat reply streaming through core", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("streams English and Simplified Chinese replies with verified-only Citations, zero raw handles, and identical final blocks (switch off)", async () => {
    let language: "en" | "zh" = "en";
    const ticks = () => new Promise<void>((resolve) => setTimeout(resolve, 70));

    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const found = await agent.callTool({
          name: "search",
          arguments: {
            query: language === "en" ? "Harborview excursions" : "青湾保税冷库",
            cited: true,
          },
        });
        const goodHandle = extractSearchHandle(found);
        const badHandle = "[:999.99zz]";

        const chunks =
          language === "en"
            ? [
                "Harborview recorded ",
                "19 cold-room excursions ",
                goodHandle.slice(0, 4),
                goodHandle.slice(4, -1),
                `${goodHandle.slice(-1)}. `,
                `Bogus ${badHandle.slice(0, 5)}`,
                `${badHandle.slice(5)} stays clean.`,
              ]
            : [
                "青湾保税冷库累计发生",
                "27次温控偏差",
                goodHandle.slice(0, 4),
                goodHandle.slice(4, -1),
                `${goodHandle.slice(-1)}，`,
                `无效引用${badHandle.slice(0, 5)}`,
                `${badHandle.slice(5)}已清理。`,
              ];

        let acc = "";
        for (const chunk of chunks) {
          acc += chunk;
          request.progress?.({ kind: "said", text: acc });
          await ticks();
        }
        return { kind: "finished", reply: acc };
      },
    };

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi, conversationFiles: false },
      { modelSetUp: false },
    );

    const sources = await createSourceFolder();
    const [enDoc, zhDoc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Harborview.md",
        "# Harborview\n\nHarborview depot recorded 19 cold-room excursions in 2025.\n",
      ),
      await writeSourceFile(
        sources,
        "青湾冷库.md",
        "# 青湾保税冷库\n\n青湾保税冷库累计发生27次温控偏差，电费同比上升28.7%。\n",
      ),
    ]);
    if (!enDoc || !zhDoc) throw new Error("Documents were not added.");

    const folder = await core.createLibraryGroup({ name: "Field Study", description: "" });
    await core.assignDocumentGroup(enDoc.id, folder.id);
    await core.assignDocumentGroup(zhDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });

    const mind = await core.createMind({ title: "Streaming test", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Working note.")]);
    await client.settled();

    let conversationId: string | undefined;
    for (const lang of ["en", "zh"] as const) {
      language = lang;
      const events: NoteTurnEvent[] = [];
      const stopListening = core.on("agents.noteTurn", (event) => events.push(event));
      try {
        const started = await core.askInNote({
          mindId: mind.id,
          words: lang === "en" ? "Summarize Harborview." : "总结青湾冷库情况。",
          ...(conversationId ? { conversationId } : {}),
        });
        expect(started.kind).toBe("started");
        if (started.kind !== "started") throw new Error("Expected started");
        conversationId = started.conversationId;

        await expect
          .poll(() => events.find((e) => e.turnId === started.turnId && e.state === "landed"), {
            timeout: 15_000,
          })
          .toBeDefined();

        const turnEvents = events.filter((e) => e.turnId === started.turnId);
        const workingWithText = turnEvents.filter(
          (e) => e.state === "working" && e.reply.trim() !== "",
        );
        const landed = turnEvents.find((e) => e.state === "landed");
        expect(landed).toBeDefined();
        expect(workingWithText.length).toBeGreaterThanOrEqual(4);

        // No raw `[:` handle fragment or unverified handle ever reaches the UI while streaming.
        for (const ev of workingWithText) {
          expect(ev.reply).not.toContain("[:");
          expect(ev.reply).not.toContain("999.99");
          for (const c of ev.citations) {
            expect(c.citation.check).toBe("found");
          }
        }

        // First visible chunk appears before citations arrive, then verified citation chip appears
        // while still working, and bogus handle never adds a second citation.
        expect(workingWithText[0]?.citations).toHaveLength(0);
        const withVerifiedCite = workingWithText.filter((e) => e.citations.length === 1);
        expect(withVerifiedCite.length).toBeGreaterThan(0);
        expect(workingWithText.every((e) => e.citations.length <= 1)).toBe(true);

        // Last streamed state produces the EXACT same ProseMirror blocks as the final landed reply.
        const lastStreamed = workingWithText.at(-1);
        expect(lastStreamed).toBeDefined();
        if (lastStreamed && landed) {
          const streamedBlocks = replyBlocks(lastStreamed.reply, lastStreamed.citations, {
            streaming: true,
          });
          const landedBlocks = replyBlocks(landed.reply, landed.citations);
          expect(streamedBlocks).toEqual(landedBlocks);
        }
      } finally {
        stopListening();
      }
    }
  }, 60_000);

  it.each([false, true])(
    "holds back cut-off trailing handles on landing identically to live streaming, and keeps code and indentation as written (conversation files: %s)",
    async (files) => {
      let replyToReturn = "First sentence. [:1";
      const ownAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: () => true,
        async purge() {
          return true;
        },
        async run(request) {
          request.started?.();
          request.progress?.({ kind: "said", text: replyToReturn });
          await new Promise((r) => setTimeout(r, 80));
          return { kind: "finished", reply: replyToReturn };
        },
      };

      const { core } = await startAgentsCore(
        checkingModel({}, []),
        { ...(await ownAiWithFiles(ownAi, files)), conversationFiles: files },
        { modelSetUp: false },
      );
      const folder = await core.createLibraryGroup({ name: "Cutoff", description: "" });
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const mind = await core.createMind({ title: "Cutoff note", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("Working note.")]);
      await client.settled();

      for (const [raw, expected] of [
        ["First sentence. [:1", "First sentence."],
        ["First sentence. [cite", "First sentence."],
        ["第一句内容。[:1", "第一句内容。"],
        ["第一句内容。[cite", "第一句内容。"],
        ["Use `[cite:deadbeef]` then [", "Use `[cite:deadbeef]` then ["],
        ["```txt\n[cite:deadbeef]\n```\nLiteral [", "```txt\n[cite:deadbeef]\n```\nLiteral ["],
        // A nested list and code keep their indentation, and `[:…]` in code stays literal (#4392).
        [NESTED_AND_CODE, NESTED_AND_CODE],
      ] as const) {
        replyToReturn = raw;
        const events: NoteTurnEvent[] = [];
        const stopListening = core.on("agents.noteTurn", (event) => events.push(event));
        try {
          const started = await core.askInNote({ mindId: mind.id, words: "Answer." });
          expect(started.kind).toBe("started");
          if (started.kind !== "started") throw new Error("Expected started");

          await expect
            .poll(() => events.find((e) => e.turnId === started.turnId && e.state === "landed"), {
              timeout: 15_000,
            })
            .toBeDefined();

          const turnEvents = events.filter((e) => e.turnId === started.turnId);
          const working = turnEvents.filter((e) => e.state === "working" && e.reply !== "");
          const landed = turnEvents.find((e) => e.state === "landed");
          expect(working.length).toBeGreaterThan(0);
          if (!raw.endsWith("then [") && !raw.endsWith("Literal [")) {
            for (const ev of working) {
              expect(ev.reply).toBe(expected);
              if (!expected.includes("[:")) expect(ev.reply).not.toContain("[:");
            }
          }
          expect(landed?.reply).toBe(expected);

          const stored = (await core.noteConversation(started.conversationId)).find(
            (t) => t.id === started.turnId,
          );
          expect(stored?.reply).toBe(expected);
        } finally {
          stopListening();
        }
      }
    },
    60_000,
  );

  it("flushes first visible reply text immediately even right after a tool update and fast finish", async () => {
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        // Emit a non-reply progress update right before a fast reply that finishes inside 50ms.
        request.progress?.({ kind: "thinking" });
        request.progress?.({ kind: "said", text: "[cite:" });
        request.progress?.({ kind: "said", text: "Fast visible answer." });
        return { kind: "finished", reply: "Fast visible answer." };
      },
    };

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const folder = await core.createLibraryGroup({ name: "FastFlush", description: "" });
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Fast flush note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Working note.")]);
    await client.settled();

    const events: NoteTurnEvent[] = [];
    const stopListening = core.on("agents.noteTurn", (event) => events.push(event));
    try {
      const started = await core.askInNote({ mindId: mind.id, words: "Quick check." });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("Expected started");

      await expect
        .poll(() => events.find((e) => e.turnId === started.turnId && e.state === "landed"), {
          timeout: 15_000,
        })
        .toBeDefined();

      const turnEvents = events.filter((e) => e.turnId === started.turnId);
      const visibleWorking = turnEvents.filter(
        (e) => e.state === "working" && e.reply === "Fast visible answer.",
      );
      expect(visibleWorking.length).toBeGreaterThanOrEqual(1);
    } finally {
      stopListening();
    }
  }, 60_000);

  it("re-verifies cached preview Citations when a Document leaves scope or changes content mid-turn (switch off)", async () => {
    const deferred = () => {
      let resolve: () => void = () => undefined;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };
    const firstReady = deferred();
    const afterScopeGate = deferred();
    const secondReady = deferred();
    const afterContentGate = deferred();

    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const foundA = await agent.callTool({
          name: "search",
          arguments: { query: "Harborview excursions", cited: true },
        });
        const handleA = extractSearchHandle(foundA);
        const foundB = await agent.callTool({
          name: "search",
          arguments: { query: "South pier", cited: true },
        });
        const handleB = extractSearchHandle(foundB);

        const firstText = `Harborview ${handleA}. South pier ${handleB}. `;
        request.progress?.({ kind: "said", text: firstText });
        firstReady.resolve();
        await afterScopeGate.promise;

        const secondText = `${firstText}After move. `;
        request.progress?.({ kind: "said", text: secondText });
        secondReady.resolve();
        await afterContentGate.promise;

        const finalText = `${secondText}After edit.`;
        request.progress?.({ kind: "said", text: finalText });
        await new Promise((r) => setTimeout(r, 70));
        return { kind: "finished", reply: finalText };
      },
    };

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi, conversationFiles: false },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const fileB = await writeSourceFile(
      sources,
      "Pier.md",
      "# Pier\n\nSouth pier holds 19 boats in winter.\n",
    );
    const [docA, docB] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Harborview.md",
        "# Harborview\n\nHarborview depot recorded 19 cold-room excursions in 2025.\n",
      ),
      fileB,
    ]);
    if (!docA || !docB) throw new Error("Documents were not added.");

    const shared = await core.createLibraryGroup({ name: "Shared", description: "" });
    const other = await core.createLibraryGroup({ name: "Private", description: "" });
    await core.assignDocumentGroup(docA.id, shared.id);
    await core.assignDocumentGroup(docB.id, shared.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [shared.id],
      propose: true,
    });

    const mind = await core.createMind({ title: "Scope change note", folderId: shared.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Working note.")]);
    await client.settled();

    const events: NoteTurnEvent[] = [];
    const stopListening = core.on("agents.noteTurn", (event) => events.push(event));
    try {
      const started = await core.askInNote({ mindId: mind.id, words: "Summarize both." });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("Expected started");

      await firstReady.promise;
      await expect
        .poll(
          () =>
            events.find(
              (e) =>
                e.turnId === started.turnId &&
                e.state === "working" &&
                e.citations.length === 2 &&
                e.citations.every((c) => c.citation.check === "found"),
            ),
          { timeout: 15_000 },
        )
        .toBeDefined();

      // Move docA out of the shared Folder mid-turn.
      await core.assignDocumentGroup(docA.id, other.id);
      afterScopeGate.resolve();
      await secondReady.promise;

      await expect
        .poll(
          () =>
            events.find(
              (e) =>
                e.turnId === started.turnId &&
                e.state === "working" &&
                e.reply.includes("After move."),
            ),
          { timeout: 15_000 },
        )
        .toBeDefined();

      const afterMove = events
        .filter(
          (e) =>
            e.turnId === started.turnId && e.state === "working" && e.reply.includes("After move."),
        )
        .at(-1);
      expect(afterMove?.citations.some((c) => c.citation.documentId === docA.id)).toBe(false);
      expect(
        afterMove?.citations.some(
          (c) => c.citation.documentId === docB.id && c.citation.check === "found",
        ),
      ).toBe(true);

      // Edit docB's file content mid-turn and reconcile so its contentHash changes.
      await writeSourceFile(sources, "Pier.md", "# Pier\n\nCompletely rewritten warehouse copy.\n");
      await core.reconcileDocuments();
      await expect
        .poll(
          async () => {
            const doc = (await core.listDocuments()).find((d) => d.id === docB.id);
            return doc?.status === "ready" && doc.contentHash !== docB.contentHash;
          },
          { timeout: 15_000 },
        )
        .toBe(true);

      afterContentGate.resolve();
      await expect
        .poll(() => events.find((e) => e.turnId === started.turnId && e.state === "landed"), {
          timeout: 15_000,
        })
        .toBeDefined();

      const afterEdit = events
        .filter(
          (e) =>
            e.turnId === started.turnId && e.state === "working" && e.reply.includes("After edit."),
        )
        .at(-1);
      expect(
        afterEdit?.citations.some(
          (c) => c.citation.documentId === docB.id && c.citation.check === "found",
        ),
      ).toBe(false);
    } finally {
      stopListening();
    }
  }, 60_000);

  it("uses one verification outcome for live and landed inline quotes that fail verification (switch off)", async () => {
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const found = (await agent.callTool({
          name: "search",
          arguments: { query: "Harborview excursions", cited: true },
        })) as { structuredContent?: { passages?: Array<{ passageId?: string }> } };
        const passageId = found.structuredContent?.passages?.[0]?.passageId ?? "";
        expect(passageId).not.toBe("");

        const full = `Claim [cite:${passageId}: words that never appear in the passage].`;
        request.progress?.({ kind: "said", text: full });
        await new Promise((r) => setTimeout(r, 80));
        return { kind: "finished", reply: full };
      },
    };

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi, conversationFiles: false },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [enDoc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Harborview.md",
        "# Harborview\n\nHarborview recorded 19 cold-room excursions in 2025.\n",
      ),
    ]);
    if (!enDoc) throw new Error("Document was not added.");
    const folder = await core.createLibraryGroup({ name: "Parity", description: "" });
    await core.assignDocumentGroup(enDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Parity note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Working note.")]);
    await client.settled();

    const events: NoteTurnEvent[] = [];
    const stopListening = core.on("agents.noteTurn", (event) => events.push(event));
    try {
      const started = await core.askInNote({ mindId: mind.id, words: "Check quote parity." });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("Expected started");

      await expect
        .poll(() => events.find((e) => e.turnId === started.turnId && e.state === "landed"), {
          timeout: 15_000,
        })
        .toBeDefined();

      const turnEvents = events.filter((e) => e.turnId === started.turnId);
      const live = turnEvents.filter((e) => e.state === "working" && e.reply !== "").at(-1);
      const landed = turnEvents.find((e) => e.state === "landed");
      expect(live).toBeDefined();
      expect(landed).toBeDefined();
      expect(live?.citations).toHaveLength(1);
      expect(landed?.citations).toHaveLength(1);
      expect(live?.citations[0]?.citation.check).toBe("not-found");
      expect(landed?.citations[0]?.citation.check).toBe("not-found");
      if (live && landed) {
        expect(replyBlocks(live.reply, live.citations, { streaming: true })).toEqual(
          replyBlocks(landed.reply, landed.citations),
        );
      }
    } finally {
      stopListening();
    }
  }, 60_000);

  it("keeps safe partial text on stop, program failure, usage limit, and runner exception", async () => {
    type Mode = "stop" | "failed" | "plan-limit" | "throw";
    let mode: Mode = "stop";
    let sawVisible: (() => void) | null = null;

    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        request.progress?.({ kind: "said", text: "Visible first sentence. [:1" });
        await new Promise((r) => setTimeout(r, 80));
        sawVisible?.();
        if (mode === "stop") {
          await new Promise<void>((resolve) => {
            if (request.signal.aborted) resolve();
            else request.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { kind: "failed", reason: "other" };
        }
        if (mode === "failed") return { kind: "failed", reason: "other" };
        if (mode === "plan-limit") return { kind: "failed", reason: "plan-limit" };
        throw new Error("runner crashed mid-stream");
      },
    };

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const folder = await core.createLibraryGroup({ name: "Interruptions", description: "" });
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [folder.id],
      propose: true,
    });
    core.on("consent.requested", (request) => {
      void core.respondToConsent(request.requestId, true);
    });
    const mind = await core.createMind({ title: "Interruption note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Working note.")]);
    await client.settled();

    const cases: Array<{
      mode: Mode;
      wantState: "stopped" | "failed";
      wantProblem: string | null;
    }> = [
      { mode: "stop", wantState: "stopped", wantProblem: null },
      { mode: "failed", wantState: "failed", wantProblem: "failed" },
      { mode: "plan-limit", wantState: "failed", wantProblem: "plan-limit" },
      { mode: "throw", wantState: "failed", wantProblem: "failed" },
    ];

    for (const item of cases) {
      mode = item.mode;
      const visibleReady = new Promise<void>((resolve) => {
        sawVisible = resolve;
      });
      const events: NoteTurnEvent[] = [];
      const stopListening = core.on("agents.noteTurn", (event) => events.push(event));
      try {
        const started = await core.askInNote({ mindId: mind.id, words: `Run ${item.mode}.` });
        expect(started.kind).toBe("started");
        if (started.kind !== "started") throw new Error("Expected started");

        if (item.mode === "stop") {
          await visibleReady;
          await core.stopInNote(started.conversationId);
        }

        await expect
          .poll(
            () => events.find((e) => e.turnId === started.turnId && e.state === item.wantState),
            { timeout: 15_000 },
          )
          .toBeDefined();

        const terminal = events.find(
          (e) => e.turnId === started.turnId && e.state === item.wantState,
        );
        expect(terminal?.problem).toBe(item.wantProblem);
        expect(terminal?.reply).toBe("Visible first sentence.");
        expect(terminal?.reply).not.toContain("[:");

        const stored = (await core.noteConversation(started.conversationId)).find(
          (t) => t.id === started.turnId,
        );
        expect(stored?.outcome).toBe(item.wantState);
        expect(stored?.problem).toBe(item.wantProblem);
        expect(stored?.reply).toBe("Visible first sentence.");
      } finally {
        stopListening();
      }
    }
  }, 60_000);

  it("still runs cleanup and logs a warning if final preview throws in finally", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const lifetime = new AbortController();
    const pairing: AgentPairing = {
      id: "pairing-1",
      name: "Claude Code",
      folderIds: [],
      client: "claude-code",
      propose: true,
      lastUsedAt: null,
      createdAt: "2026-11-30T00:00:00.000Z",
    };
    const grantEnd = vi.fn(async () => undefined);
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const events: NoteTurnEvent[] = [];
    let ids = 0;
    let seq = 0;
    let failPreview = false;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => true,
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      run: async (request) => {
        request.started?.();
        request.progress?.({ kind: "said", text: "Quick reply" });
        failPreview = true;
        return { kind: "finished", reply: "Quick reply" };
      },
    };

    const conversations = createOwnAiConversations({
      db,
      runner,
      askable: () => [pairing],
      citationsOf: () => [],
      previewReplyCitations: () => {
        if (failPreview) throw new RangeError("preview failed");
        return { reply: "", citations: [] };
      },
      conversationGrant: () => ({
        launch: { command: "incarnamind", args: [], env: {} },
        end: grantEnd,
      }),
      consented: async () => true,
      heldBack: () => null,
      titleOf: () => "Note",
      noteStatus: () => () => ({ title: "Note", deleted: false }),
      agentName: () => "Claude Code",
      onReachChange: () => () => undefined,
      turned: (event) => events.push(event),
      moded: () => undefined,
      now: () => new Date(Date.UTC(2026, 11, 3, 0, 0, ++seq)).toISOString(),
      newId: () => `id-${++ids}`,
      lifetime: lifetime.signal,
      log,
    });

    try {
      const started = await conversations.ask({ mindId: "mind-1", words: "Check" });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") return;

      await expect
        .poll(() => events.find((e) => e.turnId === started.turnId && e.state === "landed"))
        .toBeDefined();
      expect(grantEnd).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledWith(
        "agents.ownAiConversation.finalPreviewFailed",
        expect.objectContaining({
          conversationId: started.conversationId,
          turnId: started.turnId,
          error: "RangeError",
        }),
      );
    } finally {
      lifetime.abort();
      db.close();
    }
  });
});
