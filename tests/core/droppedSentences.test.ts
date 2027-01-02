import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  ALL_SHARED_ID,
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder } from "../helpers/documents";

interface AgentToolResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: { text?: string }[];
}

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<AgentToolResult>;
  close?(): Promise<void>;
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

function structuredOf(result: AgentToolResult | null): Record<string, unknown> {
  expect(result?.isError ?? false, result?.content?.[0]?.text).toBe(false);
  return (result?.structuredContent ?? {}) as Record<string, unknown>;
}

function makePlainDoc(
  paragraphs: readonly { id: string; text: string; leftOut?: boolean }[],
): Uint8Array {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact(() => {
    for (const spec of paragraphs) {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, spec.id);
      if (spec.leftOut) {
        (p as unknown as { setAttribute(key: string, val: unknown): void }).setAttribute(
          INCLUDE_IN_CONTEXT_ATTRIBUTE,
          false,
        );
      }
      blocks.insert(blocks.length, [p]);
      p.insert(0, [new Y.XmlText(spec.text)]);
    }
  });
  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return bytes;
}

function inspectParagraphRuns(
  state: Uint8Array,
  paragraphIndex = 0,
): { text: string; ai: boolean }[] {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const p = blocks.get(paragraphIndex);
  const out: { text: string; ai: boolean }[] = [];
  if (p instanceof Y.XmlElement) {
    for (const child of p.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const run of child.toDelta() as {
          insert: unknown;
          attributes?: Record<string, unknown>;
        }[]) {
          if (typeof run.insert === "string") {
            out.push({ text: run.insert, ai: GENERATED_MARK in (run.attributes ?? {}) });
          }
        }
      }
    }
  }
  doc.destroy();
  return out;
}

async function setupCore(onRun: (agent: Agent, req: RunRequest) => Promise<RunEnd>) {
  await buildAgentShim();
  const conversationsDir = await createSourceFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    folder: folderFor,
    purge: async () => true,
    async run(req) {
      req.started?.();
      const agent = (await connectLegacyAgent(req.server)) as unknown as Agent;
      try {
        return await onRun(agent, req);
      } finally {
        await agent.close?.();
      }
    },
  };
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: runner,
      conversationFilesStore: store,
    },
    { modelSetUp: false },
  );
  onTestFinished(() => core.close());
  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const { pairing } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const mind = await core.createMind({ title: "Q3 Draft", folderId: folder.id });

  const askAndWait = async (words: string) => {
    let resolveEnded: (ev: NoteTurnEvent) => void = () => undefined;
    const endedPromise = new Promise<NoteTurnEvent>((resolve) => {
      resolveEnded = resolve;
    });
    let expectedTurnId: string | null = null;
    const stop = core.on("agents.noteTurn", (ev) => {
      if (
        expectedTurnId !== null &&
        ev.turnId === expectedTurnId &&
        (ev.state === "landed" || ev.state === "failed" || ev.state === "stopped")
      ) {
        stop();
        resolveEnded(ev);
      }
    });
    const started = await core.askInNote({
      mindId: mind.id,
      pairingId: pairing.id,
      words,
      quote: "",
    });
    if (started.kind !== "started" && started.kind !== "sent") {
      throw new Error(`Expected started or sent turn, got ${started.kind}`);
    }
    expectedTurnId = started.turnId;
    const ended = await endedPromise;
    if (ended.state === "landed" && ended.applied.length > 0) {
      await core.applyAskedChanges({
        answerId: ended.turnId,
        mindId: mind.id,
        requests: ended.applied.map((each) => each.request),
      });
    }
  };

  return { core, mind, askAndWait };
}

describe("dropped sentences on immediate propose_changes with nothing selected", () => {
  it.each(["en", "zh-CN"] as const)(
    "names a dropped User sentence on an immediate rewrite, and putting it back leaves the User's own words unmarked (%s)",
    async (language) => {
      const s1Before =
        language === "en"
          ? "Revenue for the quarter was about $40 million."
          : "本季度营收约为 4000 万元。";
      const s1After =
        language === "en"
          ? "Revenue for the quarter was $48.2 million."
          : "本季度营收达到 4820 万元。";
      const s2 =
        language === "en"
          ? "Cold-chain freight brought in $19.6 million."
          : "冷链货运贡献了 1960 万元的收入。";
      const sep = language === "en" ? " " : "";
      const fullBefore = `${s1Before}${sep}${s2}`;
      const fullRestored = `${s1After}${sep}${s2}`;

      const calls: { first: AgentToolResult | null; second: AgentToolResult | null } = {
        first: null,
        second: null,
      };
      const { core, mind, askAndWait } = await setupCore(async (agent) => {
        const read = await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true },
        });
        const { version: v1 } = read.structuredContent as { version: string };
        // Call 1: corrects the figure and drops the second sentence.
        calls.first = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: v1,
            changes: [{ paragraph: "¶1", text: s1After }],
          },
        });
        const v2 = (calls.first.structuredContent as { version: string }).version;
        // Call 2: restores the dropped sentence word for word.
        calls.second = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: v2,
            changes: [{ paragraph: "¶1", text: fullRestored }],
          },
        });
        return { kind: "finished", reply: "Updated the revenue figure." };
      });

      if (language !== "en") await core.updateSettings({ user: { language } });
      await core.applyMindUpdate(
        mind.id,
        makePlainDoc([
          { id: "blk-1", text: fullBefore },
          { id: "blk-2", text: "Other section stays here." },
        ]),
      );

      await askAndWait(
        language === "en"
          ? "Check the revenue figure and correct it if it's wrong."
          : "核对一下营收数字，有错就改过来。",
      );

      const firstBody = structuredOf(calls.first);
      expect(firstBody.status).toBe("applied");
      expect(firstBody.removed).toBe(
        translate(language, "agents.propose.droppedSentence", {
          quote: s2,
          paragraph: "¶1",
        }),
      );
      expect(firstBody.done).toBeUndefined();

      const secondBody = structuredOf(calls.second);
      expect(secondBody.status).toBe("applied");
      expect(secondBody.removed).toBeUndefined();
      expect(secondBody.done).toBeDefined();

      // The restored User sentence stays completely unmarked (no aiText mark).
      const runs = inspectParagraphRuns((await core.openMind(mind.id)).state, 0);
      expect(runs.map((r) => r.text).join("")).toBe(fullRestored);
      const aiText = runs
        .filter((r) => r.ai)
        .map((r) => r.text)
        .join("");
      expect(aiText).not.toContain(language === "en" ? "Cold-chain" : "冷链货运");
      expect(aiText).not.toContain(language === "en" ? "$19.6" : "1960");
      expect(aiText).toContain(language === "en" ? "$48.2" : "4820");
    },
  );

  it("reports counts when multiple sentences are dropped, and ignores removed paragraphs", async () => {
    const p1 =
      "Revenue was $40 million. Cold-chain freight brought in $19.6 million. Retail stores grew by 8%. Exports doubled in Q3.";
    const p2 = "This whole paragraph is removed on purpose.";
    const p3 =
      "Unchanged closing paragraph kept long enough so the note stays well under half rewritten when earlier sentences change, keeping the edit applied at once for this check.";
    const calls: { twoDropped: AgentToolResult | null; threeDropped: AgentToolResult | null } = {
      twoDropped: null,
      threeDropped: null,
    };
    const { core, mind, askAndWait } = await setupCore(async (agent) => {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const { version: v1 } = read.structuredContent as { version: string };
      // Drops 2 sentences from ¶1 and removes ¶2 completely (removed paragraph must not be counted).
      calls.twoDropped = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: v1,
          changes: [
            { paragraph: "¶1", text: "Revenue was $48.2 million. Exports doubled in Q3." },
            { paragraph: "¶2", remove: true },
          ],
        },
      });
      return { kind: "finished", reply: "Done." };
    });

    await core.applyMindUpdate(
      mind.id,
      makePlainDoc([
        { id: "blk-1", text: p1 },
        { id: "blk-2", text: p2 },
        { id: "blk-3", text: p3 },
      ]),
    );
    await askAndWait("Update revenue and remove the second paragraph.");

    const twoBody = structuredOf(calls.twoDropped);
    expect(twoBody.status).toBe("applied");
    expect(twoBody.removed).toBe(
      `${translate("en", "agents.propose.removedShown.one", { names: "¶2" })} ${translate(
        "en",
        "agents.propose.droppedSentence.one",
        {
          quote: "Cold-chain freight brought in $19.6 million.",
          paragraph: "¶1",
        },
      )}`,
    );
    expect(twoBody.removed).not.toContain(p2);

    // Three dropped sentences -> .other with count: 2.
    const {
      core: core2,
      mind: mind2,
      askAndWait: ask2,
    } = await setupCore(async (agent) => {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind2.id, named: true },
      });
      const { version: v1 } = read.structuredContent as { version: string };
      calls.threeDropped = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind2.id,
          version: v1,
          changes: [{ paragraph: "¶1", text: "Revenue was $48.2 million." }],
        },
      });
      return { kind: "finished", reply: "Done." };
    });
    await core2.applyMindUpdate(
      mind2.id,
      makePlainDoc([
        { id: "blk-1", text: p1 },
        { id: "blk-2", text: p3 },
      ]),
    );
    await ask2("Update revenue.");
    const threeBody = structuredOf(calls.threeDropped);
    expect(threeBody.status).toBe("applied");
    expect(threeBody.removed).toBe(
      translate("en", "agents.propose.droppedSentence.other", {
        quote: "Cold-chain freight brought in $19.6 million.",
        count: 2,
        paragraph: "¶1",
      }),
    );
  });

  it("names nothing for a shortened paragraph, merged sentences, a translation, or a sentence moved to another paragraph in the same call", async () => {
    const cases: {
      label: string;
      initial: { id: string; text: string }[];
      changes: { paragraph: string; text: string }[];
    }[] = [
      {
        label: "shortened English paragraph",
        initial: [
          {
            id: "blk-1",
            text: "Revenue for the quarter was $48.2 million, up 11.5% on the year before. Cold-chain freight brought in $19.6 million during the quarter.",
          },
          { id: "blk-2", text: "Notes for the board stay here." },
        ],
        changes: [
          {
            paragraph: "¶1",
            text: "Quarterly revenue was $48.2 million, up 11.5% on the year before. Cold-chain freight brought in $19.6 million.",
          },
        ],
      },
      {
        label: "shortened Chinese paragraph",
        initial: [
          {
            id: "blk-1",
            text: "本季度营收为 4820 万元，同比增长 11.5%。冷链货运在同期贡献了 1960 万元的收入。",
          },
          { id: "blk-2", text: "其余段落保持不变。" },
        ],
        changes: [
          {
            paragraph: "¶1",
            text: "本季度营收 4820 万元，同比增长 11.5%。冷链货运贡献 1960 万元收入。",
          },
        ],
      },
      {
        label: "merged two sentences",
        initial: [
          {
            id: "blk-1",
            text: "Revenue reached $48.2 million. Cold-chain freight brought in $19.6 million.",
          },
          { id: "blk-2", text: "Notes for the board stay here." },
        ],
        changes: [
          {
            paragraph: "¶1",
            text: "Revenue reached $48.2 million, and cold-chain freight brought in $19.6 million.",
          },
        ],
      },
      {
        label: "translated English to Chinese",
        initial: [
          {
            id: "blk-1",
            text: "Revenue for the quarter reached $48.2 million. Cold-chain freight brought in $19.6 million.",
          },
          { id: "blk-2", text: "Notes for the board stay here." },
        ],
        changes: [
          {
            paragraph: "¶1",
            text: "本季度营收达到 4820 万美元。冷链货运贡献了 1960 万美元。",
          },
        ],
      },
      {
        label: "translated Chinese to English",
        initial: [
          {
            id: "blk-1",
            text: "本季度营收达到 4820 万元。冷链货运贡献了 1960 万元。",
          },
          { id: "blk-2", text: "其余段落保持不变。" },
        ],
        changes: [
          {
            paragraph: "¶1",
            text: "Revenue for the quarter reached 48.2 million yuan. Cold-chain freight brought in 19.6 million yuan.",
          },
        ],
      },
      {
        label: "translated English to Russian",
        initial: [
          {
            id: "blk-1",
            text: "Revenue for the quarter reached $48.2 million. Cold-chain freight brought in $19.6 million.",
          },
          { id: "blk-2", text: "Notes for the board stay here." },
        ],
        changes: [
          {
            paragraph: "¶1",
            text: "Выручка за квартал составила 48,2 миллиона долларов. Холодовая логистика принесла 19,6 миллиона долларов.",
          },
        ],
      },
      {
        label: "single-sentence paragraph rewritten in place",
        initial: [
          { id: "blk-1", text: "Bullet to rewrite." },
          { id: "blk-2", text: "Notes for the board stay here." },
        ],
        changes: [{ paragraph: "¶1", text: "Bullet rewritten." }],
      },
      {
        label: "three sentences reworded more formally in English (same sentence count)",
        initial: [
          {
            id: "blk-1",
            text: "Sales went up a lot this spring. We hired two folks for support. Next month looks busy.",
          },
          {
            id: "blk-2",
            text: "Background context paragraph kept intact so the note stays well under half rewritten during the formal rewrite test.",
          },
        ],
        changes: [
          {
            paragraph: "¶1",
            text: "Quarterly revenue expanded substantially during the first period. Two additional specialists joined customer operations. Elevated demand is anticipated in the upcoming cycle.",
          },
        ],
      },
      {
        label: "three sentences reworded more formally in Chinese (same sentence count)",
        initial: [
          {
            id: "blk-1",
            text: "今年春天卖得挺好的。客服这边招了两个人。下个月估计会很忙。",
          },
          {
            id: "blk-2",
            text: "其余背景说明段落保持原样，用于确保整篇笔记的改动比例低于一半并且直接生效。",
          },
        ],
        changes: [
          {
            paragraph: "¶1",
            text: "本年度春季业绩表现亮眼。客户服务团队已扩充两名成员。预计次月业务量将显著攀升。",
          },
        ],
      },
      {
        label: "one of three sentences moved to a new paragraph right after",
        initial: [
          {
            id: "blk-1",
            text: "Revenue for the quarter was about $40 million. Cold-chain freight brought in $19.6 million. Retail stores grew by 8%.",
          },
          { id: "blk-2", text: "Notes for the board stay here." },
        ],
        changes: [
          {
            paragraph: "¶1",
            text: "Revenue for the quarter was $48.2 million. Retail stores grew by 8%.",
          },
          { paragraph: "¶1+", text: "Cold-chain freight brought in $19.6 million." },
        ],
      },
      {
        label: "sentence moved to a new paragraph in the same call",
        initial: [
          {
            id: "blk-1",
            text: "Revenue for the quarter was about $40 million. Cold-chain freight brought in $19.6 million.",
          },
          { id: "blk-2", text: "Notes for the board stay here." },
        ],
        changes: [
          { paragraph: "¶1", text: "Revenue for the quarter was $48.2 million." },
          { paragraph: "¶1+", text: "Cold-chain freight brought in $19.6 million." },
        ],
      },
    ];

    for (const each of cases) {
      let result: AgentToolResult | null = null;
      const { core, mind, askAndWait } = await setupCore(async (agent) => {
        const read = await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true },
        });
        const { version } = read.structuredContent as { version: string };
        result = await agent.callTool({
          name: "propose_changes",
          arguments: { mindId: mind.id, version, changes: each.changes },
        });
        return { kind: "finished", reply: "Done." };
      });
      await core.applyMindUpdate(mind.id, makePlainDoc(each.initial));
      await askAndWait(`Handle ${each.label}.`);
      const body = structuredOf(result);
      expect(body.removed, each.label).toBeUndefined();
      expect(body.done, each.label).toBeDefined();
    }
  });

  it("still names the gone sentence when three sentences are cut to two", async () => {
    let result: AgentToolResult | null = null;
    const { core, mind, askAndWait } = await setupCore(async (agent) => {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      result = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version,
          changes: [
            {
              paragraph: "¶1",
              text: "Revenue reached $48.2 million. Retail stores grew by 8%.",
            },
          ],
        },
      });
      return { kind: "finished", reply: "Updated revenue." };
    });

    await core.applyMindUpdate(
      mind.id,
      makePlainDoc([
        {
          id: "blk-1",
          text: "Revenue reached $40 million. Cold-chain freight brought in $19.6 million. Retail stores grew by 8%.",
        },
        {
          id: "blk-2",
          text: "Background context paragraph kept intact so the note stays well under half rewritten.",
        },
      ]),
    );
    await askAndWait("Correct the revenue figure.");

    const body = structuredOf(result);
    expect(body.status).toBe("applied");
    expect(body.removed).toBe(
      translate("en", "agents.propose.droppedSentence", {
        quote: "Cold-chain freight brought in $19.6 million.",
        paragraph: "¶1",
      }),
    );
  });

  it("still names a dropped sentence in Russian prose containing Latin product names", async () => {
    let result: AgentToolResult | null = null;
    const { core, mind, askAndWait } = await setupCore(async (agent) => {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const { version } = read.structuredContent as { version: string };
      result = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version,
          changes: [
            {
              paragraph: "¶1",
              text: "Мы используем Microsoft Teams и Google Meet.",
            },
          ],
        },
      });
      return { kind: "finished", reply: "Обновлено." };
    });

    await core.applyMindUpdate(
      mind.id,
      makePlainDoc([
        {
          id: "blk-1",
          text: "Мы используем Microsoft Teams и Google Meet. Срок истекает завтра.",
        },
        {
          id: "blk-2",
          text: "Дополнительный контекст остается без изменений, чтобы большая часть заметки сохранилась.",
        },
      ]),
    );
    await askAndWait("Поправь формулировку.");

    const body = structuredOf(result);
    expect(body.status).toBe("applied");
    expect(body.removed).toBe(
      translate("en", "agents.propose.droppedSentence", {
        quote: "Срок истекает завтра.",
        paragraph: "¶1",
      }),
    );
  });
});
