/**
 * Document-diverse Passage selection for own-AI Checks (#4322):
 *
 * - `pickDiversePassages` takes the best-ranked Passage from each matching Document before taking
 *   a second Passage from any one, without growing the per-sentence cap.
 * - On the real packaged first-hour corpus (300-page Operations Manual PDF, 45-section Audit
 *   Report DOCX, Budget Workbook XLSX) in both English and Chinese, `check_mind_yourself` gives
 *   the contradicting sentence Passages from both the Audit Report and the Operations Manual p. 238
 *   while keeping the searched Passage count at 3.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createJourneyCorpus, type JourneyLanguage } from "../../e2e/packaged/firstHourFixtures";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { pickDiversePassages } from "../../src/core/agents/diversePassages";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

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

describe("pickDiversePassages (#4322)", () => {
  // protects=one multi-Passage Document's window cannot crowd out second and third matching Documents; fails_when=only one Document is returned when three Documents matched
  it("takes the best match from each distinct Document before a second from any one", () => {
    const candidates = [
      { id: "a0", documentId: "doc-a", rank: 0 },
      { id: "a1", documentId: "doc-a", rank: 1 },
      { id: "a2", documentId: "doc-a", rank: 2 },
      { id: "b0", documentId: "doc-b", rank: 3 },
      { id: "b1", documentId: "doc-b", rank: 4 },
      { id: "c0", documentId: "doc-c", rank: 6 },
    ];
    expect(pickDiversePassages(candidates, 3).map((p) => p.id)).toEqual(["a0", "b0", "c0"]);
  });

  // protects=when fewer Documents match than the limit, remaining slots fill in rank order up to the limit; fails_when=a 1-Document or 2-Document search drops Passages below the limit
  it("fills remaining slots in rank order for 1-Document and 2-Document searches", () => {
    const twoDocs = [
      { id: "a0", documentId: "doc-a", rank: 0 },
      { id: "a1", documentId: "doc-a", rank: 1 },
      { id: "a2", documentId: "doc-a", rank: 2 },
      { id: "b0", documentId: "doc-b", rank: 3 },
      { id: "b1", documentId: "doc-b", rank: 4 },
    ];
    expect(pickDiversePassages(twoDocs, 3).map((p) => p.id)).toEqual(["a0", "b0", "a1"]);

    const oneDoc = [
      { id: "a2", documentId: "doc-a", rank: 2 },
      { id: "a0", documentId: "doc-a", rank: 0 },
      { id: "a1", documentId: "doc-a", rank: 1 },
      { id: "a3", documentId: "doc-a", rank: 3 },
    ];
    expect(pickDiversePassages(oneDoc, 3).map((p) => p.id)).toEqual(["a0", "a1", "a2"]);
  });

  // protects=empty input or non-positive limit returns empty array without throwing; fails_when=edge inputs return items or throw
  it("handles empty inputs and zero limits", () => {
    expect(pickDiversePassages([], 3)).toEqual([]);
    expect(pickDiversePassages([{ id: "a0", documentId: "doc-a", rank: 0 }], 0)).toEqual([]);
  });
});

describe("long-Document conflicting Passages in check_mind_yourself (#4322)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  const cases: {
    language: JourneyLanguage;
    agreeingFigure: string;
    disagreeingFigure: string;
  }[] = [
    { language: "en", agreeingFigure: "2.4 million", disagreeingFigure: "3.1 million" },
    { language: "zh-CN", agreeingFigure: "240万英镑", disagreeingFigure: "310万英镑" },
  ];

  for (const { language, agreeingFigure, disagreeingFigure } of cases) {
    // protects=on the packaged 300-page Operations Manual + 45-section Audit Report + Budget Workbook corpus in en and zh-CN, check_mind_yourself hands the AI Passages from both the Audit Report and the Operations Manual p. 238 while keeping the per-sentence Passage count at 3; fails_when=the Audit Report's 3-Passage window crowds out the 300-page Manual or more than 3 Passages are given
    it(`gives both the Audit Report and the 300-page Operations Manual in ${language} without growing the Passage count`, async () => {
      const corpusDir = await mkdtemp(join(tmpdir(), "im-4322-corpus-"));
      let targetMindId = "";
      let givenDocs: string[] = [];
      let givenTexts: string[] = [];
      let givenCount = -1;

      const ownAi: OwnAiRunner = {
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
                arguments: { mindId: targetMindId },
              }),
            );
            const firstSentence = task.sentences[0];
            const refs = firstSentence?.passages ?? [];
            const byRef = new Map(task.passages.map((p) => [p.ref, p]));
            const ownPassages = refs
              .map((ref) => byRef.get(ref))
              .filter((p): p is NonNullable<typeof p> => Boolean(p));
            givenCount = ownPassages.length;
            givenDocs = ownPassages.map((p) => p.document);
            givenTexts = ownPassages.map((p) => p.text);
            return { kind: "finished", reply: "Done." };
          } finally {
            await agent.close();
          }
        },
      };

      const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        { canvasFiles, ownAi },
        { modelSetUp: false },
      );
      try {
        const corpus = await createJourneyCorpus(corpusDir, language);
        const added = await addAndProcess(core, [corpus.pdfPath, corpus.docxPath, corpus.xlsxPath]);
        expect(added.every((d) => d.status === "ready")).toBe(true);

        const group = await core.createLibraryGroup({
          name: `Check ${language}`,
          description: language,
        });
        for (const doc of added) await core.assignDocumentGroup(doc.id, group.id);
        await core.setAgentsEnabled(true);
        await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [group.id],
          propose: false,
        });

        const mind = await core.createMind({ title: `Note ${language}`, folderId: group.id });
        targetMindId = mind.id;
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note(corpus.wordContradictedLine)]);
        await client.settled();

        const ended = new Promise<void>((resolve) => {
          const off = core.on("agents.ownCheck", (ev) => {
            if (ev.mindId === mind.id) {
              off();
              resolve();
            }
          });
        });
        expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
        await ended;

        expect(givenCount).toBe(3);
        expect(givenDocs).toContain(corpus.docxName);
        expect(givenDocs).toContain(corpus.pdfName);
        expect(givenTexts.some((t) => t.includes(agreeingFigure))).toBe(true);
        expect(givenTexts.some((t) => t.includes(disagreeingFigure))).toBe(true);
      } finally {
        await rm(corpusDir, { recursive: true, force: true });
      }
    }, 60_000);
  }
});
