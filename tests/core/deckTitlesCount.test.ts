import { beforeAll, describe, expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import type { Core } from "../../src/core";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { readRecord } from "../../src/core/checkRecord/read";
import { cardStageOf } from "../../src/renderer/src/editor/checkCardStage";
import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { structured } from "../helpers/checkInConversation";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { checkFile, connectToFileCheck } from "../helpers/fileChecks";
import { plainDeck } from "../helpers/pptx";

/** What the deck's card, its button and the record an agent reads say of its check. */
async function countedOf(core: Core, documentId: string, folderId: string | null) {
  const checkDoc = await core.readCheckDoc({ kind: "file", documentId });
  if (!checkDoc) throw new Error("The deck has no check.");
  const documents = await core.listDocuments();
  const { state, health, wholeCheck } = evaluateFileCheck(checkDoc, {
    documents,
    keptCitationTexts: [],
    folderId,
    keptInside: null,
  }).evaluation;
  const { blocks } = await connectToFileCheck(core, documentId);
  const record = readRecord({
    fragment: blocks,
    language: "en",
    documents,
    kept: [],
    folderId,
    title: "",
    t: (key, params) => translate("en", key, params),
    model: () => null,
    readQuote: ({ quote }) => quote ?? null,
    personId: null,
  });
  return {
    look: state?.look,
    supported: health.supported,
    notChecked: state?.notChecked,
    record: record.notChecked,
    card: cardStageOf({ progress: null, state, wholeCheck, health, problem: false })?.kind,
  };
}

describe("a deck's titles in what its check counts (#4972)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#4972: a deck of three titles and three claims says 3 not checked before its check and none after, on its card and in the record an agent reads; fails_when=its titles are promised a result, or stay "not checked" once its claims are checked
  test("they are never counted as not checked", async () => {
    const claims = [
      "The harbour has 14 berths.",
      "Tides peak at 6 metres.",
      "Dredging cost 2 million pounds.",
    ];
    const { core } = await startAgentsCore(
      checkingModel(Object.fromEntries(claims.map((each) => [each, { verdict: "unsupported" }]))),
    );
    const folder = await createSourceFolder();
    const slides = ["Harbour plan", "Tides", "Dredging"].map((title, at) => ({
      title,
      lines: [claims[at] ?? ""],
    }));
    const [deck] = await addAndProcess(core, [
      await writeSourceFile(folder, "Harbour plan.pptx", plainDeck(slides)),
    ]);
    if (!deck) throw new Error("The deck was not added.");

    // With no other Document its lines are read, and none can be checked yet.
    await checkFile(core, deck.id);
    expect(await countedOf(core, deck.id, null)).toMatchObject({
      look: 0,
      notChecked: 3,
      record: 3,
      card: "not-checked",
    });
    await addAndProcess(core, [
      await writeSourceFile(folder, "Harbour survey.md", "The harbour has 12 berths."),
    ]);
    await checkFile(core, deck.id);
    expect(await countedOf(core, deck.id, null)).toMatchObject({
      look: 3,
      notChecked: 0,
      record: 0,
      card: "done",
    });
  }, 60_000);

  // protects=#4972: a bullet with no verb that the User's AI gave no result stays "not checked", while the slide's own title it also left out is not counted; fails_when=the bullet goes unsaid and the card says all is supported, or the title is counted with it
  test.each([
    {
      name: "English",
      title: "Harbour plan",
      bullet: "Market leader in northern ports",
      claim: "The harbour has 14 berths.",
    },
    {
      name: "Chinese",
      title: "港口规划",
      bullet: "北部港口的市场领先者",
      claim: "港口共有14个泊位。",
    },
  ])(
    "a bullet the AI left out stays not checked, its title doesn't ($name)",
    async ({ title, bullet, claim }) => {
      let mindId = "";
      const left: string[] = [];
      const ownAi: OwnAiRunner = {
        installed: async () => true,
        purge: async () => true,
        choosesModes: () => true,
        status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
        run: async (request) => {
          request.started?.();
          const agent = await connectLegacyAgent(request.server);
          try {
            const { task, sentences } = structured<{
              task: string;
              sentences: { n: number; text: string }[];
            }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
            const { passages } = structured<{ passages: { passageId: string }[] }>(
              await agent.callTool({ name: "search", arguments: { query: claim } }),
            );
            const { citations } = structured<{ citations: { cite: string | null }[] }>(
              await agent.callTool({
                name: "cite",
                arguments: {
                  citations: passages.map(({ passageId }) => ({ passageId, quote: claim })),
                },
              }),
            );
            const cite = citations.find((each) => each.cite !== null)?.cite;
            const judged = sentences.filter(({ text }) => text === claim);
            left.push(...sentences.filter(({ text }) => text !== claim).map(({ text }) => text));
            if (judged.length > 0) {
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId,
                  task,
                  results: judged.map(({ n }) => ({ n, verdict: "supported", cites: [cite] })),
                },
              });
            }
            return { kind: "finished", reply: "Done." };
          } finally {
            await agent.close();
          }
        },
      };
      const { core } = await startAgentsCore(checkingModel({}), { ownAi }, { modelSetUp: false });
      const files = await createSourceFolder();
      const [both, titleOnly] = await addAndProcess(core, [
        await writeSourceFile(files, "Both.pptx", plainDeck([{ title, lines: [bullet, claim] }])),
        await writeSourceFile(files, "Title.pptx", plainDeck([{ title, lines: [claim] }])),
        await writeSourceFile(files, "Survey.md", claim),
      ]);
      if (!both || !titleOnly) throw new Error("The decks were not added.");
      const folder = await core.createLibraryGroup({ name: "Bay", description: "" });
      for (const each of await core.listDocuments())
        await core.assignDocumentGroup(each.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });
      const checked = async (documentId: string) => {
        const ended = new Promise<void>((resolve) => {
          const off = core.on("agents.ownCheck", () => {
            off();
            resolve();
          });
        });
        const started = await core.checkItem({ item: { kind: "file", documentId } });
        if (started.kind !== "own-ai") throw new Error(`Not checked: ${JSON.stringify(started)}`);
        mindId = started.targetId;
        await ended;
        return countedOf(core, documentId, folder.id);
      };

      const withBullet = await checked(both.id);
      expect(left).toEqual(expect.arrayContaining([title, bullet]));
      expect(withBullet).toMatchObject({ supported: 1, notChecked: 1, record: 1 });
      expect(withBullet.card).not.toBe("clean");
      expect(await checked(titleOnly.id)).toMatchObject({
        supported: 1,
        notChecked: 0,
        record: 0,
        card: "clean",
      });
    },
    60_000,
  );
});
