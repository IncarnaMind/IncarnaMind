/**
 * Long replies in a Note's conversation are never silently truncated: a 12,000+ character reply in
 * English or Simplified Chinese — including Citations beyond 4,000 and 12,000 characters — reaches
 * the UI intact, converts to Blocks cleanly, and survives a full core reload from storage.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import type { NoteTurnEvent } from "../../src/core/api";
import { replyBlocks } from "../../src/shared/replyBlocks";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";

function extractSearchHandles(raw: unknown): [string, string] {
  const text =
    (raw as { content?: Array<{ text?: string }> })?.content
      ?.map((item) => item.text ?? "")
      .join("\n") ?? "";
  const matches = [...new Set(text.match(/\[:[1-9]\d*\.[1-9]\d*[a-z]{2}\]/g) ?? [])];
  if (matches.length < 2 || !matches[0] || !matches[1]) {
    throw new Error(`Expected 2 [:…] handles in tool result, got: ${text.slice(0, 400)}`);
  }
  return [matches[0], matches[1]];
}

function buildEnglishReply(first: string, last: string): { reply: string; ending: string } {
  const unit =
    "Harborview depot recorded 19 cold-room temperature excursions across six coastal chambers while peak summer demand surcharges drove electricity bills up 21.4% year over year. ";
  const body = unit.repeat(76);
  const ending = `Final closing conclusion after twelve thousand characters remains complete and unclipped ${last}.`;
  const reply = `Opening finding ${first}.\n\n${body}\n\n${ending}`;
  expect(reply.length).toBeGreaterThan(12_000);
  return { reply, ending };
}

function buildChineseReply(first: string, last: string): { reply: string; ending: string } {
  const unit =
    "青湾保税冷库一至十月累计发生二十七次温控偏差，非计划压缩机停机时间达二百一十四小时，电费同比上升百分之二十八点七至九百六十四万元，夏季高峰电价显著拉高整体运营成本。";
  const body = unit.repeat(165);
  const ending = `超过一万二千字后的完整结尾结论依然原样保留且包含引用标记${last}。`;
  const reply = `开篇核心发现${first}。\n\n${body}\n\n${ending}`;
  expect(reply.length).toBeGreaterThan(12_000);
  return { reply, ending };
}

function blockText(nodes: readonly { text?: string; content?: readonly unknown[] }[]): string {
  let out = "";
  for (const node of nodes) {
    if (typeof node.text === "string") out += node.text;
    if (Array.isArray(node.content)) {
      out += blockText(node.content as readonly { text?: string; content?: readonly unknown[] }[]);
    }
  }
  return out;
}

describe("long Note conversation replies survive end-to-end and across reload", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it.each([false, true])(
    "preserves a 12,000+ character English reply and a 12,000+ character Chinese reply through reload (conversation files %s)",
    async (files) => {
      let nextKind: "en" | "zh" = "en";
      let enEnding = "";
      let zhEnding = "";
      let enExpectedMinLen = 0;
      let zhExpectedMinLen = 0;

      const ownAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: () => true,
        async purge() {
          return true;
        },
        async run(request) {
          request.started?.();
          let firstHandle = "";
          let lastHandle = "";
          if (files) {
            const folder = filesFolderOf(request);
            if (!folder) throw new Error("Expected conversation files folder");
            const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
            expect(index).toContain(nextKind === "en" ? "Harborview transcript" : "青湾冷库访谈");
          } else {
            const agent = await connectLegacyAgent(request.server);
            const query = nextKind === "en" ? "Harborview temperature" : "青湾保税冷库";
            const found = await agent.callTool({
              name: "search",
              arguments: { query, cited: true },
            });
            [firstHandle, lastHandle] = extractSearchHandles(found);
          }
          const built =
            nextKind === "en"
              ? buildEnglishReply(firstHandle, lastHandle)
              : buildChineseReply(firstHandle, lastHandle);
          if (nextKind === "en") {
            enEnding = (lastHandle ? built.ending.replace(lastHandle, "") : built.ending).trim();
            enExpectedMinLen = built.reply.length;
          } else {
            zhEnding = (lastHandle ? built.ending.replace(lastHandle, "") : built.ending).trim();
            zhExpectedMinLen = built.reply.length;
          }
          request.progress?.({ kind: "said", text: built.reply });
          return { kind: "finished", reply: built.reply };
        },
      };

      const { core, dataDir } = await startAgentsCore(
        checkingModel({}, []),
        await ownAiWithFiles(ownAi, files),
        { modelSetUp: false },
      );

      const sources = await createSourceFolder();
      const [enDoc, zhDoc] = await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "Harborview transcript.md",
          "# Harborview\n\nHarborview depot recorded 19 cold-room temperature excursions in 2025. Peak summer demand surcharges raised electricity bills by 21.4% year over year.\n",
        ),
        await writeSourceFile(
          sources,
          "青湾冷库访谈.md",
          "# 青湾保税冷库\n\n青湾保税冷库累计发生27次温控偏差，压缩机停机214小时。夏季高峰电价使全年电费同比上升28.7%至964万元。\n",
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

      const mind = await core.createMind({ title: "Long reply test", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("Draft notes.")]);
      await client.settled();

      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (event) => events.push(event));

      // Turn 1: 12,000+ character English reply
      nextKind = "en";
      const firstAsk = await core.askInNote({
        mindId: mind.id,
        words: "Compare Harborview in detail.",
      });
      expect(firstAsk.kind).toBe("started");
      if (firstAsk.kind !== "started") throw new Error("Expected started");
      const conversationId = firstAsk.conversationId;

      await expect
        .poll(() => events.find((e) => e.turnId === firstAsk.turnId && e.state === "landed"), {
          timeout: 15_000,
        })
        .toBeDefined();
      const enLanded = events.find((e) => e.turnId === firstAsk.turnId && e.state === "landed");
      expect(enLanded?.reply.length).toBeGreaterThanOrEqual(enExpectedMinLen);
      expect(enLanded?.reply).toContain(enEnding.slice(0, 40));
      if (files) expect(enLanded?.citations).toEqual([]);
      else expect(enLanded?.citations.length).toBeGreaterThanOrEqual(2);

      // Turn 2: 12,000+ character Simplified Chinese reply
      nextKind = "zh";
      const secondAsk = await core.askInNote({
        mindId: mind.id,
        words: "详细比较青湾冷库情况。",
        conversationId,
      });
      expect(secondAsk.kind).toBe("started");
      if (secondAsk.kind !== "started") throw new Error("Expected started");

      await expect
        .poll(() => events.find((e) => e.turnId === secondAsk.turnId && e.state === "landed"), {
          timeout: 15_000,
        })
        .toBeDefined();
      const zhLanded = events.find((e) => e.turnId === secondAsk.turnId && e.state === "landed");
      expect(zhLanded?.reply.length).toBeGreaterThanOrEqual(zhExpectedMinLen);
      expect(zhLanded?.reply).toContain(zhEnding.slice(0, 16));
      if (files) expect(zhLanded?.citations).toEqual([]);
      else expect(zhLanded?.citations.length).toBeGreaterThanOrEqual(2);

      // Before reload: noteConversation returns both full replies and renders cleanly into Blocks
      const beforeReload = await core.noteConversation(conversationId);
      expect(beforeReload).toHaveLength(2);
      expect(beforeReload[0]?.reply).toBe(enLanded?.reply);
      expect(beforeReload[1]?.reply).toBe(zhLanded?.reply);

      const enRendered = blockText(
        replyBlocks(beforeReload[0]?.reply ?? "", beforeReload[0]?.citations ?? []),
      );
      expect(enRendered).toContain("Final closing conclusion after twelve thousand characters");
      const zhRendered = blockText(
        replyBlocks(beforeReload[1]?.reply ?? "", beforeReload[1]?.citations ?? []),
      );
      expect(zhRendered).toContain("超过一万二千字后的完整结尾结论依然原样保留");

      // Full reload: start a fresh core on the same data directory and read the conversation back
      await core.close();
      const reloaded = startCore(dataDir, {
        createChatModel: scriptedModels(checkingModel({}, [])).createChatModel,
        agents: await agentsAdapter(dataDir),
        ...(await ownAiWithFiles(ownAi, files)),
      });

      const afterReload = await reloaded.noteConversation(conversationId);
      expect(afterReload).toHaveLength(2);
      expect(afterReload[0]?.reply).toBe(enLanded?.reply);
      if (files) expect(afterReload[0]?.citations).toEqual([]);
      else expect(afterReload[0]?.citations.length).toBeGreaterThanOrEqual(2);
      expect(afterReload[1]?.reply).toBe(zhLanded?.reply);
      if (files) expect(afterReload[1]?.citations).toEqual([]);
      else expect(afterReload[1]?.citations.length).toBeGreaterThanOrEqual(2);
    },
    60_000,
  );
});
