/**
 * Check-scoped Document ranking (#4346):
 * - An unrelated Folder elsewhere in the Library cannot crowd out the Document holding a sentence's
 *   figure (Berth 4 Folder in English and Simplified Chinese, with and without Kestrel Bay, for
 *   both own-AI Check and built-in Check's `searchEvidence`).
 * - A long Document alone in its Folder with short sibling stubs still surfaces its figure-bearing
 *   Passage without increasing the 3-Passage cap.
 * - Contradicted sentences carrying a wrong figure still surface the Document holding the subject's
 *   names even when an unrelated Document in the same Folder happens to contain the wrong figure.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createJourneyCorpus, type JourneyLanguage } from "../../e2e/packaged/firstHourFixtures";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

interface CheckTaskPayload {
  task: string;
  sentences: { n: number; text: string; passages?: string[] }[];
  passages: { ref: string; document: string; documentId: string; text: string }[];
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const EN_VOCAB = [
  "harbour",
  "tide",
  "pilotage",
  "bunkering",
  "reefer",
  "stack",
  "crane",
  "rail",
  "fender",
  "dredging",
  "mooring",
  "bollard",
  "quay",
  "apron",
  "gantry",
  "lashing",
  "tally",
  "manifest",
  "customs",
  "bonded",
  "pallet",
  "forklift",
  "chassis",
  "gate",
];

const ZH_VOCAB = [
  "港口",
  "潮位",
  "引航",
  "加注",
  "冷箱",
  "堆场",
  "岸桥",
  "轨道",
  "护舷",
  "疏浚",
  "系泊",
  "系船柱",
  "码头",
  "前沿",
  "门机",
  "绑扎",
  "理货",
  "舱单",
  "海关",
  "保税",
  "托盘",
  "叉车",
  "拖车",
  "闸口",
];

function fillerParagraphs(zh: boolean, from: number, count: number, salt: number): string[] {
  const vocab = zh ? ZH_VOCAB : EN_VOCAB;
  let state = 12345;
  const rnd = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state;
  };
  return Array.from({ length: count }, (_, i) => {
    state = (salt * 1000 + from + i) * 7919 + 17;
    const sentences: string[] = [];
    for (let s = 0; s < 8; s += 1) {
      const words: string[] = [];
      for (let w = 0; w < 8; w += 1) words.push(vocab[rnd() % vocab.length] ?? vocab[0] ?? "tide");
      sentences.push(zh ? `${words.join("")}正常。` : `${words.join(" ")}.`);
    }
    return sentences.join(zh ? "" : " ");
  });
}

function finalAccountBody(zh: boolean, tailCount: number): string {
  if (zh) {
    return [
      "# 港口工程评审——决算报告",
      ...fillerParagraphs(true, 100, 2, 2),
      "工程已于2026年10月18日按期移交港务长。",
      ...fillerParagraphs(true, 0, 4, 1),
      "4号泊位岸电改造工程决算造价为240万英镑。",
      ...fillerParagraphs(true, 200, tailCount, 3),
    ].join("\n\n");
  }
  return [
    "# Harbour Programme Review — Final Account",
    ...fillerParagraphs(false, 100, 2, 2),
    "Handover to the harbour master took place on schedule on 18 October 2026.",
    ...fillerParagraphs(false, 0, 4, 1),
    "The Berth 4 shore-power upgrade cost £2.4 million at final account.",
    ...fillerParagraphs(false, 200, tailCount, 3),
  ].join("\n\n");
}

function estimateBody(zh: boolean, index: number): string {
  return zh
    ? `# 成本估算 ${index}\n\n根据2025年估算，4号泊位岸电改造工程造价为3${index}0万英镑，该估算已获批准。\n`
    : `# Cost Estimate ${index}\n\nThe Berth 4 shore-power upgrade cost £3.${index} million according to the 2025 estimate, and the estimate was approved.\n`;
}

function makeInspectRunner(
  getMindId: () => string,
  onTask: (task: CheckTaskPayload) => void,
): OwnAiRunner {
  return {
    installed: async () => true,
    purge: async () => true,
    choosesModes: () => true,
    status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        const task = structured<CheckTaskPayload>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: getMindId() },
          }),
        );
        onTask(task);
        return { kind: "finished", reply: "Done." };
      } finally {
        await agent.close();
      }
    },
  };
}

async function drawPassagesForSentence(
  core: Awaited<ReturnType<typeof startAgentsCore>>["core"],
  folderId: string,
  sentence: string,
  setMindId: (id: string) => void,
): Promise<void> {
  const mind = await core.createMind({ title: "Check", folderId });
  setMindId(mind.id);
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(sentence)]);
  await client.settled();

  const ended = new Promise<void>((resolve) => {
    const off = core.on("agents.ownCheck", (ev) => {
      if (ev.mindId === mind.id) {
        off();
        resolve();
      }
    });
  });
  const started = await core.checkWithOwnAi(mind.id);
  expect(started).toMatchObject({ kind: "started" });
  await ended;
}

describe("Check-scoped Document ranking (#4346)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  for (const lang of ["en", "zh-CN"] as JourneyLanguage[]) {
    const zh = lang === "zh-CN";
    const claim = zh
      ? "4号泊位岸电改造工程决算造价为240万英镑。"
      : "The Berth 4 shore-power upgrade cost £2.4 million.";
    const figureNeedle = zh ? "240万英镑" : "£2.4 million";
    const finalFile = zh ? "决算报告.md" : "Final-Account.md";

    for (const withUnrelated of [false, true] as const) {
      // protects=Berth 4 Folder gives the Final Account holding the figure in both EN and zh-CN with and without an unrelated Folder in the Library, across both own-AI Check and built-in Check searchEvidence (#4346); fails_when=Library-wide IDF or b=0.75 stub boost drops Final Account behind short Estimates
      it(`gives the figure-holding Final Account in Berth 4 (${lang}, ${withUnrelated ? "with unrelated Folder" : "alone"})`, async () => {
        let mindId = "";
        let drawn: CheckTaskPayload | null = null;
        const quoteLine = zh
          ? "4号泊位岸电改造工程决算造价为240万英镑。"
          : "The Berth 4 shore-power upgrade cost £2.4 million at final account.";
        const { core } = await startAgentsCore(
          checkingModel({ [claim]: { verdict: "supported", quote: quoteLine } }, []),
          {
            ownAi: makeInspectRunner(
              () => mindId,
              (task) => (drawn = task),
            ),
          },
          { modelSetUp: true },
        );

        const unrelatedRoot = withUnrelated ? await mkdtemp(join(tmpdir(), "im-4346-k-")) : null;
        try {
          if (unrelatedRoot) {
            const corpus = await createJourneyCorpus(unrelatedRoot, lang);
            const kDocs = await addAndProcess(core, [
              corpus.pdfPath,
              corpus.docxPath,
              corpus.xlsxPath,
            ]);
            const kFolder = await core.createLibraryGroup({
              name: zh ? "隼湾" : "Kestrel Bay",
              description: "",
            });
            for (const doc of kDocs) await core.assignDocumentGroup(doc.id, kFolder.id);
          }

          const sources = await createSourceFolder();
          const finalPath = await writeSourceFile(sources, finalFile, finalAccountBody(zh, 6));
          const estimatePaths: string[] = [];
          for (let i = 1; i <= 4; i += 1) {
            estimatePaths.push(
              await writeSourceFile(
                sources,
                zh ? `成本估算-${i}.md` : `Estimate-${i}.md`,
                estimateBody(zh, i),
              ),
            );
          }
          const added = await addAndProcess(core, [finalPath, ...estimatePaths]);
          const finalDoc = added[0];
          expect(finalDoc).toBeDefined();
          if (!finalDoc) throw new Error("Missing Final Account");

          const berthFolder = await core.createLibraryGroup({
            name: zh ? "4号泊位" : "Berth 4",
            description: "",
          });
          for (const doc of added) await core.assignDocumentGroup(doc.id, berthFolder.id);

          await core.setAgentsEnabled(true);
          await core.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [berthFolder.id],
            propose: false,
          });

          await drawPassagesForSentence(core, berthFolder.id, claim, (id) => {
            mindId = id;
          });

          expect(drawn).not.toBeNull();
          const task = drawn as unknown as CheckTaskPayload;
          expect(task.passages.length).toBeLessThanOrEqual(3);
          expect(
            task.passages.some(
              (p) => p.documentId === finalDoc.id && p.text.includes(figureNeedle),
            ),
          ).toBe(true);

          // Built-in Check shares the same Check-scoped ranker (4 Estimates + Final Account):
          // the scripted model only finds `quoteLine` when Final Account is among the given Passages.
          const builtInMind = await core.createMind({
            title: "BuiltInCheck",
            folderId: berthFolder.id,
          });
          const builtInClient = await connectToMind(core, builtInMind.id);
          writeMind(builtInClient, [note(claim)]);
          await builtInClient.settled();
          const builtInResult = await core.checkMind({
            mindId: builtInMind.id,
            requestId: `req-4346-${lang}-${withUnrelated ? "k" : "a"}`,
            mode: "all",
          });
          expect(builtInResult).toMatchObject({ kind: "checked", sentences: 1 });
          await builtInClient.settled();
          const spans = claimSpans(readMind(builtInClient), null);
          expect(spans).toHaveLength(1);
          expect(spans[0]?.check.state).toBe("supported");
          expect(spans[0]?.check.evidence?.documentId).toBe(finalDoc.id);
        } finally {
          if (unrelatedRoot) await rm(unrelatedRoot, { recursive: true, force: true });
        }
      }, 60_000);
    }

    // protects=a long Final Account alone in its Folder with 3 short Estimates still surfaces its figure-bearing Passage within the 3-Passage cap (#4346); fails_when=b=0.75 boosts the 3 short Estimates above the longer Final Account even with zero unrelated Folders
    it(`gives a long Final Account alone in its Folder without unrelated Folders (${lang})`, async () => {
      let mindId = "";
      let drawn: CheckTaskPayload | null = null;
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: makeInspectRunner(
            () => mindId,
            (task) => (drawn = task),
          ),
        },
        { modelSetUp: false },
      );

      const sources = await createSourceFolder();
      const finalPath = await writeSourceFile(sources, finalFile, finalAccountBody(zh, 24));
      const estimatePaths: string[] = [];
      for (let i = 1; i <= 3; i += 1) {
        estimatePaths.push(
          await writeSourceFile(
            sources,
            zh ? `成本估算-${i}.md` : `Estimate-${i}.md`,
            estimateBody(zh, i),
          ),
        );
      }
      const added = await addAndProcess(core, [finalPath, ...estimatePaths]);
      const finalDoc = added[0];
      expect(finalDoc).toBeDefined();
      if (!finalDoc) throw new Error("Missing Final Account");

      const folder = await core.createLibraryGroup({
        name: zh ? "长决算" : "Long Final Account",
        description: "",
      });
      for (const doc of added) await core.assignDocumentGroup(doc.id, folder.id);

      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });

      await drawPassagesForSentence(core, folder.id, claim, (id) => {
        mindId = id;
      });

      expect(drawn).not.toBeNull();
      const task = drawn as unknown as CheckTaskPayload;
      expect(task.passages.length).toBeLessThanOrEqual(3);
      expect(
        task.passages.some((p) => p.documentId === finalDoc.id && p.text.includes(figureNeedle)),
      ).toBe(true);
    }, 60_000);

    // protects=a contradicted sentence carrying a wrong figure still surfaces the Document holding the subject's names even when another Document holds that wrong figure (#4346); fails_when=figure-first ranking lets a coincidental wrong-figure match displace the subject Document
    it(`keeps the subject Document when a contradicted sentence carries a wrong figure (${lang})`, async () => {
      let mindId = "";
      let drawn: CheckTaskPayload | null = null;
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: makeInspectRunner(
            () => mindId,
            (task) => (drawn = task),
          ),
        },
        { modelSetUp: false },
      );

      const wrongClaim = zh
        ? "4号泊位岸电改造工程决算造价为980万英镑。"
        : "The Berth 4 shore-power upgrade at final account cost £9.8 million.";
      const decoyBody = zh
        ? "# 杂项备注\n\n仓库货架改造造价为980万英镑。\n"
        : "# Misc Note\n\nWarehouse shelving retrofit cost £9.8 million.\n";

      const sources = await createSourceFolder();
      const finalPath = await writeSourceFile(sources, finalFile, finalAccountBody(zh, 24));
      const decoyPath = await writeSourceFile(
        sources,
        zh ? "杂项备注.md" : "Misc-Note.md",
        decoyBody,
      );
      const estimatePaths: string[] = [];
      for (let i = 1; i <= 3; i += 1) {
        estimatePaths.push(
          await writeSourceFile(
            sources,
            zh ? `成本估算-${i}.md` : `Estimate-${i}.md`,
            estimateBody(zh, i),
          ),
        );
      }
      const added = await addAndProcess(core, [finalPath, decoyPath, ...estimatePaths]);
      const finalDoc = added[0];
      expect(finalDoc).toBeDefined();
      if (!finalDoc) throw new Error("Missing Final Account");

      const folder = await core.createLibraryGroup({
        name: zh ? "错误数字" : "Wrong Figure",
        description: "",
      });
      for (const doc of added) await core.assignDocumentGroup(doc.id, folder.id);

      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });

      await drawPassagesForSentence(core, folder.id, wrongClaim, (id) => {
        mindId = id;
      });

      expect(drawn).not.toBeNull();
      const task = drawn as unknown as CheckTaskPayload;
      expect(task.passages.length).toBeLessThanOrEqual(3);
      expect(task.passages.some((p) => p.documentId === finalDoc.id)).toBe(true);
    }, 60_000);
  }
});
