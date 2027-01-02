/**
 * Ratio-based speed guard for AI edits (`read_mind` + `propose_changes`) on a 120-paragraph Note
 * in English and Simplified Chinese.
 *
 * Measures five shapes in one `propose_changes` call each (after reading the Note in parts of 25,
 * as an AI must) and judges each by its ratio to a single-paragraph baseline measured in the same
 * run so slow machines never turn it red while O(N^2) regressions fail loudly.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { boundEditor } from "../helpers/editor";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { random } from "../helpers/random";

interface ToolAnswer {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

type Language = "en" | "zh-CN";
type Shape = "40-reworded" | "120-reworded" | "120-new" | "swap-one" | "lists-numbered";

const PARAGRAPH_COUNT = 120;
const READ_PART_SIZE = 25;

const WORDS_EN =
  "harbour crane contract supplier delivery June July budget review schedule cost ferry terminal quay engineer survey report change order risk insurance permit noise traffic barge steel concrete paint lighting cable power meter storage yard gate shift crew training safety audit invoice payment penalty warranty spare part repair".split(
    " ",
  );

const WORDS_ZH = [
  "港口",
  "吊机",
  "合同",
  "供应商",
  "交付",
  "预算",
  "复核",
  "排期",
  "成本",
  "渡轮",
  "码头",
  "泊位",
  "工程师",
  "勘测",
  "报告",
  "变更",
  "风险",
  "保险",
  "许可",
  "噪声",
  "交通",
  "驳船",
  "钢材",
  "混凝土",
  "油漆",
  "照明",
  "电缆",
  "电表",
  "堆场",
  "闸口",
  "班次",
  "船员",
  "培训",
  "安全",
  "审计",
  "发票",
  "付款",
  "违约金",
  "保修",
  "备件",
  "维修",
];

function makeParagraphs(language: Language, count: number, seed: number): string[] {
  const rng = random(seed);
  const words = language === "en" ? WORDS_EN : WORDS_ZH;
  const pickWord = () => rng.pick(words);
  const makeSentence = (index: number) => {
    const length = 12 + Math.floor(rng.next() * 10);
    if (language === "en") {
      const body = Array.from({ length }, pickWord).join(" ");
      return `${body.slice(0, 1).toUpperCase()}${body.slice(1)} ${index}.`;
    }
    const body = Array.from({ length }, pickWord).join("");
    return `${body}第${index}项。`;
  };
  return Array.from({ length: count }, (_, p) =>
    Array.from({ length: 5 }, (_, s) => makeSentence(p * 10 + s)).join(
      language === "en" ? " " : "",
    ),
  );
}

function rewordFirst(language: Language, text: string): string {
  return language === "en" ? text.replace(/^\w+/, "Updated") : `更新后的${text.slice(2)}`;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

async function measurePropose(
  language: Language,
  texts: readonly string[],
  changes: readonly { paragraph: string; text: string }[],
  asBulletList: boolean,
): Promise<{ ms: number; status: string }> {
  const { core } = await startAgentsCore(replyingModel());
  const folder = await core.createLibraryGroup({ name: "Speed", description: "Speed" });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "SpeedAgent",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const mind = await core.createMind({
    title: language === "en" ? "Long note" : "长笔记",
    folderId: folder.id,
  });
  const client = await connectToMind(core, mind.id);
  const paragraphNode = (text: string, index: number) => ({
    type: "paragraph",
    attrs: { id: `p${index}` },
    content: [{ type: "text", text }],
  });
  writeMind(
    client,
    (asBulletList
      ? [
          {
            type: "bulletList",
            content: texts.map((text, index) => ({
              type: "listItem",
              content: [paragraphNode(text, index)],
            })),
          },
        ]
      : texts.map(paragraphNode)) as never,
  );
  await client.settled();
  const editor = boundEditor(client, [ProposalReview]);
  try {
    const overview = (await agent.callTool({
      name: "read_mind",
      arguments: { mindId: mind.id, named: true },
    })) as ToolAnswer;
    let version = String(overview.structuredContent?.version ?? "");
    for (let from = 1; from <= texts.length; from += READ_PART_SIZE) {
      const part = (await agent.callTool({
        name: "read_mind",
        arguments: {
          mindId: mind.id,
          named: true,
          from: `¶${from}`,
          to: `¶${Math.min(texts.length, from + READ_PART_SIZE - 1)}`,
        },
      })) as ToolAnswer;
      version = String(part.structuredContent?.version ?? version);
    }

    const startedAt = performance.now();
    const answer = (await agent.callTool({
      name: "propose_changes",
      arguments: { mindId: mind.id, version, changes },
    })) as ToolAnswer;
    const ms = performance.now() - startedAt;
    const status = String(answer.structuredContent?.status ?? "unknown");
    expect(answer.isError).not.toBe(true);
    expect(["applied", "waiting"]).toContain(status);
    return { ms, status };
  } finally {
    editor.destroy();
    await agent.close();
    core.close();
  }
}

/**
 * Maximum allowed ratio of each 120-paragraph edit shape to the single-paragraph baseline measured
 * in the same run. Keeps generous headroom for normal CI jitter while failing loudly on O(N^2)
 * regressions (which ran 300x-600x baseline on 120 paragraphs).
 */
const MAX_RATIO: Record<Shape, number> = {
  "40-reworded": 25,
  "120-reworded": 45,
  "120-new": 60,
  "swap-one": 10,
  "lists-numbered": 60,
};

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("AI edit speed guard on a 120-paragraph Note", () => {
  for (const language of ["en", "zh-CN"] as const) {
    it(`stays within ratio bounds across all five edit shapes (${language})`, async () => {
      const texts = makeParagraphs(language, PARAGRAPH_COUNT, language === "en" ? 107 : 207);
      const fresh = makeParagraphs(language, PARAGRAPH_COUNT, language === "en" ? 607 : 707);

      // Warm up once so first-call setup doesn't inflate the baseline or first shape.
      await measurePropose(
        language,
        texts,
        [{ paragraph: "¶1", text: rewordFirst(language, texts[0] ?? "") }],
        false,
      );

      const baselineSamples: number[] = [];
      for (const idx of [0, 59, 119]) {
        const sample = await measurePropose(
          language,
          texts,
          [{ paragraph: `¶${idx + 1}`, text: rewordFirst(language, texts[idx] ?? "") }],
          false,
        );
        baselineSamples.push(sample.ms);
      }
      const baselineMs = median(baselineSamples);

      const shapes: {
        name: Shape;
        asBulletList: boolean;
        changes: { paragraph: string; text: string }[];
      }[] = [
        {
          name: "40-reworded",
          asBulletList: false,
          changes: texts.slice(0, 40).map((text, index) => ({
            paragraph: `¶${index + 1}`,
            text: rewordFirst(language, text),
          })),
        },
        {
          name: "120-reworded",
          asBulletList: false,
          changes: texts.map((text, index) => ({
            paragraph: `¶${index + 1}`,
            text: rewordFirst(language, text),
          })),
        },
        {
          name: "120-new",
          asBulletList: false,
          changes: fresh.map((text, index) => ({
            paragraph: `¶${index + 1}`,
            text,
          })),
        },
        {
          name: "swap-one",
          asBulletList: false,
          changes: [
            { paragraph: "¶10", text: texts[109] ?? "" },
            { paragraph: "¶110", text: texts[9] ?? "" },
          ],
        },
        {
          name: "lists-numbered",
          asBulletList: true,
          changes: texts.map((text, index) => ({
            paragraph: `¶${index + 1}`,
            text: `${index + 1}. ${rewordFirst(language, text)}`,
          })),
        },
      ];

      const summary: string[] = [];
      for (const shape of shapes) {
        const measured = await measurePropose(language, texts, shape.changes, shape.asBulletList);
        const ratio = measured.ms / baselineMs;
        summary.push(
          `${shape.name}=${measured.ms.toFixed(1)}ms (${ratio.toFixed(1)}x baseline ${baselineMs.toFixed(1)}ms, limit ${MAX_RATIO[shape.name]}x)`,
        );
        expect(
          ratio,
          `[${language}] ${shape.name} took ${measured.ms.toFixed(1)}ms (${ratio.toFixed(1)}x baseline ${baselineMs.toFixed(1)}ms, limit ${MAX_RATIO[shape.name]}x)`,
        ).toBeLessThanOrEqual(MAX_RATIO[shape.name]);
      }
      console.log(`[aiEditSpeed:${language}] ${summary.join(" | ")}`);
    }, 180_000);
  }
});
